/**
 * An agent as an MCP server (`/v1/mcp/agents/{agentId}`, Streamable HTTP, stateless): for MCP
 * clients that cannot run a shell or speak A2A, such as chat apps and IDEs. Three tools, kept
 * short so they cost a client little context:
 *
 * - `run_agent`: sends a message, in a new conversation or an existing one, and waits for the
 *   answer up to the Host tuning's `mcpServer.waitMs`. A run still going answers its `run_id`.
 * - `check_run`: the state of a run, its answer once it ended.
 * - `answer`: approves, denies or answers what a run waits on, then waits as `run_agent` does.
 *
 * The tools are a translation of the A2A endpoint's (`../a2a/routes.ts`), called in process as
 * the same subject: a conversation is an A2A context (one session per subject, agent and
 * context), a run is a task (one turn). So limits, owners, queues and interactions behave as they
 * do over A2A and HTTP, with nothing of their own to keep.
 */
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { a2aCall } from "../a2a/routes.js";
import { A2A_EXTENSIONS, ALL_EXTENSIONS } from "../a2a/extensions.js";
import type { AuthScope, TenantContext } from "../../tenant/context.js";
import { accessOf } from "../../tenant/auth.js";
import { fail } from "../../tenant/http.js";
import { hostTuning } from "../../tuning.js";
import { RUNTIME_VERSION } from "../../version.js";

/** What a tool answers about a run, as JSON text. */
interface RunView {
  run_id: string;
  conversation_id: string;
  /** `working`, `waiting` (for an approval or an answer), `completed`, `failed` or `cancelled`. */
  state: string;
  answer?: string;
  waiting_for?: { interaction_id: string; kind: string; prompt: string };
  error?: string;
}

const STATES: Record<string, RunView["state"]> = {
  TASK_STATE_SUBMITTED: "working",
  TASK_STATE_WORKING: "working",
  TASK_STATE_INPUT_REQUIRED: "waiting",
  TASK_STATE_AUTH_REQUIRED: "waiting",
  TASK_STATE_COMPLETED: "completed",
  TASK_STATE_FAILED: "failed",
  TASK_STATE_CANCELED: "cancelled",
  TASK_STATE_REJECTED: "failed",
};
const SETTLED = new Set(["waiting", "completed", "failed", "cancelled"]);

type Part = { text?: string; data?: unknown };
type A2aTask = {
  id: string;
  contextId: string;
  status: { state: string; message?: { parts?: Part[]; metadata?: Record<string, unknown> } };
  artifacts?: { artifactId?: string; parts?: Part[] }[];
};

function textOf(parts: Part[] | undefined): string {
  return (parts ?? [])
    .map((part) => (typeof part.text === "string" ? part.text : part.data !== undefined ? JSON.stringify(part.data) : ""))
    .filter(Boolean)
    .join("\n");
}

/** The run a task is, for a tool's answer. */
export function runView(task: A2aTask): RunView {
  const state = STATES[task.status.state] ?? "working";
  const view: RunView = { run_id: task.id, conversation_id: task.contextId, state };
  if (state === "completed") {
    const output = task.artifacts?.find((artifact) => artifact.artifactId === "output");
    view.answer = textOf(output?.parts);
  } else if (state === "waiting") {
    const data = task.status.message?.metadata?.[A2A_EXTENSIONS.interactions] as
      | { interactionId?: string; kind?: string }
      | undefined;
    view.waiting_for = {
      interaction_id: data?.interactionId ?? "",
      kind: data?.kind ?? "question",
      prompt: textOf(task.status.message?.parts),
    };
  } else if (state === "failed") view.error = textOf(task.status.message?.parts) || "The run failed";
  return view;
}

/** One A2A JSON-RPC call in process, as `scope`; the result, or a thrown error with its message. */
async function a2a(
  ctx: TenantContext,
  scope: AuthScope,
  agentId: string,
  baseUrl: string,
  response: ServerResponse,
  method: string,
  params: unknown,
): Promise<A2aTask> {
  const answer = (await a2aCall(
    ctx,
    scope,
    agentId,
    {
      body: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      version: "1.0",
      extensions: ALL_EXTENSIONS,
      baseUrl,
    },
    response,
  )) as { result?: A2aTask | { task?: A2aTask }; error?: { message?: string } };
  if (answer.error) throw new Error(answer.error.message ?? "The agent refused the request");
  // `SendMessage` answers `{ task }`, `GetTask` the task itself.
  const result = answer.result as A2aTask & { task?: A2aTask };
  return result.task ?? result;
}

