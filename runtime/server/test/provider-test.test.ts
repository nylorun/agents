/**
 * A provider's key, tested on request (`POST /v1/tenant/providers/{provider}/test`): one short
 * call to its own model with its stored credential, whether it is the model in force or not,
 * without retries, answering only whether it worked. And a provider removed
 * (`DELETE /v1/tenant/providers/{provider}`): its key goes, and the Tenant's model falls back.
 */
import { afterEach, expect, it, vi } from "vitest";
import { startTestTenant } from "./support/tenant.js";
import { createTestSessionStore } from "./support/store.js";
import { VaultService } from "../src/vault/service.js";
import { testHostModel } from "../src/gates/model-test.js";

const GOOD = "https://models.provider-test-good.invalid/v1";
const BAD = "https://api.openai.com/";
const realFetch = globalThis.fetch;
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** Answers the custom endpoint (GOOD) with a completion and OpenAI (BAD) with 401; counts each one's calls. */
function stubProviders(): Map<string, number> {
  const calls = new Map<string, number>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const which = url.startsWith(GOOD) ? GOOD : url.startsWith(BAD) ? BAD : undefined;
      if (!which) return realFetch(input, init);
      calls.set(which, (calls.get(which) ?? 0) + 1);
      if (which === BAD) return Response.json({ error: { message: "Incorrect API key provided" } }, { status: 401 });
      const chunk = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({ id: "r", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      return new Response(`${chunk({ role: "assistant", content: "OK" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    }),
  );
  return calls;
}

async function boot() {
  const runtime = await startTestTenant({ useHostModel: true, modelCall: { retryBaseDelayMs: 1 } });
  closers.push(() => runtime.close());
  const management = runtime.managementHeaders() as Record<string, string>;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = management) => {
    const response = await realFetch(`${runtime.url}${path}`, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json().catch(() => undefined)) as any };
  };
  // Two connected providers, the bad one first, so the good one is in force.
  for (const [key, provider, model, baseUrl] of [["bad", "openai", "gpt-4o-mini", undefined], ["good", "custom", "good-model", GOOD]] as const) {
    const put = await call("PUT", "/v1/tenant/model", {
      requestId: key,
      idempotencyKey: key,
      provider,
      model,
      ...(baseUrl ? { baseUrl } : {}),
      auth: { type: "api_key", key: `provider-test-${key}-key` },
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
  }
  return { runtime, call };
}

it("tests any connected provider's key with one call, and never answers the key", async () => {
  const calls = stubProviders();
  const { call } = await boot();

  const good = await call("POST", "/v1/tenant/providers/custom/test");
  expect(good.status, JSON.stringify(good.body)).toBe(200);
  expect(good.body).toMatchObject({ provider: "custom", model: "good-model", ok: true });
  expect(good.body.ms).toBeGreaterThanOrEqual(0);

  // Not the model in force, and rejected: once, no retries.
  const bad = await call("POST", "/v1/tenant/providers/openai/test");
  expect(bad.status, JSON.stringify(bad.body)).toBe(200);
  expect(bad.body).toMatchObject({ provider: "openai", model: "gpt-4o-mini", ok: false, code: "auth" });
  expect(calls.get(BAD)).toBe(1);
  expect(JSON.stringify(bad.body)).not.toContain("provider-test-bad-key");

  expect((await call("POST", "/v1/tenant/providers/anthropic/test")).status).toBe(404);
  expect((await call("POST", "/v1/tenant/providers/no%20such/test")).status).toBe(400);
  // The Tenant's model is unchanged.
  expect((await call("GET", "/v1/tenant/model")).body).toMatchObject({ provider: "custom", model: "good-model" });
});

it("takes the management key only", async () => {
  stubProviders();
  const { call, runtime } = await boot();
  const res = await call("POST", "/v1/tenant/providers/custom/test", undefined, runtime.headers() as Record<string, string>);
  expect([401, 403]).toContain(res.status);
});

it("removes a provider's key, and the Tenant falls back to another one, or none", async () => {
  stubProviders();
  const { call } = await boot();
  const removed = await call("DELETE", "/v1/tenant/providers/custom");
  expect(removed.status, JSON.stringify(removed.body)).toBe(200);
  expect(removed.body.providers.map((p: { id: string }) => p.id)).toEqual(["openai"]);
  expect((await call("GET", "/v1/tenant/model")).body).toMatchObject({ configured: true, provider: "openai" });
  expect((await call("POST", "/v1/tenant/providers/custom/test")).status).toBe(404);

  expect((await call("DELETE", "/v1/tenant/providers/openai")).status).toBe(200);
  expect((await call("GET", "/v1/tenant/model")).body).toMatchObject({ configured: false });
  expect((await call("DELETE", "/v1/tenant/providers/openai")).status).toBe(404);
});

it("answers a provider that never answers with a failed test, not an error", async () => {
  const HANG = "https://models.provider-test-hang.invalid/v1";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith(HANG)) return realFetch(input, init);
      // Never answers; gives up only when the caller aborts.
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    }),
  );
  const store = await createTestSessionStore();
  closers.push(() => store.close());
  const kek = Buffer.alloc(32, 7);
  await new VaultService({ store, kek: () => kek }).putHostModel({
    requestId: "hang",
    idempotencyKey: "hang",
    provider: "custom",
    model: "slow-model",
    baseUrl: HANG,
    auth: { type: "api_key", key: "provider-test-hang-key" },
  });
  const started = Date.now();
  const result = await testHostModel({ store, kek: () => kek, timeoutMs: 2_500 }, "custom");
  expect(result).toMatchObject({ provider: "custom", model: "slow-model", ok: false });
  expect(["timeout", "transient"]).toContain(result.code);
  expect(Date.now() - started).toBeLessThan(10_000);
});

