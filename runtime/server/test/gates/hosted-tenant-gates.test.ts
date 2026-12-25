/**
 * The gates service for a hosted Tenant (`NYLORUN_TENANT_CREATION=on`): a run token minted by a
 * hosted Tenant is verified against that Tenant's own signing keys and sessions, its model call
 * uses that Tenant's host model and Runtime limits, and the keys service signs and writes for the
 * Tenant core names (`Nylorun-Tenant`), never the Host's own.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { TENANT_HEADER } from "@nylorun/core/compatibility";
import { tenantTokenIssuer } from "@nylorun/core/contracts";
import { MODEL_CALLS_PATH } from "../../src/gates/contract.js";
import { GateRefusal, type TenantVaults } from "../../src/gates/tenant-vaults.js";
import { failure } from "../../src/shared/model/classify.js";
import { startGates, type GatesServer } from "../../src/host/gates.js";
import { KEYS_PATH } from "../../src/keys/contract.js";
import { httpKeys } from "../../src/keys/client.js";
import { RUN_TOKEN_AUD, RUN_TOKEN_TYP } from "../../src/tenant/run-token.js";
import type { HostModelSecret } from "../../src/vault/service.js";
import { runFixture, type RunFixture } from "../support/run-tokens.js";
import { setLimits } from "../support/limits.js";

const realFetch = globalThis.fetch;
const token = "ef".repeat(32);
const secretOf = (key: string): HostModelSecret => ({
  provider: "custom",
  model: "test-model",
  baseUrl: "https://provider.invalid/v1",
  settings: {},
  authType: "api_key",
  credential: { type: "api_key", key },
});
const body = {
  effectId: "turn-1:0:model:1",
  invocationId: "1",
  call: {
    executionId: "exec-1",
    tools: [],
    prompt: [{ kind: "message", role: "user", content: [{ type: "text", text: "hi" }] }],
  },
};

let own: RunFixture;
let hosted: RunFixture;
beforeAll(async () => {
  own = await runFixture();
  hosted = await runFixture();
  await setLimits(own.store, { modelRetryDelayMs: 1 });
  await setLimits(hosted.store, { modelRetryDelayMs: 1 });
});

/** The Host's own Tenant when none is named; a hosted one by its id. */
const vaults: TenantVaults = {
  async all() {
    return [await vaults.open(), await vaults.open(hosted.tenantId)];
  },
  async open(id) {
    const fixture = id === undefined || id === own.tenantId ? own : id === hosted.tenantId ? hosted : undefined;
    if (!fixture)
      throw new GateRefusal(failure("invalid_request", `Tenant ${id} is not this installation's Tenant`, false));
    return {
      tenantId: fixture.tenantId,
      hosted: fixture === hosted,
      store: fixture.store,
      root: "/nonexistent-tenant-home",
      readHostModel: async () => secretOf(fixture === hosted ? "hosted-secret" : "own-secret"),
      writeHostCredential: async () => {},
      keys: () => fixture.keys,
    } as never;
  },
};

const logs: { message: string; fields?: Record<string, unknown> }[] = [];
const logger = {
  info: (message: string, fields?: Record<string, unknown>) => void logs.push({ message, fields }),
  warn: (message: string, fields?: Record<string, unknown>) => void logs.push({ message, fields }),
  error: () => {},
};

const servers: GatesServer[] = [];
async function gate() {
  const server = await startGates({
    gates: { listen: { host: "127.0.0.1", port: 0, allowedHosts: [] }, token },
    logger,
    vaults,
    drainMs: 200,
    keys: true,
  });
  servers.push(server);
  return server;
}

