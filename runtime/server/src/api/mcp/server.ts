/**
 * An agent as an MCP server (`/v1/mcp/agents/{agentId}`, Streamable HTTP, stateless): for MCP
 * clients that cannot run a shell or speak A2A, such as chat apps and IDEs. Four tools, kept
 * short so they cost a client little context:
 *
 * - `run_agent`: sends a message, in a new conversation or an existing one, and waits for the
 *   answer up to the Host tuning's `mcpServer.waitMs`. A run still going answers its `run_id`.
 * - `check_run`: the state of a run, its answer once it ended.
 * - `answer`: approves, denies or answers what a run waits on, then waits as `run_agent` does.
 * - `cancel_run`: cancels a running or waiting run.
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
import { a2aCall, definitionFor } from "../a2a/routes.js";
import type { CardDefinition } from "../a2a/card.js";
import { A2A_EXTENSIONS, ALL_EXTENSIONS } from "../a2a/extensions.js";
import type { AuthScope, TenantContext } from "../../tenant/context.js";
import { accessOf } from "../../tenant/auth.js";
import { fail } from "../../tenant/http.js";
import { hostTuning } from "../../tuning.js";
import { RUNTIME_VERSION } from "../../version.js";

/** One file or folder artifact written by a run, for `RunView.files`. */
export interface RunFile {
  name: string;
  url: string;
  media_type: string;
  kind: "file" | "folder";
  version?: number;
  size?: number;
  sha256?: string;
  file_count?: number;
}

/** What a tool answers about a run, as JSON text. */
interface RunView {
  run_id: string;
  conversation_id: string;
  /** `working`, `waiting` (for an approval or an answer), `completed`, `failed` or `cancelled`. */
  state: string;
  answer?: string;
  files?: RunFile[];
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

type Part = { text?: string; data?: unknown; url?: string; mediaType?: string; filename?: string };
type A2aArtifact = {
  artifactId?: string;
  name?: string;
  parts?: Part[];
  metadata?: Record<string, unknown>;
};
type A2aTask = {
  id: string;
  contextId: string;
  status: { state: string; message?: { parts?: Part[]; metadata?: Record<string, unknown> } };
  artifacts?: A2aArtifact[];
};

function textOf(parts: Part[] | undefined): string {
  return (parts ?? [])
    .map((part) => (typeof part.text === "string" ? part.text : part.data !== undefined ? JSON.stringify(part.data) : ""))
    .filter(Boolean)
    .join("\n");
}

function filesOf(artifacts: A2aArtifact[] | undefined): RunFile[] {
  const out: RunFile[] = [];
  for (const artifact of artifacts ?? []) {
    if (artifact.artifactId === "output") continue;
    const part = artifact.parts?.find((entry) => typeof entry.url === "string");
    if (!part?.url) continue;
    const meta = artifact.metadata?.[A2A_EXTENSIONS.files] as
      | { kind?: string; path?: string; version?: number; size?: number; sha256?: string; fileCount?: number }
      | undefined;
    out.push({
      name: meta?.path ?? artifact.name ?? part.filename ?? "file",
      url: part.url,
      media_type: part.mediaType ?? (meta?.kind === "folder" ? "application/zip" : "application/octet-stream"),
      kind: meta?.kind === "folder" ? "folder" : "file",
      ...(typeof meta?.version === "number" ? { version: meta.version } : {}),
      ...(typeof meta?.size === "number" ? { size: meta.size } : {}),
      ...(typeof meta?.sha256 === "string" ? { sha256: meta.sha256 } : {}),
      ...(typeof meta?.fileCount === "number" ? { file_count: meta.fileCount } : {}),
    });
  }
  return out;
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
  const files = filesOf(task.artifacts);
  if (files.length > 0) view.files = files;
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
  if (answer.error) {
    const message =
      answer.error.message === "Task not found"
        ? "Run not found"
        : (answer.error.message ?? "The agent refused the request");
    throw new Error(message);
  }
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

/**
 * Stateless MCP responses are JSON, so clients that omit `Accept`, send a wildcard media type, or
 * send only `application/json` still succeed instead of hitting Streamable HTTP's
 * `text/event-stream` check; incompatible media types such as `text/html` remain rejected with
 * `406`.
 */
function normalizeAccept(request: Request): Request {
  const accept = request.headers.get("accept");
  const normalized = accept?.trim().toLowerCase() ?? "";
  if (normalized && normalized.includes("application/json") && normalized.includes("text/event-stream")) {
    return request;
  }
  if (!normalized || normalized.includes("*/*") || normalized.includes("application/json")) {
    const headers = new Headers(request.headers);
    headers.set("accept", "application/json, text/event-stream");
    // Build from url/method/headers alone because `readJson` has already consumed `request.body`
    // and `handleRequest` receives `parsedBody`.
    return new Request(request.url, { method: request.method, headers });
  }
  return request;
}

/** The MCP server of one agent, for one request's subject. */
function agentServer(
  ctx: TenantContext,
  scope: AuthScope,
  agentId: string,
  definition: CardDefinition,
  baseUrl: string,
  response: ServerResponse,
  signal: AbortSignal,
): McpServer {
  const server = new McpServer({ name: `nylorun-agent-${agentId}`, version: RUNTIME_VERSION });
  const call = (method: string, params: unknown) => a2a(ctx, scope, agentId, baseUrl, response, method, params);
  const getTask = (id: string) => call("GetTask", { id });
  const agentDescription =
    typeof definition.manifest.description === "string" && definition.manifest.description.trim() !== ""
      ? `${definition.manifest.description.trim()} `
      : "";

  server.registerTool(
    "run_agent",
    {
      description: `${agentDescription}Ask the ${agentId} agent to do something. Pass conversation_id to continue a conversation. Answers within about a minute; if state is "working", call check_run later.`,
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

  server.registerTool(
    "cancel_run",
    {
      description: "Cancel a running or waiting run started by run_agent.",
      inputSchema: { run_id: z.string().min(1) },
    },
    async ({ run_id }) => {
      try {
        return result(runView(await call("CancelTask", { id: run_id })));
      } catch (error) {
        return failure(error);
      }
    },
  );

  // This endpoint is stateless with a fixed tool set, so clients should not expect notifications.
  server.server.registerCapabilities({ tools: { listChanged: false } });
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
  const definition = await definitionFor(ctx, agentId, scope);
  const hangup = new AbortController();
  input.response.on("close", () => hangup.abort());
  const server = agentServer(ctx, scope, agentId, definition, input.baseUrl, input.response, hangup.signal);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(normalizeAccept(input.request), { parsedBody: input.body });
  } finally {
    void server.close();
  }
}
