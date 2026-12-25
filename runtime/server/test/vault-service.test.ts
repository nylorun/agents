import { afterEach, describe, expect, it } from "vitest";
import type { PutAgentSecretRequest } from "@nylorun/core/contracts";
import type { Environment, SessionStore, Tx } from "../src/store/types.js";
import { VaultError } from "../src/shared/credentials/error.js";
import { HostModelVault, ModelCredentialUnavailable } from "../src/vault/host-model.js";
import { useSessionCredentials } from "../src/vault/session-credentials.js";
import type { SessionCredential, SessionCredentialTarget } from "../src/gates/credential-provider.js";
import { routingOf, VaultService } from "../src/vault/service.js";
import { sessionCredentials } from "../src/vault/sources.js";
import { hostModelCatalog } from "../src/model/catalog.js";
import { createTestSessionStore, dropTestTenant } from "./support/store.js";

const KEK = Buffer.alloc(32, 9);
const ADA_TOKEN = "ada-vault-plaintext-token-7f3c9a2e";
const BAO_TOKEN = "bao-vault-plaintext-token-91ab44c0";
const URL = "https://mcp.example.com/github";

/** Wraps a store so tests can see whether a transaction is open. */
function tracked(inner: SessionStore) {
  let open = 0;
  const store: SessionStore = {
    tenantId: inner.tenantId,
    tx: async (fn) => {
      return inner.tx(async (t) => {
        open += 1;
        try {
          return await fn(t);
        } finally {
          open -= 1;
        }
      });
    },
    onCommit: (listener) => inner.onCommit(listener),
    health: () => inner.health(),
    close: () => inner.close(),
  };
  return { store, inTx: () => open > 0 };
}

/** An Agent's row of kind `none` (its environment, in the store), as `putAgent` writes one. */
function environmentRow(id: string): Environment {
  const now = new Date().toISOString();
  const recipe = { harness: "nylorun", lifecycle: {} };
  return {
    id,
    kind: "none",
    metadata: {},
    keep: true,
    recipe,
    applied: recipe,
    version: 1,
    appliedVersion: 1,
    lastUsedAt: now,
    createdAt: now,
    updatedAt: now,
    manifestName: "bot",
    manifestVersion: 1,
    manifestRef: "tracking",
    manifestHash: "0".repeat(64),
    desiredState: "on",
  };
}

/** Each test's store: closed and its database dropped after the test, not all at the file's end. */
const opened: SessionStore[] = [];
afterEach(async () => {
  for (const store of opened.splice(0)) {
    await store.close();
    await dropTestTenant(store.tenantId);
  }
});

async function setup() {
  const inner = await createTestSessionStore();
  opened.push(inner);
  const { store, inTx } = tracked(inner);
  const kekCalls: boolean[] = [];
  const vault = new VaultService({
    store,
    kek: () => {
      kekCalls.push(inTx());
      return KEK;
    },
  });
  const read = <T>(fn: (t: Tx) => Promise<T>) => store.tx(fn);
  // What only the Model Gate holds: the host model's secret in plaintext.
  const hostModel = new HostModelVault({
    store,
    kek: () => {
      kekCalls.push(inTx());
      return KEK;
    },
  });
  /** Creates Agent `id` and its vault, as `PUT /v1/agents/{id}` does. */
  const environment = async (id: string) => {
    await store.tx(async (t) => {
      expect(await t.createEnvironment(environmentRow(id), 100)).toBe("created");
      await vault.createEnvironmentVault(t, id, "application");
    });
    return (await read((t) => t.vaultOfEnvironment(id)))!.id;
  };
  return { vault, hostModel, store, read, kekCalls, environment };
}

/** Environment `environmentId` with a `bearer` secret `name` for `url`. */
async function bearer(
  vault: VaultService,
  environment: (id: string) => Promise<string>,
  environmentId: string,
  token: string,
  url = URL,
  name = "token",
) {
  const vaultId = await environment(environmentId);
  await vault.putEnvironmentSecret(environmentId, name, { type: "bearer", url, value: token }, "application");
  return { vaultId, environmentId, name };
}

async function status(promise: Promise<unknown>): Promise<number | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    if (error instanceof VaultError) return error.status;
    throw error;
  }
}

async function rejection(promise: Promise<unknown>): Promise<VaultError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof VaultError) return error;
    throw error;
  }
  throw new Error("expected a VaultError");
}

/** The id of the credential named `name` in vault `vaultId`. */
async function credentialId(read: <T>(fn: (t: Tx) => Promise<T>) => Promise<T>, vaultId: string, name: string) {
  return (await read((t) => t.credentialByName(vaultId, name)))!.id;
}