function completion(text: string): Response {
  const chunk = (delta: unknown, finish: string | null) =>
    `data: ${JSON.stringify({ id: "t", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  return new Response(`${chunk({ role: "assistant", content: text }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

afterEach(async () => {
  vi.unstubAllGlobals();
  logs.length = 0;
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("the gates service for a hosted Tenant", () => {
  it("serves a model call on the hosted Tenant's run token, with its own host model", async () => {
    const provider = vi.fn(async (_url: unknown, _init?: RequestInit) => completion("hosted answer"));
    vi.stubGlobal("fetch", provider);
    const server = await gate();
    const grant = await hosted.run("hosted-session-1");
    for (const named of [{ [TENANT_HEADER]: hosted.tenantId }, {}]) {
      const response = await realFetch(`${server.url}${MODEL_CALLS_PATH}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${grant.token}`,
          "idempotency-key": `${body.effectId}:${Object.keys(named).length}`,
          "content-type": "application/json",
          ...named,
        },
        body: JSON.stringify({ ...body, effectId: `${body.effectId}:${Object.keys(named).length}` }),
      });
      expect(response.status, JSON.stringify(logs)).toBe(200);
      expect(await response.json()).toMatchObject({ outcome: { output: [{ type: "text", text: "hosted answer" }] } });
    }
    const sent = JSON.stringify(
      provider.mock.calls.map(([, init]) => Object.fromEntries(new Headers(init?.headers ?? {}).entries())),
    );
    expect(sent).toContain("hosted-secret");
    expect(sent).not.toContain("own-secret");
    expect(logs.filter((l) => l.message === "gate_credential_refused")).toEqual([]);
  });

  it("refuses a hosted Tenant's run token presented for the Host's own Tenant", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => completion("never")));
    const server = await gate();
    const grant = await hosted.run("hosted-session-2");
    const response = await realFetch(`${server.url}${MODEL_CALLS_PATH}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${grant.token}`,
        "idempotency-key": body.effectId,
        "content-type": "application/json",
        [TENANT_HEADER]: own.tenantId,
      },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(400);
  });

  it("refuses a token whose issuer names one Tenant but is signed by another's key", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => completion("never")));
    const server = await gate();
    const grant = await own.run("own-session-forged");
    // The Host's own key, claiming to be the hosted Tenant's.
    const iat = Math.floor(Date.now() / 1000);
    const { token: forged } = await own.keys.sign({
      typ: RUN_TOKEN_TYP,
      claims: {
        ...decodeJwt(grant.token),
        iss: tenantTokenIssuer(hosted.tenantId),
        aud: RUN_TOKEN_AUD,
        iat,
        exp: iat + 60,
      },
    });
    const response = await realFetch(`${server.url}${MODEL_CALLS_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${forged}`, "idempotency-key": body.effectId, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(401);
  });

  it("signs with the Tenant core names, and with the Host's own when it names none", async () => {
    const server = await gate();
    const sign = async (tenant?: string) => {
      const response = await realFetch(`${server.url}${KEYS_PATH}/sign`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...(tenant === undefined ? {} : { [TENANT_HEADER]: tenant }),
        },
        body: JSON.stringify({ args: [{ typ: RUN_TOKEN_TYP, claims: { sub: "s" } }] }),
      });
      expect(response.status).toBe(200);
      return ((await response.json()) as { result: { token: string } }).result.token;
    };
    const kidOf = (raw: string) => decodeProtectedHeader(raw).kid;
    const hostedKid = kidOf((await hosted.keys.sign({ typ: RUN_TOKEN_TYP, claims: { sub: "s" } })).token);
    const ownKid = kidOf((await own.keys.sign({ typ: RUN_TOKEN_TYP, claims: { sub: "s" } })).token);
    expect(hostedKid).not.toBe(ownKid);
    expect(kidOf(await sign(hosted.tenantId))).toBe(hostedKid);
    expect(kidOf(await sign())).toBe(ownKid);

    const bad = await realFetch(`${server.url}${KEYS_PATH}/sign`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", [TENANT_HEADER]: "not-a-tenant" },
      body: JSON.stringify({ args: [{ typ: RUN_TOKEN_TYP, claims: {} }] }),
    });
    expect(bad.status).toBe(400);
  });

  it("is named by the keys client of a hosted Tenant (NYLORUN_KEYS_URL)", async () => {
    const server = await gate();
    const kidOf = (raw: string) => decodeProtectedHeader(raw).kid;
    const viaHosted = await httpKeys({ url: server.url, token, tenantId: hosted.tenantId }).sign({
      typ: RUN_TOKEN_TYP,
      claims: { sub: "s" },
    });
    const viaOwn = await httpKeys({ url: server.url, token }).sign({ typ: RUN_TOKEN_TYP, claims: { sub: "s" } });
    const hostedKid = kidOf((await hosted.keys.sign({ typ: RUN_TOKEN_TYP, claims: { sub: "s" } })).token);
    expect(kidOf(viaHosted.token)).toBe(hostedKid);
    expect(kidOf(viaOwn.token)).not.toBe(hostedKid);
  });
});
