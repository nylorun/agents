/**
 * egress-gate and the outside credential provider (`gates/credential-provider.ts`):
 * for an Agent with an owner, a host the provider lists, exactly or by a `*.suffix`,
 * passes the allowlist on 443 (inside the Tenant's egress ceiling), is terminated with a leaf of
 * the egress CA, and each of its requests goes to the provider's forward route with the sandbox's
 * own headers and the engine's provider headers; the Runtime never holds a value. A host it doesn't
 * list is refused as before, an Agent with no owner is never asked about, a provider that is down
 * answers nothing, and the vault's binding wins for a host it binds. Its environment answer gives
 * each variable the stand-in, a stand-in of its own or a plain value. The provider is a
 * local HTTP server; every name "resolves" to 127.0.0.1, which the address hook lets through.
 */
import { once } from "node:events";
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server as HttpServer } from "node:http";
import { Agent, createServer as createHttpsServer, request, type Server as HttpsServer } from "node:https";
import { connect, createServer as createTcpServer, type Server as TcpServer, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { EgressCredentialRelease, EgressCredentials } from "../../src/gates/egress-credentials.js";
import type { EgressRequestFacts } from "../../src/gates/egress-request.js";
import {
  createCredentialProvider,
  PROVIDER_HEADERS,
  type SessionVariable,
  type UnavailableSessionVariable,
} from "../../src/gates/credential-provider.js";
import type { CredentialMissingFacts } from "../../src/gates/credential-missing.js";
import { releaseSessionVariable, sessionVariableFor } from "../../src/gates/tenant-vaults.js";
import {
  isEgressBlocked,
  startEgressGate,
  type EgressConnection,
  type EgressGate,
  type EgressSandboxes,
} from "../../src/gates/egress.js";
import { createCertificateAuthority, issueLeafCertificate, leafKeyPair } from "../../src/keys/x509.js";
import { mintEgressToken, verifyEgressToken, type EgressTokenKeyCache } from "../../src/sandbox/egress-token.js";
import { DEFAULT_HOST_TUNING, hostTuningOf, useHostTuning } from "../../src/tuning.js";
import { runFixture, type RunFixture } from "../support/run-tokens.js";
import { clientHelloFor } from "../support/tls-hello.js";

const TOKEN = "provider-token-0123456789abcdef";
const OWNER = "u:org_1:user_ada";

const egressCa = createCertificateAuthority({ commonName: "Nylorun egress CA (test)" });
const upstreamCa = createCertificateAuthority({ commonName: "Upstream CA (test)" });

let runs: RunFixture;
let provider: HttpServer;
let providerUrl: string;
let upstream: HttpsServer;
let upstreamPort: number;
let echo: TcpServer;
let echoPort: number;

/** What the provider lists now, and what it received. */
let listed: unknown[] = [];
let variables: unknown[] = [];
const calls: { url: string; headers: IncomingHttpHeaders; body: string }[] = [];
/** Requests the upstream (the vault's path) received. */
const upstreamReceived: { url: string | undefined; headers: IncomingHttpHeaders }[] = [];

const logs: { message: string; fields?: Record<string, unknown> }[] = [];
const logger = {
  info: (message: string, fields?: Record<string, unknown>) => logs.push({ message, ...(fields ? { fields } : {}) }),
  warn: (message: string, fields?: Record<string, unknown>) => logs.push({ message, ...(fields ? { fields } : {}) }),
  error: (message: string, fields?: Record<string, unknown>) => logs.push({ message, ...(fields ? { fields } : {}) }),
};

const forwards = () => calls.filter((call) => call.url.startsWith("/edge/provider/v1/forward"));
const hostCalls = () => calls.filter((call) => call.url === "/edge/provider/v1/hosts");

/** Host → what the vault answers for it; a host absent here is not bound. */
const vault = new Map<string, EgressCredentialRelease>();
const credentials = (): EgressCredentials => ({
  bound: async (_sandboxId, host) => vault.has(host),
  release: async (_sandboxId, host) => vault.get(host) ?? { status: "none" },
  async leaf(host) {
    const pair = leafKeyPair();
    return { key: pair.privateKey, cert: issueLeafCertificate({ authority: egressCa, host, publicKey: pair.publicKey }) };
  },
  upstreamCa: upstreamCa.certificate,
  upstreamPort,
});

type Live = NonNullable<Awaited<ReturnType<EgressSandboxes["live"]>>>;
const gates: EgressGate[] = [];
async function gate(
  sandbox: Partial<Live> = {},
  options: { url?: string; written?: EgressConnection[]; credentials?: Partial<EgressCredentials> } = {},
): Promise<EgressGate> {
  const keys: EgressTokenKeyCache = new Map();
  const started = await startEgressGate({
    listen: { host: "127.0.0.1", port: 0 },
    logger,
    verify: (raw) => verifyEgressToken(runs.store, runs.tenantId, raw, keys),
    sandboxes: { live: async () => ({ epoch: 1, allow: ["plain.test"], owner: OWNER, ...sandbox }) },
    cacheMs: 0,
    lookup: async () => [{ address: "127.0.0.1", family: 4 }],
    blocked: (address) => address !== "127.0.0.1" && isEgressBlocked(address),
    dial: (address) => connect({ host: address, port: echoPort }),
    credentials: { ...credentials(), ...options.credentials },
    provider: createCredentialProvider({ url: options.url ?? providerUrl, token: TOKEN }, { logger }),
    ...(options.written
      ? { record: { runningTurns: async () => [], write: async (connection) => void options.written!.push(connection) } }
      : {}),
  });
  gates.push(started);
  return started;
}

const sockets: Socket[] = [];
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

async function tlsThrough(socket: Socket, host: string): Promise<TLSSocket> {
  const secure = tlsConnect({ socket, servername: host, ca: egressCa.certificate, ALPNProtocols: ["http/1.1"] });
  await once(secure, "secureConnect");
  return secure;
}

const agents = new WeakMap<TLSSocket, Agent>();
function send(
  secure: TLSSocket,
  host: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  let agent = agents.get(secure);
  if (!agent) {
    agent = new Agent({ keepAlive: true, maxSockets: 1 });
    agent.createConnection = () => secure;
    agents.set(secure, agent);
  }
  return new Promise((resolve, reject) => {
    const req = request({ host, path, method: body ? "POST" : "GET", headers: { host, ...headers }, agent }, (res) => {
      let text = "";
      res.on("data", (chunk: Buffer) => (text += chunk.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

beforeAll(async () => {
  runs = await runFixture();
  provider = createHttpServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      calls.push({ url: req.url ?? "", headers: req.headers, body });
      if (req.headers.authorization !== `Bearer ${TOKEN}` && req.headers[PROVIDER_HEADERS.token] !== TOKEN) {
        res.writeHead(401).end();
        return;
      }
      res.setHeader("content-type", "application/json");
      if (req.url === "/edge/provider/v1/hosts") return res.end(JSON.stringify({ hosts: listed }));
      if (req.url === "/edge/provider/v1/environment") return res.end(JSON.stringify({ variables }));
      res.setHeader("x-provider", "yes");
      res.end(JSON.stringify({ forwarded: req.url, method: req.method, length: body.length }));
    });
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  providerUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/edge/provider/`;
  const pair = leafKeyPair();
  upstream = createHttpsServer(
    { key: pair.privateKey, cert: issueLeafCertificate({ authority: upstreamCa, host: "api.vercel.test", publicKey: pair.publicKey }) },
    (req, res) => {
      upstreamReceived.push({ url: req.url, headers: req.headers });
      req.resume();
      res.end("from upstream");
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
  calls.length = 0;
  upstreamReceived.length = 0;
  logs.length = 0;
  listed = [];
  variables = [];
  useHostTuning(DEFAULT_HOST_TUNING);
});

afterAll(async () => {
  provider.close();
  upstream.close();
  echo.close();
});

describe("egress-gate and the credential provider", () => {
  it("lets a host the provider lists through, and hands each request to its forward route as the sandbox sent it", async () => {
    listed = ["API.Vercel.test", "10.0.0.1", "*.wild.test"];
    const written: EgressConnection[] = [];
    const proxy = await gate({}, { written });
    const { status, socket } = await connectThrough(proxy, "api.vercel.test:443");
    expect(status).toBe(200);
    const secure = await tlsThrough(socket, "api.vercel.test");
    expect(secure.authorized).toBe(true);
    const first = await send(secure, "api.vercel.test", "/v9/projects?limit=2", {
      authorization: "Bearer nylorun_managed",
      "x-tool": "vercel",
      // A sandbox can't name another owner or Agent: its provider headers are dropped.
      "nylorun-provider-owner": "u:org_1:user_mallory",
      "nylorun-provider-token": "guess",
    });
    expect(first.status).toBe(200);
    expect(first.headers["x-provider"]).toBe("yes");
    expect(JSON.parse(first.body)).toEqual({ forwarded: "/edge/provider/v1/forward/v9/projects?limit=2", method: "GET", length: 0 });
    // A body streams through on the same connection.
    const second = await send(secure, "api.vercel.test", "/v1/deployments", { "x-api-key": "nylorun_managed" }, "x".repeat(70_000));
    expect(JSON.parse(second.body)).toMatchObject({ forwarded: "/edge/provider/v1/forward/v1/deployments", method: "POST", length: 70_000 });

    // The hosts call: the provider's bearer, the Agent and its owner.
    expect(hostCalls()).toHaveLength(1);
    expect(hostCalls()[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(hostCalls()[0]!.body)).toEqual({ agentId: "sbx_1", owner: OWNER });
    const [get, post] = forwards();
    expect(get!.headers).toMatchObject({
      authorization: "Bearer nylorun_managed",
      "x-tool": "vercel",
      [PROVIDER_HEADERS.host]: "api.vercel.test",
      [PROVIDER_HEADERS.agent]: "sbx_1",
      [PROVIDER_HEADERS.owner]: OWNER,
      [PROVIDER_HEADERS.token]: TOKEN,
    });
    expect(get!.headers.host).toBe(new URL(providerUrl).host);
    expect(get!.headers["proxy-authorization"]).toBeUndefined();
    expect(post!.headers).toMatchObject({ "x-api-key": "nylorun_managed", [PROVIDER_HEADERS.owner]: OWNER });
    expect(post!.headers.authorization).toBeUndefined();

    // The record counts the requests, and the token is never logged.
    secure.destroy();
    for (let i = 0; i < 250 && written.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ host: "api.vercel.test", port: 443, outcome: "allowed", mode: "credential", requests: 2 });
    expect(written[0]!.credentialIds).toEqual([]);
    expect(JSON.stringify(logs)).not.toContain(TOKEN);
    expect(logs).toContainEqual({ message: "egress_terminated", fields: { sandboxId: "sbx_1", host: "api.vercel.test", via: "provider" } });
  });

  it("keeps a `*.suffix` host and matches it as network.allow does, dropping IPs and bad patterns", async () => {
    listed = ["*.GoogleAPIs.com", "*.googleapis.com.", "10.0.0.1", "*.10.0.0.1", "*.com", "*.", "**.x.com", "a..b.com", "[::1]", "api.vercel.test"];
    const client = createCredentialProvider({ url: providerUrl, token: TOKEN }, { logger });
    expect(await client.hosts("sbx_1", OWNER)).toEqual(["*.googleapis.com", "api.vercel.test"]);
    calls.length = 0;

    const written: EgressConnection[] = [];
    const proxy = await gate({}, { written });
    for (const host of ["run.googleapis.com", "a.b.googleapis.com"]) {
      const { status, socket } = await connectThrough(proxy, `${host}:443`);
      expect(status, host).toBe(200);
      const secure = await tlsThrough(socket, host);
      const sent = await send(secure, host, "/v2/services", { authorization: "Bearer nylorun_managed" });
      expect(JSON.parse(sent.body)).toMatchObject({ forwarded: "/edge/provider/v1/forward/v2/services" });
      secure.destroy();
    }
    // The forward route is told the host the sandbox addressed, never the pattern.
    expect(forwards().map((call) => call.headers[PROVIDER_HEADERS.host])).toEqual(["run.googleapis.com", "a.b.googleapis.com"]);
    // The suffix itself isn't matched, nor a name that only ends in it, nor port 80.
    expect((await connectThrough(proxy, "googleapis.com:443")).status).toBe(403);
    expect((await connectThrough(proxy, "evilgoogleapis.com:443")).status).toBe(403);
    expect((await connectThrough(proxy, "run.googleapis.com:80")).status).toBe(403);
    // A listed IP literal never passes.
    expect((await connectThrough(proxy, "10.0.0.1:443")).status).toBe(403);
    // The gate asked once, within the cache.
    expect(hostCalls()).toHaveLength(1);
  });

  it("reads v2 host entries with the header each key goes in, and v1 names as Authorization", async () => {
    listed = [
      { host: "api.github.com", header: "Authorization", format: "token {value}" },
      { host: "API.Vercel.com.", header: "X-Api-Key" },
      "pypi.example.test",
      { host: "bad header.test", header: "X-Key" },
      { host: "api.bad.test", header: "not a header" },
      { header: "X-Key" },
      { host: "api.github.com", header: "X-Other" },
    ];
    const client = createCredentialProvider({ url: providerUrl, token: TOKEN }, { logger });
    expect(await client.keyedHosts!("sbx_1", OWNER)).toEqual([
      { host: "api.github.com", header: "Authorization" },
      { host: "api.vercel.com", header: "X-Api-Key" },
      { host: "pypi.example.test", header: "Authorization" },
    ]);
    expect(await client.hosts("sbx_1", OWNER)).toEqual(["api.github.com", "api.vercel.com", "pypi.example.test"]);
  });

  it("keeps a `*.suffix` host inside the Tenant's egress ceiling", async () => {
    listed = ["*.googleapis.com"];
    const proxy = await gate({ ceiling: ["run.googleapis.com", "plain.test"] });
    expect((await connectThrough(proxy, "run.googleapis.com:443")).status).toBe(200);
    expect((await connectThrough(proxy, "compute.googleapis.com:443")).status).toBe(403);
  });

  it("lets the vault's binding win for a host a `*.suffix` covers", async () => {
    listed = ["*.vercel.test"];
    vault.set("api.vercel.test", { status: "released", header: "Authorization", value: "Bearer from-vault", credentialId: "cred_1" });
    const proxy = await gate();
    const secure = await tlsThrough((await connectThrough(proxy, "api.vercel.test:443")).socket, "api.vercel.test");
    expect((await send(secure, "api.vercel.test", "/v9/projects", { authorization: "Bearer nylorun_managed" })).body).toBe("from upstream");
    expect(forwards()).toHaveLength(0);
  });

  it("refuses a host the provider doesn't list and the spec doesn't allow, and asks once per Agent within the cache", async () => {
    listed = ["api.vercel.test"];
    const proxy = await gate();
    expect((await connectThrough(proxy, "api.other.test:443")).status).toBe(403);
    expect(logs.some((entry) => entry.message === "egress_refused" && entry.fields?.reason === "host_not_allowed")).toBe(true);
    // A host the spec allows still tunnels, and the second CONNECT reuses the provider's answer.
    const { status, socket } = await connectThrough(proxy, "plain.test:443");
    expect(status).toBe(200);
    const sent = Buffer.concat([await clientHelloFor("plain.test"), Buffer.from("opaque")]);
    socket.write(sent);
    expect((await readBytes(socket, sent.length)).equals(sent)).toBe(true);
    expect(hostCalls()).toHaveLength(1);
    expect(forwards()).toHaveLength(0);
  });

  it("keeps a provider host off port 80 unless the spec allows it", async () => {
    listed = ["api.vercel.test"];
    const proxy = await gate();
    expect((await connectThrough(proxy, "api.vercel.test:80")).status).toBe(403);
    expect(hostCalls()).toHaveLength(0);
  });

  it("never asks about an Agent with no owner", async () => {
    listed = ["api.vercel.test"];
    const proxy = await gate({ owner: undefined });
    expect((await connectThrough(proxy, "api.vercel.test:443")).status).toBe(403);
    expect((await connectThrough(proxy, "plain.test:443")).status).toBe(200);
    expect(calls).toHaveLength(0);
  });

  it("keeps a provider host inside the Tenant's egress ceiling", async () => {
    listed = ["api.vercel.test", "api.github.com"];
    const proxy = await gate({ ceiling: ["*.github.com", "plain.test"] });
    expect((await connectThrough(proxy, "api.vercel.test:443")).status).toBe(403);
    expect((await connectThrough(proxy, "api.github.com:443")).status).toBe(200);
  });

  it("refuses as before when the provider is down, logs it once, and keeps serving", async () => {
    // Every failure is asked again at once, so each CONNECT calls the dead provider.
    useHostTuning(hostTuningOf({ credentialProvider: { retryMs: 0, timeoutMs: 500 } }));
    // A provider that hangs up on every connection. It keeps its port: a closed port can be taken
    // by another test's server meanwhile, which answers with an HTTP status instead.
    const dead = createTcpServer((socket) => socket.destroy());
    dead.listen(0, "127.0.0.1");
    await once(dead, "listening");
    onTestFinished(() => void dead.close());
    const port = (dead.address() as { port: number }).port;
    const proxy = await gate({}, { url: `http://127.0.0.1:${port}/edge/provider` });
    expect((await connectThrough(proxy, "api.vercel.test:443")).status).toBe(403);
    expect((await connectThrough(proxy, "api.vercel.test:443")).status).toBe(403);
    expect((await connectThrough(proxy, "plain.test:443")).status).toBe(200);
    const failed = logs.filter((entry) => entry.message === "credential_provider_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]!.fields).toMatchObject({ call: "hosts", agentId: "sbx_1", reason: "unreachable" });
    expect(JSON.stringify(logs)).not.toContain(TOKEN);
  });

  it("answers nothing for a provider that refuses or answers another shape", async () => {
    useHostTuning(hostTuningOf({ credentialProvider: { retryMs: 0 } }));
    const client = createCredentialProvider({ url: providerUrl, token: "wrong-token-0123456789" }, { logger });
    expect(await client.hosts("sbx_1", OWNER)).toEqual([]);
    expect(logs).toContainEqual({ message: "credential_provider_failed", fields: { call: "hosts", agentId: "sbx_1", reason: "status", status: 401 } });
    expect(await client.environment("sbx_1", undefined)).toEqual([]);
    expect(calls.filter((call) => call.url.endsWith("/environment"))).toHaveLength(0);
  });

  it("lets the vault's binding win for a host it binds", async () => {
    listed = ["api.vercel.test"];
    vault.set("api.vercel.test", { status: "released", header: "Authorization", value: "Bearer from-vault", credentialId: "cred_1" });
    const proxy = await gate();
    const secure = await tlsThrough((await connectThrough(proxy, "api.vercel.test:443")).socket, "api.vercel.test");
    expect((await send(secure, "api.vercel.test", "/v9/projects", { authorization: "Bearer nylorun_managed" })).body).toBe("from upstream");
    expect(upstreamReceived[0]!.headers.authorization).toBe("Bearer from-vault");
    expect(forwards()).toHaveLength(0);
  });

  it("names the variables an Agent's owner connected, valid names only, cached per Agent", async () => {
    variables = ["VERCEL_TOKEN", "LINEAR_API_KEY", "not a name", "VERCEL_TOKEN"];
    const client = createCredentialProvider({ url: providerUrl, token: TOKEN }, { logger });
    const named = [
      { name: "VERCEL_TOKEN", value: "nylorun_managed" },
      { name: "LINEAR_API_KEY", value: "nylorun_managed" },
    ];
    expect(await client.environment("sbx_1", OWNER)).toEqual(named);
    variables = [];
    expect(await client.environment("sbx_1", OWNER)).toEqual(named);
    expect(await client.environment("sbx_2", OWNER)).toEqual([]);
    const asked = calls.filter((call) => call.url === "/edge/provider/v1/environment");
    expect(asked.map((call) => JSON.parse(call.body))).toEqual([
      { agentId: "sbx_1", owner: OWNER },
      { agentId: "sbx_2", owner: OWNER },
    ]);
  });

  it("gives each variable its stand-in or plain value, and drops entries it can't read", async () => {
    variables = [
      "LINEAR_API_KEY",
      { name: "STRIPE_API_KEY", standIn: "sk_live_nylorun_managed" },
      { name: "VERCEL_TEAM", value: "team_ada" },
      { name: "ATLASSIAN_SITE", value: "ada.atlassian.net/wiki?x=1 & y" },
      // The first entry for a name wins, whatever its shape.
      { name: "LINEAR_API_KEY", value: "plain" },
      { name: "VERCEL_TEAM", standIn: "other" },
      // Dropped: no name, a bad name, neither or both, an empty, long, multi-line or control value.
      { standIn: "nylorun_x" },
      { name: "not a name", value: "x" },
      { name: "NEITHER" },
      { name: "BOTH", standIn: "a", value: "b" },
      { name: "EMPTY", value: "" },
      { name: "LONG", value: "x".repeat(1025) },
      { name: "LINES", value: "a\nb" },
      { name: "RETURN", standIn: "a\rb" },
      { name: "NUL", value: "a\u0000b" },
      { name: "SEPARATOR", value: "a\u2028b" },
      { name: "NUMBER", value: 42 },
      { name: "NULL", standIn: null },
      ["ARRAY"],
      null,
      7,
      { name: "MAX", value: "y".repeat(1024) },
      { name: "UNICODE", value: "Zürich 東京" },
    ];
    const client = createCredentialProvider({ url: providerUrl, token: TOKEN }, { logger });
    expect(await client.environment("sbx_1", OWNER)).toEqual([
      { name: "LINEAR_API_KEY", value: "nylorun_managed" },
      { name: "STRIPE_API_KEY", value: "sk_live_nylorun_managed" },
      { name: "VERCEL_TEAM", value: "team_ada" },
      { name: "ATLASSIAN_SITE", value: "ada.atlassian.net/wiki?x=1 & y" },
      { name: "MAX", value: "y".repeat(1024) },
      { name: "UNICODE", value: "Zürich 東京" },
    ]);
  });

  it("still reads an older provider's names-only answer as the stand-in", async () => {
    variables = ["VERCEL_TOKEN", "GH_TOKEN"];
    const client = createCredentialProvider({ url: providerUrl, token: TOKEN }, { logger });
    expect(await client.environment("sbx_1", OWNER)).toEqual([
      { name: "VERCEL_TOKEN", value: "nylorun_managed" },
      { name: "GH_TOKEN", value: "nylorun_managed" },
    ]);
  });

  it("lets a host a running session's provider variable names through, sets its value, and records the request", async () => {
    const reports: { sandboxId: string; sessionId: string | undefined; facts: EgressRequestFacts }[] = [];
    const keyed = new Set(["api.vercel.test"]);
    const proxy = await gate(
      { ceiling: ["api.vercel.test", "outside.test", "plain.test"] },
      {
        credentials: {
          keyed: async (_sandboxId, host) => keyed.has(host) || host === "outside.test" || host === "not-ceiling.test",
          release: async (_sandboxId, host) =>
            keyed.has(host)
              ? {
                  status: "released",
                  header: "Authorization",
                  value: "Bearer from-provider",
                  credentialId: "provider:GH_TOKEN",
                  name: "GH_TOKEN",
                  source: "provider",
                  sessionId: "ses_1",
                }
              : { status: "none" },
          report: (sandboxId, sessionId, facts) => void reports.push({ sandboxId, sessionId, facts }),
        },
      },
    );
    // Not in network.allow, and no v2 host: let through because a session's variable names it.
    const { status, socket } = await connectThrough(proxy, "api.vercel.test:443");
    expect(status).toBe(200);
    const secure = await tlsThrough(socket, "api.vercel.test");
    const sent = await send(secure, "api.vercel.test", "/user", { authorization: "Bearer nylorun_managed" });
    expect(sent.body).toBe("from upstream");
    expect(upstreamReceived.at(-1)!.headers.authorization).toBe("Bearer from-provider");
    secure.destroy();
    expect(reports).toEqual([
      {
        sandboxId: "sbx_1",
        sessionId: "ses_1",
        facts: {
          kind: "shell",
          host: "api.vercel.test",
          method: "GET",
          status: 200,
          durationMs: expect.any(Number),
          credential: { source: "provider", name: "GH_TOKEN", header: "authorization" },
          // The group is reported only where Node names the key exchange (not every Node 24 does for TLS 1.3).
          tls: expect.objectContaining({ version: expect.stringMatching(/^TLSv1\.[23]$/), cipher: expect.any(String) }),
        },
      },
    ]);
    // Never outside the Tenant's egress ceiling, and never on port 80.
    expect((await connectThrough(proxy, "not-ceiling.test:443")).status).toBe(403);
    expect((await connectThrough(proxy, "api.vercel.test:80")).status).toBe(403);
  });
  /** A provider stub whose sessions' workspace can't use VERCEL_TOKEN, and egress-gate's use of it. */
  function unavailableVariable() {
    const unavailable: UnavailableSessionVariable[] = [
      { name: "VERCEL_TOKEN", hosts: ["api.vercel.test"], header: "Authorization", reason: "needs_value", vault: "team" },
    ];
    const state = { available: [] as SessionVariable[], unavailable };
    const sessions = {
      sessionVariables: async () => ({ variables: state.available, unavailable: state.unavailable }),
      sessionCredential: async () => ({ status: "found" as const, value: "Bearer from-provider" }),
    };
    const missing: { sessionId: string; facts: CredentialMissingFacts }[] = [];
    const credentials: Partial<EgressCredentials> = {
      async keyed(_sandboxId, host) {
        const found = await sessionVariableFor(sessions, "tn_1", ["ses_1"], host);
        return found === undefined ? false : found.unavailable ? "unavailable" : true;
      },
      release: (_sandboxId, host, headers) =>
        releaseSessionVariable(sessions, "tn_1", ["ses_1"], host, (sessionId, facts) => void missing.push({ sessionId, facts }), headers),
    };
    return { state, missing, credentials };
  }

  const STAND_IN_REFUSAL =
    "egress-gate: VERCEL_TOKEN is not available for api.vercel.test: no vault of this session's sandbox has a value for it\n";
  const MISSING = {
    sessionId: "ses_1",
    facts: { kind: "variable", name: "VERCEL_TOKEN", host: "api.vercel.test", reason: "needs_value", vault: "team" },
  };

  /** The status and body of a CONNECT the gate refuses, read to the end. */
  async function refusedConnect(proxy: EgressGate, target: string): Promise<{ status: number; body: string }> {
    const raw = (await mintEgressToken({ keys: runs.keys }, { tenantId: runs.tenantId, sandboxId: "sbx_1", epoch: 1, podUid: "pod-1" })).token;
    const socket = connect({ host: "127.0.0.1", port: Number(new URL(proxy.url).port) });
    sockets.push(socket);
    socket.write(
      `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Basic ${Buffer.from(`nylorun:${raw}`).toString("base64")}\r\n\r\n`,
    );
    let text = "";
    socket.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    await once(socket, "end");
    return { status: Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1]), body: text.slice(text.indexOf("\r\n\r\n") + 4) };
  }

  it("refuses a request that sends the stand-in of a variable the workspace can't use, naming it, and passes any other to an allowed host", async () => {
    const { state, missing, credentials } = unavailableVariable();
    // network.allow holds the host: it was reachable before, and stays so.
    const proxy = await gate({ allow: ["api.vercel.test"], ceiling: ["api.vercel.test", "plain.test"] }, { credentials });
    const { status, socket } = await connectThrough(proxy, "api.vercel.test:443");
    expect(status).toBe(200);
    const secure = await tlsThrough(socket, "api.vercel.test");
    const refused = await send(secure, "api.vercel.test", "/v2/user", { authorization: "Bearer nylorun_managed" });
    expect(refused.status).toBe(502);
    expect(refused.body).toBe(STAND_IN_REFUSAL);
    expect(upstreamReceived).toEqual([]);
    expect(missing).toEqual([MISSING]);
    expect(logs).toContainEqual({
      message: "egress_credential_refused",
      fields: { status: 502, reason: "credential_unavailable", sandboxId: "sbx_1", host: "api.vercel.test" },
    });
    // A public request to the same host, on the same connection, goes as it was sent.
    const passed = await send(secure, "api.vercel.test", "/v2/public", { "x-trace": "1" });
    expect(passed.body).toBe("from upstream");
    expect(upstreamReceived.at(-1)).toMatchObject({ url: "/v2/public", headers: { "x-trace": "1" } });
    expect(upstreamReceived.at(-1)!.headers.authorization).toBeUndefined();
    const own = await send(secure, "api.vercel.test", "/v2/own", { authorization: "Bearer its-own" });
    expect(own.body).toBe("from upstream");
    expect(upstreamReceived.at(-1)!.headers.authorization).toBe("Bearer its-own");
    expect(missing).toHaveLength(1);
    // A variable the session may use for the host wins: its value is set.
    state.available = [{ name: "VERCEL_TOKEN_2", hosts: ["api.vercel.test"], header: "Authorization" }];
    const released = await send(secure, "api.vercel.test", "/v2/user", { authorization: "Bearer nylorun_managed" });
    expect(released.body).toBe("from upstream");
    expect(upstreamReceived.at(-1)!.headers.authorization).toBe("Bearer from-provider");
    expect(missing).toHaveLength(1);
    secure.destroy();
  });

  it("never sends anything to a host only a variable the workspace can't use lists: the stand-in is named, any other request refused as outside network.allow", async () => {
    const { state, missing, credentials } = unavailableVariable();
    const written: EgressConnection[] = [];
    // network.allow is plain.test only; the host is inside the Tenant's ceiling.
    const proxy = await gate({ ceiling: ["api.vercel.test", "plain.test"] }, { credentials, written });
    // What the gate answers today for a host outside network.allow, with no variable naming it.
    state.unavailable = [];
    const outside = await refusedConnect(proxy, "api.vercel.test:443");
    expect(outside).toEqual({ status: 403, body: "egress-gate: api.vercel.test is not in this sandbox's network.allow\n" });
    state.unavailable = unavailableVariable().state.unavailable;

    // With the stand-in in the variable's header: refused and named, as for an allowed host.
    const first = await connectThrough(proxy, "api.vercel.test:443");
    expect(first.status).toBe(200);
    const named = await send(await tlsThrough(first.socket, "api.vercel.test"), "api.vercel.test", "/v2/user", {
      authorization: "Bearer nylorun_managed",
    });
    expect(named.status).toBe(502);
    expect(named.body).toBe(STAND_IN_REFUSAL);
    expect(missing).toEqual([MISSING]);

    // The stand-in in another key header is the variable's all the same: refused, already named.
    const other = await connectThrough(proxy, "api.vercel.test:443");
    const otherNamed = await send(await tlsThrough(other.socket, "api.vercel.test"), "api.vercel.test", "/v2/user", {
      "x-api-key": "nylorun_managed",
    });
    expect({ status: otherNamed.status, body: otherNamed.body }).toEqual({ status: 502, body: STAND_IN_REFUSAL });
    expect(missing).toEqual([MISSING, MISSING]);
    missing.length = 1;

    // Without it: refused with the same status and body as the CONNECT above, and no event.
    for (const headers of [{}, { authorization: "Bearer its-own" }]) {
      const next = await connectThrough(proxy, "api.vercel.test:443");
      expect(next.status).toBe(200);
      const plain = await send(await tlsThrough(next.socket, "api.vercel.test"), "api.vercel.test", "/v2/public", headers);
      expect({ status: plain.status, body: plain.body }).toEqual(outside);
      expect(plain.headers.connection).toBe("close");
    }
    expect(missing).toHaveLength(1);
    expect(upstreamReceived).toEqual([]);
    expect(logs).toContainEqual({
      message: "egress_refused",
      fields: { status: 403, reason: "host_not_allowed", sandboxId: "sbx_1", host: "api.vercel.test" },
    });
    // Each fenced connection is recorded as refused.
    for (const socket of sockets.splice(0)) socket.destroy();
    const deadline = Date.now() + 5_000;
    while (written.filter((entry) => entry.host === "api.vercel.test").length < 5 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(written.filter((entry) => entry.host === "api.vercel.test").map((entry) => [entry.outcome, entry.reason])).toEqual([
      ["refused", "host_not_allowed"],
      ["refused", "credential_unavailable"],
      ["refused", "credential_unavailable"],
      ["refused", "host_not_allowed"],
      ["refused", "host_not_allowed"],
    ]);
  });
});
