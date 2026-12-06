/**
 * Signing key algorithms (`tenant/signing-keys.ts`): new keys are ES384, and a Tenant whose keys
 * are ES256 moves to ES384 on the next signing. The ES256 key it signed with verifies as
 * `previous`; its ES256 standby, which never signed, is revoked. A `previous` key that may still
 * verify live tokens holds the move until it ages out.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decodeProtectedHeader, exportJWK, exportPKCS8, generateKeyPair, SignJWT } from "jose";
import { newSigningKeyId, newTenantId } from "@nylorun/core/compatibility";
import { tenantTokenIssuer } from "@nylorun/core/contracts";
import { inProcessKeys } from "../../src/keys/keys.js";
import type { SessionStore } from "../../src/store/types.js";
import type { SigningKeyRow } from "../../src/store/postgres/schema.js";
import { RUN_TOKEN_AUD, RUN_TOKEN_TYP, verifyRunToken } from "../../src/tenant/run-token.js";
import { SigningKeys } from "../../src/tenant/signing-keys.js";
import { encryptSecret } from "../../src/vault/crypto.js";
import type { VaultService } from "../../src/vault/service.js";
import { createTestSessionStore } from "../support/store.js";

interface Fixture {
  readonly tenantId: string;
  readonly store: SessionStore;
  readonly kek: Buffer;
  readonly keys: ReturnType<typeof inProcessKeys>;
}

async function fixture(): Promise<Fixture> {
  const tenantId = newTenantId();
  const store = await createTestSessionStore(tenantId);
  const kek = randomBytes(32);
  const keys = inProcessKeys({
    store,
    vault: undefined as unknown as VaultService,
    signingKeys: new SigningKeys({ tenantId, kek: () => kek }),
    kek: () => kek,
  });
  return { tenantId, store, kek, keys };
}

/** An ES256 key row as Runtimes before ES384 made them; with its private key, to sign with. */
async function es256Key(
  f: Fixture,
  state: SigningKeyRow["state"],
  times: { createdAt?: string; retiredAt?: string } = {},
): Promise<{ row: SigningKeyRow; sign(claims: Record<string, unknown>): Promise<string> }> {
  const id = newSigningKeyId();
  const pair = await generateKeyPair("ES256", { extractable: true });
  const jwk = await exportJWK(pair.publicKey);
  const sealed = encryptSecret(
    f.kek,
    Buffer.from(`nylorun.signing-key:${f.tenantId}:${id}`),
    Buffer.from(await exportPKCS8(pair.privateKey), "utf8"),
  );
  const createdAt = times.createdAt ?? new Date().toISOString();
  const row = {
    id,
    state,
    alg: "ES256",
    publicJwk: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }),
    createdAt,
    activatedAt: state === "standby" ? null : createdAt,
    retiredAt: times.retiredAt ?? null,
    revokedAt: null,
    kekId: sealed.kekId,
    nonce: sealed.nonce,
    ciphertext: sealed.ciphertext,
    wrappedDek: sealed.wrappedDek,
  } as SigningKeyRow;
  await f.store.tx((t) => t.insertSigningKey(row));
  return {
    row,
    sign: (claims) =>
      new SignJWT(claims).setProtectedHeader({ alg: "ES256", typ: RUN_TOKEN_TYP, kid: id }).sign(pair.privateKey),
  };
}

function runClaims(tenantId: string): Record<string, unknown> {
  const iat = Math.floor(Date.now() / 1000);
  return {
    iss: tenantTokenIssuer(tenantId),
    aud: RUN_TOKEN_AUD,
    sub: "session-x",
    trn: "turn-1",
    agt: "bot",
    epc: 1,
    iat,
    exp: iat + 60,
    jti: "j",
  };
}

const states = async (store: SessionStore) =>
  (await store.tx((t) => t.signingKeys())).map((row) => ({ id: row.id, state: row.state, alg: row.alg }));

