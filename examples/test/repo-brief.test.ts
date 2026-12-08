/**
 * The Repo brief agent, end to end against an in-process Runtime: one turn calls its subagent
 * `brief`, a flow the Runtime runs in a linked session, which runs a pipe, a switch, a map over
 * remote MCP calls, a parallel review, a loop whose writer runs a skill's script in the sandbox
 * and calls a tool of the tools service's MCP server `clock`, and a publisher that publishes the
 * brief through its MCP server `briefs`. Nothing of the agent's runs in this process except the
 * services it calls over HTTP: the Tenant's model is a stub OpenAI-compatible server, set as the Tenant's
 * model like any provider, DeepWiki is a fake MCP server, and the tools service is the
 * examples' own.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Agent, PROTOCOL_VERSION, createClient } from "@nylorun/agents";
import { toNodeListener } from "@nylorun/agents/ag-ui";
import { codeToolRefusal, flowDelegateManifest, skillFolderOf, type AgentManifest } from "@nylorun/core/define";
import { startEphemeralRuntime, type EphemeralRuntime } from "@nylorun/runtime";
import { localComputers, type LocalComputers } from "@nylorun/runtime/testing";
import { REPO_BRIEF_SKILLS, createRepoBrief } from "../agents/repo-brief/agent.js";
import { publishBriefCode, publishedBriefs } from "../agents/repo-brief/publish.js";
import { tools as clock } from "../agents/shared/tools/catalog/now.js";
import { toolsService } from "../agents/shared/tools/service.js";
import { testDatabase } from "./database.js";

const REPO = "acme/widgets";
const QUESTIONS = ["How is it built?", "How is it tested?"];
const BRIEF = [
  `# ${REPO} brief`,
  "## Summary",
  "Widgets for acme.",
  "## Findings",
  "- It is built with make.",
  "- It is tested with vitest.",
  "## Risks",
  "- One maintainer.",
].join("\n");

type Call = { name: string; args: Record<string, unknown> };

/** The repo-brief skill's folder in the sandbox: one per version. */
const SKILL_FOLDER = skillFolderOf(
  Agent({ id: "folder" }).skills(REPO_BRIEF_SKILLS).build().manifest.skills!["repo-brief"]!,
);
type Answer = { calls: readonly Call[]; final: (said: readonly string[], asked: string) => unknown };

/**
 * What each agent of the flow does, found by a phrase of its instructions: its tool calls in
 * order, then its final answer (JSON for an agent with an output schema), from the tool
 * results it got and the last thing it was asked.
 */
const script: Record<string, Answer> = {
  // The agent: it passes the request to its flow, then says what came back.
  "Pass the person's request to brief": {
    calls: [{ name: "brief", args: {} }],
    final: ([published]) => `Published: ${published}`,
  },
  "Decide whether the request names": {
    calls: [],
    final: () => ({ route: "repo", repo: REPO, items: QUESTIONS }),
  },
  "You get one question about the repository": {
    calls: [{ name: "deepwiki__ask_question", args: { repoName: REPO } }],
    final: ([answer], asked) => ({ question: asked, answer }),
  },
  "Summarize what the repository is for": {
    calls: [],
    final: () => ({ summary: "Widgets for acme.", findings: ["It is built with make.", "It is tested with vitest."] }),
  },
  "List up to three risks": { calls: [], final: () => ({ risks: ["One maintainer."] }) },
  "Write the repo brief": {
    calls: [
      { name: "load_skill", args: { name: "repo-brief" } },
      { name: "clock__now", args: {} },
      {
        name: "bash",
        args: {
          command: `cat > /workspace/brief.md <<'EOF'\n${BRIEF}\nEOF\nsh ${SKILL_FOLDER}/scripts/check.sh /workspace/brief.md`,
        },
      },
    ],
    final: () => ({ title: `${REPO} brief`, markdown: BRIEF }),
  },
  "You check a repo brief": { calls: [], final: () => ({ pass: true }) },
  "Publish it with the publish_brief tool": {
    calls: [{ name: "briefs__publish_brief", args: { title: `${REPO} brief`, markdown: BRIEF } }],
    final: ([published]) => JSON.parse(published!),
  },
};

type Message = { role: string; content?: unknown; tool_calls?: unknown };
const text = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part === "string" ? part : (part as { text?: string }).text ?? "")).join("")
      : "";

