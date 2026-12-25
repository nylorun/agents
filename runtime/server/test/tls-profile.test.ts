/**
 * The TLS profile (`tls-profile.ts`), with real handshakes on loopback: a client that takes
 * Node's defaults after `applyTlsProfile("cnsa")` agrees on the hybrid SecP384r1MLKEM1024 with a
 * server that offers it, falls back to P-384 with a classical one, and refuses a server that has
 * none of its groups or suites. `default` (the Host tuning's `tls.profile`) leaves Node's defaults.
 */
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import tls from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCertificateAuthority, issueLeafCertificate, leafKeyPair } from "../src/keys/x509.js";
import { applyTlsProfile, CNSA_TLS } from "../src/shared/tls-profile.js";
import { DEFAULT_HOST_TUNING, hostTuningOf } from "../src/tuning.js";

const NODE_DEFAULTS = {
  ecdhCurve: tls.DEFAULT_ECDH_CURVE,
  minVersion: tls.DEFAULT_MIN_VERSION,
  ciphers: tls.DEFAULT_CIPHERS,
};

const authority = createCertificateAuthority({ commonName: "TLS profile test CA" });
const leaf = leafKeyPair();
const cert = issueLeafCertificate({ authority, host: "profile.test", publicKey: leaf.publicKey });

interface Handshake {
  readonly protocol: string | null;
  readonly cipher: string;
  readonly group: string | undefined;
}

/** One handshake from a client with Node's current defaults to a server with `server`'s options. */
async function handshake(server: tls.TlsOptions): Promise<Handshake> {
  const listener = tls.createServer({ key: leaf.privateKey, cert, ...server }, (socket) => socket.end("ok"));
  listener.on("tlsClientError", () => undefined);
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  try {
    const { port } = listener.address() as AddressInfo;
    const client = tls.connect({ host: "127.0.0.1", port, servername: "profile.test", ca: authority.certificate });
    try {
      await once(client, "secureConnect");
      return {
        protocol: client.getProtocol(),
        cipher: client.getCipher().standardName,
        group: client.getEphemeralKeyInfo()?.name,
      };
    } finally {
      client.destroy();
    }
  } finally {
    listener.close();
  }
}

describe("the cnsa TLS profile", () => {
  beforeAll(() => applyTlsProfile("cnsa"));
  afterAll(() => {
    tls.DEFAULT_ECDH_CURVE = NODE_DEFAULTS.ecdhCurve;
    tls.DEFAULT_MIN_VERSION = NODE_DEFAULTS.minVersion;
    tls.DEFAULT_CIPHERS = NODE_DEFAULTS.ciphers;
  });

  it("sets Node's TLS defaults", () => {
    expect(tls.DEFAULT_ECDH_CURVE).toBe("SecP384r1MLKEM1024:X25519MLKEM768:P-384");
    expect(tls.DEFAULT_MIN_VERSION).toBe("TLSv1.2");
    expect(tls.DEFAULT_CIPHERS).toBe(CNSA_TLS.ciphers);
  });

  it("agrees on SecP384r1MLKEM1024 with a server that offers it", async () => {
    expect(await handshake({ ecdhCurve: "SecP384r1MLKEM1024", minVersion: "TLSv1.3" })).toEqual({
      protocol: "TLSv1.3",
      cipher: "TLS_AES_256_GCM_SHA384",
      group: "SecP384r1MLKEM1024",
    });
  });

  it("prefers SecP384r1MLKEM1024 when a server offers both hybrids", async () => {
    // The server takes its own order unless told to honor the client's; both lead with it here.
    expect((await handshake({ ecdhCurve: CNSA_TLS.ecdhCurve })).group).toBe("SecP384r1MLKEM1024");
  });

  it("falls back to P-384 with a classical server", async () => {
    expect(await handshake({ ecdhCurve: "P-384:P-256:X25519" })).toEqual({
      protocol: "TLSv1.3",
      cipher: "TLS_AES_256_GCM_SHA384",
      group: "secp384r1",
    });
  });

  it("takes TLS 1.2 with an ECDHE AES-256-GCM-SHA384 suite", async () => {
    expect(await handshake({ ecdhCurve: "P-384", maxVersion: "TLSv1.2" })).toEqual({
      protocol: "TLSv1.2",
      cipher: "TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384",
      group: "secp384r1",
    });
  });

  it("refuses a server with none of its groups or suites", async () => {
    await expect(handshake({ ecdhCurve: "X25519:P-256" })).rejects.toThrow();
    await expect(
      handshake({ maxVersion: "TLSv1.2", ciphers: "ECDHE-ECDSA-AES128-GCM-SHA256" }),
    ).rejects.toThrow();
    await expect(handshake({ ciphers: "TLS_AES_128_GCM_SHA256", minVersion: "TLSv1.3" })).rejects.toThrow();
  });
});

describe("choosing the profile", () => {
  it("is the Host tuning's tls.profile: cnsa unless it says default", () => {
    expect(DEFAULT_HOST_TUNING.tls.profile).toBe("cnsa");
    expect(hostTuningOf({ tls: { profile: "default" } }).tls.profile).toBe("default");
    expect(() => hostTuningOf({ tls: { profile: "fips" } })).toThrow(/tls\.profile/);
  });

  it("leaves Node's defaults with default", () => {
    const before = { curve: tls.DEFAULT_ECDH_CURVE, min: tls.DEFAULT_MIN_VERSION, ciphers: tls.DEFAULT_CIPHERS };
    applyTlsProfile("default");
    expect({ curve: tls.DEFAULT_ECDH_CURVE, min: tls.DEFAULT_MIN_VERSION, ciphers: tls.DEFAULT_CIPHERS }).toEqual(before);
  });
});