describe("signing key algorithms", () => {
  it("makes new keys ES384 on P-384", async () => {
    const f = await fixture();
    const { token } = await f.keys.sign({ typ: RUN_TOKEN_TYP, claims: runClaims(f.tenantId) });
    expect(decodeProtectedHeader(token)).toMatchObject({ alg: "ES384", typ: RUN_TOKEN_TYP });
    const rows = await f.store.tx((t) => t.signingKeys());
    expect(rows.map((row) => row.alg)).toEqual(["ES384", "ES384"]);
    for (const row of rows) expect(JSON.parse(row.publicJwk)).toMatchObject({ kty: "EC", crv: "P-384" });
    expect(await verifyRunToken(f.store, f.tenantId, token)).toMatchObject({ ok: true });
  });

  it("moves an ES256 Tenant to ES384, and its ES256 key still verifies what it signed", async () => {
    const f = await fixture();
    const current = await es256Key(f, "current");
    const standby = await es256Key(f, "standby");
    const before = await current.sign(runClaims(f.tenantId));
    expect(await verifyRunToken(f.store, f.tenantId, before)).toMatchObject({ ok: true });

    const { token, keyId } = await f.keys.sign({ typ: RUN_TOKEN_TYP, claims: runClaims(f.tenantId) });
    expect(decodeProtectedHeader(token).alg).toBe("ES384");
    const after = await states(f.store);
    expect(after).toEqual(
      expect.arrayContaining([
        { id: current.row.id, state: "previous", alg: "ES256" },
        { id: standby.row.id, state: "revoked", alg: "ES256" },
        { id: keyId, state: "current", alg: "ES384" },
        expect.objectContaining({ state: "standby", alg: "ES384" }),
      ]),
    );
    expect(after).toHaveLength(4);
    expect(await verifyRunToken(f.store, f.tenantId, token)).toMatchObject({ ok: true });
    expect(await verifyRunToken(f.store, f.tenantId, before)).toMatchObject({ ok: true });
    // A token naming the other algorithm than its key's is refused.
    const forged = `${Buffer.from(JSON.stringify({ alg: "ES256", typ: RUN_TOKEN_TYP, kid: keyId })).toString("base64url")}.${token.split(".").slice(1).join(".")}`;
    expect(await verifyRunToken(f.store, f.tenantId, forged)).toMatchObject({ ok: false });

    const [event] = await f.store.tx((t) => t.tenantEvents({ limit: 1, types: ["signing_key.rotated"] }));
    expect(event).toMatchObject({
      source: "runtime",
      payload: { current: keyId, previous: current.row.id, force: false },
    });
  });

  it("waits for a previous key that may still verify live tokens", async () => {
    const f = await fixture();
    const recent = new Date().toISOString();
    const previous = await es256Key(f, "previous", { retiredAt: recent });
    const current = await es256Key(f, "current");
    await es256Key(f, "standby");
    const { token, keyId } = await f.keys.sign({ typ: RUN_TOKEN_TYP, claims: runClaims(f.tenantId) });
    // The ES256 key signs until the previous one ages out; the standby is ES384 already.
    expect(decodeProtectedHeader(token).alg).toBe("ES256");
    expect(keyId).toBe(current.row.id);
    const rows = await states(f.store);
    expect(rows.find((row) => row.state === "previous")?.id).toBe(previous.row.id);
    expect(rows.find((row) => row.state === "standby")?.alg).toBe("ES384");
  });

  it("revokes a previous key that aged out when it moves to ES384", async () => {
    const f = await fixture();
    const old = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const previous = await es256Key(f, "previous", { createdAt: old, retiredAt: old });
    const current = await es256Key(f, "current");
    await es256Key(f, "standby");
    const { token } = await f.keys.sign({ typ: RUN_TOKEN_TYP, claims: runClaims(f.tenantId) });
    expect(decodeProtectedHeader(token).alg).toBe("ES384");
    const rows = await states(f.store);
    expect(rows.find((row) => row.id === previous.row.id)?.state).toBe("revoked");
    expect(rows.find((row) => row.id === current.row.id)?.state).toBe("previous");
  });
});
