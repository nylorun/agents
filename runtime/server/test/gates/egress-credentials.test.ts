/**
 * egress-gate's credential path (`gates/egress-credentials.ts`): for a host an
 * `environment_secret` is bound to, the gate terminates TLS with a leaf the egress CA signed and
 * sets the credential's header on every request, read afresh each time; every other host stays
 * an opaque tunnel. The upstream is a local HTTPS server with its own test CA; every name
 * "resolves" to it.
 */
import { once } from "node:events";
import { Agent, createServer as createHttpsServer, request, type Server as HttpsServer } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import { connect, createServer as createTcpServer, type Server as TcpServer, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { EgressCredentialRelease, EgressCredentials } from "../../src/gates/egress-credentials.js";
import {
  isEgressBlocked,
  startEgressGate,
  type EgressConnection,
  type EgressGate,
  type EgressRecord,
} from "../../src/gates/egress.js";
import { createCertificateAuthority, issueLeafCertificate, leafKeyPair } from "../../src/keys/x509.js";
import { mintEgressToken, verifyEgressToken, type EgressTokenKeyCache } from "../../src/sandbox/egress-token.js";
import { runFixture, type RunFixture } from "../support/run-tokens.js";
import { clientHelloFor } from "../support/tls-hello.js";

const egressCa = createCertificateAuthority({ commonName: "Nylorun egress CA (test)" });
const upstreamCa = createCertificateAuthority({ commonName: "Upstream CA (test)" });

let runs: RunFixture;
let upstream: HttpsServer;
let upstreamPort: number;
let echo: TcpServer;
let echoPort: number;
/** What the upstream server received, in order. */
const received: { host: string | undefined; url: string | undefined; headers: IncomingHttpHeaders; body: string }[] = [];

const logs: { message: string; fields?: Record<string, unknown> }[] = [];
const logger = {
  info: (message: string, fields?: Record<string, unknown>) => logs.push({ message, ...(fields ? { fields } : {}) }),
  warn: (message: string, fields?: Record<string, unknown>) => logs.push({ message, ...(fields ? { fields } : {}) }),
  error: (message: string, fields?: Record<string, unknown>) => logs.push({ message, ...(fields ? { fields } : {}) }),
};

/** Host → what the vault answers for it now; a host absent here is not bound. */
const vault = new Map<string, EgressCredentialRelease>();
let releases = 0;
const credentials = (overrides: Partial<EgressCredentials> = {}): EgressCredentials => ({
  bound: async (_sandboxId, host) => vault.has(host),
  async release(_sandboxId, host) {
    releases += 1;
    return vault.get(host) ?? { status: "none" };
  },
  async leaf(host) {
    const pair = leafKeyPair();
    return { key: pair.privateKey, cert: issueLeafCertificate({ authority: egressCa, host, publicKey: pair.publicKey }) };
  },
  upstreamCa: upstreamCa.certificate,
  upstreamPort,
  ...overrides,
});

const gates: EgressGate[] = [];
async function gate(overrides: Partial<EgressCredentials> = {}, record?: EgressRecord): Promise<EgressGate> {
  const keys: EgressTokenKeyCache = new Map();
  const started = await startEgressGate({
    listen: { host: "127.0.0.1", port: 0 },
    logger,
    verify: (raw) => verifyEgressToken(runs.store, runs.tenantId, raw, keys),
    sandboxes: { live: async () => ({ epoch: 1, allow: ["api.bound.test", "plain.test"] }) },
    cacheMs: 0,
    lookup: async () => [{ address: "127.0.0.1", family: 4 }],
    blocked: (address) => address !== "127.0.0.1" && isEgressBlocked(address),
    dial: (address) => connect({ host: address, port: echoPort }),
    credentials: credentials(overrides),
    ...(record ? { record } : {}),
  });
  gates.push(started);
  return started;
}

const sockets: Socket[] = [];
/** Opens a CONNECT tunnel to `target` and answers the gate's status and the socket. */
/** Reads exactly `count` bytes from `socket`. */
function readBytes(socket: Socket, count: number): Promise<Buffer> {
  return new Promise((resolve) => {
    let got = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      got = Buffer.concat([got, chunk]);
      if (got.length >= count) {
        socket.off("data", onData);
        resolve(got);
      }
    };
    socket.on("data", onData);
  });
}