describe("VaultService administration", () => {
  it("creates an Agent's vault in the caller's transaction, audits it, and rolls back with it", async () => {
    const { vault, store, read, environment } = await setup();
    await expect(
      store.tx(async (t) => {
        await t.createEnvironment(environmentRow("rolled-back"), 100);
        await vault.createEnvironmentVault(t, "rolled-back", "application");
        throw new Error("environment write failed");
      }),
    ).rejects.toThrow("environment write failed");
    expect(await read((t) => t.vaultOfEnvironment("rolled-back"))).toBeUndefined();
    expect(await read((t) => t.vaultAudit())).toEqual([]);

    const vaultId = await environment("ada/github");
    expect(await read((t) => t.getVault(vaultId))).toMatchObject({ environmentId: "ada/github" });
    expect(await vault.listEnvironmentSecrets("ada/github")).toEqual([]);
    expect(await status(vault.listEnvironmentSecrets("bao/github"))).toBe(404);
    expect(await read((t) => t.vaultAudit())).toEqual([
      expect.objectContaining({
        actor: "application",
        action: "create",
        vaultId,
        target: "ada/github",
        outcome: "created",
      }),
    ]);
  });

  it("stores secrets sealed and never returns the plaintext", async () => {
    const { vault, read, environment } = await setup();
    const { vaultId } = await bearer(vault, environment, "ada", ADA_TOKEN);
    const info = await vault.getEnvironmentSecret("ada", "token");
    expect(info).toMatchObject({ name: "token", type: "bearer", binding: { url: URL } });
    expect(info.rotatedAt).toBeUndefined();
    expect(JSON.stringify(info)).not.toContain(ADA_TOKEN);
    expect(await vault.listEnvironmentSecrets("ada")).toEqual([info]);
    const row = await read((t) => t.credentialByName(vaultId, "token"));
    expect(Buffer.from(row!.ciphertext).includes(Buffer.from(ADA_TOKEN))).toBe(false);
    expect(JSON.stringify(row)).not.toContain(ADA_TOKEN);
    await environment("bao");
    expect(await status(vault.getEnvironmentSecret("bao", "token"))).toBe(404);
    expect(await status(vault.getEnvironmentSecret("missing", "token"))).toBe(404);
  });

  it("seals a fork's copies where the vault key is, and inserts them without it", async () => {
    const { vault, store, read, environment } = await setup();
    await environment("ada/v1");
    await vault.putEnvironmentSecret(
      "ada/v1",
      "GH_TOKEN",
      { type: "environment_secret", value: "gh-secret-value", allowedHosts: ["api.github.com"] },
      "application",
    );
    await vault.putEnvironmentSecret("ada/v1", "OLD", { type: "environment_variable", value: "kept-behind" }, "application");
    // The process that forks: in the runtime container the vault key lives in the keys service.
    const forking = new VaultService({
      store,
      kek: () => {
        throw new Error("this process never reads the vault key");
      },
    });
    const vaultId = await environment("ada/v2");
    const sealed = await vault.sealEnvironmentSecretCopies("ada/v1", vaultId, {
      GH_TOKEN: { type: "environment_secret", allowedHosts: ["api.github.com", "uploads.github.com"] },
    });
    expect(JSON.stringify(sealed)).not.toContain("gh-secret-value");
    expect(sealed.dropped).toEqual(["OLD"]);
    const copied = await store.tx((t) => forking.insertEnvironmentSecretCopies(t, vaultId, "ada/v1", "application", sealed));
    expect(copied).toEqual({ copied: ["GH_TOKEN"], dropped: ["OLD"] });
    // Sealed under the new vault's ids, with the slot's binding.
    expect(await vault.releaseEnvironmentSecret({ environmentId: "ada/v2", host: "uploads.github.com" })).toMatchObject({
      status: "released",
      header: "Authorization",
      value: "Bearer gh-secret-value",
    });
    expect(await vault.listEnvironmentSecrets("ada/v1")).toHaveLength(2);
    expect((await read((t) => t.vaultAudit())).at(-1)).toMatchObject({
      action: "create",
      vaultId,
      target: "ada/v1",
      outcome: "copied",
    });
  });

  it("replaces a secret by name, deletes it, and audits each", async () => {
    const { vault, read, environment } = await setup();
    const { vaultId } = await bearer(vault, environment, "ada", ADA_TOKEN);
    const id = await credentialId(read, vaultId, "token");
    const rotated = await vault.putEnvironmentSecret(
      "ada",
      "token",
      { type: "bearer", url: URL, value: "rotated-token-5511" },
      "u:ada",
    );
    expect(rotated.rotatedAt).toBeDefined();
    // The same name and type keeps the credential.
    expect(await credentialId(read, vaultId, "token")).toBe(id);
    expect(await vault.authorize({ sessionId: "s1", environmentId: "ada", url: URL })).toMatchObject({
      status: "authorized",
      headers: { authorization: "Bearer rotated-token-5511" },
    });
    expect(await vault.deleteEnvironmentSecret("ada", "token", "u:ada")).toEqual({ id: "token" });
    expect(await status(vault.deleteEnvironmentSecret("ada", "token", "u:ada"))).toBe(404);
    expect(await vault.authorize({ sessionId: "s1", environmentId: "ada", url: URL })).toEqual({
      status: "unauthenticated",
      url: URL,
      headers: {},
    });
    const audit = await read((t) => t.vaultAudit({ vaultId }));
    expect(audit.map((row) => `${row.action}:${row.outcome}`)).toEqual([
      "create:created",
      "create:created",
      "rotate:rotated",
      "use:approved",
      "delete:deleted",
    ]);
    expect(audit.slice(2).filter((row) => row.action !== "use").map((row) => row.actor)).toEqual(["u:ada", "u:ada"]);
    expect(audit.slice(1).every((row) => row.credentialId === id)).toBe(true);
  });

  it("replaces a secret of another type under the same name with a new credential", async () => {
    const { vault, read, environment } = await setup();
    const { vaultId } = await bearer(vault, environment, "ada", ADA_TOKEN);
    const id = await credentialId(read, vaultId, "token");
    const replaced = await vault.putEnvironmentSecret(
      "ada",
      "token",
      { type: "headers", url: URL, headers: { "X-Api-Key": BAO_TOKEN } },
      "application",
    );
    expect(replaced).toMatchObject({ type: "headers", headerNames: ["x-api-key"] });
    expect(replaced.rotatedAt).toBeUndefined();
    const next = await credentialId(read, vaultId, "token");
    expect(next).not.toBe(id);
    expect(await read((t) => t.getCredential(id))).toBeUndefined();
    expect(await vault.authorize({ environmentId: "ada", url: URL })).toMatchObject({
      status: "authorized",
      headers: { "x-api-key": BAO_TOKEN },
    });
    expect(
      (await read((t) => t.vaultAudit({ vaultId }))).map((row) => [row.action, row.credentialId]),
    ).toEqual([
      ["create", null],
      ["create", id],
      ["delete", id],
      ["create", next],
      ["use", next],
    ]);
  });

  it("refuses a second credential for a URL or a host (credential_conflict), and writes nothing", async () => {
    const { vault, read, environment } = await setup();
    const { vaultId } = await bearer(vault, environment, "ada", ADA_TOKEN);
    // The same URL, normalized: the default port and the case of the host do not make another.
    for (const [name, url] of [
      ["second", URL],
      ["third", "https://MCP.example.com:443/github"],
    ] as const) {
      const refused = await rejection(
        vault.putEnvironmentSecret("ada", name, { type: "headers", url, headers: { "x-api-key": "k" } }, "application"),
      );
      expect(refused.status).toBe(409);
      expect(refused.rejection).toEqual({ code: "credential_conflict", details: { url: URL, existing: "token" } });
    }
    // Another path is another URL.
    await vault.putEnvironmentSecret(
      "ada",
      "other",
      { type: "bearer", url: "https://mcp.example.com/other", value: BAO_TOKEN },
      "application",
    );

    await vault.putEnvironmentSecret(
      "ada",
      "GH_TOKEN",
      { type: "environment_secret", value: "gh-secret-value", allowedHosts: ["api.github.com", "uploads.github.com"] },
      "application",
    );
    const overlap = await rejection(
      vault.putEnvironmentSecret(
        "ada",
        "GITHUB_TOKEN",
        { type: "environment_secret", value: "another-value", allowedHosts: ["UPLOADS.github.com"] } as PutAgentSecretRequest,
        "application",
      ),
    );
    expect(overlap.status).toBe(409);
    expect(overlap.rejection).toEqual({
      code: "credential_conflict",
      details: { host: "uploads.github.com", existing: "GH_TOKEN" },
    });
    // Replacing the one bound to the host is no conflict with itself.
    await vault.putEnvironmentSecret(
      "ada",
      "GH_TOKEN",
      { type: "environment_secret", value: "gh-secret-rotated", allowedHosts: ["uploads.github.com"] },
      "application",
    );
    // Another Agent's vault is another vault.
    await bearer(vault, environment, "bao", BAO_TOKEN);
    expect((await vault.listEnvironmentSecrets("ada")).map((secret) => secret.name)).toEqual([
      "GH_TOKEN",
      "other",
      "token",
    ]);
    expect(
      (await read((t) => t.vaultAudit({ vaultId }))).map((row) => `${row.action}:${row.outcome}`),
    ).toEqual(["create:created", "create:created", "create:created", "create:created", "rotate:rotated"]);
  });

  it("deletes an Agent's vault with its credentials and audits each", async () => {
    const { vault, store, read, environment } = await setup();
    const { vaultId } = await bearer(vault, environment, "ada", ADA_TOKEN);
    const id = await credentialId(read, vaultId, "token");
    await store.tx((t) => vault.deleteEnvironmentVault(t, "ada", "u:ada"));
    expect(await read((t) => t.getVault(vaultId))).toBeUndefined();
    expect(await read((t) => t.getCredential(id))).toBeUndefined();
    const deletes = (await read((t) => t.vaultAudit({ vaultId }))).filter((row) => row.action === "delete");
    expect(deletes.map((row) => [row.credentialId, row.actor, row.target])).toEqual([
      [id, "u:ada", "ada"],
      [null, "u:ada", "ada"],
    ]);
    // A session that names it sends nothing and is refused: its vault is gone.
    expect(await vault.authorize({ sessionId: "s1", environmentId: "ada", url: URL })).toMatchObject({
      status: "refused",
      reason: "vault_missing",
    });
    // Deleting it again is a no-op.
    await store.tx((t) => vault.deleteEnvironmentVault(t, "ada", "u:ada"));
  });

  it("refuses a name its type does not allow, and a reserved variable", async () => {
    const { vault, environment } = await setup();
    await environment("ada");
    expect(
      await status(vault.putEnvironmentSecret("ada", "has space", { type: "bearer", url: URL, value: "t" }, "application")),
    ).toBe(400);
    expect(
      await status(vault.putEnvironmentSecret("ada", "1BAD", { type: "environment_variable", value: "v" }, "application")),
    ).toBe(400);
    expect(
      await status(vault.putEnvironmentSecret("ada", "PATH", { type: "environment_variable", value: "v" }, "application")),
    ).toBe(400);
    expect(await vault.listEnvironmentSecrets("ada")).toEqual([]);
  });
});