/** Polls a run until it settles or `mcpServer.waitMs` from `started` passes. */
async function settle(
  read: () => Promise<A2aTask>,
  first: A2aTask,
  started: number,
  signal: AbortSignal,
): Promise<RunView> {
  let view = runView(first);
  const { waitMs, pollMs } = hostTuning().mcpServer;
  while (!SETTLED.has(view.state) && Date.now() - started < waitMs && !signal.aborted) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    view = runView(await read());
  }
  return view;
}

const result = (view: RunView) => ({ content: [{ type: "text" as const, text: JSON.stringify(view) }] });
const failure = (error: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }],
});

/** The MCP server of one agent, for one request's subject. */
function agentServer(
  ctx: TenantContext,
  scope: AuthScope,
  agentId: string,
  baseUrl: string,
  response: ServerResponse,
  signal: AbortSignal,
): McpServer {
  const server = new McpServer({ name: `nylorun-agent-${agentId}`, version: RUNTIME_VERSION });
  const call = (method: string, params: unknown) => a2a(ctx, scope, agentId, baseUrl, response, method, params);
  const getTask = (id: string) => call("GetTask", { id });

  server.registerTool(
    "run_agent",
    {
      description: `Ask the ${agentId} agent to do something. Pass conversation_id to continue a conversation. Answers within about a minute; if state is "working", call check_run later.`,
      inputSchema: { message: z.string().min(1), conversation_id: z.string().optional() },
    },
    async ({ message, conversation_id }) => {
      const started = Date.now();
      try {
        const task = await call("SendMessage", {
          message: {
            messageId: randomUUID(),
            role: "ROLE_USER",
            parts: [{ text: message }],
            contextId: conversation_id ?? randomUUID(),
          },
          configuration: { returnImmediately: true },
        });
        return result(await settle(() => getTask(task.id), task, started, signal));
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "check_run",
    {
      description: "The state of a run started by run_agent, and its answer once it ended.",
      inputSchema: { run_id: z.string().min(1) },
    },
    async ({ run_id }) => {
      try {
        return result(runView(await getTask(run_id)));
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "answer",
    {
      description:
        'Reply to a run whose state is "waiting": approve or deny an action (approve), or answer a question (text). Then waits like run_agent.',
      inputSchema: {
        run_id: z.string().min(1),
        interaction_id: z.string().min(1),
        approve: z.boolean().optional(),
        text: z.string().optional(),
      },
    },
    async ({ run_id, interaction_id, approve, text }) => {
      const started = Date.now();
      try {
        if ((approve === undefined) === (text === undefined)) throw new Error("Pass either approve or text");
        const task = await getTask(run_id);
        const reply = approve !== undefined ? { interactionId: interaction_id, approved: approve } : { interactionId: interaction_id, value: text };
        await call("SendMessage", {
          message: {
            messageId: randomUUID(),
            role: "ROLE_USER",
            parts: [{ text: text ?? (approve ? "Approved." : "Denied.") }],
            contextId: task.contextId,
            taskId: task.id,
            extensions: [A2A_EXTENSIONS.interactions],
            metadata: { [A2A_EXTENSIONS.interactions]: reply },
          },
          configuration: { returnImmediately: true },
        });
        return result(await settle(() => getTask(run_id), await getTask(run_id), started, signal));
      } catch (error) {
        return failure(error);
      }
    },
  );
  return server;
}

/**
 * Serves one MCP request (stateless: a new server and transport each time) and answers its
 * response. `body` is the parsed JSON body of a POST.
 */
export async function serveAgentMcp(
  ctx: TenantContext,
  scope: AuthScope,
  agentId: string,
  input: { request: Request; body: unknown; baseUrl: string; response: ServerResponse },
): Promise<Response> {
  // Refused before any tool is listed, as A2A refuses it.
  if (!accessOf(scope))
    fail(400, "Acting for a subject is required: send Nylorun-Subject and Nylorun-Scopes", {
      code: "subject_required",
    });
  const hangup = new AbortController();
  input.response.on("close", () => hangup.abort());
  const server = agentServer(ctx, scope, agentId, input.baseUrl, input.response, hangup.signal);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(input.request, { parsedBody: input.body });
  } finally {
    void server.close();
  }
}
