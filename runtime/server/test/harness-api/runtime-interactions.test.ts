/**
 * `update_plan`, `ask` and `request_connection` as the Runtime serves them, over the Harness API:
 * a turn of an agent that declares the Runtime's plugins lists them in its `nylorun` server when
 * the version's loop settings turn them on, and a harness that calls one, as an MCP tool or as the
 * `runtime` operation, needs no code of its own. `update_plan` records `plan.updated` as it is
 * journaled; `ask` and `request_connection` wait `pending` while the turn pauses on a `response`
 * interaction whose id is the call's effect id, and `respond` settles the call, so the replayed
 * intent answers it. A turn whose first segment started without the Runtime serving them is not
 * listed them, and a call of one is unknown to the Runtime.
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
import { askToolOf, connectionToolOf, planToolOf, pluginOf, type PluginName } from "@nylorun/core/engine";
import type { RuntimeSection } from "@nylorun/core/contracts";
import { boot, plain, server, until, type Started } from "../host/execution-support.js";
import { deploy } from "../support/agents.js";
import { withTestSessionStore } from "../support/store.js";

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
type Run = { runId: string; sessionId: string; turnId: string };
type Leased = { run: Run; input: TurnStart };

const declared = (...names: PluginName[]) =>
  names.map((name) => ({ name, tools: pluginOf(name).tools.map((tool) => tool.name), sha256: pluginOf(name).sha256 }));

const ALL = { plan: true, ask: true, connections: true };
const mcp = (tool: string) => ({ kind: "mcp" as const, server: "nylorun", tool });

/** A Runtime whose harness the test drives, an Agent with the interaction plugins, and one turn on `sid`. */
async function turnOn(loop: Record<string, unknown> = ALL, sid = "s1") {
  const runtime = await boot({ harness: "remote" });
  cleanups.push(() => runtime.close());
  const harness = attach(runtime);
  await harness.request("hello", { api: HARNESS_API_VERSION, name: "nylorun", version: "0", features: {} });
  await deploy(runtime.url, server, plain, {
    id: "desk",
    name: "desk",
    engine: { plugins: declared("nylorun-plan", "nylorun-interactions") },
    loop,
    runtime: { kind: "none" } as RuntimeSection,
  });
  const opened = await call(runtime, "PUT", `/v1/sessions/${sid}`, { requestId: sid, agent: "desk", ownerUserId: "u" });
  expect([200, 201]).toContain(opened.status);
  const leased = harness.request("lease", {}) as Promise<Leased>;
  const sent = await call(runtime, "POST", `/v1/sessions/${sid}/commands`, {
    type: "message",
    requestId: "m1",
    idempotencyKey: "m1",
    content: "go",
  });
  expect(sent.status).toBeLessThan(300);
  const first = await leased;
  const checkpoint = first.input.checkpoint as { turnId: string; segment: number; manifestHash: string };
  let n = 0;
  /** A tool call of the turn's segment, as our engine would journal it. */
  const effect = (tool: string, target: EffectIntent["target"], args: unknown): EffectIntent => {
    n += 1;
    return {
      effectId: `${checkpoint.turnId}:${checkpoint.segment}:tool:${n}:c${n}`,
      sessionId: first.run.sessionId,
      turnId: first.run.turnId,
      agentId: "desk",
      manifestHash: checkpoint.manifestHash,
      kind: "tool",
      toolName: tool,
      target,
      input: args,
      context: { callId: `c${n}`, invocationId: `i${n}` },
    };
  };
  const intent = async (run: Run, sent: EffectIntent) =>
    (await harness.request("effect.intent", { runId: run.runId, effect: sent, requestHash: effectRequestHash(sent) })) as Answer;
  const view = async () => (await call(runtime, "GET", `/v1/sessions/${sid}`)).body;
  const items = async () =>
    (await call(runtime, "GET", `/v1/sessions/${sid}/items?limit=200`)).body.items as { type: string; payload: any; source: any }[];
  const finish = async (run: Run) => {
    await harness.request("turn.completed", { runId: run.runId, status: "completed", state: {}, output: "done" });
    await until(view, (v) => v.activeTurnId === null, "turn");
  };
  /** Ends `run`'s segment waiting on `effectId`, and reads the paused session. */
  const wait = async (run: Run, effectId: string) => {
    await harness.request("turn.waiting", { runId: run.runId, status: "waiting", effectIds: [effectId] });
    return until(view, (v) => v.status === "paused", "pause");
  };
  /** Answers interaction `interactionId` with `value`, and leases the segment that goes on. */
  const respond = async (interactionId: string, value: unknown) => {
    const next = harness.request("lease", {}) as Promise<Leased>;
    const answered = await call(runtime, "POST", `/v1/sessions/${sid}/commands`, {
      type: "respond",
      requestId: `r-${interactionId}`,
      idempotencyKey: `r-${interactionId}`,
      interactionId,
      value,
    });
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    return next;
  };
  return { runtime, harness, first, effect, intent, view, items, finish, wait, respond };
}