async function read(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A stub OpenAI-compatible model that plays `script`, streaming as the provider does. */
function stubModel(): Server {
  let calls = 0;
  const base = { id: "stub", object: "chat.completion.chunk", created: 0, model: "stub" };
  const stream = (res: ServerResponse, delta: Record<string, unknown>, finish: string) => {
    const chunk = (body: Record<string, unknown>) => res.write(`data: ${JSON.stringify({ ...base, ...body })}\n\n`);
    res.writeHead(200, { "content-type": "text/event-stream" });
    chunk({ choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] });
    chunk({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
    chunk({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    res.end("data: [DONE]\n\n");
  };
  return createServer(async (req, res) => {
    if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) return void res.writeHead(404).end();
    calls += 1;
    const body = JSON.parse(await read(req)) as { messages: Message[] };
    const system = body.messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => text(m.content)).join("\n");
    const [, answer] = Object.entries(script).find(([phrase]) => system.includes(phrase)) ?? [];
    if (!answer) return stream(res, { content: "stub answer" }, "stop");
    const lastUser = body.messages.findLastIndex((m) => m.role === "user");
    const said = body.messages.slice(lastUser + 1).filter((m) => m.role === "tool").map((m) => text(m.content));
    const asked = text(body.messages[lastUser]?.content).trim().split("\n").at(-1)!.replace(/^"|"$/g, "");
    const next = answer.calls[said.length];
    if (next) {
      const args =
        next.name === "deepwiki__ask_question"
          ? { ...next.args, question: asked }
          : next.name === "brief"
            ? { task: asked }
            : next.args;
      const call = { index: 0, id: `call_${calls}`, type: "function", function: { name: next.name, arguments: JSON.stringify(args) } };
      return stream(res, { tool_calls: [call] }, "tool_calls");
    }
    stream(res, { content: JSON.stringify(answer.final(said, asked)) }, "stop");
  });
}

/** DeepWiki's `ask_question`, as a stateless streamable-http MCP server answering JSON. */
function fakeDeepWiki(asked: { repoName: string; question: string }[]): Server {
  return createServer(async (req, res) => {
    if (req.method !== "POST") return void res.writeHead(405).end();
    const message = JSON.parse(await read(req)) as { id?: number; method: string; params?: any };
    const reply = (result: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    };
    if (message.method === "initialize")
      return reply({
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "deepwiki", version: "0.0.0" },
      });
    if (message.method === "tools/list")
      return reply({
        tools: [
          {
            name: "ask_question",
            description: "Ask a question about a GitHub repository.",
            inputSchema: {
              type: "object",
              properties: { repoName: { type: "string" }, question: { type: "string" } },
              required: ["repoName", "question"],
            },
          },
        ],
      });
    if (message.method === "tools/call") {
      const { repoName, question } = message.params.arguments;
      asked.push({ repoName, question });
      return reply({ content: [{ type: "text", text: `${repoName}: the answer to ${question}` }] });
    }
    res.writeHead(202).end();
  });
}

let hostRoot: string;
let database: Awaited<ReturnType<typeof testDatabase>>;
let runtime: EphemeralRuntime;
/** The workspace's sandbox, a pod, in this process: no cluster in a unit test. */
let computers: LocalComputers;
let podsRoot: string;
const servers: Server[] = [];
const asked: { repoName: string; question: string }[] = [];
let toolsUrl: string;
let mcpUrl: string;

beforeAll(async () => {
  hostRoot = await mkdtemp(join(tmpdir(), "examples-repo-brief-"));
  database = await testDatabase();
  // Outside the Host root, which the Runtime removes on close: a skill's files are read-only.
  podsRoot = await mkdtemp(join(tmpdir(), "examples-repo-brief-pods-"));
  computers = await localComputers({ root: podsRoot, env: { PATH: process.env.PATH } });
  runtime = await startEphemeralRuntime({ hostRoot, model: { kind: "vault" }, database: database.url, pods: computers.pods });
  const model = stubModel();
  const deepwiki = fakeDeepWiki(asked);
  const tools = createServer(toNodeListener({ fetch: toolsService({ briefs: [publishBriefCode], clock }) }));
  servers.push(model, deepwiki, tools);
  const modelUrl = await listen(model);
  mcpUrl = `${await listen(deepwiki)}/mcp`;
  toolsUrl = await listen(tools);
  const set = await fetch(`${runtime.url}/v1/tenant/model`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${runtime.managementKey}`,
      "nylorun-protocol": String(PROTOCOL_VERSION),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      requestId: "model",
      idempotencyKey: "model",
      provider: "custom",
      model: "stub",
      baseUrl: `${modelUrl}/v1`,
      auth: { type: "api_key", key: "stub-model-key" },
    }),
  });
  expect(set.ok, await set.text()).toBe(true);
}, 60_000);

afterAll(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await runtime?.close();
  await computers?.close();
  if (podsRoot) await rm(podsRoot, { recursive: true, force: true });
  await database?.drop();
  await rm(hostRoot, { recursive: true, force: true });
});

it("declares no code the Runtime would have to call", () => {
  const { manifest } = createRepoBrief();
  expect(codeToolRefusal(manifest)).toBeUndefined();
  // Its subagent `brief` is the flow, with its agents embedded.
  const flow = flowDelegateManifest(manifest, "brief")!;
  expect(flow.workflowSchemaVersion).toBe(3);
  for (const agent of Object.values(flow.agents ?? {}))
    if ((agent as { kind?: string }).kind !== "workflow")
      expect(codeToolRefusal(agent as AgentManifest)).toBeUndefined();
});

it("researches, writes, checks and publishes a brief in one turn", { timeout: 60_000 }, async () => {
  const client = createClient({ url: runtime.url, key: runtime.applicationKey });
  // The writer's shell is the workspace's pod; the flow's child sessions run in the same workspace.
  await client.agents.publish({ agent: createRepoBrief({ toolsUrl, mcpUrl }), runtime: { kind: "pod" } });
  await client.workspaces.put("users/ada/repo-brief", { owner: "ada" });
  const session = await client.createSession({ agent: "repo-brief", workspace: "users/ada/repo-brief", ownerUserId: "ada" });
  const own: { type: string; payload: any }[] = [];
  const events: { type: string; sessionId: string; payload: any }[] = [];
  const done = (async () => {
    // The agent's turn: it calls `brief`, whose linked session its `flow.stage_session_opened` names.
    let flow: string | undefined;
    for await (const event of session.observe()) {
      if (event.sessionId !== session.id) continue;
      own.push({ type: event.type, payload: event.payload });
      if (event.type === "flow.stage_session_opened") flow ??= (event.payload as { sessionId: string }).sessionId;
      if (event.type === "turn.completed" || event.type === "turn.failed") break;
    }
    // The flow's own turn, in its session.
    for await (const event of client.session(flow!).observe()) {
      if (event.sessionId !== flow) continue;
      events.push({ type: event.type, sessionId: event.sessionId, payload: event.payload });
      if (event.type === "turn.completed" || event.type === "turn.failed") return;
    }
  })();
  await session.input(`Brief me on ${REPO}.`, { idempotencyKey: "m1" });
  await Promise.race([
    done,
    new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error([...own, ...events].map((e) => `${e.type} ${JSON.stringify(e.payload)}`).join("\n"))),
        45_000,
      ),
    ),
  ]);

  // The agent called its flow once, and answered with what came back.
  expect(own.at(-1)?.type, JSON.stringify(own.at(-1)?.payload)).toBe("turn.completed");
  expect(own.filter((e) => e.type === "flow.stage_session_opened").map((e) => e.payload.path)).toEqual(["repo-brief/brief"]);
  const last = events.at(-1)!;
  expect(last.type, JSON.stringify(last.payload)).toBe("turn.completed");
  // The flow's output is what the publisher published.
  expect(last.payload.output).toEqual({ id: expect.stringMatching(/^brief-/), title: `${REPO} brief`, words: 27 });
  expect(publishedBriefs.at(-1)).toMatchObject({ title: `${REPO} brief`, markdown: BRIEF });

  // The switch took the repo case; the map ran a researcher per question, the parallel both
  // reviews, the loop one draft that passed, and the publisher published it.
  const agents = events.filter((e) => e.type === "flow.stage_session_opened");
  expect(agents.map((e) => e.payload.path).sort()).toEqual(
    [
      "triage",
      "research/researcher[0]",
      "research/researcher[1]",
      "research/overview",
      "research/risks",
      "research/writer",
      "research/editor",
      "research/publisher",
    ].sort(),
  );
  expect(events.filter((e) => e.type === "flow.loop_verified").map((e) => e.payload)).toEqual([
    { path: "research/draft", n: 1, pass: true },
  ]);
  // Each researcher asked DeepWiki its question, through the Runtime's MCP connection.
  expect(asked.map((call) => call.question).sort()).toEqual([...QUESTIONS].sort());
  expect(asked.every((call) => call.repoName === REPO)).toBe(true);

  // The writer loaded the skill, dated the brief through the tools service's MCP server, and ran the
  // skill's check script in the session's sandbox, where it passed.
  const writer = agents.find((e) => e.payload.path === "research/writer")!.payload.sessionId as string;
  const response = await fetch(`${runtime.url}/v1/sessions/${writer}/items`, {
    headers: { authorization: `Bearer ${runtime.applicationKey}`, "nylorun-protocol": String(PROTOCOL_VERSION) },
  });
  const { items } = (await response.json()) as { items: { type: string; payload: any }[] };
  const [skill, now, check] = items.filter((item) => item.type === "tool.completed").map((item) => item.payload);
  expect(skill.output).toMatchObject({ name: "repo-brief", sandboxPath: `${SKILL_FOLDER}/` });
  expect(now.output).toMatchObject({ iso: expect.stringMatching(/Z$/) });
  expect(check.output).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("ok: 27 words") });
  // No Action: nothing called back into a developer process.
  expect(events.some((e) => e.type.startsWith("action."))).toBe(false);
});