async function connectThrough(proxy: EgressGate, target: string): Promise<{ status: number; socket: Socket }> {
  const raw = (await mintEgressToken({ keys: runs.keys }, { tenantId: runs.tenantId, sandboxId: "sbx_1", epoch: 1, podUid: "pod-1" })).token;
  const socket = connect({ host: "127.0.0.1", port: Number(new URL(proxy.url).port) });
  sockets.push(socket);
  socket.write(
    `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Basic ${Buffer.from(`nylorun:${raw}`).toString("base64")}\r\n\r\n`,
  );
  let buffer = "";
  for (;;) {
    const [chunk] = (await once(socket, "data")) as [Buffer];
    buffer += chunk.toString("latin1");
    if (buffer.includes("\r\n\r\n")) break;
  }
  return { status: Number(/^HTTP\/1\.1 (\d{3})/.exec(buffer)?.[1]), socket };
}

/** TLS over the tunnel, trusting only the egress CA, as a pod's CLI does with its bundle. */
async function tlsThrough(socket: Socket, host: string): Promise<TLSSocket> {
  const secure = tlsConnect({ socket, servername: host, ca: egressCa.certificate, ALPNProtocols: ["h2", "http/1.1"] });
  await once(secure, "secureConnect");
  return secure;
}

/** Requests over `secure` only, kept alive between them as a CLI's client does. */
const agents = new WeakMap<TLSSocket, Agent>();
function agentOf(secure: TLSSocket): Agent {
  let agent = agents.get(secure);
  if (!agent) {
    agent = new Agent({ keepAlive: true, maxSockets: 1 });
    agent.createConnection = () => secure;
    agents.set(secure, agent);
  }
  return agent;
}

