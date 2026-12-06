/**
 * Sessions' credentials from the outside credential provider (Host feature `session-credentials`)
 * where they are used: an MCP server's credential when the workspace's vault has none for its URL
 * (`vault/sources.ts`), a provider variable egress-gate sets on a host (`gates/tenant-vaults.ts`),
 * and a model key (`gates/in-process.ts`). The workspace's own credential wins; the provider's
 * `none` sends no credential (MCP) and its failure refuses with `credential_unavailable`. A
 * provider credential the upstream refuses (`401`, `403`) is dropped, asked again and sent once
 * more. Each model call and credentialed request is an `egress.request` event, with the TLS its
 * connection negotiated when the gate can read it.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect as tlsConnect } from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { EVENT_CATALOG, RUNTIME_LIMIT_DEFAULTS } from "@nylorun/core/contracts";
import { HOST_PROTOCOL } from "@nylorun/core/compatibility";
import type { SessionCredential, SessionCredentialTarget, SessionVariable } from "../../src/gates/credential-provider.js";
import {
  isPostQuantumGroup,
  sessionEgressRecorder,
  tlsFactsOf,
  warnClassical,
  type EgressRequestFacts,
} from "../../src/gates/egress-request.js";
import { inProcessModelGate } from "../../src/gates/in-process.js";
import type { ModelGateRequest } from "../../src/gates/model-gate.js";
import { releaseSessionVariable } from "../../src/gates/tenant-vaults.js";
import { createCertificateAuthority, issueLeafCertificate, leafKeyPair } from "../../src/keys/x509.js";
import { callMcpTool, diagnosticFromError, openMcpServer } from "../../src/mcp/connect.js";
import type { SessionStore } from "../../src/store/types.js";
import { ModelCredentialUnavailable } from "../../src/vault/host-model.js";
import type { AuthorizeResult, HostModelSecret } from "../../src/vault/service.js";
import { CREDENTIAL_UNAVAILABLE, sessionCredentials } from "../../src/vault/sources.js";
import { createTestSessionStore, dropTestTenant } from "../support/store.js";

const quiet = { info() {}, warn() {}, error() {} };

/** A provider stub: what it answers per target, and what it was asked and told to drop. */
function stubProvider(answers: {
  credential?: (target: SessionCredentialTarget, sessionId: string) => SessionCredential;
  variables?: (sessionId: string) => readonly SessionVariable[];
}) {
  const asked: { tenantId: string; sessionId: string; target: SessionCredentialTarget }[] = [];
  const dropped: { sessionId: string; target: SessionCredentialTarget }[] = [];
  return {
    asked,
    dropped,
    provider: {
      sessionCredential: async (tenantId: string, sessionId: string, target: SessionCredentialTarget) => {
        asked.push({ tenantId, sessionId, target });
        return answers.credential?.(target, sessionId) ?? { status: "none" as const };
      },
      sessionVariables: async (_tenantId: string, sessionId: string) => answers.variables?.(sessionId) ?? [],
      dropSessionCredential: (_tenantId: string, sessionId: string, target: SessionCredentialTarget) =>
        void dropped.push({ sessionId, target }),
    },
  };
}

const URL_ = "https://mcp.example.com/mcp";
const session = { id: "ses_1", ownerUserId: "u:ada", environmentId: "ws_1" };
const vaultAnswering = (result: AuthorizeResult) => ({ authorize: async () => result });