describe("VaultService authorize", () => {
  it("leaves unmatched urls and sessions without an Environment unauthenticated", async () => {
    const { vault, read, kekCalls, environment } = await setup();
    const { vaultId } = await bearer(vault, environment, "ada", ADA_TOKEN);
    const id = await credentialId(read, vaultId, "token");
    expect(
      await vault.authorize({ sessionId: "s1", environmentId: "ada", url: "https://mcp.example.com/other" }),
    ).toEqual({
      status: "unauthenticated",
      url: "https://mcp.example.com/other",
      headers: {},
    });
    expect(await vault.authorize({ sessionId: "s1", url: URL })).toEqual({
      status: "unauthenticated",
      url: URL,
      headers: {},
    });
    expect(await vault.authorize({ sessionId: "s1", environmentId: "ada", url: URL })).toEqual({
      status: "authorized",
      url: URL,
      headers: { authorization: `Bearer ${ADA_TOKEN}` },
      source: "session",
      name: "token",
    });
    const uses = (await read((t) => t.vaultAudit())).filter((row) => row.action === "use");
    expect(uses.map((row) => [row.outcome, row.credentialId, row.sessionId])).toEqual([
      ["approved", id, "s1"],
    ]);
    expect(JSON.stringify(uses)).not.toContain("plaintext");
    expect(kekCalls.every((inTx) => !inTx)).toBe(true);
  });

  it("refuses a missing vault and audits the refusal", async () => {
    const { vault, read } = await setup();
    const result = await vault.authorize({ sessionId: "s1", environmentId: "gone", url: URL });
    expect(result).toEqual({
      status: "refused",
      url: URL,
      credentialIds: [],
      reason: "vault_missing",
    });
    expect(await read((t) => t.vaultAudit())).toEqual([
      expect.objectContaining({ action: "use", sessionId: "s1", outcome: "refused" }),
    ]);
  });

  it("refuses a credential whose binding no longer matches its ciphertext", async () => {
    const { vault, read, environment } = await setup();
    const { vaultId } = await bearer(vault, environment, "ada", ADA_TOKEN);
    const id = await credentialId(read, vaultId, "token");
    const other = "https://mcp.example.com/other";
    await read((t) => t.updateCredential(vaultId, id, { bindingJson: JSON.stringify({ url: other }) }));
    const refused = await vault.authorize({ sessionId: "s1", environmentId: "ada", url: other });
    expect(refused).toEqual({
      status: "refused",
      url: other,
      credentialIds: [id],
      reason: "unreadable",
    });
    expect(JSON.stringify(refused)).not.toContain(ADA_TOKEN);
    expect((await read((t) => t.vaultAudit())).at(-1)).toMatchObject({
      action: "use",
      credentialId: id,
      outcome: "refused",
    });
  });
});

