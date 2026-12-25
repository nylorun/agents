/**
 * The TLS of the Runtime's requests to developer URLs (`guardedFetch`): webhook receivers, A2A
 * push URLs, remote MCP servers and fetched files are hosts a developer chose, so they get the
 * `compatible` profile (the Host tuning's `tls.outboundProfile`) whatever the process defaults
 * (`tls.profile`) are. A server with only X25519 or P-256 is reached; `cnsa` refuses it.
 *
 * The servers' certificates are not trusted here, so a request that got through the handshake
 * fails on the certificate instead: that is how these tests tell the two apart.
 */
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import tls from "node:tls";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCertificateAuthority, issueLeafCertificate, leafKeyPair } from "../src/keys/x509.js";
import { guardedFetch } from "../src/shared/outbound.js";
import { applyTlsProfile, COMPATIBLE_TLS } from "../src/shared/tls-profile.js";
import { DEFAULT_HOST_TUNING, hostTuningOf, useHostTuning } from "../src/tuning.js";

const NODE_DEFAULTS = {
  ecdhCurve: tls.DEFAULT_ECDH_CURVE,
  minVersion: tls.DEFAULT_MIN_VERSION,
  ciphers: tls.DEFAULT_CIPHERS,
};

const authority = createCertificateAuthority({ commonName: "Outbound TLS test CA" });
const leaf = leafKeyPair();
const cert = issueLeafCertificate({ authority, host: "outbound.test", publicKey: leaf.publicKey });

const listeners: tls.Server[] = [];
afterEach(() => {
  for (const listener of listeners.splice(0)) listener.close();
  useHostTuning(DEFAULT_HOST_TUNING);
});

/** An HTTPS server with `options`' groups and suites; its port. */
async function serve(options: tls.TlsOptions): Promise<number> {
  const listener = tls.createServer({ key: leaf.privateKey, cert, ...options }, (socket) =>
    socket.end("HTTP/1.1 204 No Content\r\nconnection: close\r\n\r\n"),
  );
  listener.on("tlsClientError", () => undefined);
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  listeners.push(listener);
  return (listener.address() as AddressInfo).port;
}

const BOUNDED = { maxResponseBytes: 1024, timeoutMs: 5_000 };
const UNTRUSTED = /CERT|UNABLE_TO_VERIFY|SELF_SIGNED/;

async function failure(port: number): Promise<{ code?: string }> {
  try {
    await guardedFetch({ privateAddresses: "allow" }, BOUNDED)(`https://localhost:${port}/hook`, { method: "POST", body: "{}" });
  } catch (error) {
    return error as { code?: string };
  }
  throw new Error("the request was expected to fail");
}

describe("TLS to developer URLs", () => {
  beforeAll(() => applyTlsProfile("cnsa"));
  afterAll(() => {
    tls.DEFAULT_ECDH_CURVE = NODE_DEFAULTS.ecdhCurve;
    tls.DEFAULT_MIN_VERSION = NODE_DEFAULTS.minVersion;
    tls.DEFAULT_CIPHERS = NODE_DEFAULTS.ciphers;
  });

  it("reaches a server with only X25519 and P-256 under the cnsa process profile", async () => {
    const port = await serve({ ecdhCurve: "X25519:P-256" });
    expect((await failure(port)).code).toMatch(UNTRUSTED);
  });

  it("reaches a TLS 1.2 server with only P-256 and AES-128-GCM", async () => {
    const port = await serve({ ecdhCurve: "P-256", maxVersion: "TLSv1.2", ciphers: "ECDHE-ECDSA-AES128-GCM-SHA256" });
    expect((await failure(port)).code).toMatch(UNTRUSTED);
  });

  it("still refuses TLS 1.1 and CBC suites", async () => {
    const port = await serve({ ecdhCurve: "P-256", maxVersion: "TLSv1.2", ciphers: "ECDHE-ECDSA-AES128-SHA" });
    expect((await failure(port)).code).not.toMatch(UNTRUSTED);
  });

  it("refuses such a server when the Host sets tls.outboundProfile cnsa", async () => {
    useHostTuning(hostTuningOf({ tls: { outboundProfile: "cnsa" } }));
    const port = await serve({ ecdhCurve: "X25519:P-256" });
    expect((await failure(port)).code).not.toMatch(UNTRUSTED);
  });

  it("offers the post-quantum and P-384 groups first", () => {
    expect(COMPATIBLE_TLS.ecdhCurve.startsWith("SecP384r1MLKEM1024:X25519MLKEM768:P-384:")).toBe(true);
    expect(DEFAULT_HOST_TUNING.tls.outboundProfile).toBe("compatible");
  });
});