describe("an MCP server's credential", () => {
  it("is the workspace's own when its vault has one, and the provider is not asked", async () => {
    const { provider, asked } = stubProvider({ credential: () => ({ status: "found", headers: { authorization: "Bearer p" } }) });
    const own: AuthorizeResult = { status: "authorized", url: URL_, headers: { authorization: "Bearer w" }, source: "workspace" };
    expect(await sessionCredentials(vaultAnswering(own), session, { url: URL_ }, { tenantId: "tn_1", provider })).toEqual(own);
    // A refusal of the workspace's vault stands too.
    const refused: AuthorizeResult = { status: "refused", url: URL_, credentialIds: ["c1"], reason: "ambiguous" };
    expect(await sessionCredentials(vaultAnswering(refused), session, { url: URL_ }, { tenantId: "tn_1", provider })).toEqual(refused);
    expect(asked).toEqual([]);
  });

  it("is the provider's for a URL the workspace's vault has none for, with a way to drop it", async () => {
    const { provider, asked, dropped } = stubProvider({
      credential: () => ({ status: "found", headers: { authorization: "Bearer p" } }),
    });
    const result = await sessionCredentials(
      vaultAnswering({ status: "unauthenticated", url: URL_, headers: {} }),
      session,
      { url: URL_ },
      { tenantId: "tn_1", provider },
    );
    expect(result).toMatchObject({ status: "authorized", url: URL_, headers: { authorization: "Bearer p" }, source: "provider" });
    expect(asked).toEqual([{ tenantId: "tn_1", sessionId: "ses_1", target: { kind: "mcp", url: URL_ } }]);
    (result as { reject: () => void }).reject();
    expect(dropped).toEqual([{ sessionId: "ses_1", target: { kind: "mcp", url: URL_ } }]);
  });

  it("goes without one when the provider has none, and is refused when the provider fails", async () => {
    const unauthenticated: AuthorizeResult = { status: "unauthenticated", url: URL_, headers: {} };
    const none = stubProvider({ credential: () => ({ status: "none" }) });
    expect(await sessionCredentials(vaultAnswering(unauthenticated), session, { url: URL_ }, { tenantId: "tn_1", provider: none.provider })).toEqual(
      unauthenticated,
    );
    const failing = stubProvider({ credential: () => ({ status: "unavailable", reason: "timeout" }) });
    const refused = await sessionCredentials(vaultAnswering(unauthenticated), session, { url: URL_ }, {
      tenantId: "tn_1",
      provider: failing.provider,
    });
    expect(refused).toEqual({ status: "refused", url: URL_, credentialIds: [], reason: CREDENTIAL_UNAVAILABLE });
    // Without a provider nothing changes.
    expect(await sessionCredentials(vaultAnswering(unauthenticated), session, { url: URL_ })).toEqual(unauthenticated);
  });
});

describe("a provider variable egress-gate sets", () => {
  const variables = (sessionId: string): readonly SessionVariable[] =>
    sessionId === "ses_b"
      ? [
          { name: "NO_HOSTS", hosts: [], header: "Authorization" },
          { name: "GH_TOKEN", hosts: ["api.github.com", "*.githubusercontent.com"], header: "Authorization" },
        ]
      : [];

  it("is the first running session's whose variable may be set on the host, asked by name and host", async () => {
    const { provider, asked } = stubProvider({
      variables,
      credential: (target) => (target.kind === "variable" ? { status: "found", value: "Bearer ghp_1" } : { status: "none" }),
    });
    expect(await releaseSessionVariable(provider, "tn_1", ["ses_a", "ses_b"], "raw.githubusercontent.com")).toEqual({
      status: "released",
      header: "Authorization",
      value: "Bearer ghp_1",
      credentialId: "provider:GH_TOKEN",
      name: "GH_TOKEN",
      source: "provider",
      sessionId: "ses_b",
    });
    expect(asked).toEqual([
      { tenantId: "tn_1", sessionId: "ses_b", target: { kind: "variable", name: "GH_TOKEN", host: "raw.githubusercontent.com" } },
    ]);
  });

  it("is none for a host no variable names, and refused when the provider has no value or fails", async () => {
    const found = stubProvider({ variables, credential: () => ({ status: "none" }) });
    expect(await releaseSessionVariable(found.provider, "tn_1", ["ses_b"], "githubusercontent.com")).toEqual({ status: "none" });
    expect(await releaseSessionVariable(found.provider, "tn_1", ["ses_a"], "api.github.com")).toEqual({ status: "none" });
    expect(found.asked).toEqual([]);
    expect(await releaseSessionVariable(found.provider, "tn_1", ["ses_b"], "api.github.com")).toEqual({
      status: "refused",
      reason: CREDENTIAL_UNAVAILABLE,
    });
    const failing = stubProvider({ variables, credential: () => ({ status: "unavailable", reason: "status" }) });
    expect(await releaseSessionVariable(failing.provider, "tn_1", ["ses_b"], "api.github.com")).toMatchObject({
      status: "refused",
      reason: CREDENTIAL_UNAVAILABLE,
    });
  });
});