const nylorunOf = (input: TurnStart) => ((input.mcp as McpFacts | undefined)?.servers ?? []).find((item) => item.name === "nylorun");

it("lists update_plan, ask and request_connection as our engine defines them", async () => {
  const { first, finish } = await turnOn();
  const nylorun = nylorunOf(first.input);
  expect(nylorun!.tools.map((tool) => tool.name)).toEqual(["update_plan", "ask", "request_connection"]);
  for (const [fact, ours] of nylorun!.tools.map((tool, index) => [tool, [planToolOf(), askToolOf(), connectionToolOf()][index]!] as const)) {
    expect(fact.description).toBe(ours.description);
    expect(fact.inputSchema).toEqual(ours.inputSchema);
  }
  expect(nylorun!.instructions).toContain(pluginOf("nylorun-plan").instructions.update_plan);
  expect(nylorun!.instructions).toContain(pluginOf("nylorun-interactions").instructions.ask);
  await finish(first.run);
});

it("lists only what the version's loop settings turn on", async () => {
  const { first, finish } = await turnOn({ ask: true });
  expect(nylorunOf(first.input)!.tools.map((tool) => tool.name)).toEqual(["ask"]);
  await finish(first.run);
});

it("records the plan as the call is journaled, and answers it", async () => {
  const { first, effect, intent, items, finish } = await turnOn();
  const steps = [
    { label: "Inspect", state: "done", note: "Node 22" },
    { label: "B".repeat(200), state: "active" },
  ];
  const planned = await intent(first.run, effect("nylorun__update_plan", mcp("update_plan"), { steps }));
  expect(planned).toEqual({ status: "completed", outcome: { value: { kind: "completed", output: "Plan updated" } } });
  // A harness that names the runtime operation is served alike.
  const again = await intent(
    first.run,
    effect("update_plan", { kind: "runtime", operation: "update_plan" }, { steps: [{ label: "Ship", state: "pending" }] }),
  );
  expect(again.outcome?.value).toEqual({ kind: "completed", output: "Plan updated" });
  const invalid = await intent(first.run, effect("update_plan", { kind: "runtime", operation: "update_plan" }, { steps: [{ label: "x", state: "finished" }] }));
  expect(invalid.outcome?.value).toMatchObject({ kind: "failed", code: "plan.invalid_input" });
  const plans = (await items()).filter((item) => item.type === "plan.updated");
  expect(plans.map((item) => item.payload)).toEqual([
    { steps: [{ label: "Inspect", state: "done", note: "Node 22" }, { label: `${"B".repeat(119)}…`, state: "active" }] },
    { steps: [{ label: "Ship", state: "pending" }] },
  ]);
  expect(plans[0]!.source).toMatchObject({ kind: "core" });
  const completed = (await items()).filter((item) => item.type === "tool.completed");
  expect(completed[0]!.payload).toMatchObject({ toolName: "nylorun__update_plan", kind: "runtime", tool: "update_plan" });
  await finish(first.run);
});

