/**
 * The `nylorun` server over the Harness API: `turn.start.mcp` lists the Runtime's own tools for an
 * agent that declares its plugins, with the definitions our engine offers, and a harness that
 * calls one as an MCP tool (`{kind: "mcp", server: "nylorun"}`) is served in the intent's own
 * transaction, as the `runtime` operation of the same name is. A tool the Runtime didn't list is
 * unknown to it.
 */
import { afterEach, expect, it } from "vitest";
import {
  HARNESS_API_VERSION,
  effectRequestHash,
  memoryChannels,
  type EffectIntent,
  type HarnessChannel,
  type McpFacts,
  type TurnStart,
} from "@nylorun/core/harness-api";
import { memoryToolOf, pluginOf, triggersToolOf, type PluginName } from "@nylorun/core/engine";
import type { RuntimeSection } from "@nylorun/core/contracts";
import { boot, plain, server, until, type Started } from "../host/execution-support.js";
import { deploy } from "../support/agents.js";

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function attach(runtime: Started): HarnessChannel {
  const channels = memoryChannels({ json: true });
  const detach = runtime.handle.attachHarness!(channels.core, { name: "test" });
  cleanups.push(() => {
    channels.harness.close("test over");
    detach();
  });
  return channels.harness;
}

async function call(runtime: Started, method: string, path: string, body?: unknown) {
  const response = await fetch(`${runtime.url}${path}`, {
    method,
    headers: server,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json().catch(() => undefined)) as any };
}

type Answer = { status: string; outcome?: { value: any } };

const declared = (...names: PluginName[]) =>
  names.map((name) => ({ name, tools: pluginOf(name).tools.map((tool) => tool.name), sha256: pluginOf(name).sha256 }));

/** A Runtime whose harness the test drives, an Agent from `engine`, and one turn on `sid`. */
async function turnOn(engine: Record<string, unknown> | undefined, sid = "s1") {
  const runtime = await boot({ harness: "remote" });
  cleanups.push(() => runtime.close());
  const harness = attach(runtime);
  await harness.request("hello", { api: HARNESS_API_VERSION, name: "nylorun", version: "0", features: {} });
  await deploy(runtime.url, server, plain, {
    store: runtime,
    id: "desk",
    memory: { access: "read_write" },
    ...(engine === undefined ? {} : { engine }),
    runtime: { kind: "none" } as RuntimeSection,
  });
  const opened = await call(runtime, "PUT", `/v1/sessions/${sid}`, { requestId: sid, agent: "desk", ownerUserId: "u" });
  expect([200, 201]).toContain(opened.status);
  const leased = harness.request("lease", {});
  const sent = await call(runtime, "POST", `/v1/sessions/${sid}/commands`, {
    type: "message",
    requestId: "m1",
    idempotencyKey: "m1",
    content: "go",
  });
  expect(sent.status).toBeLessThan(300);
  const { run, input } = (await leased) as { run: { runId: string; sessionId: string; turnId: string }; input: TurnStart };
  const checkpoint = input.checkpoint as { turnId: string; segment: number; manifestHash: string };
  let n = 0;
  const send = async (tool: string, target: EffectIntent["target"], args: unknown) => {
    n += 1;
    const effect: EffectIntent = {
      effectId: `${checkpoint.turnId}:${checkpoint.segment}:tool:${n}:c${n}`,
      sessionId: run.sessionId,
      turnId: run.turnId,
      agentId: "desk",
      manifestHash: checkpoint.manifestHash,
      kind: "tool",
      toolName: tool,
      target,
      input: args,
      context: { callId: `c${n}`, invocationId: `i${n}` },
    };
    return (await harness.request("effect.intent", { runId: run.runId, effect, requestHash: effectRequestHash(effect) })) as Answer;
  };
  const finish = async () => {
    await harness.request("turn.completed", { runId: run.runId, status: "completed", state: {}, output: "done" });
    await until(async () => (await call(runtime, "GET", `/v1/sessions/${sid}`)).body, (v) => v.activeTurnId === null, "turn");
  };
  return { runtime, input, send, finish };
}

it("lists the nylorun server's tools for an agent that declares the Runtime's plugins", async () => {
  const { input, finish } = await turnOn({ plugins: declared("nylorun-memory", "nylorun-plan") });
  const servers = (input.mcp as McpFacts | undefined)?.servers ?? [];
  const nylorun = servers.find((item) => item.name === "nylorun");
  expect(nylorun).toBeDefined();
  expect(nylorun!.agentId).toBeUndefined();
  expect(nylorun!.tools.map((tool) => tool.name)).toEqual(["memory"]);
  expect(nylorun!.tools[0]).toMatchObject({
    description: memoryToolOf(true).description,
    inputSchema: memoryToolOf(true).inputSchema,
    enabled: true,
    deferred: false,
  });
  expect(nylorun!.instructions).toContain(pluginOf("nylorun-memory").instructions.memory);
  await finish();
});

it("lists no nylorun server for an agent that declares no plugins", async () => {
  const { input, finish } = await turnOn(undefined);
  expect(((input.mcp as McpFacts | undefined)?.servers ?? []).some((item) => item.name === "nylorun")).toBe(false);
  await finish();
});

it("serves a call of the nylorun server's memory as the memory operation, once", async () => {
  const { send, finish } = await turnOn({ plugins: declared("nylorun-memory") });
  const mcp = (tool: string) => ({ kind: "mcp" as const, server: "nylorun", tool });
  const created = await send("nylorun__memory", mcp("memory"), {
    command: "create",
    path: "/memories/release.md",
    file_text: "---\ndescription: Release branches\n---\nCut from release/x.y.",
  });
  expect(created).toMatchObject({
    status: "completed",
    outcome: { value: { kind: "completed", output: "File created successfully at: /memories/release.md" } },
  });
  // A harness that names the runtime operation reads the same memory.
  const viewed = await send("memory", { kind: "runtime", operation: "memory" }, { command: "view", path: "/memories/release.md" });
  expect(viewed.outcome?.value).toMatchObject({ kind: "completed", output: expect.stringContaining("Cut from release/x.y.") });
  // A tool the Runtime didn't list for this agent is unknown to it, and nothing runs.
  const unlisted = await send("nylorun__triggers", mcp("triggers"), { command: "list" });
  expect(unlisted.outcome?.value).toMatchObject({ kind: "failed", code: "tool.unknown" });
  const unknown = await send("nylorun__nope", mcp("nope"), {});
  expect(unknown.outcome?.value).toMatchObject({ kind: "failed", code: "tool.unknown" });
  await finish();
});

it("defines the triggers tool as our engine does when the version declares triggers", async () => {
  const { input, finish } = await turnOn({ plugins: declared("nylorun-triggers"), triggers: true });
  const nylorun = ((input.mcp as McpFacts | undefined)?.servers ?? []).find((item) => item.name === "nylorun");
  expect(input.agent?.triggers).toBe(true);
  // Memory isn't listed: the root agent doesn't declare nylorun-memory.
  expect(nylorun!.tools.map((tool) => tool.name)).toEqual(["triggers"]);
  expect(nylorun!.tools[0]!.inputSchema).toEqual(triggersToolOf().inputSchema);
  await finish();
});