describe("VaultService header and gateway credentials", () => {
  const DD_API = "datadog-api-key-plaintext-0f9e8d7c";
  const DD_APP = "datadog-app-key-plaintext-6b5a4f3e";
  const GATEWAY = "https://gateway.example.com/mcp/datadog";

  it("creates, lists and authorizes a header map with via and an identity header, sealed", async () => {
    const { vault, read, environment } = await setup();
    const vaultId = await environment("shared");
    const info = await vault.putEnvironmentSecret(
      "shared",
      "datadog",
      {
        type: "headers",
        url: URL,
        headers: { "DD-API-KEY": DD_API, "DD-APPLICATION-KEY": DD_APP },
        via: GATEWAY,
        identity: { header: "X-User-Id" },
      },
      "application",
    );
    expect(info).toMatchObject({
      name: "datadog",
      type: "headers",
      binding: { url: URL },
      headerNames: ["dd-api-key", "dd-application-key"],
      via: GATEWAY,
      identity: { header: "x-user-id" },
    });
    expect(await vault.listEnvironmentSecrets("shared")).toEqual([info]);
    for (const secret of [DD_API, DD_APP]) {
      expect(JSON.stringify(info)).not.toContain(secret);
      const row = await read((t) => t.credentialByName(vaultId, "datadog"));
      expect(JSON.stringify(row)).not.toContain(secret);
      expect(Buffer.from(row!.ciphertext).includes(Buffer.from(secret))).toBe(false);
    }
    // Matched by the manifest's URL, never by `via`.
    const session = { sessionId: "s1", environmentId: "shared" };
    expect(await vault.authorize({ ...session, url: GATEWAY })).toMatchObject({
      status: "unauthenticated",
    });
    expect(await vault.authorize({ ...session, url: URL })).toEqual({
      status: "authorized",
      url: URL,
      headers: { "dd-api-key": DD_API, "dd-application-key": DD_APP },
      via: GATEWAY,
      identity: { header: "x-user-id" },
      source: "session",
      name: "datadog",
    });
  });

  it("replaces the secret with its routing: via and identity are what the last write sent", async () => {
    const { vault, environment } = await setup();
    await environment("shared");
    const put = (body: Record<string, unknown>) =>
      vault.putEnvironmentSecret(
        "shared",
        "datadog",
        { type: "headers", url: URL, ...body } as PutAgentSecretRequest,
        "application",
      );
    await put({ headers: { "x-api-key": DD_API }, via: GATEWAY, identity: { header: "x-user-id" } });
    const session = { sessionId: "s1", environmentId: "shared", url: URL };
    const kept = await put({
      headers: { "x-api-key": "rotated-api-key-1234", "x-account": "acct-0001" },
      via: GATEWAY,
      identity: { header: "x-user-id" },
    });
    expect(kept).toMatchObject({ via: GATEWAY, identity: { header: "x-user-id" }, headerNames: ["x-api-key", "x-account"] });
    expect(kept.rotatedAt).toBeDefined();
    expect(await vault.authorize(session)).toMatchObject({
      headers: { "x-api-key": "rotated-api-key-1234", "x-account": "acct-0001" },
      via: GATEWAY,
    });
    const moved = await put({ headers: { "x-api-key": "rotated-api-key-5678" }, via: "https://other.example.com/mcp" });
    expect(moved.via).toBe("https://other.example.com/mcp");
    expect(moved.identity).toBeUndefined();
    const direct = await put({ headers: { "x-api-key": "rotated-api-key-9999" } });
    expect(direct.via).toBeUndefined();
    expect(await vault.authorize(session)).toEqual({
      status: "authorized",
      url: URL,
      headers: { "x-api-key": "rotated-api-key-9999" },
      source: "session",
      name: "datadog",
    });
  });

  it("accepts a bearer token with via and an identity header", async () => {
    const { vault, environment } = await setup();
    await bearer(vault, environment, "ada", ADA_TOKEN, "https://mcp.example.com/unused");
    const created = await vault.putEnvironmentSecret(
      "ada",
      "own",
      { type: "bearer", url: URL, value: BAO_TOKEN, via: GATEWAY, identity: { header: "x-user-id" } },
      "application",
    );
    expect(created).toMatchObject({ type: "bearer", via: GATEWAY, identity: { header: "x-user-id" } });
    expect(created.headerNames).toBeUndefined();
    expect(await vault.authorize({ sessionId: "s1", environmentId: "ada", url: URL })).toMatchObject({
      headers: { authorization: `Bearer ${BAO_TOKEN}` },
      via: GATEWAY,
    });
  });

  it("refuses the transport's headers and Nylorun-* in the map and as the identity header", async () => {
    const { vault, environment } = await setup();
    await environment("shared");
    const create = (key: string, auth: Record<string, unknown>) =>
      status(
        vault.putEnvironmentSecret(
          "shared",
          key,
          { type: "headers", url: URL, headers: { "x-api-key": "k" }, ...auth } as PutAgentSecretRequest,
          "application",
        ),
      );
    for (const name of ["Content-Type", "mcp-session-id", "Host", "Nylorun-Session-Id", "idempotency-key"])
      expect(await create(`h-${name}`, { headers: { [name]: "v" } }), name).toBe(400);
    for (const header of ["nylorun-subject", "accept", "x-api-key", "X-API-KEY"])
      expect(await create(`i-${header}`, { identity: { header } }), header).toBe(400);
    expect(
      await status(
        vault.putEnvironmentSecret(
          "shared",
          "b",
          { type: "bearer", url: URL, value: "t", identity: { header: "Authorization" } },
          "application",
        ),
      ),
    ).toBe(400);
    expect(await vault.listEnvironmentSecrets("shared")).toEqual([]);
  });
});

