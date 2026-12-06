/**
 * The egress CA in keys: created once per Tenant under a lock, its key sealed with the
 * vault key in the Tenant's settings, the same CA for every process; leaves for the caller's key.
 */
import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EgressAuthority } from "../../src/keys/egress-ca.js";
import { leafKeyPair } from "../../src/keys/x509.js";
import { createTestSessionStore } from "../support/store.js";

const KEK = Buffer.alloc(32, 3);

/** A P-256 CA, as Runtimes before P-384 made it (OpenSSL, ecdsa-with-SHA256). */
const P256_CA = `-----BEGIN CERTIFICATE-----
MIIBwDCCAWegAwIBAgIUGHEkfCHhKbGi8gMZ/h2u/tUz0F0wCgYIKoZIzj0EAwIw
LjEQMA4GA1UECgwHTnlsb3J1bjEaMBgGA1UEAwwRTnlsb3J1biBlZ3Jlc3MgQ0Ew
HhcNMjYxMjA2MTgwNTAzWhcNMzYxMjAzMTgwNTAzWjAuMRAwDgYDVQQKDAdOeWxv
cnVuMRowGAYDVQQDDBFOeWxvcnVuIGVncmVzcyBDQTBZMBMGByqGSM49AgEGCCqG
SM49AwEHA0IABDXqq742nXxV2PlbGQQefdeymvhtveGTUSX/6S8ez6bBJQCt/EiJ
mjPfy7HXqtM7nQuAzQhwijR9V+FESuxiUkOjYzBhMB0GA1UdDgQWBBSGvPwWvu/e
m4+zRSHrRQPo019KPDAfBgNVHSMEGDAWgBSGvPwWvu/em4+zRSHrRQPo019KPDAP
BgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjAKBggqhkjOPQQDAgNHADBE
AiAEymy4G4l2zHQVG8bES2FGaEC0WSujCVLpANScLddXJgIgHoSx9r8lrsnAzhlo
hblR2NnfhakIhcA8ZUU+c20Ibow=
-----END CERTIFICATE-----
`;

describe("the egress CA", () => {
  it("is created once, concurrently too, and shared by every process of the Tenant", async () => {
    const store = await createTestSessionStore();
    const first = new EgressAuthority(store, () => KEK);
    const second = new EgressAuthority(store, () => KEK);
    const [a, b] = await Promise.all([first.certificate(), second.certificate()]);
    expect(a).toBe(b);
    expect(new X509Certificate(a).ca).toBe(true);
    const stored = await store.tx((t) => t.getSetting("egress.ca"));
    expect(stored).toContain("BEGIN CERTIFICATE");
    expect(stored).not.toContain("PRIVATE KEY");
    const pair = leafKeyPair();
    const leaf = new X509Certificate(await new EgressAuthority(store, () => KEK).signLeaf("api.github.com", pair.publicKey));
    expect(leaf.checkIssued(new X509Certificate(a))).toBe(true);
    expect(leaf.subjectAltName).toBe("DNS:api.github.com");
  });

  it("reissues a stored P-256 CA as P-384", async () => {
    const store = await createTestSessionStore();
    await store.tx((t) =>
      t.putSetting(
        "egress.ca",
        JSON.stringify({ certificate: P256_CA, kekId: "old", nonce: "", ciphertext: "", wrappedDek: "" }),
      ),
    );
    const [a, b] = await Promise.all([
      new EgressAuthority(store, () => KEK).certificate(),
      new EgressAuthority(store, () => KEK).certificate(),
    ]);
    expect(a).toBe(b);
    expect(a).not.toBe(P256_CA);
    expect(new X509Certificate(a).publicKey.asymmetricKeyDetails?.namedCurve).toBe("secp384r1");
    expect(JSON.parse((await store.tx((t) => t.getSetting("egress.ca")))!).certificate).toBe(a);
    const leaf = new X509Certificate(await new EgressAuthority(store, () => KEK).signLeaf("api.github.com", leafKeyPair().publicKey));
    expect(leaf.verify(new X509Certificate(a).publicKey)).toBe(true);
  });

  it("cannot be used with another vault key", async () => {
    const store = await createTestSessionStore();
    await new EgressAuthority(store, () => KEK).certificate();
    await expect(new EgressAuthority(store, () => Buffer.alloc(32, 4)).certificate()).rejects.toThrow();
  });
});
