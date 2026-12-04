/**
 * The `nylorun` server over the Harness API: `turn.start.mcp` lists the Runtime's own tools for an
 * agent that declares its plugins. The memory and triggers plugins are not served, so a version
 * that declares only the others lists none, and a harness that calls a `nylorun` tool the Runtime
 * didn't list (`{kind: "mcp", server: "nylorun"}`) gets `tool.unknown`: nothing runs.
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
import { pluginOf, type PluginName } from "@nylorun/core/engine";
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
    id: "desk",
    ...(engine === undefined ? {} : { engine }),
    runtime: { kind: "none" } as RuntimeSection,
  });
  const opened = await call(runtime, "PUT", `/v1/sessions/${sid}`, { requestId: sid, agent: "bot", workspace: "desk", ownerUserId: "u" });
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
      agentId: "bot",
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

it("lists no nylorun server for an agent that declares only plugins with no Runtime tools", async () => {
  const { input, finish } = await turnOn({ plugins: declared("nylorun-plan") });
  expect(((input.mcp as McpFacts | undefined)?.servers ?? []).some((item) => item.name === "nylorun")).toBe(false);
  await finish();
});

it("lists no nylorun server for an agent that declares no plugins", async () => {
  const { input, finish } = await turnOn(undefined);
  expect(((input.mcp as McpFacts | undefined)?.servers ?? []).some((item) => item.name === "nylorun")).toBe(false);
  await finish();
});

it("answers a nylorun tool it didn't list as unknown, and runs nothing", async () => {
  const { send, finish } = await turnOn({ plugins: declared("nylorun-plan") });
  const mcp = (tool: string) => ({ kind: "mcp" as const, server: "nylorun", tool });
  for (const tool of ["memory", "triggers", "nope"]) {
    const answer = await send(`nylorun__${tool}`, mcp(tool), {});
    expect(answer.outcome?.value, tool).toMatchObject({ kind: "failed", code: "tool.unknown" });
  }
  await finish();
});
