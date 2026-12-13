/**
 * A2A, AG-UI and the Management API on agents by name (protocol 21):
 *
 * - A2A and AG-UI name an agent (`name`, or `name@n`): each context or thread opens a session on
 *   it, with a sandbox of its own.
 * - The Management API exports sandbox events, checks an agent version's credentials for a
 *   session, reports the Tenant's sandboxes by session, and resets sessions with their sandboxes.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import {
  CredentialCoverageSchema,
  TenantStatusSchema,
  SandboxEventsExportSchema,
} from "@nylorun/core/contracts";
import { contextSessionId } from "../src/api/a2a/tasks.js";
import { sessionIdFor } from "../src/api/ag-ui/session-id.js";
import { manifestOf } from "./support/agents.js";
import { p19Client, startP19Tenant, type P19Runtime } from "./support/p19.js";

const APP = "agent-endpoints-app-key-aaaaaaaaaaa";

let runtime: P19Runtime;
const api = p19Client(() => runtime);
const { call } = api;
const subject = (name: string) => ({ "Nylorun-Subject": name, "Nylorun-Scopes": "sessions:own" });
const management = () => ({ authorization: `Bearer ${runtime.managementKey}` });

beforeAll(async () => {
  runtime = await startP19Tenant({
    applicationKey: APP,
    modelProvider: async () => ({ output: [{ type: "text", text: "ok" }] }),
  });
  await api.publish(
    manifestOf(Agent({ id: "bot", name: "Bot", description: "Answers." }).instructions("Answer.").build(), { name: "bot" }),
  );
  await api.publish(
    manifestOf(
      Agent({ id: "bot", name: "Bot", description: "Answers again." }).instructions("Answer again.").build(),
      { name: "bot" },
    ),
  );
});
afterAll(async () => {
  await runtime?.close();
});

/** One A2A JSON-RPC call on agent `agent`, as `as`. */
async function rpc(agent: string, method: string, params: unknown, as = "a2a:acme"): Promise<any> {
  const reply = await call(
    "POST",
    `/v1/a2a/agents/${encodeURIComponent(agent)}`,
    { jsonrpc: "2.0", id: 1, method, params },
    { ...subject(as), "A2A-Version": "1.0" },
  );
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body;
}

let sends = 0;
const message = (text: string, extra: Record<string, unknown> = {}) => ({
  message: { messageId: `p19-a2a-${++sends}`, role: "ROLE_USER", parts: [{ text }], ...extra },
});

describe("A2A on an agent's name", () => {
  it("serves the card of the latest version, or of name@n", async () => {
    const latest = await call("GET", "/v1/a2a/agents/bot/card", undefined, subject("a2a:acme"));
    expect(latest.status, JSON.stringify(latest.body)).toBe(200);
    expect(latest.body).toMatchObject({ description: "Answers again." });
    const pinned = await call("GET", `/v1/a2a/agents/${encodeURIComponent("bot@1")}/card`, undefined, subject("a2a:acme"));
    expect(pinned.body).toMatchObject({ description: "Answers." });
    expect((await call("GET", "/v1/a2a/agents/nobody/card", undefined, subject("a2a:acme"))).status).toBe(404);
  });

  it("opens each context's session on the agent with a sandbox of its own, and lists its tasks", async () => {
    const sent = await rpc("bot", "SendMessage", message("hi"));
    expect(sent.error, JSON.stringify(sent.error)).toBeUndefined();
    const { contextId } = sent.result.task;
    const sessionId = contextSessionId("a2a:acme", "bot", contextId);
    const session = await call("GET", `/v1/sessions/${sessionId}`);
    expect(session.body).toMatchObject({ ownerUserId: "a2a:acme", agent: { name: "bot", version: 2 } });
    expect(session.body.sandboxOf).toBe(sessionId);
    expect((await call("GET", `/v1/sessions/${sessionId}/sandbox`)).body).toMatchObject({ keep: false, session: sessionId });
    const other = await rpc("bot", "SendMessage", message("again"));
    const otherSession = await call("GET", `/v1/sessions/${contextSessionId("a2a:acme", "bot", other.result.task.contextId)}`);
    expect(otherSession.body.sandboxOf).not.toBe(sessionId);
    await api.settled(sessionId);
    const listed = await rpc("bot", "ListTasks", {});
    expect(listed.error, JSON.stringify(listed.error)).toBeUndefined();
    expect(listed.result.tasks.map((task: { contextId: string }) => task.contextId).sort()).toEqual(
      [contextId, other.result.task.contextId].sort(),
    );
    // Another subject's tasks are not listed.
    expect((await rpc("bot", "ListTasks", {}, "a2a:beta")).result.tasks).toEqual([]);
  });
});

