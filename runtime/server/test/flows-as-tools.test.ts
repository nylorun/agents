/**
 * A flow is a tool an agent calls (Host feature `flows-as-tools`). The Runtime runs a flow as a
 * subagent whose body is the flow, in a linked workflow session; it refuses a flow as an Agent's
 * own manifest: a new version that is one (`400 manifest_is_flow`), a session on an Agent that runs
 * one saved before, and a message to a session opened on it (`409 agent_is_flow`), and a trigger
 * run on it (skipped, `agent_is_flow`). A version saved before stays readable, and a turn already
 * in flight on such an Agent runs to its end.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent, createClient } from "@nylorun/agents";
import { HOST_PROTOCOL } from "@nylorun/core/compatibility";
import type { HostEffect } from "@nylorun/harness/run";
import type { ModelProvider } from "../src/core/provider.js";
import { startTestTenant } from "./support/tenant.js";
import { deploy, manifestOf, openSession, putAgent, writeManifest } from "./support/agents.js";
import { openFlowTurn, storeFlowVersion } from "./support/flows.js";

const APP = "flows-as-tools-app-key-aaaaaaaaaaaa";

/** Every agent answers by its id; the caller asks for the flow once, then reports back. */
const model = (async (effect: HostEffect) => {
  const prompt = (effect.input as { prompt?: { kind?: string }[] }).prompt ?? [];
  if (effect.agentId === "lead" && !prompt.some((item) => item.kind === "tool-result"))
    return { output: [{ type: "tool-call", id: "c1", name: "desk", args: { task: "go" } }] };
  return { output: [{ type: "text", text: `${effect.agentId} done` }] };
}) as ModelProvider;

const desk = Agent({ id: "desk", description: "Drafts, then edits." }).pipe(
  Agent({ id: "drafter" }).instructions("Draft."),
  Agent({ id: "editor" }).instructions("Edit."),
);
const lead = Agent({ id: "lead" }).instructions("Call desk.").subagents(desk).build();

let runtime: Awaited<ReturnType<typeof startTestTenant>>;
let headers: Record<string, string>;
beforeAll(async () => {
  runtime = await startTestTenant({ applicationKey: APP, modelProvider: model });
  headers = runtime.headers();
});
afterAll(async () => {
  await runtime?.close();
});

const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${runtime.url}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : undefined) as any };
};

describe("a flow is a tool an agent calls", { timeout: 30_000 }, () => {
  it("is a Host feature, and no protocol bump", () => {
    expect(HOST_PROTOCOL.features).toContain("flows-as-tools");
    expect(HOST_PROTOCOL.max).toBe(18);
  });

  it("refuses a new version whose harness section is a flow, and saves an agent whose subagent is one", async () => {
    const refused = await writeManifest(runtime.url, headers, manifestOf(desk.build()));
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: "manifest_is_flow" });
    expect(String(refused.body.message)).toMatch(/a flow runs only as a tool an agent calls/);
    expect(String(refused.body.message)).toMatch(/subagent whose body is the flow/);
    // The dry run says so too, among its errors.
    const planned = await call("PUT", "/v1/agent-manifests/desk?dryRun=true", {
      requestId: "plan-desk",
      ...manifestOf(desk.build()),
    });
    expect(planned.status, JSON.stringify(planned.body)).toBe(200);
    expect(planned.body.errors).toEqual([expect.stringContaining("is a flow")]);
    expect((await call("GET", "/v1/agent-manifests")).body.manifests).toEqual([]);

    // The same flow as the agent's subagent: saved, and run as its tool.
    await deploy(runtime.url, headers, lead);
    const client = createClient({ url: runtime.url, key: runtime.applicationKey, tenant: runtime.tenantId });
    const session = await client.createSession({ id: "lead-1", agent: "lead", ownerUserId: "user-1" });
    await session.input("go", { idempotencyKey: "m1" });
    let output: unknown;
    for await (const event of session.observe({ follow: true }))
      if (event.sessionId === session.id && (event.type === "turn.completed" || event.type === "turn.failed")) {
        expect(event.type, JSON.stringify(event.payload)).toBe("turn.completed");
        output = (event.payload as { output?: unknown }).output;
        break;
      }
    expect(output).toBe("lead done");
  });

  it("keeps a flow saved before readable, and opens no session on an Agent that runs it", async () => {
    const version = await storeFlowVersion(runtime, manifestOf(desk.build()));
    expect((await call("GET", `/v1/agent-manifests/desk/versions/${version}`)).body).toMatchObject({
      name: "desk",
      version,
      manifest: { harness: { kind: "workflow" } },
    });
    // An Agent of it may exist, and stays readable; nothing starts on it.
    await putAgent(runtime.url, headers, "desk", { manifest: "desk" });
    const opened = await openSession(runtime.url, headers, "desk-1", { agent: "desk", ownerUserId: "user-1" });
    expect(opened.status).toBe(409);
    expect(await opened.json()).toMatchObject({ code: "agent_is_flow" });
  });

  it("runs a turn in flight on such an Agent to its end, and refuses the session's next message", async () => {
    await openFlowTurn(runtime, {
      sessionId: "desk-open",
      agent: "desk",
      manifest: desk.build().manifest,
      input: "go",
    });
    const client = createClient({ url: runtime.url, key: runtime.applicationKey, tenant: runtime.tenantId });
    const session = client.session("desk-open");
    let ended: { type: string; payload: unknown } | undefined;
    for await (const event of session.observe())
      if (event.sessionId === session.id && (event.type === "turn.completed" || event.type === "turn.failed")) {
        ended = { type: event.type, payload: event.payload };
        break;
      }
    expect(ended).toMatchObject({ type: "turn.completed", payload: { output: "editor done" } });
    const next = await call("POST", "/v1/sessions/desk-open/commands", {
      type: "message",
      requestId: "m2",
      idempotencyKey: "m2",
      content: "again",
    });
    expect(next.status).toBe(409);
    expect(next.body).toMatchObject({ code: "agent_is_flow" });
  });

  it("skips a trigger's run on such an Agent, and records why", async () => {
    const put = await call("PUT", "/v1/agents/desk/triggers/nightly", {
      schedule: "0 3 * * *",
      session: "new",
      prompt: "Draft the nightly note.",
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const response = await fetch(`${runtime.url}/v1/agents/desk/triggers/nightly/run`, {
      method: "POST",
      headers: { ...headers, "idempotency-key": "run-1" },
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { run: unknown }).run).toMatchObject({
      status: "skipped",
      reason: "agent_is_flow",
      sessionId: null,
    });
  });
});
