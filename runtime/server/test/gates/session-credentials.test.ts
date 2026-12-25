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
import { EVENT_CATALOG, RUNTIME_LIMIT_DEFAULTS, ToolCompletedPayloadSchema } from "@nylorun/core/contracts";
import { Agent } from "@nylorun/core/define";
import type { HostEffect } from "@nylorun/harness/run";
import { HOST_PROTOCOL } from "@nylorun/core/compatibility";
import type {
  SessionCredential,
  SessionCredentialTarget,
  SessionVariable,
  UnavailableSessionVariable,
} from "../../src/gates/credential-provider.js";
import {
  isPostQuantumGroup,
  sessionEgressRecorder,
  tlsFactsOf,
  warnClassical,
  type EgressRequestFacts,
} from "../../src/gates/egress-request.js";
import { inProcessModelGate } from "../../src/gates/in-process.js";
import type { ModelGateRequest } from "../../src/gates/model-gate.js";
import { credentialMissingRecorder, credentialUsedRecorder, type CredentialMissingFacts } from "../../src/gates/credential-missing.js";
import { releaseSessionVariable, sessionVariableFor } from "../../src/gates/tenant-vaults.js";
import { HEADERS_UNSEEN } from "../../src/gates/egress-credentials.js";
import { createCertificateAuthority, issueLeafCertificate, leafKeyPair } from "../../src/keys/x509.js";
import { callMcpTool, diagnosticFromError, McpCallFailed, openMcpServer, type McpToolFailure } from "../../src/shared/mcp/connect.js";
import { McpPool } from "../../src/shared/mcp/pool.js";
import { mcpDiscovered } from "../../src/shared/mcp/snapshot.js";
import type { SessionStore } from "../../src/store/types.js";
import { toolCompleted } from "../../src/tenant/transcript.js";
import { ModelCredentialUnavailable } from "../../src/vault/host-model.js";
import type { AuthorizeResult, HostModelSecret } from "../../src/vault/service.js";
import { CREDENTIAL_UNAVAILABLE, sessionCredentials } from "../../src/vault/sources.js";
import { createTestSessionStore, dropTestTenant } from "../support/store.js";

const quiet = { info() {}, warn() {}, error() {} };