describe("VaultService routing at use (secret-routing)", () => {
  const SLOT_VIA = "https://gateway.test/mcp/slot";
  const OWN_VIA = "http://localhost:4100/mcp/web";
  /** Agent `id`'s applied runtime with secret slot `web` for URL. */
  const applySlot = (store: SessionStore, id: string, slot: Record<string, unknown>) =>
    store.tx((t) =>
      t.updateEnvironment(
        id,
        { applied: { harness: "nylorun", lifecycle: {}, secrets: { web: { type: "headers", url: URL, ...slot } } } as never },
        new Date().toISOString(),
      ),
    );
  const write = (vault: VaultService, id: string, via?: string, viaFromSlot = false) =>
    vault.putEnvironmentSecret(
      id,
      "web",
      { type: "headers", url: URL, headers: { "x-key": "k" }, ...(via === undefined ? {} : { via }) },
      "application",
      viaFromSlot ? { viaFromSlot } : null,
    );

  it("takes the secret's via, else the slot's, else none; the slot's prefix, else the secret's, only with a via", () => {
    const slot = { type: "headers" as const, url: URL, via: SLOT_VIA, toolPrefix: "web-" };
    expect(routingOf({ via: OWN_VIA }, slot)).toEqual({ via: OWN_VIA, toolPrefix: "web-" });
    expect(routingOf({}, slot)).toEqual({ via: SLOT_VIA, toolPrefix: "web-" });
    expect(routingOf({ via: "https://old.test/mcp", viaFrom: "slot" }, slot)).toEqual({ via: SLOT_VIA, toolPrefix: "web-" });
    expect(routingOf({ via: OWN_VIA, toolPrefix: "own-" }, { type: "headers", url: URL })).toEqual({ via: OWN_VIA, toolPrefix: "own-" });
    expect(routingOf({}, { type: "headers", url: URL, toolPrefix: "web-" })).toEqual({});
    expect(routingOf({ via: "https://old.test/mcp", viaFrom: "slot" }, { type: "headers", url: URL })).toEqual({});
    // Without a slot (an Agent whose version declares none), the secret's binding as written.
    expect(routingOf({ via: "https://old.test/mcp", viaFrom: "slot", toolPrefix: "x-" })).toEqual({ via: "https://old.test/mcp", toolPrefix: "x-" });
  });

  it("follows the slot of the version the Agent runs for a via copied from it, and keeps the secret's own", async () => {
    const { vault, store, environment } = await setup();
    await environment("copied");
    await environment("own");
    await applySlot(store, "copied", { via: SLOT_VIA });
    await applySlot(store, "own", { via: SLOT_VIA });
    await write(vault, "copied", SLOT_VIA, true);
    expect(await write(vault, "own", OWN_VIA)).toMatchObject({ via: OWN_VIA });
    // A new version moves the slot's gateway and names the prefix.
    await applySlot(store, "copied", { via: "https://gateway.test/mcp/moved", toolPrefix: "web-" });
    await applySlot(store, "own", { via: "https://gateway.test/mcp/moved", toolPrefix: "web-" });
    expect(await vault.authorize({ environmentId: "copied", url: URL })).toMatchObject({
      status: "authorized",
      via: "https://gateway.test/mcp/moved",
      toolPrefix: "web-",
    });
    expect(await vault.authorize({ environmentId: "own", url: URL })).toMatchObject({ status: "authorized", via: OWN_VIA, toolPrefix: "web-" });
    expect(await vault.getEnvironmentSecret("copied", "web")).toMatchObject({ via: "https://gateway.test/mcp/moved", toolPrefix: "web-" });
    expect(await vault.listEnvironmentSecrets("own")).toEqual([expect.objectContaining({ via: OWN_VIA, toolPrefix: "web-" })]);
    // A version without the slot's via: the copied via goes with it, the secret's own stays.
    await applySlot(store, "copied", { toolPrefix: "web-" });
    await applySlot(store, "own", { toolPrefix: "web-" });
    const copied = await vault.authorize({ environmentId: "copied", url: URL });
    expect(copied).toMatchObject({ status: "authorized" });
    expect(copied).not.toHaveProperty("via");
    expect(copied).not.toHaveProperty("toolPrefix");
    expect(await vault.authorize({ environmentId: "own", url: URL })).toMatchObject({ via: OWN_VIA, toolPrefix: "web-" });
  });

  it("keeps a fork's secret's own via, and gives a via copied from the slot the fork's slot", async () => {
    const { vault, store, environment } = await setup();
    await environment("source");
    await applySlot(store, "source", { via: SLOT_VIA });
    await write(vault, "source", OWN_VIA);
    const slots = { web: { type: "headers", url: URL, via: "https://gateway.test/mcp/fork", toolPrefix: "web-" } };
    const [own] = (await vault.sealEnvironmentSecretCopies("source", "fork-vault", slots)).copies;
    expect(JSON.parse(own!.bindingJson)).toMatchObject({ via: OWN_VIA });
    expect(JSON.parse(own!.bindingJson)).not.toHaveProperty("viaFrom");
    await write(vault, "source", SLOT_VIA, true);
    const [copied] = (await vault.sealEnvironmentSecretCopies("source", "fork-vault", slots)).copies;
    expect(JSON.parse(copied!.bindingJson)).toMatchObject({ via: "https://gateway.test/mcp/fork", viaFrom: "slot" });
  });
});