/** Posts an AG-UI run on agent `agent` and returns the events it streamed. */
async function run(agent: string, body: unknown, as: string): Promise<{ status: number; events: { type: string }[] }> {
  const response = await fetch(`${runtime.url}/v1/ag-ui/agents/${encodeURIComponent(agent)}`, {
    method: "POST",
    headers: { ...runtime.headers(), ...subject(as) },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const events = text
    .split("\n\n")
    .map((frame) => frame.split("\n").find((line) => line.startsWith("data: ")))
    .filter((line): line is string => line !== undefined)
    .map((line) => JSON.parse(line.slice(6)));
  return { status: response.status, events };
}
const input = (threadId: string, messageId: string, extra: Record<string, unknown> = {}) => ({
  threadId,
  runId: `run-${messageId}`,
  messages: [{ id: messageId, role: "user", content: "hi" }],
  tools: [],
  context: [],
  ...extra,
});

describe("AG-UI on an agent's name", () => {
  it("opens a thread's session on the agent with a sandbox of its own", async () => {
    const result = await run("bot", input("t1", "m1"), "app:uma");
    expect(result.status).toBe(200);
    expect(result.events.at(-1)?.type).toBe("RUN_FINISHED");
    const session = await call("GET", `/v1/sessions/${sessionIdFor("app:uma", "bot", "t1")}`);
    expect(session.body).toMatchObject({ ownerUserId: "app:uma", agent: { name: "bot", version: 2 } });
    expect(session.body.sandboxOf).toBe(sessionIdFor("app:uma", "bot", "t1"));
    // The same thread continues in its session.
    expect((await run("bot", input("t1", "m2"), "app:uma")).events.at(-1)?.type).toBe("RUN_FINISHED");
  });

  it("opens a thread's session with the metadata and keep forwardedProps names", async () => {
    const result = await run(
      "bot",
      input("t2", "m1", { forwardedProps: { nylorun: { session: { keep: true, metadata: { app: "x" } } } } }),
      "app:uma",
    );
    expect(result.status).toBe(200);
    const id = sessionIdFor("app:uma", "bot", "t2");
    const session = await call("GET", `/v1/sessions/${id}`);
    expect(session.body).toMatchObject({ metadata: { app: "x" } });
    expect((await call("GET", `/v1/sessions/${id}/sandbox`)).body.keep).toBe(true);
    expect((await run("nobody", input("t3", "m1"), "app:uma")).status).toBe(404);
  });
});

describe("the Management API", () => {
  it("exports every sandbox's events with the session that owns it", async () => {
    const page = await call("GET", "/v1/tenant/sandbox-events?limit=500", undefined, management());
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    const parsed = SandboxEventsExportSchema.parse(page.body);
    expect(parsed.events.length).toBeGreaterThan(0);
    // These agents run without a sandbox: their sandboxes are made and attached, never repointed.
    expect(new Set(parsed.events.map((event) => event.type))).toEqual(new Set(["sandbox.created", "sandbox.attached"]));
    expect(parsed.events.map((event) => event.sessionId)).toContain(sessionIdFor("app:uma", "bot", "t1"));
    const created = await call("GET", "/v1/tenant/sandbox-events?types=sandbox.created", undefined, management());
    expect(created.body.events.every((event: { type: string }) => event.type === "sandbox.created")).toBe(true);
    expect((await call("GET", "/v1/tenant/sandbox-events?types=workspace.created", undefined, management())).status).toBe(400);
    expect((await call("GET", "/v1/tenant/workspace-events", undefined, management())).status).toBe(404);
  });

  it("checks an agent version's credentials for a session", async () => {
    const session = sessionIdFor("app:uma", "bot", "t1");
    const coverage = await call("POST", "/v1/tenant/credential-coverage", { agent: "bot@1", session }, management());
    expect(coverage.status, JSON.stringify(coverage.body)).toBe(200);
    expect(CredentialCoverageSchema.parse(coverage.body)).toEqual({
      agent: { name: "bot", version: 1 },
      session,
      complete: true,
      entries: [],
    });
    const missing = await call("POST", "/v1/tenant/credential-coverage", { agent: "bot", session: "nowhere" }, management());
    expect(missing.status).toBe(404);
    expect((await call("POST", "/v1/tenant/credential-coverage", { agent: "bot" }, management())).status).toBe(400);
  });

  it("reports the Tenant's sandboxes by the session that owns each", async () => {
    const status = await call("GET", "/v1/tenant", undefined, management());
    expect(status.status).toBe(200);
    const parsed = TenantStatusSchema.parse(status.body);
    expect(parsed.sandboxes.map((sandbox) => sandbox.sessionId)).toContain(sessionIdFor("app:uma", "bot", "t2"));
  });

  it("resets sessions with their sandboxes", async () => {
    const reset = (scope: string) =>
      call("POST", "/v1/tenant/reset", { requestId: `reset-${scope}`, scope, activeWork: "cancel" }, management());
    for (const old of ["agents", "workspaces"]) {
      const refused = await reset(old);
      expect(refused.status).toBe(400);
      expect(refused.body.fix).toContain("sessions");
    }
    expect((await reset("sessions")).status).toBe(200);
    expect((await call("GET", "/v1/sessions")).body.sessions).toEqual([]);
    expect(TenantStatusSchema.parse((await call("GET", "/v1/tenant", undefined, management())).body).sandboxes).toEqual([]);
    // Agents (definitions) stay.
    expect((await call("GET", "/v1/agents/bot")).status).toBe(200);
  });
});