/** A provider stub: what it answers per target, and what it was asked and told to drop. */
function stubProvider(answers: {
  credential?: (target: SessionCredentialTarget, sessionId: string) => SessionCredential;
  variables?: (sessionId: string) => readonly SessionVariable[];
  unavailable?: (sessionId: string) => readonly UnavailableSessionVariable[];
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
      sessionVariables: async (_tenantId: string, sessionId: string) => ({
        variables: answers.variables?.(sessionId) ?? [],
        unavailable: answers.unavailable?.(sessionId) ?? [],
      }),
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
    const own: AuthorizeResult = { status: "authorized", url: URL_, headers: { authorization: "Bearer w" }, source: "session" };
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

  it("goes without one with the provider's reason and vault, for the call's error to name", async () => {
    const unauthenticated: AuthorizeResult = { status: "unauthenticated", url: URL_, headers: {} };
    for (const answer of [
      { status: "none", reason: "none" },
      { status: "none", reason: "needs_sign_in", vault: "vlt_team" },
      { status: "none", reason: "needs_value", vault: "vlt_team" },
    ] as const) {
      const { provider } = stubProvider({ credential: () => answer });
      const { status: _, ...facts } = answer;
      expect(await sessionCredentials(vaultAnswering(unauthenticated), session, { url: URL_ }, { tenantId: "tn_1", provider })).toEqual({
        ...unauthenticated,
        ...facts,
      });
    }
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

  it("reports a variable the provider has no value for as missing, with its reason and vault", async () => {
    const reported: { sessionId: string; facts: CredentialMissingFacts }[] = [];
    const missing = (sessionId: string, facts: CredentialMissingFacts) => void reported.push({ sessionId, facts });
    const signIn = stubProvider({ variables, credential: () => ({ status: "none", reason: "needs_sign_in", vault: "vlt_team" }) });
    expect(await releaseSessionVariable(signIn.provider, "tn_1", ["ses_b"], "api.github.com", missing)).toEqual({
      status: "refused",
      reason: CREDENTIAL_UNAVAILABLE,
    });
    const none = stubProvider({ variables, credential: () => ({ status: "none" }) });
    await releaseSessionVariable(none.provider, "tn_1", ["ses_b"], "raw.githubusercontent.com", missing);
    expect(reported).toEqual([
      { sessionId: "ses_b", facts: { kind: "variable", name: "GH_TOKEN", host: "api.github.com", reason: "needs_sign_in", vault: "vlt_team" } },
      { sessionId: "ses_b", facts: { kind: "variable", name: "GH_TOKEN", host: "raw.githubusercontent.com" } },
    ]);
    // A provider that failed, or a value it gave, is not a missing credential.
    const failing = stubProvider({ variables, credential: () => ({ status: "unavailable", reason: "timeout" }) });
    await releaseSessionVariable(failing.provider, "tn_1", ["ses_b"], "api.github.com", missing);
    const found = stubProvider({ variables, credential: () => ({ status: "found", value: "Bearer ghp_1" }) });
    await releaseSessionVariable(found.provider, "tn_1", ["ses_b"], "api.github.com", missing);
    expect(reported).toHaveLength(2);
  });
});

describe("a provider variable the session's workspace can't use", () => {
  const unavailable = (sessionId: string): readonly UnavailableSessionVariable[] =>
    sessionId === "ses_b"
      ? [
          { name: "VERCEL_TOKEN", hosts: ["api.vercel.com"], header: "Authorization", reason: "none" },
          { name: "NPM_TOKEN", hosts: ["registry.npmjs.org"], header: "Authorization", reason: "needs_value", vault: "team" },
          { name: "LINEAR_KEY", hosts: ["*.linear.app"], header: "X-Api-Key", reason: "needs_sign_in", vault: "ops" },
        ]
      : [];
  const reports = () => {
    const reported: { sessionId: string; facts: CredentialMissingFacts }[] = [];
    return { reported, missing: (sessionId: string, facts: CredentialMissingFacts) => void reported.push({ sessionId, facts }) };
  };

  it("refuses a request that sends its stand-in in its header, naming it, and reports it with its reason and vault", async () => {
    const { provider, asked } = stubProvider({ unavailable });
    const { reported, missing } = reports();
    expect(
      await releaseSessionVariable(provider, "tn_1", ["ses_a", "ses_b"], "registry.npmjs.org", missing, {
        authorization: "Bearer nylorun_managed",
      }),
    ).toEqual({
      status: "refused",
      reason: CREDENTIAL_UNAVAILABLE,
      message: "NPM_TOKEN is not available for registry.npmjs.org: no vault of this session's sandbox has a value for it",
    });
    // Its own header, by its name, and a stand-in sent as the whole value.
    expect(
      await releaseSessionVariable(provider, "tn_1", ["ses_b"], "api.linear.app", missing, { "x-api-key": "nylorun_managed" }),
    ).toMatchObject({ status: "refused", reason: CREDENTIAL_UNAVAILABLE, message: expect.stringContaining("LINEAR_KEY") });
    expect(
      await releaseSessionVariable(provider, "tn_1", ["ses_b"], "api.vercel.com", missing, { authorization: ["token nylorun_managed"] }),
    ).toMatchObject({ status: "refused", reason: CREDENTIAL_UNAVAILABLE });
    expect(reported).toEqual([
      { sessionId: "ses_b", facts: { kind: "variable", name: "NPM_TOKEN", host: "registry.npmjs.org", reason: "needs_value", vault: "team" } },
      { sessionId: "ses_b", facts: { kind: "variable", name: "LINEAR_KEY", host: "api.linear.app", reason: "needs_sign_in", vault: "ops" } },
      { sessionId: "ses_b", facts: { kind: "variable", name: "VERCEL_TOKEN", host: "api.vercel.com", reason: "none" } },
    ]);
    // Never asked for a value it does not have.
    expect(asked).toEqual([]);
  });

  it("lets a request that doesn't send its stand-in go as it is, reporting nothing", async () => {
    const { provider } = stubProvider({ unavailable });
    const { reported, missing } = reports();
    for (const headers of [
      undefined,
      {},
      { authorization: "Bearer someone-elses-token" },
    ])
      expect(await releaseSessionVariable(provider, "tn_1", ["ses_b"], "registry.npmjs.org", missing, headers)).toEqual({
        status: "none",
      });
    // A host none of its hosts holds is none too.
    expect(
      await releaseSessionVariable(provider, "tn_1", ["ses_b"], "npmjs.org", missing, { authorization: "Bearer nylorun_managed" }),
    ).toEqual({ status: "none" });
    expect(reported).toEqual([]);
  });

  it("refuses a stand-in sent in another key header than the variable's: it is the variable's all the same", async () => {
    const { provider } = stubProvider({ unavailable });
    const { reported, missing } = reports();
    expect(
      await releaseSessionVariable(provider, "tn_1", ["ses_b"], "registry.npmjs.org", missing, { "x-api-key": "nylorun_managed" }),
    ).toMatchObject({ status: "refused", reason: CREDENTIAL_UNAVAILABLE });
    expect(reported).toHaveLength(1);
  });

  it("refuses and names it on Agent Substrate's decide route, which sees no request (HEADERS_UNSEEN)", async () => {
    const { provider, asked } = stubProvider({ unavailable });
    const { reported, missing } = reports();
    expect(await releaseSessionVariable(provider, "tn_1", ["ses_b"], "api.vercel.com", missing, HEADERS_UNSEEN)).toEqual({
      status: "refused",
      reason: CREDENTIAL_UNAVAILABLE,
      message: "VERCEL_TOKEN is not available for api.vercel.com: no vault of this session's sandbox has a value for it",
    });
    expect(reported).toEqual([
      { sessionId: "ses_b", facts: { kind: "variable", name: "VERCEL_TOKEN", host: "api.vercel.com", reason: "none" } },
    ]);
    // A host none of its variables holds is still none.
    expect(await releaseSessionVariable(provider, "tn_1", ["ses_b"], "example.com", missing, HEADERS_UNSEEN)).toEqual({ status: "none" });
    expect(asked).toEqual([]);
  });

  it("names the variable whose header the request carried when two share a host", async () => {
    // The decide route sees no header values, only the header the keyed rule replaced. Every
    // stand-in is the same, so that header is what says which variable the request meant.
    const shared = (sessionId: string): readonly UnavailableSessionVariable[] =>
      sessionId === "ses_c"
        ? [
            { name: "QA_SECRET", hosts: ["httpbin.org"], header: "Authorization", reason: "none" },
            { name: "REPRO_TOKEN", hosts: ["httpbin.org"], header: "X-Dx-Test-Key", reason: "none" },
          ]
        : [];
    const { provider, asked } = stubProvider({ unavailable: shared });
    const { reported, missing } = reports();
    expect(await releaseSessionVariable(provider, "tn_1", ["ses_c"], "httpbin.org", missing, HEADERS_UNSEEN, "x-dx-test-key")).toMatchObject({
      status: "refused",
      message: expect.stringContaining("REPRO_TOKEN"),
    });
    expect(await releaseSessionVariable(provider, "tn_1", ["ses_c"], "httpbin.org", missing, HEADERS_UNSEEN, "authorization")).toMatchObject({
      status: "refused",
      message: expect.stringContaining("QA_SECRET"),
    });
    expect(reported.map((r) => r.facts.name)).toEqual(["REPRO_TOKEN", "QA_SECRET"]);
    expect(asked).toEqual([]);
  });

  it("refuses a request in a variable's own header though another, usable, variable holds the host", async () => {
    const { provider, asked } = stubProvider({
      variables: (sessionId) => (sessionId === "ses_c" ? [{ name: "QA_SECRET", hosts: ["httpbin.org"], header: "Authorization" }] : []),
      unavailable: (sessionId) =>
        sessionId === "ses_c" ? [{ name: "REPRO_TOKEN", hosts: ["httpbin.org"], header: "X-Dx-Test-Key", reason: "none" }] : [],
      credential: () => ({ status: "found", value: "Bearer qa_1" }),
    });
    const { reported, missing } = reports();
    expect(await releaseSessionVariable(provider, "tn_1", ["ses_c"], "httpbin.org", missing, HEADERS_UNSEEN, "x-dx-test-key")).toMatchObject({
      status: "refused",
      message: expect.stringContaining("REPRO_TOKEN"),
    });
    expect(asked).toEqual([]);
    // A common key header goes to the usable variable, as before.
    expect(await releaseSessionVariable(provider, "tn_1", ["ses_c"], "httpbin.org", missing, HEADERS_UNSEEN, "authorization")).toMatchObject({
      status: "released",
      name: "QA_SECRET",
    });
    expect(reported.map((r) => r.facts.name)).toEqual(["REPRO_TOKEN"]);
  });

  it("gives way to a variable a running session may use for the same host", async () => {
    const { provider, asked } = stubProvider({
      // ses_a's workspace can't use NPM_TOKEN; ses_b's holds a value for its own NPM_TOKEN.
      unavailable: (sessionId) => (sessionId === "ses_a" ? unavailable("ses_b") : []),
      variables: (sessionId) =>
        sessionId === "ses_b" ? [{ name: "NPM_TOKEN", hosts: ["registry.npmjs.org"], header: "Authorization" }] : [],
      credential: () => ({ status: "found", value: "Bearer npm_1" }),
    });
    const { reported, missing } = reports();
    expect(
      await releaseSessionVariable(provider, "tn_1", ["ses_a", "ses_b"], "registry.npmjs.org", missing, {
        authorization: "Bearer nylorun_managed",
      }),
    ).toMatchObject({ status: "released", header: "Authorization", name: "NPM_TOKEN", sessionId: "ses_b" });
    expect(asked).toHaveLength(1);
    expect(reported).toEqual([]);
    expect(await sessionVariableFor(provider, "tn_1", ["ses_a", "ses_b"], "registry.npmjs.org")).toMatchObject({
      sessionId: "ses_b",
      variable: { name: "NPM_TOKEN" },
    });
    expect(await sessionVariableFor(provider, "tn_1", ["ses_a"], "registry.npmjs.org")).toMatchObject({
      sessionId: "ses_a",
      unavailable: true,
      variable: { name: "NPM_TOKEN", reason: "needs_value", vault: "team" },
    });
  });
});

describe("a call the MCP server refused for want of a credential", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  });

  /** An MCP server whose `tools/call` answers `401` unless it gets `Bearer good`. */
  async function serve(): Promise<string> {
    const http = createServer(async (req, res) => {
      if (req.method !== "POST") return void res.writeHead(405).end();
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString()) as { method?: string };
      if (body.method === "tools/call" && req.headers.authorization !== "Bearer good")
        return void res.writeHead(401).end(`no: ${req.headers.authorization ?? "none"}`);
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
      await transport.handleRequest(req, res, body);
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    servers.push(http);
    return `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`;
  }

  async function call(url: string, result: (url: string) => AuthorizeResult) {
    const connection = await openMcpServer({
      server: { name: "local", type: "streamable-http", url },
      authorize: async (target) => result(target),
      errorExcerptChars: RUNTIME_LIMIT_DEFAULTS.errorExcerptChars,
    });
    try {
      return await callMcpTool(connection.client, "echo", { text: "hi" }, { maxResultBytes: RUNTIME_LIMIT_DEFAULTS.toolAnswerBytes });
    } finally {
      await connection.close();
    }
  }

  const effect = { context: { callId: "call_1", invocationId: "inv_1" }, toolName: "local__echo" } as unknown as HostEffect;

  it("names its URL, that none was sent, and the provider's reason and vault, in tool.completed", async () => {
    const url = await serve();
    const outcome = await call(url, (target) => ({
      status: "unauthenticated",
      url: target,
      headers: {},
      reason: "needs_sign_in",
      vault: "vlt_team",
    }));
    expect(outcome).toMatchObject({
      kind: "failed",
      code: "credential_rejected",
      server: "local",
      credential: { kind: "mcp", url, sent: false, reason: "needs_sign_in", vault: "vlt_team" },
    });
    const payload = toolCompleted(effect, outcome);
    expect(payload?.error).toEqual({
      code: "credential_rejected",
      message: "The MCP server 'local' answered HTTP 401: it needs a credential, and the session's Agent holds none for it",
      server: "local",
      credential: { kind: "mcp", url, sent: false, reason: "needs_sign_in", vault: "vlt_team" },
      retryable: false,
    });
    expect(ToolCompletedPayloadSchema.safeParse(payload).success).toBe(true);
  });

  it("names a credential that was sent, never its value, and leaves the provider's reason out", async () => {
    const url = await serve();
    const outcome = await call(url, (target) => ({
      status: "authorized",
      url: target,
      headers: { authorization: "Bearer stale-secret-0123" },
      source: "session",
    }));
    expect((outcome as McpToolFailure).credential).toEqual({ kind: "mcp", url, sent: true });
    const payload = toolCompleted(effect, outcome);
    expect(payload?.error).toMatchObject({ code: "credential_rejected", credential: { kind: "mcp", url, sent: true } });
    expect(JSON.stringify(payload)).not.toContain("stale-secret-0123");
  });

  it("names the server's URL by its origin and path only: a token in its query never reaches the event", async () => {
    const base = await serve();
    const outcome = await call(`${base}?key=secret-q-0123#x`, (target) => ({ status: "unauthenticated", url: target, headers: {} }));
    expect((outcome as McpToolFailure).credential).toEqual({ kind: "mcp", url: base, sent: false });
    const payload = toolCompleted(effect, outcome);
    expect(payload?.error).toMatchObject({ credential: { kind: "mcp", url: base, sent: false } });
    expect(JSON.stringify(payload)).not.toContain("secret");
    // Whatever a gate sent, the event records the origin and path.
    const relayed = toolCompleted(effect, {
      kind: "failed",
      code: "credential_rejected",
      message: "m",
      credential: { kind: "mcp", url: "https://host.test/path?key=secret#x", sent: true },
    });
    expect(relayed?.error).toMatchObject({ credential: { kind: "mcp", url: "https://host.test/path", sent: true } });
    expect(JSON.stringify(relayed)).not.toContain("secret");
  });

  it("keeps its credential across the gate's wire, and records only the credential's named fields", async () => {
    const credential = { kind: "mcp", url: URL_, sent: false, reason: "none" } as const;
    const failure = JSON.parse(
      JSON.stringify({
        code: "credential_rejected",
        message: "The MCP server 'local' answered HTTP 401: it needs a credential, and the session's Agent holds none for it",
        sent: true,
        retryable: false,
        server: "local",
        credential,
      }),
    );
    expect(McpCallFailed.from(failure).outcome()).toMatchObject({ code: "credential_rejected", credential });
    // A gate before the field: the message alone says whether one was sent.
    const { credential: _, ...older } = failure;
    expect(McpCallFailed.from(older).outcome()).not.toHaveProperty("credential");
    // Anything else an outcome's credential carries is not recorded, and a malformed one not at all.
    const extra = toolCompleted(effect, {
      kind: "failed",
      code: "credential_rejected",
      message: "m",
      credential: { ...credential, headers: { authorization: "Bearer x-secret" } },
    });
    expect(extra?.error).toMatchObject({ credential });
    expect(JSON.stringify(extra)).not.toContain("x-secret");
    const malformed = toolCompleted(effect, { kind: "failed", code: "credential_rejected", message: "m", credential: { url: URL_ } });
    expect(malformed?.error).not.toHaveProperty("credential");
  });
});