describe("sessionCredentials identity header", () => {
  it("names a person's session owner, and nobody for an installation session", async () => {
    const { vault, environment } = await setup();
    await environment("shared");
    await vault.putEnvironmentSecret(
      "shared",
      "gateway",
      { type: "bearer", url: URL, value: ADA_TOKEN, via: "https://gateway.example.com/mcp", identity: { header: "X-User-Id" } },
      "application",
    );
    const person = await sessionCredentials(vault, { id: "s1", ownerUserId: "u:ada", environmentId: "shared" }, { url: URL });
    expect(person).toMatchObject({
      status: "authorized",
      headers: { authorization: `Bearer ${ADA_TOKEN}`, "x-user-id": "u:ada" },
      via: "https://gateway.example.com/mcp",
    });
    const scheduled = await sessionCredentials(
      vault,
      { id: "s2", ownerUserId: "installation", environmentId: "shared" },
      { url: URL },
    );
    expect(scheduled.status === "authorized" && scheduled.headers).toEqual({ authorization: `Bearer ${ADA_TOKEN}` });
    // A session that names no Environment sends nothing.
    expect(await sessionCredentials(vault, { id: "s3", ownerUserId: "u:ada" }, { url: URL })).toEqual({
      status: "unauthenticated",
      url: URL,
      headers: {},
    });
  });
});

