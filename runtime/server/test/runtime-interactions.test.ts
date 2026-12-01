/**
 * Our harness on a Runtime that serves `update_plan`, `ask` and `request_connection`: an agent
 * that declares the Runtime's plugins calls `nylorun__update_plan`, `nylorun__ask` and
 * `nylorun__request_connection` as before, and the Runtime serves each call (`kind: runtime`):
 * the plan is recorded by core as the call is journaled; a question or an app to connect pauses
 * the turn on a `response` interaction whose id is the call's effect id, and `respond` goes on
 * with the answer the model reads.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import { PROTOCOL_HEADER } from "@nylorun/core/compatibility";
import { pluginOf, type PluginName } from "@nylorun/core/engine";
import type { RuntimeSection } from "@nylorun/core/contracts";
import type { ModelProvider } from "../src/core/provider.js";
import { startTestTenant } from "./support/tenant.js";
import { deploy, openSession } from "./support/agents.js";

const APP = "interactions-app-key-aaaaaaaaaaaaaa";
const headers = { authorization: `Bearer ${APP}`, "content-type": "application/json", [PROTOCOL_HEADER]: "18" };

/** Each call's tool names, and each tool result the model read. */
const calls: { tools: string[] }[] = [];
const results: string[] = [];
/** `<tool> <json>` in the last user message calls `nylorun__<tool>` with that input. */
const model: ModelProvider = async (effect) => {
  const input = effect.input as {
    tools?: { name: string }[];
    prompt?: { kind?: string; role?: string; content?: { type: string; text?: string }[] }[];
  };
  const prompt = input.prompt ?? [];
  calls.push({ tools: (input.tools ?? []).map((tool) => tool.name) });
  if (prompt.at(-1)?.kind === "tool-result") {
    results.push(JSON.stringify(prompt.at(-1)));
    return { output: [{ type: "text", text: "done" }] };
  }
  const last = prompt
    .filter((item) => item.role === "user")
    .flatMap((item) => (item.content ?? []).flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])))
    .at(-1);
  const asked = last?.match(/^(update_plan|ask|request_connection) (.*)$/s);
  if (asked)
    return {
      output: [{ type: "tool-call", id: `call-${calls.length}`, name: `nylorun__${asked[1]}`, args: JSON.parse(asked[2]!) }],
    };
  return { output: [{ type: "text", text: "ok" }] };
};

const declared = (...names: PluginName[]) =>
  names.map((name) => ({ name, tools: pluginOf(name).tools.map((tool) => tool.name), sha256: pluginOf(name).sha256 }));

let runtime: Awaited<ReturnType<typeof startTestTenant>>;
let n = 0;

beforeAll(async () => {
  runtime = await startTestTenant({ applicationKey: APP, vaultKek: null, modelProvider: model });
  const bot = Agent({ id: "asker", name: "Asker" }).instructions("Do the work.").build();
  await deploy(runtime.url, headers, bot, {
    name: "asker",
    runtime: { kind: "none" } as RuntimeSection,
    loop: { plan: true, ask: true, connections: true },
    engine: { plugins: declared("nylorun-plan", "nylorun-interactions") },
  });
});

afterAll(async () => {
  await runtime?.close();
});

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const response = await fetch(`${runtime.url}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out; last ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function command(session: string, body: Record<string, unknown>) {
  n++;
  const sent = await call("POST", `/v1/sessions/${session}/commands`, { requestId: `r${n}`, idempotencyKey: `k${n}`, ...body });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  return until(
    async () => (await call("GET", `/v1/sessions/${session}`)).body,
    (view) => view.status === "paused" || (view.activeTurnId === null && view.queuedMessages === 0),
  );
}

const items = async (session: string) =>
  (await call("GET", `/v1/sessions/${session}/items?limit=200`)).body.items as { type: string; payload: any; source: any }[];

describe("the Runtime serves our harness's interactions", () => {
  it("offers the tools by their plugin names and records the plan as core", async () => {
    const opened = await openSession(runtime.url, headers, "i1", { agent: "asker", ownerUserId: "ada" });
    expect(opened.status, await opened.clone().text()).toBe(200);
    const done = await command("i1", { type: "message", content: `update_plan ${JSON.stringify({ steps: [{ label: "Look", state: "active" }] })}` });
    expect(done.status).toBe("completed");
    expect(calls.at(-1)!.tools).toEqual(expect.arrayContaining(["nylorun__update_plan", "nylorun__ask", "nylorun__request_connection"]));
    expect(results.at(-1)).toContain("Plan updated");
    const plan = (await items("i1")).find((item) => item.type === "plan.updated")!;
    expect(plan.payload).toEqual({ steps: [{ label: "Look", state: "active" }] });
    expect(plan.source).toMatchObject({ kind: "core" });
    const completed = (await items("i1")).filter((item) => item.type === "tool.completed").at(-1)!;
    expect(completed.payload).toMatchObject({ toolName: "update_plan", kind: "runtime", tool: "update_plan" });
  });

  it("pauses on a question the Runtime holds, and goes on with the answer", async () => {
    const paused = await command("i1", { type: "message", content: `ask ${JSON.stringify({ question: "Which colour?", choices: ["Blue", "Red"] })}` });
    expect(paused.status).toBe("paused");
    expect(paused.waits).toHaveLength(1);
    const wait = paused.waits[0];
    expect(wait.interaction).toMatchObject({ kind: "response", prompt: "Which colour?", metadata: { kind: "question", choices: ["Blue", "Red"] } });
    // The interaction is the call: its id is the call's effect id.
    const completed = await command("i1", { type: "respond", interactionId: wait.interaction.id, value: "Blue" });
    expect(completed.status).toBe("completed");
    expect(results.at(-1)).toContain("Answer: Blue");
    const settled = (await items("i1")).filter((item) => item.type === "tool.completed").at(-1)!;
    expect(settled.payload).toMatchObject({ toolName: "ask", kind: "runtime", tool: "ask", effectId: wait.interaction.id });
  });

  it("pauses on an app to connect, and goes on with the answer", async () => {
    const paused = await command("i1", {
      type: "message",
      content: `request_connection ${JSON.stringify({ app: "Linear", reason: "To file the issue." })}`,
    });
    expect(paused.status).toBe("paused");
    expect(paused.waits[0].interaction).toMatchObject({
      kind: "response",
      prompt: "Connect Linear: To file the issue.",
      metadata: { kind: "connection", app: "Linear", reason: "To file the issue." },
    });
    const declined = await command("i1", { type: "respond", interactionId: paused.waits[0].interaction.id, value: "later" });
    expect(declined.status).toBe("completed");
    expect(results.at(-1)).toContain("Not connected: Linear");
  });
});