describe("a server that refused discovery for want of a credential", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  });

  /** An MCP server that answers every request `401`, its `initialize` included; `sse` its stream too. */
  async function serve(): Promise<{ url: string; seen: (string | undefined)[] }> {
    const seen: (string | undefined)[] = [];
    const http = createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(401, { "www-authenticate": 'Bearer realm="mcp"' }).end(`no: ${req.headers.authorization ?? "none"}`);
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    servers.push(http);
    return { url: `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`, seen };
  }

  /**
   * Discovers the server through a session's MCP pool, as a session's first turn does, with
   * `authorize` for its credential: the server's `mcp.discovered` entry.
   */
  async function discover(
    url: string,
    authorize: (url: string) => Promise<AuthorizeResult>,
    type: "streamable-http" | "sse" = "streamable-http",
  ) {
    const manifest = Agent({ id: "bot" }).mcp({ linear: { type, url } }).build().manifest;
    const pool = new McpPool({
      openRemote: () =>
        openMcpServer({
          server: { name: "linear", type, url },
          authorize,
          errorExcerptChars: RUNTIME_LIMIT_DEFAULTS.errorExcerptChars,
        }),
    });
    const found = await pool.discover({ sessionId: "ses_1", manifest, manifestHash: "h", maxInstructionBytes: 4096 });
    await pool.close();
    const payload = mcpDiscovered(found.snapshot, found.diagnostics, manifest);
    expect(EVENT_CATALOG["mcp.discovered"].payload.safeParse(payload).success).toBe(true);
    expect(payload.servers).toHaveLength(1);
    return payload.servers[0]!;
  }

  /** `authorize` as a session's is: the workspace's vault has none, so the provider is asked. */
  const fromProvider = (answer: SessionCredential) => {
    const { provider } = stubProvider({ credential: () => answer });
    return (url: string) =>
      sessionCredentials(vaultAnswering({ status: "unauthenticated", url, headers: {} }), session, { url }, { tenantId: "tn_1", provider });
  };

  it("names its URL, that none was sent, and the provider's reason none", async () => {
    const { url, seen } = await serve();
    expect(await discover(url, fromProvider({ status: "none", reason: "none" }))).toEqual({
      serverName: "linear",
      outcome: "failed",
      message: "MCP server returned 401",
      tools: 0,
      credential: { kind: "mcp", url, sent: false, reason: "none" },
    });
    expect(seen[0]).toBeUndefined();
  });

  it("names the vault whose credential nobody signed in to", async () => {
    const { url } = await serve();
    expect(await discover(url, fromProvider({ status: "none", reason: "needs_sign_in", vault: "vlt_team" }))).toMatchObject({
      outcome: "failed",
      message: "MCP server returned 401",
      credential: { kind: "mcp", url, sent: false, reason: "needs_sign_in", vault: "vlt_team" },
    });
  });

  it("names a credential that was sent and rejected, never its value, and no reason", async () => {
    const { url, seen } = await serve();
    const entry = await discover(url, async (target) => ({
      status: "authorized",
      url: target,
      headers: { authorization: "Bearer stale-secret-0123" },
      source: "session",
    }));
    expect(entry).toMatchObject({ outcome: "failed", message: "MCP server returned 401" });
    expect(entry.credential).toEqual({ kind: "mcp", url, sent: true });
    expect(seen).toEqual(["Bearer stale-secret-0123"]);
    expect(JSON.stringify(entry)).not.toContain("stale-secret-0123");
  });

  it("names a provider credential the server refused twice as sent", async () => {
    const { url, seen } = await serve();
    const { provider, dropped } = stubProvider({
      credential: () => ({ status: "found", headers: { authorization: "Bearer provider-secret-0123" } }),
    });
    const entry = await discover(url, (target) =>
      sessionCredentials(vaultAnswering({ status: "unauthenticated", url: target, headers: {} }), session, { url: target }, {
        tenantId: "tn_1",
        provider,
      }),
    );
    expect(entry.credential).toEqual({ kind: "mcp", url, sent: true });
    expect(seen).toEqual(["Bearer provider-secret-0123", "Bearer provider-secret-0123"]);
    expect(dropped).toHaveLength(1);
    expect(JSON.stringify(entry)).not.toContain("provider-secret-0123");
  });

  it("names the server's URL by its origin and path only: a token in its query never reaches the event", async () => {
    const { url } = await serve();
    const entry = await discover(`${url}?key=secret-q-0123#x`, fromProvider({ status: "none", reason: "none" }));
    expect(entry.credential).toEqual({ kind: "mcp", url, sent: false, reason: "none" });
    expect(JSON.stringify(entry)).not.toContain("secret");
  });

  it("names it for an sse server whose event stream answered 401", async () => {
    const { url } = await serve();
    expect(await discover(url, fromProvider({ status: "none", reason: "needs_value", vault: "vlt_team" }), "sse")).toMatchObject({
      outcome: "failed",
      message: "MCP server returned 401",
      credential: { kind: "mcp", url, sent: false, reason: "needs_value", vault: "vlt_team" },
    });
  });

  it("is left out for a server that failed otherwise, and for one whose vault refused", async () => {
    const { url } = await serve();
    expect(diagnosticFromError("linear", new Error("connect ECONNREFUSED 127.0.0.1:1"))).not.toHaveProperty("credential");
    const refused = await discover(url, async (target) => ({
      status: "refused",
      url: target,
      credentialIds: [],
      reason: CREDENTIAL_UNAVAILABLE,
    }));
    expect(refused).toMatchObject({ outcome: "refused" });
    expect(refused).not.toHaveProperty("credential");
  });

  it("records only the credential's named fields, its URL without a query, and nothing malformed", () => {
    const snapshot = { snapshotSchemaVersion: 2 as const, manifestHash: "h", servers: [] };
    const payload = mcpDiscovered(snapshot, [
      {
        serverName: "linear",
        outcome: "failed",
        message: "MCP server returned 401",
        credential: {
          kind: "mcp",
          url: "https://mcp.example.com/mcp?key=secret#x",
          sent: false,
          reason: "none",
          headers: { authorization: "Bearer x-secret" },
        } as never,
      },
      { serverName: "other", outcome: "failed", message: "MCP server returned 401", credential: { url: URL_ } as never },
    ]);
    expect(payload.servers[0]!.credential).toEqual({ kind: "mcp", url: URL_, sent: false, reason: "none" });
    expect(payload.servers[1]).not.toHaveProperty("credential");
    expect(JSON.stringify(payload)).not.toContain("secret");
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
      authorize: async (target) => ({ status: "authorized", url: target, headers: { authorization: "Bearer w" }, source: "session" }),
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
    const facts: EgressRequestFacts = { kind: "mcp", host: "mcp.example.com", method: "POST", status: 200, credential: { source: "session", name: "github" } };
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

describe("credential.missing", () => {
  const stores: SessionStore[] = [];
  afterEach(async () => {
    for (const store of stores.splice(0)) {
      await store.close();
      await dropTestTenant(store.tenantId);
    }
  });

  it("is in the event catalog, a runtime event egress-gate writes", () => {
    expect(EVENT_CATALOG["credential.missing"]).toMatchObject({ layer: "runtime", source: "egress-gate", version: 1 });
    const parse = (payload: unknown) => EVENT_CATALOG["credential.missing"].payload.safeParse(payload).success;
    expect(parse({ kind: "variable", name: "GH_TOKEN", host: "api.github.com" })).toBe(true);
    expect(
      parse({
        kind: "variable",
        name: "GH_TOKEN",
        host: "api.github.com",
        reason: "needs_value",
        vault: "vlt_team",
        plugin: { name: "github", version: "1.0.0" },
        skill: "triage",
      }),
    ).toBe(true);
    expect(parse({ kind: "variable", name: "GH_TOKEN", host: "api.github.com", reason: "expired" })).toBe(false);
    expect(parse({ kind: "mcp", name: "GH_TOKEN", host: "api.github.com" })).toBe(false);
  });

  it("is written on the session's record once per turn, variable and host", async () => {
    const store = await createTestSessionStore();
    stores.push(store);
    const put = (activeTurnId: string) =>
      store.tx((t) =>
        t.put("sessions", "ses_1", {
          id: "ses_1",
          agentId: "bot",
          ownerUserId: "user-1",
          manifest: { id: "bot" },
          manifestHash: "h",
          status: "running",
          activeTurnId,
          creation: {},
        }),
      );
    await put("turn-1");
    const record = credentialMissingRecorder(store, quiet);
    const facts: CredentialMissingFacts = { kind: "variable", name: "GH_TOKEN", host: "api.github.com", reason: "needs_sign_in", vault: "vlt_team" };
    const missing = async () =>
      (await store.record().readRange(store.tenantId, "ses_1", 0, 100))
        .map((row) => row.body)
        .filter((event) => event.type === "credential.missing");
    record("ses_1", facts);
    await vi.waitFor(async () => expect(await missing()).toHaveLength(1));
    // The same variable and host again in the turn: nothing more. Another host is its own.
    record("ses_1", facts);
    record("ses_1", { ...facts, host: "uploads.github.com" });
    // A session that is gone gets nothing, and fails nothing.
    record("ses_gone", facts);
    await vi.waitFor(async () => expect(await missing()).toHaveLength(2));
    await put("turn-2");
    record("ses_1", facts);
    await vi.waitFor(async () => expect(await missing()).toHaveLength(3));
    expect(await missing()).toEqual([
      expect.objectContaining({ turnId: "turn-1", payload: facts, source: { kind: "egress-gate", id: "runtime" } }),
      expect.objectContaining({ turnId: "turn-1", payload: { ...facts, host: "uploads.github.com" } }),
      expect.objectContaining({ turnId: "turn-2", payload: facts }),
    ]);
  });

  it("writes credential.used once per turn, variable, host and header", async () => {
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
    expect(EVENT_CATALOG["credential.used"]).toMatchObject({ layer: "runtime", source: "egress-gate", version: 1 });
    const record = credentialUsedRecorder(store, quiet);
    const facts = { name: "GEMINI_API_KEY", host: "generativelanguage.googleapis.com", header: "x-goog-api-key", source: "provider" as const };
    const used = async () =>
      (await store.record().readRange(store.tenantId, "ses_1", 0, 100)).map((row) => row.body).filter((event) => event.type === "credential.used");
    record("ses_1", facts);
    record("ses_1", facts);
    record("ses_1", { ...facts, header: "authorization" });
    await vi.waitFor(async () => expect(await used()).toHaveLength(2));
    expect(await used()).toEqual([
      expect.objectContaining({ turnId: "turn-1", payload: facts }),
      expect.objectContaining({ turnId: "turn-1", payload: { ...facts, header: "authorization" } }),
    ]);
  });

  it("is written once for a command that keeps sending an unavailable variable's stand-in, and never with a value", async () => {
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
    const { provider } = stubProvider({
      unavailable: () => [{ name: "GH_TOKEN", hosts: ["api.github.com"], header: "Authorization", reason: "needs_value", vault: "team" }],
    });
    const record = credentialMissingRecorder(store, quiet);
    const headers = { authorization: "Bearer nylorun_managed" };
    const refusals = [];
    for (let i = 0; i < 3; i += 1)
      refusals.push(await releaseSessionVariable(provider, "tn_1", ["ses_1"], "api.github.com", record, headers));
    expect(new Set(refusals.map((refusal) => JSON.stringify(refusal))).size).toBe(1);
    const missing = async () =>
      (await store.record().readRange(store.tenantId, "ses_1", 0, 100)).map((row) => row.body).filter((event) => event.type === "credential.missing");
    await vi.waitFor(async () => expect(await missing()).toHaveLength(1));
    // A public request to the host in between writes nothing.
    await releaseSessionVariable(provider, "tn_1", ["ses_1"], "api.github.com", record, {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    const events = await missing();
    expect(events).toEqual([
      expect.objectContaining({
        turnId: "turn-1",
        payload: { kind: "variable", name: "GH_TOKEN", host: "api.github.com", reason: "needs_value", vault: "team" },
      }),
    ]);
    // Neither the event nor the refusal carries anything but the stand-in's name: never a value.
    expect(JSON.stringify([events, refusals])).not.toMatch(/nylorun_managed|Bearer/);
  });
});