it("pauses the turn on a question, and the answer settles the call", async () => {
  const { runtime, first, effect, intent, items, wait, respond, finish } = await turnOn();
  const asked = effect("nylorun__ask", { kind: "runtime", operation: "ask" }, { question: "Which colour?", choices: ["Blue", "Red"], why: "For the logo." });
  expect(await intent(first.run, asked)).toEqual({ status: "pending" });
  // Asked again before anyone answers, it still waits.
  expect(await intent(first.run, asked)).toEqual({ status: "pending" });
  const paused = await wait(first.run, asked.effectId);
  expect(paused.waits).toHaveLength(1);
  expect(paused.waits[0]).toMatchObject({
    status: "interaction",
    interaction: {
      id: asked.effectId,
      kind: "response",
      prompt: "Which colour?",
      metadata: { kind: "question", choices: ["Blue", "Red"], why: "For the logo." },
    },
  });
  const pausedEvent = (await items()).find((item) => item.type === "turn.paused");
  expect(pausedEvent!.payload.interactions[0]).toMatchObject({
    callId: "c1",
    toolName: "nylorun__ask",
    interaction: { id: asked.effectId, kind: "response" },
  });
  // `approve` is not how a question is answered: nothing settles it.
  const approved = await call(runtime, "POST", "/v1/sessions/s1/commands", {
    type: "approve",
    requestId: "a1",
    idempotencyKey: "a1",
    interactionId: asked.effectId,
    approved: true,
  });
  expect(approved.status).toBe(409);
  const next = await respond(asked.effectId, "Blue");
  // The answer is the segment's outcome, replayed to the harness, and the intent's own answer.
  expect(next.input.outcomes.find((item) => item.effectId === asked.effectId)?.outcome).toEqual({
    value: { kind: "completed", output: "Answer: Blue" },
  });
  expect(await intent(next.run, asked)).toEqual({ status: "completed", outcome: { value: { kind: "completed", output: "Answer: Blue" } } });
  const completed = (await items()).filter((item) => item.type === "tool.completed").at(-1)!;
  expect(completed.payload).toMatchObject({ toolName: "nylorun__ask", kind: "runtime", tool: "ask" });
  // No tool policy decided it.
  expect(completed.payload.policy).toBeUndefined();
  await finish(next.run);
});

it("pauses the turn on an app to connect, and the answer settles the call", async () => {
  const { first, effect, intent, wait, respond, finish } = await turnOn();
  const asked = effect("nylorun__request_connection", mcp("request_connection"), { app: "GitHub", reason: "To open the pull request." });
  expect(await intent(first.run, asked)).toEqual({ status: "pending" });
  const paused = await wait(first.run, asked.effectId);
  expect(paused.waits[0].interaction).toEqual({
    id: asked.effectId,
    kind: "response",
    prompt: "Connect GitHub: To open the pull request.",
    metadata: { kind: "connection", app: "GitHub", reason: "To open the pull request." },
  });
  const next = await respond(asked.effectId, { connected: true });
  expect(await intent(next.run, asked)).toEqual({ status: "completed", outcome: { value: { kind: "completed", output: "Connected: GitHub" } } });
  // A call whose input asks nothing fails at once, and the turn goes on.
  const invalid = await intent(next.run, effect("nylorun__request_connection", mcp("request_connection"), { app: "GitHub" }));
  expect(invalid.outcome?.value).toMatchObject({ kind: "failed", code: "connection.invalid_input" });
  await finish(next.run);
});

it("doesn't serve them in a turn whose first segment started without the Runtime serving them", async () => {
  const { runtime, harness, first, effect, intent, finish } = await turnOn();
  // The session as a Runtime that didn't serve them left it: the turn has no mark.
  await withTestSessionStore(runtime, async (store) =>
    store.tx(async (t) => {
      const session = (await t.get("sessions", "s1")) as Record<string, unknown>;
      delete session.runtimeInteractions;
      await t.put("sessions", "s1", session);
    }),
  );
  const answer = (await harness.request("session.mcp", { runId: first.run.runId, diagnostics: [] })) as { mcp?: McpFacts };
  expect((answer.mcp?.servers ?? []).some((item) => item.name === "nylorun")).toBe(false);
  for (const [tool, args] of [
    ["update_plan", { steps: [] }],
    ["ask", { question: "Which?" }],
    ["request_connection", { app: "GitHub", reason: "To read." }],
  ] as const) {
    const unknown = await intent(first.run, effect(tool, { kind: "runtime", operation: tool }, args));
    expect(unknown.outcome?.value).toMatchObject({ kind: "failed", code: "tool.unknown" });
  }
  await finish(first.run);
});
