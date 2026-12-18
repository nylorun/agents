/**
 * The credential provider's session calls (`gates/credential-provider.ts`, Host feature
 * `session-credentials`): what is asked and how answers are read, and the cache in front of them.
 * An answer is kept per Tenant, session and target for `sessionCacheMs`, or until its `expiresAt`
 * when that comes first, and never past its time; concurrent asks share one call; a failure is
 * kept for `retryMs`; dropping an entry asks again; and the entries are bounded, the least recently
 * used dropped first. The provider is a fake `fetch`, and time is Vitest's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCredentialProvider, type CredentialProvider } from "../../src/gates/credential-provider.js";
import { DEFAULT_HOST_TUNING, hostTuningOf, useHostTuning } from "../../src/tuning.js";

const TOKEN = "provider-token-0123456789abcdef";
const URL_ = "https://provider.test/credential-provider";

type Answer = { status: number; body?: unknown } | Error;

let calls: { path: string; body: Record<string, unknown>; authorization: string | null }[] = [];
let answer: (path: string, body: Record<string, unknown>) => Answer | Promise<Answer>;
const logs: { message: string; fields?: Record<string, unknown> }[] = [];
const logger = {
  info: (message: string, fields?: Record<string, unknown>) => logs.push({ message, ...(fields ? { fields } : {}) }),
  warn: (message: string, fields?: Record<string, unknown>) => logs.push({ message, ...(fields ? { fields } : {}) }),
  error: (message: string, fields?: Record<string, unknown>) => logs.push({ message, ...(fields ? { fields } : {}) }),
};

const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const path = new URL(String(input)).pathname.replace("/credential-provider", "");
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  calls.push({ path, body, authorization: new Headers(init?.headers).get("authorization") });
  const got = await answer(path, body);
  if (got instanceof Error) throw got;
  return new Response(got.body === undefined ? "" : JSON.stringify(got.body), {
    status: got.status,
    headers: { "content-type": "application/json" },
  });
}) as typeof fetch;

function client(sessions = true): CredentialProvider {
  return createCredentialProvider({ url: URL_, token: TOKEN, sessions }, { logger, fetch: fakeFetch });
}

const MCP = { kind: "mcp", url: "https://mcp.example.com/mcp" } as const;

beforeEach(() => {
  calls = [];
  logs.length = 0;
  answer = () => ({ status: 404, body: { code: "not_found" } });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  useHostTuning(DEFAULT_HOST_TUNING);
});

describe("the session calls", () => {
  it("are absent unless the sessions switch is on", () => {
    const off = client(false);
    expect(off.sessionVariables).toBeUndefined();
    expect(off.sessionCredential).toBeUndefined();
    expect(off.dropSessionCredential).toBeUndefined();
  });

  it("post the Tenant, the session and the target with the provider's bearer", async () => {
    answer = () => ({ status: 200, body: { headers: { Authorization: "Bearer mcp-1" } } });
    const found = await client().sessionCredential!("tn_1", "ses_1", MCP);
    expect(found).toEqual({ status: "found", headers: { authorization: "Bearer mcp-1" } });
    expect(calls).toEqual([
      { path: "/v1/session/credential", body: { tenantId: "tn_1", sessionId: "ses_1", target: MCP }, authorization: `Bearer ${TOKEN}` },
    ]);
  });

  it("names the session's agent on both calls when the Host can read it", async () => {
    const asked: string[] = [];
    const provider = createCredentialProvider(
      { url: URL_, token: TOKEN, sessions: true },
      {
        logger,
        fetch: fakeFetch,
        sessionAgent: async (tenantId, sessionId) => {
          asked.push(`${tenantId}/${sessionId}`);
          return sessionId === "ses_1" ? { name: "support", version: 3 } : undefined;
        },
      },
    );
    answer = (path) => (path === "/v1/session/variables" ? { status: 200, body: { variables: [] } } : { status: 404, body: { code: "not_found" } });
    await provider.sessionCredential!("tn_1", "ses_1", MCP);
    await provider.sessionVariables!("tn_1", "ses_1");
    await provider.sessionCredential!("tn_1", "a2a0123456789abcdef", MCP);
    expect(asked).toEqual(["tn_1/ses_1", "tn_1/ses_1", "tn_1/a2a0123456789abcdef"]);
    expect(calls.map((c) => c.body)).toEqual([
      { tenantId: "tn_1", sessionId: "ses_1", agent: { name: "support", version: 3 }, target: MCP },
      { tenantId: "tn_1", sessionId: "ses_1", agent: { name: "support", version: 3 } },
      { tenantId: "tn_1", sessionId: "a2a0123456789abcdef", target: MCP },
    ]);
  });

  it("asks without the agent when reading it fails, and logs that", async () => {
    const provider = createCredentialProvider(
      { url: URL_, token: TOKEN, sessions: true },
      {
        logger,
        fetch: fakeFetch,
        sessionAgent: async () => {
          throw new Error("database down");
        },
      },
    );
    await provider.sessionCredential!("tn_1", "ses_1", MCP);
    expect(calls.map((c) => c.body)).toEqual([{ tenantId: "tn_1", sessionId: "ses_1", target: MCP }]);
    expect(logs.map((l) => l.message)).toContain("credential_provider_session_agent_failed");
  });

  it("reads a model's key and a variable's value, and the provider's not_found as none", async () => {
    answer = (_path, body) => {
      const target = body.target as { kind: string };
      if (target.kind === "model") return { status: 200, body: { apiKey: "sk-model" } };
      if (target.kind === "variable") return { status: 200, body: { value: "Bearer ghp_1" } };
      return { status: 404, body: { code: "not_found" } };
    };
    const provider = client();
    expect(await provider.sessionCredential!("tn_1", "ses_1", { kind: "model", provider: "anthropic" })).toEqual({
      status: "found",
      apiKey: "sk-model",
    });
    expect(
      await provider.sessionCredential!("tn_1", "ses_1", { kind: "variable", name: "GH_TOKEN", host: "api.github.com" }),
    ).toEqual({ status: "found", value: "Bearer ghp_1" });
    expect(await provider.sessionCredential!("tn_1", "ses_1", MCP)).toEqual({ status: "none" });
  });

  it("keeps the reason and vault of the provider's not_found, each only when it is one it may be", async () => {
    const bodies: Record<string, unknown> = {
      "a.test": { code: "not_found", reason: "none" },
      "b.test": { code: "not_found", reason: "needs_sign_in", vault: "vlt_team" },
      "c.test": { code: "not_found", reason: "needs_value", vault: "Team keys" },
      // An unknown reason, a vault too long or with a line break, a vault of another type: dropped.
      "d.test": { code: "not_found", reason: "expired", vault: "v".repeat(257) },
      "e.test": { code: "not_found", reason: 1, vault: "line\nbreak" },
      "f.test": { code: "not_found", vault: { id: "vlt_1" } },
    };
    answer = (_path, body) => ({ status: 404, body: bodies[new URL((body.target as { url: string }).url).hostname] });
    const provider = client();
    const none = async (host: string) => provider.sessionCredential!("tn_1", "ses_1", { kind: "mcp", url: `https://${host}/mcp` });
    expect(await none("a.test")).toEqual({ status: "none", reason: "none" });
    expect(await none("b.test")).toEqual({ status: "none", reason: "needs_sign_in", vault: "vlt_team" });
    expect(await none("c.test")).toEqual({ status: "none", reason: "needs_value", vault: "Team keys" });
    expect(await none("d.test")).toEqual({ status: "none" });
    expect(await none("e.test")).toEqual({ status: "none" });
    expect(await none("f.test")).toEqual({ status: "none" });
    // Kept as answered.
    expect(await none("b.test")).toEqual({ status: "none", reason: "needs_sign_in", vault: "vlt_team" });
    expect(calls).toHaveLength(6);
  });

  it("is unavailable for any other answer: a 404 that isn't the provider's, an error, a body of another shape, a time out", async () => {
    const cases: Answer[] = [
      { status: 404, body: { error: "no route" } },
      { status: 500, body: {} },
      { status: 200, body: { apiKey: "" } },
      { status: 200, body: { headers: { "bad header": "x" } } },
      { status: 200, body: { headers: { authorization: "Bearer a\nb" } } },
      { status: 200, body: { headers: { authorization: "Bearer a" }, expiresAt: "tomorrow" } },
      Object.assign(new Error("timed out"), { name: "TimeoutError" }),
      new TypeError("fetch failed"),
    ];
    useHostTuning(hostTuningOf({ credentialProvider: { retryMs: 0 } }));
    const provider = client();
    for (const [index, item] of cases.entries()) {
      answer = () => item;
      const got = await provider.sessionCredential!("tn_1", `ses_${index}`, MCP);
      expect(got.status, JSON.stringify(item)).toBe("unavailable");
    }
    // Logged once while it fails, never with the token.
    expect(logs.filter((line) => line.message === "credential_provider_failed")).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain(TOKEN);
  });

  it("reads a session's variables: names a shell can set, lowercase hosts, the header", async () => {
    answer = () => ({
      status: 200,
      body: {
        variables: [
          { name: "GH_TOKEN", hosts: ["API.GitHub.com", "10.0.0.1", "*.githubusercontent.com"] },
          { name: "LINEAR", hosts: ["api.linear.app"], header: "X-Api-Key", format: "{value}" },
          { name: "NO_HOSTS" },
          { name: "GH_TOKEN", hosts: ["other.example.com"] },
          { name: "1BAD", hosts: ["x.example.com"] },
          { name: "BAD_HEADER", hosts: ["x.example.com"], header: "bad header" },
          "BARE",
        ],
      },
    });
    expect(await client().sessionVariables!("tn_1", "ses_1")).toEqual({
      variables: [
        { name: "GH_TOKEN", hosts: ["api.github.com", "*.githubusercontent.com"], header: "Authorization" },
        { name: "LINEAR", hosts: ["api.linear.app"], header: "X-Api-Key" },
        { name: "NO_HOSTS", hosts: [], header: "Authorization" },
      ],
      // An older provider names none.
      unavailable: [],
    });
    expect(calls).toEqual([
      { path: "/v1/session/variables", body: { tenantId: "tn_1", sessionId: "ses_1" }, authorization: `Bearer ${TOKEN}` },
    ]);
  });

  it("reads the variables the session's workspace can't use, with their reason and vault, dropping bad entries", async () => {
    answer = () => ({
      status: 200,
      body: {
        variables: [{ name: "GH_TOKEN", hosts: ["api.github.com"], header: "Authorization", format: "Bearer {value}" }],
        unavailable: [
          { name: "VERCEL_TOKEN", hosts: ["API.Vercel.com", "10.0.0.1"], header: "Authorization", reason: "none" },
          { name: "NPM_TOKEN", hosts: ["registry.npmjs.org"], reason: "needs_value", vault: "team" },
          { name: "LINEAR", hosts: ["api.linear.app"], header: "X-Api-Key", reason: "needs_sign_in", vault: "ops" },
          // A vault that is not a short name is left out; the entry stays.
          { name: "SENTRY", hosts: ["sentry.io"], reason: "needs_value", vault: "a\nb" },
          // A name `variables` holds, a repeated name, and malformed entries are dropped.
          { name: "GH_TOKEN", hosts: ["api.github.com"], reason: "none" },
          { name: "VERCEL_TOKEN", hosts: ["other.example.com"], reason: "none" },
          { name: "NO_REASON", hosts: ["x.example.com"] },
          { name: "BAD_REASON", hosts: ["x.example.com"], reason: "gone" },
          { name: "1BAD", hosts: ["x.example.com"], reason: "none" },
          { name: "BAD_HEADER", hosts: ["x.example.com"], header: "bad header", reason: "none" },
          { name: "BAD_HOSTS", hosts: "x.example.com", reason: "none" },
          { name: "VALUE", hosts: ["x.example.com"], reason: "none", value: "never-kept" },
          "BARE",
          null,
        ],
      },
    });
    const got = await client().sessionVariables!("tn_1", "ses_1");
    expect(got).toEqual({
      variables: [{ name: "GH_TOKEN", hosts: ["api.github.com"], header: "Authorization" }],
      unavailable: [
        { name: "VERCEL_TOKEN", hosts: ["api.vercel.com"], header: "Authorization", reason: "none" },
        { name: "NPM_TOKEN", hosts: ["registry.npmjs.org"], header: "Authorization", reason: "needs_value", vault: "team" },
        { name: "LINEAR", hosts: ["api.linear.app"], header: "X-Api-Key", reason: "needs_sign_in", vault: "ops" },
        { name: "SENTRY", hosts: ["sentry.io"], header: "Authorization", reason: "needs_value" },
        { name: "VALUE", hosts: ["x.example.com"], header: "Authorization", reason: "none" },
      ],
    });
    // Names, hosts and header only: a value an entry carried is never kept.
    expect(JSON.stringify(got)).not.toContain("never-kept");
  });

  it("reads an unavailable list of another shape as none, keeping the variables", async () => {
    answer = () => ({ status: 200, body: { variables: [{ name: "GH_TOKEN", hosts: ["api.github.com"] }], unavailable: { name: "X" } } });
    expect(await client().sessionVariables!("tn_1", "ses_1")).toEqual({
      variables: [{ name: "GH_TOKEN", hosts: ["api.github.com"], header: "Authorization" }],
      unavailable: [],
    });
  });

  it("answers no variables when the provider fails", async () => {
    answer = () => ({ status: 503 });
    expect(await client().sessionVariables!("tn_1", "ses_1")).toEqual({ variables: [], unavailable: [] });
  });
});

describe("the session cache", () => {
  it("keeps an answer for sessionCacheMs per Tenant, session and target, and asks again after", async () => {
    let n = 0;
    answer = () => ({ status: 200, body: { headers: { authorization: `Bearer ${++n}` } } });
    const provider = client();
    expect(await provider.sessionCredential!("tn_1", "ses_1", MCP)).toMatchObject({ headers: { authorization: "Bearer 1" } });
    vi.advanceTimersByTime(29_999);
    expect(await provider.sessionCredential!("tn_1", "ses_1", MCP)).toMatchObject({ headers: { authorization: "Bearer 1" } });
    // Another session, Tenant or target is its own entry.
    expect(await provider.sessionCredential!("tn_1", "ses_2", MCP)).toMatchObject({ headers: { authorization: "Bearer 2" } });
    expect(await provider.sessionCredential!("tn_2", "ses_1", MCP)).toMatchObject({ headers: { authorization: "Bearer 3" } });
    expect(
      await provider.sessionCredential!("tn_1", "ses_1", { kind: "mcp", url: "https://other.example.com/mcp" }),
    ).toMatchObject({ headers: { authorization: "Bearer 4" } });
    vi.advanceTimersByTime(1);
    expect(await provider.sessionCredential!("tn_1", "ses_1", MCP)).toMatchObject({ headers: { authorization: "Bearer 5" } });
  });

  it("keeps an answer only until its expiresAt when that comes first, and never one already past it", async () => {
    let n = 0;
    answer = () => ({
      status: 200,
      body: { apiKey: `sk-${++n}`, expiresAt: new Date(Date.now() + (n === 1 ? 5_000 : -1_000)).toISOString() },
    });
    const provider = client();
    const model = { kind: "model", provider: "anthropic" } as const;
    expect(await provider.sessionCredential!("tn_1", "ses_1", model)).toMatchObject({ apiKey: "sk-1" });
    vi.advanceTimersByTime(4_999);
    expect(await provider.sessionCredential!("tn_1", "ses_1", model)).toMatchObject({ apiKey: "sk-1" });
    vi.advanceTimersByTime(1);
    // Past its expiry: asked again. The answer is already expired, so it is used once and not kept.
    expect(await provider.sessionCredential!("tn_1", "ses_1", model)).toMatchObject({ apiKey: "sk-2" });
    expect(await provider.sessionCredential!("tn_1", "ses_1", model)).toMatchObject({ apiKey: "sk-3" });
    expect(calls).toHaveLength(3);
  });

  it("shares one call between concurrent asks for one entry", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    answer = async () => {
      await held;
      return { status: 200, body: { value: "Bearer v" } };
    };
    const provider = client();
    const target = { kind: "variable", name: "GH_TOKEN", host: "api.github.com" } as const;
    const asks = [1, 2, 3].map(() => provider.sessionCredential!("tn_1", "ses_1", target));
    const variables = [1, 2].map(() => provider.sessionVariables!("tn_1", "ses_1"));
    release();
    expect(new Set((await Promise.all(asks)).map((got) => JSON.stringify(got))).size).toBe(1);
    await Promise.all(variables);
    expect(calls.filter((call) => call.path === "/v1/session/credential")).toHaveLength(1);
    expect(calls.filter((call) => call.path === "/v1/session/variables")).toHaveLength(1);
  });

  it("keeps a failure for retryMs, then asks again", async () => {
    answer = () => ({ status: 502 });
    const provider = client();
    expect(await provider.sessionCredential!("tn_1", "ses_1", MCP)).toEqual({ status: "unavailable", reason: "status" });
    vi.advanceTimersByTime(4_999);
    expect((await provider.sessionCredential!("tn_1", "ses_1", MCP)).status).toBe("unavailable");
    expect(calls).toHaveLength(1);
    answer = () => ({ status: 200, body: { headers: { authorization: "Bearer back" } } });
    vi.advanceTimersByTime(1);
    expect(await provider.sessionCredential!("tn_1", "ses_1", MCP)).toMatchObject({ status: "found" });
    expect(logs.map((line) => line.message)).toEqual(["credential_provider_failed", "credential_provider_recovered"]);
  });

  it("asks again once an entry is dropped, even while it was being asked", async () => {
    let n = 0;
    answer = () => ({ status: 200, body: { headers: { authorization: `Bearer ${++n}` } } });
    const provider = client();
    await provider.sessionCredential!("tn_1", "ses_1", MCP);
    provider.dropSessionCredential!("tn_1", "ses_1", MCP);
    expect(await provider.sessionCredential!("tn_1", "ses_1", MCP)).toMatchObject({ headers: { authorization: "Bearer 2" } });
    // Dropped while in flight: that answer is not kept.
    const pending = provider.sessionCredential!("tn_1", "ses_9", MCP);
    provider.dropSessionCredential!("tn_1", "ses_9", MCP);
    await pending;
    expect(await provider.sessionCredential!("tn_1", "ses_9", MCP)).toMatchObject({ headers: { authorization: "Bearer 4" } });
  });

  it("holds at most cacheEntries entries, dropping the least recently used", async () => {
    useHostTuning(hostTuningOf({ credentialProvider: { cacheEntries: 2 } }));
    answer = (_path, body) => ({ status: 200, body: { headers: { authorization: `Bearer ${String(body.sessionId)}` } } });
    const provider = client();
    await provider.sessionCredential!("tn_1", "a", MCP);
    await provider.sessionCredential!("tn_1", "b", MCP);
    await provider.sessionCredential!("tn_1", "a", MCP); // a is now the most recently used
    await provider.sessionCredential!("tn_1", "c", MCP); // b goes
    expect(calls.map((call) => call.body.sessionId)).toEqual(["a", "b", "c"]);
    await provider.sessionCredential!("tn_1", "a", MCP);
    await provider.sessionCredential!("tn_1", "b", MCP);
    expect(calls.map((call) => call.body.sessionId)).toEqual(["a", "b", "c", "b"]);
  });

  it("keeps none at sessionCacheMs 0", async () => {
    useHostTuning(hostTuningOf({ credentialProvider: { sessionCacheMs: 0 } }));
    answer = () => ({ status: 200, body: { apiKey: "sk" } });
    const provider = client();
    await provider.sessionCredential!("tn_1", "ses_1", { kind: "model", provider: "openai" });
    await provider.sessionCredential!("tn_1", "ses_1", { kind: "model", provider: "openai" });
    expect(calls).toHaveLength(2);
  });
});