describe("VaultService host model from the credential provider", () => {
  afterEach(() => useSessionCredentials(false));
  const body = {
    requestId: "provider-1",
    idempotencyKey: "provider-model",
    provider: "custom",
    model: "fixture",
    baseUrl: "https://models.example.test/v1",
    auth: { type: "provider" as const },
  };

  it("takes auth provider only on a Host that asks the provider for sessions' credentials, and stores no key", async () => {
    const { vault } = await setup();
    const refused = await rejection(vault.putHostModel(body));
    expect(refused.status).toBe(400);
    expect(refused.message).toMatch(/NYLORUN_CREDENTIAL_PROVIDER_SESSIONS=on/);
    useSessionCredentials(true);
    expect(await vault.putHostModel({ ...body, requestId: "provider-2" })).toEqual({
      configured: true,
      provider: "custom",
      model: "fixture",
      authType: "provider",
      baseUrl: "https://models.example.test/v1",
    });
  });

  it("reads the key per session from the provider, and refuses when it has none or does not answer", async () => {
    const { vault, store } = await setup();
    useSessionCredentials(true);
    await vault.putHostModel(body);
    const asked: { tenantId: string; sessionId: string; target: SessionCredentialTarget }[] = [];
    const dropped: SessionCredentialTarget[] = [];
    let next: SessionCredential = { status: "found", apiKey: "sk-from-provider" };
    const hostModel = new HostModelVault({
      store,
      kek: () => KEK,
      provider: {
        sessionCredential: async (tenantId, sessionId, target) => {
          asked.push({ tenantId, sessionId, target });
          return next;
        },
        dropSessionCredential: (_tenantId, _sessionId, target) => void dropped.push(target),
      },
    });
    expect(await hostModel.readHostModel("ses_1")).toEqual({
      provider: "custom",
      model: "fixture",
      baseUrl: "https://models.example.test/v1",
      addedInputs: {},
      authType: "provider",
      credential: { type: "api_key", key: "sk-from-provider" },
    });
    expect(asked).toEqual([{ tenantId: store.tenantId, sessionId: "ses_1", target: { kind: "model", provider: "custom" } }]);
    hostModel.dropProviderKey("ses_1", "custom");
    expect(dropped).toEqual([{ kind: "model", provider: "custom" }]);

    next = { status: "none" };
    const none = await hostModel.readHostModel("ses_1").catch((error: unknown) => error);
    expect(none).toBeInstanceOf(ModelCredentialUnavailable);
    expect(none).toMatchObject({ retryable: false, message: expect.stringMatching(/^credential_unavailable: /) });
    next = { status: "unavailable", reason: "timeout" };
    expect(await hostModel.readHostModel("ses_1").catch((error: unknown) => error)).toMatchObject({ retryable: true });
    // A call for no session, or a Runtime that doesn't ask the provider, has no key to read.
    expect(await hostModel.readHostModel().catch((error: unknown) => error)).toBeInstanceOf(ModelCredentialUnavailable);
    const without = new HostModelVault({ store, kek: () => KEK });
    expect(await without.readHostModel("ses_1").catch((error: unknown) => error)).toBeInstanceOf(ModelCredentialUnavailable);
  });
});

