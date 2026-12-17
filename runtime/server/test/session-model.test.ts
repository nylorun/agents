/**
 * A session's own model (Host feature `session-model`): `PUT /v1/sessions/{id}/model` chooses one
 * of a connected provider's models for that session's turns. The Model Gate calls it, the
 * Tenant's model stays as it was, and another session keeps the Tenant's. It changes only
 * between turns, names a connected provider, and `DELETE` gives the session the Tenant's again.
 */
import { afterEach, expect, it, vi } from "vitest";
import { Agent } from "@nylorun/core/define";
import { deploy } from "./support/agents.js";
import { startTestTenant } from "./support/tenant.js";
import { withTestSessionStore } from "./support/store.js";
import { HOST_VAULT_ID, hostCredentialRowFor } from "../src/vault/service.js";

const PROVIDER = "https://models.session-model.invalid/v1";
const realFetch = globalThis.fetch;
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** The models the provider was called with, in order; `hold` keeps each call open until released. */
function stubProvider(hold?: Promise<void>): string[] {
  const called: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith(PROVIDER)) return realFetch(input, init);
      called.push((JSON.parse(String(init?.body)) as { model: string }).model);
      await hold;
      const chunk = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({ id: "r", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      return new Response(
        `${chunk({ role: "assistant", content: "hello" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    }),
  );
  return called;
}

async function boot() {
  const runtime = await startTestTenant({ useHostModel: true, modelCall: { retryBaseDelayMs: 1 } });
  closers.push(() => runtime.close());
  const call = async (method: string, path: string, body?: unknown, headers = runtime.headers()) => {
    const response = await realFetch(`${runtime.url}${path}`, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json().catch(() => undefined)) as any };
  };
  const management = runtime.managementHeaders() as Record<string, string>;
  // Two connected providers: OpenAI, then the custom endpoint, which is the Tenant's model.
  for (const [key, model] of [
    ["openai", { provider: "openai", model: "gpt-4o-mini", auth: { type: "api_key", key: "session-model-openai-key" } }],
    [
      "custom",
      {
        provider: "custom",
        model: "tenant-model",
        baseUrl: PROVIDER,
        auth: { type: "api_key", key: "session-model-custom-key" },
      },
    ],
  ] as const) {
    const put = await call("PUT", "/v1/tenant/model", { requestId: key, idempotencyKey: key, ...model }, management);
    expect(put.status, JSON.stringify(put.body)).toBe(200);
  }
  await deploy(runtime.url, runtime.headers(), Agent({ id: "bot", name: "Bot" }).instructions("Answer.").build());
  for (const id of ["s1", "s2"])
    expect((await call("PUT", `/v1/sessions/${id}`, { requestId: id, agent: "bot", ownerUserId: "ada" })).status).toBe(200);
  const turn = async (id: string, key: string) => {
    const sent = await call("POST", `/v1/sessions/${id}/commands`, {
      type: "message",
      requestId: key,
      idempotencyKey: key,
      content: "hi",
    });
    expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
  };
  const settled = async (id: string) => {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const view = await call("GET", `/v1/sessions/${id}`);
      if (["completed", "failed", "cancelled", "uncertain"].includes(view.body.status)) return view.body.status;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`session ${id} did not settle`);
  };
  return { runtime, call, management, turn, settled };
}

it("calls the session's own model, and leaves the Tenant's and other sessions' as they were", async () => {
  const called = stubProvider();
  const { call, management, turn, settled } = await boot();
  expect((await call("GET", "/v1/sessions/s1/model")).body).toEqual({
    configured: true,
    source: "tenant",
    provider: "custom",
    model: "tenant-model",
    baseUrl: PROVIDER,
  });
  const chosen = await call("PUT", "/v1/sessions/s1/model", { provider: "custom", model: "session-model" });
  expect(chosen.status, JSON.stringify(chosen.body)).toBe(200);
  expect(chosen.body).toEqual({
    configured: true,
    source: "session",
    provider: "custom",
    model: "session-model",
    baseUrl: PROVIDER,
    choice: { provider: "custom", model: "session-model" },
  });

  await turn("s1", "m1");
  expect(await settled("s1")).toBe("completed");
  await turn("s2", "m2");
  expect(await settled("s2")).toBe("completed");
  expect(called).toEqual(["session-model", "tenant-model"]);

  const tenant = await call("GET", "/v1/tenant/model", undefined, management);
  expect(tenant.body).toMatchObject({ provider: "custom", model: "tenant-model" });
  const usage = await call("GET", "/v1/sessions/s1/calls/model");
  expect(JSON.stringify(usage.body)).toContain("session-model");

  // Cleared, the session's next turn uses the Tenant's model again.
  const cleared = await call("DELETE", "/v1/sessions/s1/model");
  expect(cleared.body).toEqual({
    configured: true,
    source: "tenant",
    provider: "custom",
    model: "tenant-model",
    baseUrl: PROVIDER,
  });
  await turn("s1", "m3");
  expect(await settled("s1")).toBe("completed");
  expect(called.at(-1)).toBe("tenant-model");
});

it("chooses only a connected provider's model, and one its catalog lists", async () => {
  stubProvider();
  const { call } = await boot();
  const missing = await call("PUT", "/v1/sessions/s1/model", { provider: "anthropic", model: "claude-sonnet-4-5" });
  expect(missing.status).toBe(422);
  expect(missing.body.code).toBe("request_rejected");
  const unknown = await call("PUT", "/v1/sessions/s1/model", { provider: "openai", model: "no-such-model" });
  expect(unknown.status).toBe(422);
  const invalid = await call("PUT", "/v1/sessions/s1/model", { provider: "openai" });
  expect(invalid.status).toBe(400);
  const openai = await call("PUT", "/v1/sessions/s1/model", { provider: "openai", model: "gpt-4o-mini" });
  expect(openai.status, JSON.stringify(openai.body)).toBe(200);
  expect(openai.body).toMatchObject({ source: "session", provider: "openai", model: "gpt-4o-mini" });
  expect((await call("GET", "/v1/sessions/s2/model")).body).toMatchObject({ source: "tenant", provider: "custom" });
  expect((await call("GET", "/v1/sessions/nope/model")).status).toBe(404);
});

it("refuses a change while the session's turn runs", async () => {
  let release!: () => void;
  stubProvider(new Promise<void>((resolve) => (release = resolve)));
  const { call, turn, settled } = await boot();
  await turn("s1", "m1");
  let busy: { status: number; body: any } | undefined;
  for (let attempt = 0; attempt < 400 && busy?.status !== 409; attempt += 1) {
    busy = await call("PUT", "/v1/sessions/s1/model", { provider: "custom", model: "session-model" });
    if (busy.status !== 409) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(busy?.status).toBe(409);
  expect(busy?.body.code).toBe("session_busy");
  release();
  expect(await settled("s1")).toBe("completed");
  expect((await call("PUT", "/v1/sessions/s1/model", { provider: "custom", model: "session-model" })).status).toBe(200);
});

it("starts a new session on the model its Agent's version names, when the Tenant can use it (agent-model)", async () => {
  const called = stubProvider();
  const { runtime, call, turn, settled } = await boot();
  const bot = Agent({ id: "coder", name: "Coder" }).instructions("Code.").build();
  await deploy(runtime.url, runtime.headers(), bot, { name: "coder", model: "custom/agent-model" });
  // A provider that is not connected, and a model the catalog does not list: the Tenant's model.
  await deploy(runtime.url, runtime.headers(), bot, { name: "unconnected", id: "unconnected", model: "anthropic/claude-sonnet-4-5" });
  await deploy(runtime.url, runtime.headers(), bot, { name: "unlisted", id: "unlisted", model: "openai/no-such-model" });
  for (const [id, agent] of [["c1", "coder"], ["c2", "unconnected"], ["c3", "unlisted"]])
    expect((await call("PUT", `/v1/sessions/${id}`, { requestId: id, agent, ownerUserId: "ada" })).status).toBe(200);

  expect((await call("GET", "/v1/sessions/c1/model")).body).toMatchObject({
    source: "session",
    provider: "custom",
    model: "agent-model",
    choice: { provider: "custom", model: "agent-model" },
  });
  for (const id of ["c2", "c3"])
    expect((await call("GET", `/v1/sessions/${id}/model`)).body).toMatchObject({ source: "tenant", model: "tenant-model" });

  await turn("c1", "a1");
  expect(await settled("c1")).toBe("completed");
  await turn("c2", "a2");
  expect(await settled("c2")).toBe("completed");
  expect(called).toEqual(["agent-model", "tenant-model"]);

  // An explicit choice still overrides it, and clearing it gives the Tenant's model.
  const chosen = await call("PUT", "/v1/sessions/c1/model", { provider: "custom", model: "chosen-model" });
  expect(chosen.status, JSON.stringify(chosen.body)).toBe(200);
  await turn("c1", "a3");
  expect(await settled("c1")).toBe("completed");
  expect(called.at(-1)).toBe("chosen-model");
  expect((await call("DELETE", "/v1/sessions/c1/model")).body).toMatchObject({ source: "tenant" });
  // An existing session is found again as it is: no model put back.
  expect((await call("PUT", "/v1/sessions/c1", { requestId: "c1", agent: "coder", ownerUserId: "ada" })).status).toBe(200);
  expect((await call("GET", "/v1/sessions/c1/model")).body).toMatchObject({ source: "tenant" });
});

it("starts a session opened with a role on the role's model, and refuses a role the version does not declare (model-roles)", async () => {
  const called = stubProvider();
  const { runtime, call, turn, settled } = await boot();
  const bot = Agent({ id: "coder", name: "Coder" }).instructions("Code.").build();
  await deploy(runtime.url, runtime.headers(), bot, {
    name: "roles",
    model: "custom/agent-model",
    roles: { builder: "custom/builder-model", reviewer: "anthropic/claude-sonnet-4-5" },
  });
  const open = (id: string, role?: string) =>
    call("PUT", `/v1/sessions/${id}`, { requestId: id, agent: "roles", ownerUserId: "ada", ...(role === undefined ? {} : { role }) });
  expect((await open("r1", "builder")).status).toBe(200);
  expect((await open("r2")).status).toBe(200);
  expect((await open("r3", "reviewer")).status).toBe(200);

  expect((await call("GET", "/v1/sessions/r1")).body.model).toEqual({ provider: "custom", model: "builder-model", source: "role", role: "builder" });
  expect((await call("GET", "/v1/sessions/r2")).body.model).toEqual({ provider: "custom", model: "agent-model", source: "manifest" });
  // A role whose provider is not connected falls back to the Tenant's model, saying which role asked.
  expect((await call("GET", "/v1/sessions/r3")).body.model).toEqual({
    provider: "custom",
    model: "tenant-model",
    source: "tenant",
    role: "reviewer",
    reason: "provider_not_connected",
    requested: { provider: "anthropic", model: "claude-sonnet-4-5", by: "role" },
  });
  expect(await modelEvents(call, "r1", 1)).toEqual([{ provider: "custom", model: "builder-model", source: "role", role: "builder" }]);

  await turn("r1", "b1");
  expect(await settled("r1")).toBe("completed");
  await turn("r2", "b2");
  expect(await settled("r2")).toBe("completed");
  expect(called).toEqual(["builder-model", "agent-model"]);

  // A role the version does not declare, and one on an Agent whose version declares none.
  const unknown = await open("r4", "designer");
  expect(unknown.status).toBe(400);
  expect(unknown.body).toMatchObject({ code: "unknown_role", details: { role: "designer", roles: ["builder", "reviewer"] } });
  expect((await call("GET", "/v1/sessions/r4")).status).toBe(404);
  const none = await call("PUT", "/v1/sessions/r5", { requestId: "r5", agent: "bot", ownerUserId: "ada", role: "builder" });
  expect(none.status).toBe(400);
  expect(none.body.code).toBe("unknown_role");
  // A role is fixed once the session exists.
  expect((await open("r1", "reviewer")).status).toBe(409);
  expect((await open("r1", "builder")).status).toBe(200);
});

/** The `session.model_changed` events of session `id`, as served, once `count` of them are there. */
async function modelEvents(call: Awaited<ReturnType<typeof boot>>["call"], id: string, count: number) {
  let events: any[] = [];
  for (let attempt = 0; attempt < 200 && events.length < count; attempt += 1) {
    const items = await call("GET", `/v1/sessions/${id}/items`);
    events = items.body.items.filter((item: any) => item.type === "session.model_changed").map((item: any) => item.payload);
    if (events.length < count) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return events;
}

it("records the model a session's turns call and why, on the session and as session.model", async () => {
  const called = stubProvider();
  const { runtime, call, turn, settled } = await boot();
  const bot = Agent({ id: "coder", name: "Coder" }).instructions("Code.").build();
  await deploy(runtime.url, runtime.headers(), bot, { name: "coder", model: "custom/agent-model" });
  await deploy(runtime.url, runtime.headers(), bot, { name: "unconnected", id: "unconnected", model: "anthropic/claude-sonnet-4-5" });
  await deploy(runtime.url, runtime.headers(), bot, { name: "unlisted", id: "unlisted", model: "openai/no-such-model" });
  for (const [id, agent] of [["c1", "coder"], ["c2", "unconnected"], ["c3", "unlisted"]])
    expect((await call("PUT", `/v1/sessions/${id}`, { requestId: id, agent, ownerUserId: "ada" })).status).toBe(200);

  const tenant = { provider: "custom", model: "tenant-model", source: "tenant" };
  expect((await call("GET", "/v1/sessions/c1")).body.model).toEqual({ provider: "custom", model: "agent-model", source: "manifest" });
  expect((await call("GET", "/v1/sessions/c2")).body.model).toEqual({
    ...tenant,
    reason: "provider_not_connected",
    requested: { provider: "anthropic", model: "claude-sonnet-4-5", by: "manifest" },
  });
  expect((await call("GET", "/v1/sessions/c3")).body.model).toEqual({
    ...tenant,
    reason: "not_in_catalog",
    requested: { provider: "openai", model: "no-such-model", by: "manifest" },
  });
  expect((await call("GET", "/v1/sessions/s1")).body.model).toEqual(tenant);
  expect(await modelEvents(call, "c2", 1)).toEqual([(await call("GET", "/v1/sessions/c2")).body.model]);

  // A turn keeps the fallback's reason; a choice is the session's own.
  await turn("c2", "t1");
  expect(await settled("c2")).toBe("completed");
  expect((await call("GET", "/v1/sessions/c2")).body.model.reason).toBe("provider_not_connected");
  expect((await call("PUT", "/v1/sessions/s1/model", { provider: "openai", model: "gpt-4o-mini" })).status).toBe(200);
  expect((await call("GET", "/v1/sessions/s1")).body.model).toEqual({ provider: "openai", model: "gpt-4o-mini", source: "session" });

  // Its provider is disconnected: the next turn calls the Tenant's model, and says why.
  await withTestSessionStore(runtime, (store) =>
    store.tx(async (t) => {
      const row = await hostCredentialRowFor(t, "openai");
      await t.deleteCredential(HOST_VAULT_ID, row!.id);
    }),
  );
  await turn("s1", "t2");
  expect(await settled("s1")).toBe("completed");
  expect(called.at(-1)).toBe("tenant-model");
  const fallback = {
    ...tenant,
    reason: "provider_not_connected",
    requested: { provider: "openai", model: "gpt-4o-mini", by: "session" },
  };
  expect((await call("GET", "/v1/sessions/s1")).body.model).toEqual(fallback);
  expect(await modelEvents(call, "s1", 3)).toEqual([
    tenant,
    { provider: "openai", model: "gpt-4o-mini", source: "session", previous: tenant },
    { ...fallback, previous: { provider: "openai", model: "gpt-4o-mini", source: "session" } },
  ]);
  // Cleared: the Tenant's, with no reason left.
  await call("DELETE", "/v1/sessions/s1/model");
  expect((await call("GET", "/v1/sessions/s1")).body.model).toEqual(tenant);
});

/**
 * A provider that answers a call with a call of the `helper` tool when it offers one and the
 * last message is not a tool's answer, else with text: a root agent delegates once, its subagent answers. Returns
 * the models it was called with, in order.
 */
function stubDelegatingProvider(): string[] {
  const called: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith(PROVIDER)) return realFetch(input, init);
      const body = JSON.parse(String(init?.body)) as {
        model: string;
        tools?: { function: { name: string } }[];
        messages?: { role: string }[];
      };
      called.push(body.model);
      const chunk = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({ id: "r", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      const helper = body.tools?.find((tool) => tool.function.name.includes("helper"))?.function.name;
      const answered = body.messages?.at(-1)?.role === "tool";
      const reply =
        helper && !answered
          ? chunk(
              {
                role: "assistant",
                tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: helper, arguments: '{"task":"help"}' } }],
              },
              null,
            ) + chunk({}, "tool_calls")
          : chunk({ role: "assistant", content: "hello" }, null) + chunk({}, "stop");
      return new Response(`${reply}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    }),
  );
  return called;
}