/** One request on `secure`, answering the status and the body. */
function get(secure: TLSSocket, host: string, headers: Record<string, string>, body?: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      { host, path: "/user", method: body ? "POST" : "GET", headers: { host, ...headers }, agent: agentOf(secure) },
      (res) => {
        let text = "";
        res.on("data", (chunk: Buffer) => (text += chunk.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

beforeAll(async () => {
  runs = await runFixture();
  const pair = leafKeyPair();
  upstream = createHttpsServer(
    { key: pair.privateKey, cert: issueLeafCertificate({ authority: upstreamCa, host: "api.bound.test", publicKey: pair.publicKey }) },
    (req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        received.push({ host: req.headers.host, url: req.url, headers: req.headers, body });
        res.setHeader("x-upstream", "yes");
        res.end(`hello ${req.method}`);
      });
    },
  );
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  upstreamPort = (upstream.address() as { port: number }).port;
  echo = createTcpServer((socket) => socket.pipe(socket));
  echo.listen(0, "127.0.0.1");
  await once(echo, "listening");
  echoPort = (echo.address() as { port: number }).port;
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(gates.splice(0).map((started) => started.close()));
  vault.clear();
  received.length = 0;
  logs.length = 0;
  releases = 0;
});

afterAll(async () => {
  upstream.close();
  echo.close();
});

describe("egress-gate credentials", () => {
  it("sets the bound credential's header on every request, replacing the sentinel, and reads it afresh", async () => {
    vault.set("api.bound.test", { status: "released", header: "Authorization", value: "Bearer real-1", credentialId: "cred_1" });
    const proxy = await gate();
    const { status, socket } = await connectThrough(proxy, "api.bound.test:443");
    expect(status).toBe(200);
    const secure = await tlsThrough(socket, "api.bound.test");
    expect(secure.authorized).toBe(true);
    expect(secure.alpnProtocol).toBe("http/1.1");
    const first = await get(secure, "api.bound.test", { authorization: "Bearer nylorun_managed", "x-tool": "gh" });
    expect(first).toEqual({ status: 200, body: "hello GET" });
    // Rotated between two requests on one connection: the next request carries the new value.
    vault.set("api.bound.test", { status: "released", header: "Authorization", value: "Bearer real-2", credentialId: "cred_1" });
    expect(await get(secure, "api.bound.test", { Authorization: "token nylorun_managed" }, "payload")).toEqual({
      status: 200,
      body: "hello POST",
    });
    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({ host: "api.bound.test", url: "/user", headers: { authorization: "Bearer real-1", "x-tool": "gh" } });
    expect(received[1]).toMatchObject({ headers: { authorization: "Bearer real-2" }, body: "payload" });
    for (const request of received) expect(request.headers["proxy-authorization"]).toBeUndefined();
    expect(releases).toBe(2);
    expect(JSON.stringify(logs)).not.toContain("real-");
  });

  it("terminates with TLS 1.3 only", async () => {
    vault.set("api.bound.test", { status: "released", header: "Authorization", value: "Bearer real-1", credentialId: "cred_1" });
    const proxy = await gate();
    const secure = await tlsThrough((await connectThrough(proxy, "api.bound.test:443")).socket, "api.bound.test");
    expect(secure.getProtocol()).toBe("TLSv1.3");
    secure.destroy();
    const { socket } = await connectThrough(proxy, "api.bound.test:443");
    const old = tlsConnect({ socket, servername: "api.bound.test", ca: egressCa.certificate, maxVersion: "TLSv1.2" });
    await expect(once(old, "secureConnect")).rejects.toThrow();
  });

  it("sets any header the credential names, with no tool-specific code", async () => {
    vault.set("api.bound.test", { status: "released", header: "PRIVATE-TOKEN", value: "glpat-secret", credentialId: "cred_2" });
    const proxy = await gate();
    const secure = await tlsThrough((await connectThrough(proxy, "api.bound.test:443")).socket, "api.bound.test");
    await get(secure, "api.bound.test", { "private-token": "nylorun_managed", authorization: "Basic keep" });
    expect(received[0]!.headers).toMatchObject({ "private-token": "glpat-secret", authorization: "Basic keep" });
  });

  it("sets the value in the header the client sent the sentinel in, whatever header the credential names", async () => {
    vault.set("api.bound.test", { status: "released", header: "Authorization", value: "Bearer AIza-real", credentialId: "cred_3" });
    const sent: (string | undefined)[] = [];
    const proxy = await gate({
      async release(_sandboxId, _host, _headers, header) {
        sent.push(header);
        // The vault makes the value for the header it is asked for (`injectValueFor`).
        return header === "x-goog-api-key"
          ? { status: "released", header, value: "AIza-real", credentialId: "cred_3" }
          : { status: "released", header: "Authorization", value: "Bearer AIza-real", credentialId: "cred_3" };
      },
    });
    const secure = await tlsThrough((await connectThrough(proxy, "api.bound.test:443")).socket, "api.bound.test");
    await get(secure, "api.bound.test", { "x-goog-api-key": "nylorun_managed" });
    await get(secure, "api.bound.test", {});
    expect(sent).toEqual(["x-goog-api-key", undefined]);
    expect(received[0]!.headers).toMatchObject({ "x-goog-api-key": "AIza-real" });
    expect(received[0]!.headers.authorization).toBeUndefined();
    expect(received[1]!.headers).toMatchObject({ authorization: "Bearer AIza-real" });
  });

  it("keeps a host no credential is bound to an opaque tunnel", async () => {
    const proxy = await gate();
    const { status, socket } = await connectThrough(proxy, "plain.test:443");
    expect(status).toBe(200);
    // A TLS client's hello naming the host (the gate checks it), then any bytes:
    // the tunnel carries both untouched.
    const sent = Buffer.concat([await clientHelloFor("plain.test"), Buffer.from("opaque bytes")]);
    socket.write(sent);
    expect((await readBytes(socket, sent.length)).equals(sent)).toBe(true);
    expect(releases).toBe(0);
  });

  it("answers 502 when the vault refuses the release, and logs only the reason", async () => {
    vault.set("api.bound.test", { status: "refused", reason: "ambiguous" });
    const proxy = await gate();
    const secure = await tlsThrough((await connectThrough(proxy, "api.bound.test:443")).socket, "api.bound.test");
    const answer = await get(secure, "api.bound.test", {});
    expect(answer.status).toBe(502);
    expect(received).toHaveLength(0);
    expect(logs).toContainEqual({
      message: "egress_credential_refused",
      fields: { status: 502, reason: "ambiguous", sandboxId: "sbx_1", host: "api.bound.test" },
    });
  });

  it("verifies the upstream's certificate: one the public roots do not sign is refused", async () => {
    vault.set("api.bound.test", { status: "released", header: "Authorization", value: "Bearer real", credentialId: "cred_1" });
    const proxy = await gate({ upstreamCa: undefined });
    const secure = await tlsThrough((await connectThrough(proxy, "api.bound.test:443")).socket, "api.bound.test");
    expect((await get(secure, "api.bound.test", {})).status).toBe(502);
    expect(received).toHaveLength(0);
    expect(logs.some((entry) => entry.message === "egress_upstream_failed")).toBe(true);
  });

  it("tunnels port 80 of a bound host: no credential leaves over plain HTTP", async () => {
    vault.set("api.bound.test", { status: "released", header: "Authorization", value: "Bearer real", credentialId: "cred_1" });
    const proxy = await gate();
    const { status, socket } = await connectThrough(proxy, "api.bound.test:80");
    expect(status).toBe(200);
    socket.write("GET / HTTP/1.1\r\n\r\n");
    const [chunk] = (await once(socket, "data")) as [Buffer];
    expect(chunk.toString()).toBe("GET / HTTP/1.1\r\n\r\n");
    expect(releases).toBe(0);
  });

  it("records a credential connection once: its requests and the credentials set, by id only", async () => {
    vault.set("api.bound.test", { status: "released", header: "Authorization", value: "Bearer real-1", credentialId: "cred_1" });
    const written: EgressConnection[] = [];
    const proxy = await gate({}, {
      runningTurns: async () => [{ sessionId: "s1", turnId: "turn-1" }],
      write: async (connection) => void written.push(connection),
    });
    const { socket } = await connectThrough(proxy, "api.bound.test:443");
    const secure = await tlsThrough(socket, "api.bound.test");
    await get(secure, "api.bound.test", { authorization: "Bearer nylorun_managed", "x-tool": "gh" });
    vault.set("api.bound.test", { status: "released", header: "Authorization", value: "Bearer real-2", credentialId: "cred_2" });
    await get(secure, "api.bound.test", {}, "payload");
    await get(secure, "api.bound.test", {});
    secure.destroy();
    for (let i = 0; i < 250 && written.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      agentId: "sbx_1",
      host: "api.bound.test",
      port: 443,
      outcome: "allowed",
      mode: "credential",
      credentialBound: true,
      requests: 3,
      runningTurns: [{ sessionId: "s1", turnId: "turn-1" }],
    });
    expect([...written[0]!.credentialIds!].sort()).toEqual(["cred_1", "cred_2"]);
    expect(written[0]!.bytesUp).toBeGreaterThan(0);
    expect(written[0]!.bytesDown).toBeGreaterThan(0);
    const json = JSON.stringify(written);
    for (const secret of ["real-1", "real-2", "nylorun_managed", "/user", "payload", "x-tool", "hello"])
      expect(json).not.toContain(secret);
    // The connection's log line stays.
    expect(logs).toContainEqual({ message: "egress_terminated", fields: { sandboxId: "sbx_1", host: "api.bound.test" } });
  });
});