describe("VaultService host model", () => {
  it("keeps the host model credential out of Agent vaults and responses", async () => {
    const { vault, hostModel, read } = await setup();
    const secret = "host-model-plaintext-key-77ab";
    expect(await vault.getHostModel()).toEqual({ configured: false });
    expect(await hostModel.readHostModel()).toBeUndefined();
    const body = {
      requestId: "host-1",
      idempotencyKey: "host-model",
      provider: "custom",
      model: "fixture",
      baseUrl: "https://models.example.test/v1",
      auth: { type: "api_key" as const, key: secret },
    };
    const saved = await vault.putHostModel(body);
    expect(saved).toEqual({
      configured: true,
      provider: "custom",
      model: "fixture",
      authType: "api_key",
      baseUrl: "https://models.example.test/v1",
    });
    expect(await vault.putHostModel({ ...body, requestId: "host-2" })).toEqual(saved);
    expect(await status(vault.putHostModel({ ...body, model: "other" }))).toBe(409);
    expect(await hostModel.readHostModel()).toEqual({
      provider: "custom",
      model: "fixture",
      baseUrl: "https://models.example.test/v1",
      addedInputs: {},
      authType: "api_key",
      credential: { type: "api_key", key: secret },
    });
    // The host vault is no Agent's: no secret route and no session reaches it.
    expect(await status(vault.listEnvironmentSecrets("host"))).toBe(404);
    expect(await status(vault.getEnvironmentSecret("host", "custom"))).toBe(404);
    expect(await vault.authorize({ sessionId: "s1", environmentId: "host", url: "https://models.example.test/v1" })).toMatchObject({
      status: "refused",
      reason: "vault_missing",
    });

    const openaiModel =
      hostModelCatalog().providers.find((provider) => provider.id === "openai")
        ?.models[0]?.id ?? "gpt-4o-mini";
    expect(
      await vault.putHostModel({
        requestId: "host-3",
        idempotencyKey: "host-model-openai",
        provider: "openai",
        model: openaiModel,
        auth: { type: "api_key", key: `${secret}-openai` },
      }),
    ).toMatchObject({ configured: true, provider: "openai" });
    const both = await vault.listHostProviders();
    expect(both.providers.map((provider) => [provider.id, provider.active])).toEqual(
      expect.arrayContaining([
        ["custom", false],
        ["openai", true],
      ]),
    );
    expect(JSON.stringify(both)).not.toContain(secret);
    // What each provider's model reads (protocol 12): a custom endpoint text only by default.
    expect(both.providers.find((provider) => provider.id === "custom")?.inputs).toEqual(["text"]);
    expect(both.providers.find((provider) => provider.id === "openai")?.inputs).toContain("text");

    expect(
      await vault.selectHostModel({
        requestId: "host-4",
        idempotencyKey: "host-model-select-custom",
        provider: "custom",
        model: "other-fixture",
        baseUrl: "https://models.example.test/v2",
      }),
    ).toMatchObject({ configured: true, provider: "custom", model: "other-fixture" });
    expect((await hostModel.readHostModel())?.credential).toEqual({
      type: "api_key",
      key: secret,
    });

    await hostModel.updateHostCredential({ type: "api_key", key: `${secret}-new` });
    expect((await hostModel.readHostModel())?.credential).toEqual({
      type: "api_key",
      key: `${secret}-new`,
    });

    const rows = await read((t) => t.credentialsForVault("host"));
    expect(rows.map((row) => row.type)).toEqual(["model", "model"]);
    expect(JSON.stringify(rows)).not.toContain(secret);
    for (const row of rows)
      expect(Buffer.from(row.ciphertext).includes(Buffer.from(secret))).toBe(false);
  });

  it("writes a refreshed credential back to the provider it was read for", async () => {
    const { vault, hostModel } = await setup();
    const openaiModel =
      hostModelCatalog().providers.find((provider) => provider.id === "openai")?.models[0]?.id ?? "gpt-4o-mini";
    await vault.putHostModel({
      requestId: "back-1",
      idempotencyKey: "back-1",
      provider: "openai",
      model: openaiModel,
      auth: { type: "api_key", key: "openai-key" },
    });
    await vault.putHostModel({
      requestId: "back-2",
      idempotencyKey: "back-2",
      provider: "custom",
      model: "fixture",
      baseUrl: "https://models.example.test/v1",
      auth: { type: "api_key", key: "custom-key" },
    });
    // A session's own model on OpenAI, while the Tenant's is the custom endpoint.
    await hostModel.updateHostCredential({ type: "api_key", key: "openai-key-new" }, "openai");
    expect((await hostModel.readHostModel())?.credential).toEqual({ type: "api_key", key: "custom-key" });
    expect(await vault.getHostModel({ provider: "openai", model: openaiModel })).toMatchObject({
      provider: "openai",
      model: openaiModel,
    });
    await vault.selectHostModel({
      requestId: "back-3",
      idempotencyKey: "back-3",
      provider: "openai",
      model: openaiModel,
    });
    expect((await hostModel.readHostModel())?.credential).toEqual({ type: "api_key", key: "openai-key-new" });
    // A session whose provider is not connected uses the Tenant's model.
    expect(await vault.getSessionModel({ provider: "anthropic", model: "x" })).toEqual({
      configured: true,
      source: "tenant",
      provider: "openai",
      model: openaiModel,
      choice: { provider: "anthropic", model: "x" },
    });
  });

  it("keeps a custom endpoint's model settings, also across a model selection", async () => {
    const { vault, hostModel } = await setup();
    const settings = {
      contextWindow: 16_384,
      maxTokens: 2_048,
      reasoning: true,
      compat: { thinkingFormat: "qwen-chat-template" },
    };
    expect(
      await vault.putHostModel({
        requestId: "settings-1",
        idempotencyKey: "settings-1",
        provider: "custom",
        model: "qwen3-8b",
        baseUrl: "http://127.0.0.1:8000/v1",
        settings,
        auth: { type: "api_key", key: "local" },
      }),
    ).toMatchObject({ configured: true, settings });
    expect((await hostModel.readHostModel())?.settings).toEqual(settings);
    await vault.selectHostModel({
      requestId: "settings-2",
      idempotencyKey: "settings-2",
      provider: "custom",
      model: "qwen3-14b",
      baseUrl: "http://127.0.0.1:8000/v1",
    });
    expect(await hostModel.readHostModel()).toMatchObject({ model: "qwen3-14b", settings });
    expect((await vault.listHostProviders()).providers[0]?.settings).toEqual(settings);
  });

  it("checks a custom endpoint's inputs against what an OpenAI-compatible API carries (protocol 12)", async () => {
    const { vault } = await setup();
    const put = (inputs: ("image" | "pdf" | "office" | "audio")[], key: string) =>
      vault.putHostModel({
        requestId: key,
        idempotencyKey: key,
        provider: "custom",
        model: "vision",
        baseUrl: "http://127.0.0.1:8000/v1",
        settings: { inputs },
        auth: { type: "api_key", key: "local" },
      });
    expect(await status(put(["office"], "inputs-1"))).toBe(400);
    expect(await put(["image", "pdf", "audio"], "inputs-2")).toMatchObject({ settings: { inputs: ["image", "pdf", "audio"] } });
    expect((await vault.listHostProviders()).providers[0]?.inputs).toEqual(["text", "image", "pdf", "audio"]);
  });

  it("refuses model settings for a catalog provider", async () => {
    const { vault, hostModel } = await setup();
    const openaiModel =
      hostModelCatalog().providers.find((provider) => provider.id === "openai")
        ?.models[0]?.id ?? "gpt-4o-mini";
    expect(
      await status(
        vault.putHostModel({
          requestId: "settings-3",
          idempotencyKey: "settings-3",
          provider: "openai",
          model: openaiModel,
          settings: { contextWindow: 8_192 },
          auth: { type: "api_key", key: "k" },
        }),
      ),
    ).toBe(400);
  });

  it("validates providers before writing", async () => {
    const { vault, hostModel, read } = await setup();
    expect(
      await status(
        vault.putHostModel({
          requestId: "x",
          idempotencyKey: "x",
          provider: "custom",
          model: "m",
          auth: { type: "api_key", key: "k" },
        }),
      ),
    ).toBe(400);
    expect(
      await status(
        vault.selectHostModel({
          requestId: "y",
          idempotencyKey: "y",
          provider: "custom",
          model: "m",
          baseUrl: "https://models.example.test/v1",
        }),
      ),
    ).toBe(404);
    expect(
      await status(hostModel.updateHostCredential({ type: "api_key", key: "k" })),
    ).toBe(404);
    expect(await read((t) => t.vaultAudit())).toEqual([]);
    expect(await read((t) => t.getVault("host"))).toBeUndefined();
  });
});