it("runs a subagent on the model it names, else on the agent's with why (subagent-model)", async () => {
  const called = stubDelegatingProvider();
  const { runtime, call, turn, settled } = await boot();
  const lead = (model: string) =>
    Agent({ id: "lead", name: "Lead" })
      .instructions("Delegate.")
      .subagents(Agent({ id: "helper", description: "Helps." }).instructions("Help.").model(model))
      .build();
  await deploy(runtime.url, runtime.headers(), lead("custom/helper-model"), { name: "own", id: "own" });
  // A provider that is not connected: the subagent runs on the agent's model.
  await deploy(runtime.url, runtime.headers(), lead("anthropic/claude-sonnet-4-5"), { name: "fallback", id: "fallback" });
  for (const [id, agent] of [["d1", "own"], ["d2", "fallback"]])
    expect((await call("PUT", `/v1/sessions/${id}`, { requestId: id, agent, ownerUserId: "ada" })).status).toBe(200);

  await turn("d1", "d1-1");
  expect(await settled("d1")).toBe("completed");
  expect(called).toEqual(["tenant-model", "helper-model", "tenant-model"]);
  const started = async (id: string) =>
    (await call("GET", `/v1/sessions/${id}/items`)).body.items.find((item: any) => item.type === "subagent.started")?.payload;
  expect((await started("d1")).model).toEqual({ provider: "custom", model: "helper-model", source: "subagent" });
  // The settled point names the model too, with how long the subagent ran, and the turn's
  // trace has the subagent's own span.
  const items = (await call("GET", `/v1/sessions/d1/items`)).body.items as any[];
  const completed = items.find((item) => item.type === "subagent.completed");
  expect(completed.payload.model).toEqual({ provider: "custom", model: "helper-model", source: "subagent" });
  expect(completed.payload.durationMs).toBeGreaterThanOrEqual(0);
  const trace = (await call("GET", `/v1/sessions/d1/turns/${completed.turnId}/trace`)).body;
  const spans = trace.resourceSpans.flatMap((r: any) => r.scopeSpans.flatMap((s: any) => s.spans));
  const sub = spans.find((span: any) => span.name === `invoke_agent ${completed.payload.agent.id}`);
  expect(sub?.attributes).toEqual(expect.arrayContaining([{ key: "gen_ai.request.model", value: { stringValue: "helper-model" } }]));
  // It spans the subagent's run, and its model call sits under it.
  expect(BigInt(sub.endTimeUnixNano) - BigInt(sub.startTimeUnixNano)).toBe(BigInt(completed.payload.durationMs) * 1_000_000n);
  const helperCall = spans.find((span: any) => span.name === "chat helper-model");
  expect(helperCall?.parentSpanId).toBe(sub.spanId);
  expect(spans.filter((span: any) => span.name === "chat tenant-model").every((span: any) => span.parentSpanId !== sub.spanId)).toBe(true);
  // The ledger credits the helper's call to it, beside the session's agent.
  const calls = (await call("GET", "/v1/sessions/d1/calls/model")).body.calls as any[];
  expect(calls.map((c) => [c.model, c.manifestName, c.agent])).toEqual(
    expect.arrayContaining([
      ["helper-model", "own", { id: "helper", path: "own/helper" }],
      ["tenant-model", "own", null],
    ]),
  );
  expect(calls.filter((c) => c.agent !== null)).toHaveLength(1);

  // A session's own model changes the agent's model only.
  expect((await call("PUT", "/v1/sessions/d1/model", { provider: "custom", model: "chosen-model" })).status).toBe(200);
  await turn("d1", "d1-2");
  expect(await settled("d1")).toBe("completed");
  expect(called.slice(3)).toEqual(["chosen-model", "helper-model", "chosen-model"]);

  called.length = 0;
  await turn("d2", "d2-1");
  expect(await settled("d2")).toBe("completed");
  expect(called).toEqual(["tenant-model", "tenant-model", "tenant-model"]);
  expect((await started("d2")).model).toEqual({
    provider: "custom",
    model: "tenant-model",
    source: "inherit",
    reason: "provider_not_connected",
    requested: { provider: "anthropic", model: "claude-sonnet-4-5", by: "subagent" },
  });
});