describe("a provider credential the MCP server refuses", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  });

  /** An MCP server that answers only `Bearer good`, and `refusal` for any other token. */
  async function serve(refusal: 401 | 403): Promise<{ url: string; seen: (string | undefined)[] }> {
    const seen: (string | undefined)[] = [];
    const http = createServer(async (req, res) => {
      seen.push(req.headers.authorization);
      if (req.method !== "POST") return void res.writeHead(405).end();
      if (req.headers.authorization !== "Bearer good") return void res.writeHead(refusal).end();
      const mcp = new McpServer({ name: "local", version: "0.0.0" });
      mcp.registerTool("echo", { description: "Echo.", inputSchema: { text: z.string() } }, async ({ text }) => ({
        content: [{ type: "text", text }],
      }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await mcp.connect(transport);
      res.on("close", () => {
        void transport.close().catch(() => {});
        void mcp.close().catch(() => {});
      });
      await transport.handleRequest(req, res, await json(req));
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    servers.push(http);
    return { url: `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`, seen };
  }

  async function json(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString());
  }

  /** `authorize` as `sessionCredentials` answers it with the provider's token, rotated when dropped. */
  function providerTokens(tokens: string[]) {
    let at = 0;
    const rejected: string[] = [];
    const authorize = async (url: string): Promise<AuthorizeResult> => {
      const token = tokens[Math.min(at, tokens.length - 1)]!;
      return {
        status: "authorized",
        url,
        headers: { authorization: `Bearer ${token}` },
        source: "provider",
        reject: () => {
          rejected.push(token);
          at += 1;
        },
      };
    };
    return { authorize, rejected };
  }

  for (const refusal of [401, 403] as const)
    it(`is dropped, asked again and sent once more after a ${refusal}`, async () => {
      const { url, seen } = await serve(refusal);
      const { authorize, rejected } = providerTokens(["stale", "good"]);
      const reports: EgressRequestFacts[] = [];
      const connection = await openMcpServer({
        server: { name: "local", type: "streamable-http", url },
        authorize,
        errorExcerptChars: RUNTIME_LIMIT_DEFAULTS.errorExcerptChars,
        report: (facts) => reports.push(facts),
      });
      try {
        expect(
          await callMcpTool(connection.client, "echo", { text: "hi" }, { maxResultBytes: RUNTIME_LIMIT_DEFAULTS.toolAnswerBytes }),
        ).toEqual({ kind: "completed", output: "hi" });
      } finally {
        await connection.close();
      }
      expect(rejected).toEqual(["stale"]);
      expect(seen.slice(0, 2)).toEqual(["Bearer stale", "Bearer good"]);
      // Each credentialed request is reported, the refused one included; no TLS on plain http.
      expect(reports[0]).toEqual({
        kind: "mcp",
        host: "127.0.0.1",
        method: "POST",
        status: refusal,
        durationMs: expect.any(Number),
        credential: { source: "provider" },
      });
      expect(reports[1]).toMatchObject({ kind: "mcp", status: 200, credential: { source: "provider" } });
    });

  it("is sent once more only: a second refusal is the server's answer", async () => {
    const { url, seen } = await serve(401);
    const { authorize, rejected } = providerTokens(["stale", "still-stale"]);
    const error = await openMcpServer({
      server: { name: "local", type: "streamable-http", url },
      authorize,
      errorExcerptChars: RUNTIME_LIMIT_DEFAULTS.errorExcerptChars,
    }).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(diagnosticFromError("local", error).message).toBe("MCP server returned 401");
    expect(rejected).toEqual(["stale"]);
    expect(seen).toEqual(["Bearer stale", "Bearer still-stale"]);
  });

  it("is never retried for a workspace credential", async () => {
    const { url, seen } = await serve(401);
    const error = await openMcpServer({
      server: { name: "local", type: "streamable-http", url },
      authorize: async (target) => ({ status: "authorized", url: target, headers: { authorization: "Bearer w" }, source: "workspace" }),
      errorExcerptChars: RUNTIME_LIMIT_DEFAULTS.errorExcerptChars,
    }).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(diagnosticFromError("local", error).message).toBe("MCP server returned 401");
    expect(seen).toEqual(["Bearer w"]);
  });

  it("refuses the call with credential_unavailable when the provider fails", async () => {
    const { url, seen } = await serve(401);
    const error = await openMcpServer({
      server: { name: "local", type: "streamable-http", url },
      authorize: async (target) => ({ status: "refused", url: target, credentialIds: [], reason: CREDENTIAL_UNAVAILABLE }),
      errorExcerptChars: RUNTIME_LIMIT_DEFAULTS.errorExcerptChars,
    }).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(diagnosticFromError("local", error)).toMatchObject({
      outcome: "refused",
      message: "MCP authorization refused: credential_unavailable",
    });
    expect(seen).toEqual([]);
  });
});

describe("a model key from the provider", () => {
  afterEach(() => vi.unstubAllGlobals());

  const request: ModelGateRequest = {
    tenantId: "tn_1",
    sessionId: "ses_1",
    turnId: "turn-1",
    agentId: "bot",
    effectId: "turn-1:0:model:1",
    invocationId: "1",
    call: { executionId: "exec-1", tools: [], prompt: [{ kind: "message", role: "user", content: [{ type: "text", text: "hi" }] }] },
  };

  const secret = (key: string): HostModelSecret => ({
    provider: "custom",
    model: "test-model",
    baseUrl: "https://models.example.test/v1",
    authType: "provider",
    credential: { type: "api_key", key },
  });

  function completion(): Response {
    const chunks = [
      { id: "t", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] },
      { id: "t", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ];
    return new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  }

  it("is asked again once and the call made once more when the model provider refuses it", async () => {
    const keys = ["sk-stale", "sk-fresh"];
    const sent: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, options: RequestInit) => {
        const authorization = new Headers(options.headers).get("authorization");
        sent.push(authorization);
        return authorization === "Bearer sk-fresh"
          ? completion()
          : new Response(JSON.stringify({ error: { message: "invalid api key" } }), { status: 401 });
      }),
    );
    const dropped: string[] = [];
    const reports: { sessionId: string; facts: EgressRequestFacts; turnId?: string }[] = [];
    const gate = inProcessModelGate({
      readHostModel: async () => secret(keys[0]!),
      writeHostCredential: async () => {},
      settings: { retryBaseDelayMs: 1, attempts: 1 },
      dropProviderKey: (_request, provider) => {
        dropped.push(provider);
        keys.shift();
      },
      report: (sessionId, facts, turnId) => reports.push({ sessionId, facts, ...(turnId ? { turnId } : {}) }),
    });
    const outcome = await gate.call(request, new AbortController().signal);
    expect(outcome).not.toHaveProperty("kind", "failed");
    expect(dropped).toEqual(["custom"]);
    expect(sent).toEqual(["Bearer sk-stale", "Bearer sk-fresh"]);
    expect(reports).toHaveLength(2);
    expect(reports[1]).toEqual({
      sessionId: "ses_1",
      turnId: "turn-1",
      facts: {
        kind: "model",
        host: "models.example.test",
        method: "POST",
        durationMs: expect.any(Number),
        credential: { source: "provider", name: "custom" },
      },
    });
  });

  it("refuses the call with credential_unavailable, sending nothing, when the provider has none", async () => {
    const provider = vi.fn();
    vi.stubGlobal("fetch", provider);
    const reports: unknown[] = [];
    const gate = inProcessModelGate({
      readHostModel: async () => {
        throw new ModelCredentialUnavailable("the credential provider has no key of custom for this session", false);
      },
      writeHostCredential: async () => {},
      dropProviderKey: () => expect.fail("nothing to drop"),
      report: (...args) => reports.push(args),
    });
    expect(await gate.call(request, new AbortController().signal)).toEqual({
      kind: "failed",
      code: "auth",
      message: "credential_unavailable: the credential provider has no key of custom for this session",
      retryable: false,
    });
    expect(provider).not.toHaveBeenCalled();
    expect(reports).toEqual([]);
  });
});

