/**
 * A session's move to another version of its agent (Host feature `session-agent`):
 * `PUT /v1/sessions/{id}/agent` asks for it, the session keeps its version until its next turn
 * starts, and that turn runs the new version's instructions after a summary of the history
 * (`context.compacted` `trigger: "agent_changed"`), with `session.agent_changed` recording the move
 * and `turn.started` naming the version.
 */
import { afterEach, expect, it, vi } from "vitest";
import { Agent } from "@nylorun/core/define";
import { saveManifest, manifestOf } from "./support/agents.js";
import { startTestTenant } from "./support/tenant.js";

const PROVIDER = "https://models.session-agent.invalid/v1";
const realFetch = globalThis.fetch;
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** The provider's requests' messages, in order. */
function stubProvider(): unknown[][] {
  const calls: unknown[][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith(PROVIDER)) return realFetch(input, init);
      calls.push((JSON.parse(String(init?.body)) as { messages: unknown[] }).messages);
      const chunk = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({ id: "r", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      return new Response(`${chunk({ role: "assistant", content: "done" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    }),
  );
  return calls;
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
  const put = await call(
    "PUT",
    "/v1/tenant/model",
    { requestId: "m", idempotencyKey: "m", provider: "custom", model: "tenant-model", baseUrl: PROVIDER, auth: { type: "api_key", key: "k" } },
    runtime.managementHeaders() as Record<string, string>,
  );
  expect(put.status, JSON.stringify(put.body)).toBe(200);
  for (const [id, text] of [
    ["bot", "Version one says one."],
    ["bot", "Version two says two."],
    ["other", "Another agent."],
  ] as const)
    await saveManifest(runtime.url, runtime.headers(), manifestOf(Agent({ id, name: id }).instructions(text).build()));
  const turn = async (id: string, key: string) => {
    const sent = await call("POST", `/v1/sessions/${id}/commands`, { type: "message", requestId: key, idempotencyKey: key, content: "go" });
    expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const view = await call("GET", `/v1/sessions/${id}`);
      if (["completed", "failed", "cancelled", "uncertain"].includes(view.body.status)) return view.body;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`session ${id} did not settle`);
  };
  const events = async (id: string) =>
    (await call("GET", `/v1/sessions/${id}/items`)).body.items as { type: string; payload: any }[];
  return { call, turn, events };
}

const text = (messages: unknown[]) => JSON.stringify(messages);

it("moves the session at its next turn's start, after a summary, and records the move", async () => {
  const calls = stubProvider();
  const { call, turn, events } = await boot();
  expect((await call("PUT", "/v1/sessions/s1", { requestId: "s1", agent: "bot@1", ownerUserId: "ada" })).status).toBe(200);
  expect((await turn("s1", "t1")).status).toBe("completed");
  expect(text(calls.at(-1)!)).toContain("Version one says one.");

  const asked = await call("PUT", "/v1/sessions/s1/agent", { agent: "bot@2" });
  expect(asked.status, JSON.stringify(asked.body)).toBe(200);
  expect(asked.body.agent.version).toBe(1);
  expect(asked.body.nextAgent).toEqual({ name: "bot", version: 2 });

  const before = calls.length;
  const after = await turn("s1", "t2");
  expect(after.status).toBe("completed");
  expect(after.agent.version).toBe(2);
  expect(after.nextAgent).toBeUndefined();
  // A summary call, then the turn on the new version's instructions, without the old ones.
  expect(calls.length).toBe(before + 2);
  expect(text(calls.at(-1)!)).toContain("Version two says two.");
  expect(text(calls.at(-1)!)).not.toContain("Version one says one.");

  const log = await events("s1");
  const changed = log.filter((e) => e.type === "session.agent_changed");
  expect(changed.map((e) => e.payload)).toEqual([{ from: { name: "bot", version: 1 }, to: { name: "bot", version: 2 } }]);
  expect(log.filter((e) => e.type === "turn.started").map((e) => e.payload.agent?.version)).toEqual([1, 2]);
  expect(log.find((e) => e.type === "context.compacted")?.payload.trigger).toBe("agent_changed");

  // Later turns read the summary back and stay on the new version, with no other summary.
  const later = calls.length;
  expect((await turn("s1", "t3")).status).toBe("completed");
  expect(calls.length).toBe(later + 1);
  expect(text(calls.at(-1)!)).toContain("Version two says two.");
});

it("refuses another agent and a missing version, and its own version clears the move", async () => {
  stubProvider();
  const { call } = await boot();
  expect((await call("PUT", "/v1/sessions/s2", { requestId: "s2", agent: "bot@1", ownerUserId: "ada" })).status).toBe(200);
  expect((await call("PUT", "/v1/sessions/s2/agent", { agent: "other@1" })).status).toBe(422);
  expect((await call("PUT", "/v1/sessions/s2/agent", { agent: "bot@9" })).status).toBe(404);
  expect((await call("PUT", "/v1/sessions/s2/agent", { agent: "bot" })).status).toBe(400);
  expect((await call("PUT", "/v1/sessions/s2/agent", { agent: "bot@2" })).body.nextAgent).toEqual({ name: "bot", version: 2 });
  const cleared = await call("PUT", "/v1/sessions/s2/agent", { agent: "bot@1" });
  expect(cleared.status).toBe(200);
  expect(cleared.body.nextAgent).toBeUndefined();
});