describe("egress.request", () => {
  const stores: SessionStore[] = [];
  afterEach(async () => {
    for (const store of stores.splice(0)) {
      await store.close();
      await dropTestTenant(store.tenantId);
    }
  });

  it("is in the event catalog, and the Host serves session-credentials", () => {
    expect(EVENT_CATALOG["egress.request"]).toMatchObject({ layer: "runtime", version: 1 });
    expect(
      EVENT_CATALOG["egress.request"].payload.safeParse({
        kind: "shell",
        host: "api.github.com",
        method: "GET",
        status: 200,
        durationMs: 12,
        credential: { source: "provider", name: "GH_TOKEN" },
        tls: { version: "TLSv1.3", group: "X25519MLKEM768", cipher: "TLS_AES_256_GCM_SHA384" },
      }).success,
    ).toBe(true);
    expect(EVENT_CATALOG["egress.request"].payload.safeParse({ kind: "ftp", host: "x" }).success).toBe(false);
    expect(HOST_PROTOCOL.features).toContain("session-credentials");
  });

  it("is written on the session's record by the gate that sent the request, in its running turn", async () => {
    const store = await createTestSessionStore();
    stores.push(store);
    await store.tx((t) =>
      t.put("sessions", "ses_1", {
        id: "ses_1",
        agentId: "bot",
        ownerUserId: "user-1",
        manifest: { id: "bot" },
        manifestHash: "h",
        status: "running",
        activeTurnId: "turn-1",
        creation: {},
      }),
    );
    const record = sessionEgressRecorder(store, quiet, "tool-gate");
    const facts: EgressRequestFacts = { kind: "mcp", host: "mcp.example.com", method: "POST", status: 200, credential: { source: "workspace", name: "github" } };
    record("ses_1", facts);
    // A session that is gone gets nothing, and fails nothing.
    record("ses_gone", facts);
    await vi.waitFor(async () => {
      const rows = await store.record().readRange(store.tenantId, "ses_1", 0, 100);
      expect(rows.map((row) => row.body).filter((event) => event.type === "egress.request")).toEqual([
        expect.objectContaining({ turnId: "turn-1", payload: facts, source: { kind: "tool-gate", id: "runtime" } }),
      ]);
    });
  });

  it("carries the TLS its connection negotiated, and warns once per host and group for a classical key exchange", async () => {
    const authority = createCertificateAuthority({ commonName: "egress.request test CA" });
    const pair = leafKeyPair();
    const server = createHttpsServer(
      { key: pair.privateKey, cert: issueLeafCertificate({ authority, host: "egress.test", publicKey: pair.publicKey }) },
      (_req, res) => res.end("ok"),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const port = (server.address() as { port: number }).port;
      const socket = tlsConnect({ host: "127.0.0.1", port, servername: "egress.test", ca: authority.certificate, ecdhCurve: "X25519" });
      await new Promise<void>((resolve, reject) => socket.once("secureConnect", resolve).once("error", reject));
      const tls = tlsFactsOf(socket);
      socket.destroy();
      expect(tls).toMatchObject({ version: "TLSv1.3", group: "X25519", cipher: expect.stringMatching(/^TLS_/) });
      expect(tlsFactsOf(undefined)).toBeUndefined();
      expect(isPostQuantumGroup("X25519MLKEM768")).toBe(true);
      expect(isPostQuantumGroup("SecP384r1MLKEM1024")).toBe(true);
      expect(isPostQuantumGroup(tls!.group)).toBe(false);
      const warnings: { message: string; fields?: Record<string, unknown> }[] = [];
      const logger = { ...quiet, warn: (message: string, fields?: Record<string, unknown>) => warnings.push({ message, ...(fields ? { fields } : {}) }) };
      const keyed: EgressRequestFacts = { kind: "shell", host: "classical.example.com", credential: { source: "provider" }, tls: tls! };
      warnClassical(logger, keyed);
      warnClassical(logger, keyed);
      // No credential, or a post-quantum group: nothing to warn about.
      warnClassical(logger, { kind: "model", host: "other.example.com", tls: tls! });
      warnClassical(logger, { ...keyed, host: "pq.example.com", tls: { ...tls!, group: "X25519MLKEM768" } });
      expect(warnings).toEqual([
        {
          message: "egress.classical_key_exchange",
          fields: { host: "classical.example.com", kind: "shell", version: "TLSv1.3", group: "X25519" },
        },
      ]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
