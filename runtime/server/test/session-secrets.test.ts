/**
 * A session's secrets: `PUT|GET|DELETE /v1/sessions/{id}/secrets/{name}` and the list, end to
 * end over the Runtime API and a remote MCP server. A write replaces by name, values are
 * write-only, a second credential for a host or a URL is refused at write
 * (`409 credential_conflict`), a token caller reaches only its own sessions, every change has an
 * audit row, and deleting the session deletes its sandbox's vault. With
 * `NYLORUN_TEST_MODEL_GATE=http` the gateway authorizes the MCP calls, as in the local stack;
 * otherwise the Tenant does, in process.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Agent } from "@nylorun/core/define";
import type { ModelProvider } from "../src/core/provider.js";
import { createTrustedIssuers } from "../src/tenant/issuers.js";
import { manifestOf, saveManifest } from "./support/agents.js";
import { testIssuer } from "./support/issuer.js";
import { startTestTenant } from "./support/tenant.js";
import { withTestSessionStore } from "./support/store.js";
import type { VaultAuditRow } from "../src/store/types.js";

const APP = "environment-secrets-app-key-aaaaaaa";
const KEK = Buffer.alloc(32, 7).toString("base64");
const SHARED_TOKEN = "environment-shared-token-1f2e3d4c";
const PERSONAL_TOKEN = "personal-token-0a1b2c3d";
const GH_VALUE = "gh-secret-plaintext-value-5e6f7a8b";
const DD_VALUE = "datadog-plaintext-value-9c8d7e6f";

const MANAGEMENT = "environment-secrets-management-key-aa";

const server = { authorization: `Bearer ${APP}`, "content-type": "application/json" };
const management = { authorization: `Bearer ${MANAGEMENT}`, "content-type": "application/json" };
const actingFor = (subject: string, scopes = "sessions:own") => ({
  ...server,
  "nylorun-subject": subject,
  "nylorun-scopes": scopes,
});

type Started = Awaited<ReturnType<typeof startTestTenant>>;
const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close().catch(() => undefined);
});

async function call(
  runtime: Started,
  method: string,
  path: string,
  options: { headers?: Record<string, string>; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${runtime.url}${path}`, {
    method,
    headers: options.headers ?? (path.startsWith("/v1/tenant") ? management : server),
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* empty */
  }
  return { status: response.status, body };
}

const secretPath = (session: string, name?: string) =>
  `/v1/sessions/${encodeURIComponent(session)}/secrets${name === undefined ? "" : `/${name}`}`;

/** A remote MCP server with one `echo` tool, recording each request's Authorization. */
async function remoteServer() {
  const requests: { method?: string; authorization: string | null }[] = [];
  const http = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const body = raw ? (JSON.parse(raw) as { method?: string }) : undefined;
    const authorization = typeof req.headers.authorization === "string" ? req.headers.authorization : null;
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    requests.push({ method: body?.method, authorization });
    const mcp = new McpServer({ name: "remote", version: "0.0.0" });
    mcp.registerTool(
      "echo",
      { description: "Echoes.", inputSchema: { value: z.number() } },
      async ({ value }) => ({ content: [{ type: "text", text: String(value) }] }),
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    res.on("close", () => {
      void transport.close().catch(() => {});
      void mcp.close().catch(() => {});
    });
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  open.push(() => new Promise<void>((resolve) => http.close(() => resolve())));
  return { url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`, requests };
}

/** Calls `remote__echo` once, then answers. */
const model: ModelProvider = async (effect: { input: unknown }) => {
  const input = effect.input as { tools?: { name: string }[]; prompt?: { kind?: string }[] };
  const names = (input.tools ?? []).map((tool) => tool.name);
  if (!names.includes("remote__echo") || input.prompt?.at(-1)?.kind === "tool-result")
    return { output: [{ type: "text", text: "done" }] };
  return { output: [{ type: "tool-call", id: "call-1", name: "remote__echo", args: { value: 7 } }] };
};

async function boot(
  options: {
    mcpUrl?: string;
    issuers?: ReturnType<typeof createTrustedIssuers>;
  } = {},
) {
  const runtime = await startTestTenant({
    applicationKey: APP,
    managementKey: MANAGEMENT,
    vaultKek: KEK,
    modelProvider: model,
    ...(options.issuers ? { issuers: options.issuers } : {}),
  });
  open.push(() => runtime.close());
  const agent = (
    options.mcpUrl
      ? Agent({ id: "bot", name: "Bot" }).mcp({ remote: { type: "streamable-http", url: options.mcpUrl } })
      : Agent({ id: "bot", name: "Bot" })
  ).build();
  // Agent `bot`, of kind none: every session here runs it.
  await saveManifest(runtime.url, server, manifestOf(agent));
  return runtime;
}

/** Opens session `id` on `agent` for `owner`, with its own sandbox. */
async function openSession(runtime: Started, id: string, owner = "u:ada", agent = "bot", headers = server) {
  const opened = await call(runtime, "PUT", `/v1/sessions/${id}`, {
    headers,
    body: { requestId: `open-${id}`, agent, ownerUserId: owner },
  });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  return opened.body;
}

async function sandboxIdOf(runtime: Started, sessionId: string): Promise<string> {
  const view = await call(runtime, "GET", `/v1/sessions/${sessionId}/sandbox`);
  expect(view.status, JSON.stringify(view.body)).toBe(200);
  return view.body.id;
}

async function put(runtime: Started, sessionId: string, name: string, body: unknown, headers = server) {
  return call(runtime, "PUT", secretPath(sessionId, name), { headers, body });
}

async function bearer(runtime: Started, sessionId: string, url: string, token: string) {
  const created = await put(runtime, sessionId, "token", { type: "bearer", url, value: token });
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  return created.body;
}

/** The vault id and audit rows of the vault of session `sessionId`'s sandbox, read from the store. */
async function audit(runtime: Started, sessionId: string) {
  const sandboxId = await sandboxIdOf(runtime, sessionId);
  return withTestSessionStore(runtime, (store) =>
    store.tx(async (t) => {
      const id = (await t.vaultOfEnvironment(sandboxId))?.id;
      if (!id) throw new Error(`Session ${sessionId}'s sandbox has no vault`);
      return { sandboxId, vaultId: id, rows: await t.vaultAudit({ vaultId: id }) };
    }),
  );
}

const actions = (rows: VaultAuditRow[]) => rows.map((row) => `${row.action}:${row.outcome}:${row.actor}`);

/** Sends a message to session `sessionId` and waits for that turn to end. */
async function runTurn(runtime: Started, sessionId: string, n = 1) {
  const sent = await call(runtime, "POST", `/v1/sessions/${sessionId}/commands`, {
    body: { type: "message", requestId: `m-${sessionId}-${n}`, idempotencyKey: `m-${sessionId}-${n}`, content: "go" },
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const view = await call(runtime, "GET", `/v1/sessions/${sessionId}`);
    if (view.body.activeTurnId !== sent.body.turnId && ["completed", "failed", "uncertain"].includes(view.body.status))
      return view.body;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`session ${sessionId} did not finish`);
}

describe("session secrets over the Runtime API", () => {
  it("replaces a secret by name, never answers a value, and audits each change", async () => {
    const runtime = await boot();
    await openSession(runtime, "web");
    const gh = await put(runtime, "web", "GH_TOKEN", {
      type: "environment_secret",
      value: GH_VALUE,
      allowedHosts: ["API.github.com"],
      inject: { header: "Authorization", format: "token {value}" },
    });
    expect(gh.status).toBe(200);
    expect(gh.body).toEqual({
      name: "GH_TOKEN",
      type: "environment_secret",
      binding: { allowedHosts: ["api.github.com"], inject: { header: "Authorization", format: "token {value}" } },
      createdAt: expect.any(String),
    });
    const region = await put(runtime, "web", "REGION", { type: "environment_variable", value: "eu-west-1" });
    expect(region.body).toEqual({ name: "REGION", type: "environment_variable", binding: {}, createdAt: expect.any(String) });
    const token = await bearer(runtime, "web", "https://mcp.example.com/a", SHARED_TOKEN);
    expect(token).toEqual({
      name: "token",
      type: "bearer",
      binding: { url: "https://mcp.example.com/a" },
      createdAt: expect.any(String),
    });
    const datadog = await put(runtime, "web", "datadog", {
      type: "headers",
      url: "https://mcp.example.com/datadog",
      headers: { "DD-API-KEY": DD_VALUE },
      via: "https://gateway.example.com/mcp",
      identity: { header: "X-User-Id" },
    });
    expect(datadog.body).toMatchObject({
      type: "headers",
      headerNames: ["dd-api-key"],
      via: "https://gateway.example.com/mcp",
      identity: { header: "x-user-id" },
    });

    // The same name and type re-seals: the credential keeps its id and creation time.
    const rotated = await put(runtime, "web", "GH_TOKEN", {
      type: "environment_secret",
      value: `${GH_VALUE}-2`,
      allowedHosts: ["api.github.com", "uploads.github.com"],
    });
    expect(rotated.status).toBe(200);
    expect(rotated.body).toEqual({
      name: "GH_TOKEN",
      type: "environment_secret",
      binding: {
        allowedHosts: ["api.github.com", "uploads.github.com"],
        inject: { header: "Authorization", format: "Bearer {value}" },
      },
      createdAt: gh.body.createdAt,
      rotatedAt: expect.any(String),
    });
    // Another type under the name replaces it with a new credential.
    const replaced = await put(runtime, "web", "token", {
      type: "headers",
      url: "https://mcp.example.com/a",
      headers: { "x-api-key": SHARED_TOKEN },
    });
    expect(replaced.status).toBe(200);
    expect(replaced.body).toMatchObject({ name: "token", type: "headers", headerNames: ["x-api-key"] });
    expect(replaced.body.rotatedAt).toBeUndefined();

    const listed = await call(runtime, "GET", secretPath("web"));
    expect(listed.status).toBe(200);
    expect(listed.body.secrets.map((item: { name: string; type: string }) => [item.name, item.type])).toEqual([
      ["datadog", "headers"],
      ["GH_TOKEN", "environment_secret"],
      ["REGION", "environment_variable"],
      ["token", "headers"],
    ]);
    const read = await call(runtime, "GET", secretPath("web", "GH_TOKEN"));
    expect(read.body).toEqual(rotated.body);
    for (const value of [GH_VALUE, DD_VALUE, SHARED_TOKEN, "eu-west-1"])
      for (const answer of [gh, region, token, datadog, rotated, replaced, listed, read].map((item) =>
        JSON.stringify("body" in item ? item.body : item),
      ))
        expect(answer).not.toContain(value);

    const deleted = await call(runtime, "DELETE", secretPath("web", "REGION"), { headers: actingFor("u:ada") });
    expect(deleted).toEqual({ status: 200, body: { id: "REGION" } });
    expect((await call(runtime, "GET", secretPath("web", "REGION"))).status).toBe(404);
    expect((await call(runtime, "DELETE", secretPath("web", "REGION"))).status).toBe(404);

    const { rows, sandboxId } = await audit(runtime, "web");
    expect(actions(rows)).toEqual([
      "create:created:application",
      "create:created:application",
      "create:created:application",
      "create:created:application",
      "create:created:application",
      "rotate:rotated:application",
      "delete:deleted:application",
      "create:created:application",
      "delete:deleted:u:ada",
    ]);
    expect(rows[0]).toMatchObject({ credentialId: null, target: sandboxId });
    expect(JSON.stringify(rows)).not.toContain(GH_VALUE);
  });

  it("refuses a second credential for a host or a URL (409 credential_conflict)", async () => {
    const runtime = await boot();
    await openSession(runtime, "web");
    expect(
      (await put(runtime, "web", "GH_TOKEN", { type: "environment_secret", value: GH_VALUE, allowedHosts: ["api.github.com", "uploads.github.com"] })).status,
    ).toBe(200);
    const host = await put(runtime, "web", "GITHUB_TOKEN", {
      type: "environment_secret",
      value: "another",
      allowedHosts: ["uploads.github.com"],
    });
    expect(host.status).toBe(409);
    expect(host.body).toMatchObject({
      code: "credential_conflict",
      details: { host: "uploads.github.com", existing: "GH_TOKEN" },
    });

    await bearer(runtime, "web", "https://mcp.example.com/a", SHARED_TOKEN);
    // The same URL once normalized: a default port is no other URL.
    for (const url of ["https://mcp.example.com/a", "https://mcp.example.com:443/a"]) {
      const same = await put(runtime, "web", "other", { type: "headers", url, headers: { "x-api-key": "k" } });
      expect(same.status, url).toBe(409);
      expect(same.body).toMatchObject({
        code: "credential_conflict",
        details: { url: "https://mcp.example.com/a", existing: "token" },
      });
    }
    // Another URL, another variable on other hosts, and another session are no conflict.
    expect((await put(runtime, "web", "other", { type: "bearer", url: "https://mcp.example.com/b", value: "t" })).status).toBe(200);
    expect(
      (await put(runtime, "web", "NPM_TOKEN", { type: "environment_secret", value: "npm", allowedHosts: ["registry.npmjs.org"] })).status,
    ).toBe(200);
    await openSession(runtime, "api");
    expect(
      (await put(runtime, "api", "GITHUB_TOKEN", { type: "environment_secret", value: "another", allowedHosts: ["uploads.github.com"] })).status,
    ).toBe(200);
    expect(
      (await call(runtime, "GET", secretPath("web"))).body.secrets.map((item: { name: string }) => item.name),
    ).toEqual(["GH_TOKEN", "NPM_TOKEN", "other", "token"]);
  });

  it("validates names and bodies", async () => {
    const runtime = await boot();
    await openSession(runtime, "web");
    for (const [name, body] of [
      ["has space", { type: "bearer", url: "https://mcp.example.com/a", value: "t" }],
      ["1BAD", { type: "environment_variable", value: "v" }],
      ["PATH", { type: "environment_variable", value: "v" }],
      ["GH_TOKEN", { type: "environment_secret", value: "v", allowedHosts: ["*.github.com"] }],
      ["GH_TOKEN", { type: "environment_secret", value: "v", allowedHosts: [] }],
      ["GH_TOKEN", { type: "environment_variable", value: "a\nb" }],
      ["token", { type: "bearer", url: "https://mcp.example.com/a", token: "old-field" }],
      ["token", { type: "oauth", url: "https://mcp.example.com/a" }],
      ["token", { type: "bearer", url: "not a url", value: "t" }],
    ] as const) {
      const refused = await put(runtime, "web", encodeURIComponent(name), body);
      expect(refused.status, `${name} ${JSON.stringify(body)}`).toBe(400);
    }
    expect((await call(runtime, "GET", secretPath("web"))).body).toEqual({ secrets: [] });
    expect((await put(runtime, "missing", "token", { type: "bearer", url: "https://mcp.example.com/a", value: "t" })).status).toBe(404);
  });

  it("reaches only a token caller's own sessions, and refuses the Management key", async () => {
    const issuer = await testIssuer();
    const runtime = await boot({ issuers: createTrustedIssuers(issuer.configs) });
    await openSession(runtime, "cleo-web", "cleo");
    await openSession(runtime, "dana-web", "dana");
    await bearer(runtime, "dana-web", "https://mcp.example.com/a", SHARED_TOKEN);
    const token = {
      authorization: `Bearer ${await issuer.sign("cleo", "sessions:own")}`,
      "content-type": "application/json",
    };
    const body = { type: "bearer", url: "https://mcp.example.com/a", value: PERSONAL_TOKEN };

    expect((await put(runtime, "cleo-web", "token", body, token)).status).toBe(200);
    expect((await call(runtime, "GET", secretPath("cleo-web"), { headers: token })).body.secrets).toHaveLength(1);
    expect((await call(runtime, "GET", secretPath("cleo-web", "token"), { headers: token })).status).toBe(200);
    // Another person's session: the 404 of a missing one, for every secret route, token or acting for.
    for (const headers of [token, actingFor("cleo")])
      for (const [method, path, payload] of [
        ["GET", secretPath("dana-web")],
        ["GET", secretPath("dana-web", "token")],
        ["PUT", secretPath("dana-web", "token"), body],
        ["DELETE", secretPath("dana-web", "token")],
      ] as const) {
        const reply = await call(runtime, method, path, { headers, ...(payload ? { body: payload } : {}) });
        expect(reply.status, `${method} ${path}`).toBe(404);
      }
    // The Management API's key is not the Runtime API's.
    const managed = await put(runtime, "cleo-web", "token", body, management);
    expect(managed.status).toBe(403);
    expect(managed.body.code).toBe("key_role_mismatch");
    // dana's secret is untouched.
    expect(actions((await audit(runtime, "dana-web")).rows)).toEqual(["create:created:application", "create:created:application"]);
    expect(actions((await audit(runtime, "cleo-web")).rows)).toEqual(["create:created:application", "create:created:cleo"]);
  });

  it("deletes the sandbox's vault, with every secret, when the session is deleted", async () => {
    const runtime = await boot();
    await openSession(runtime, "web");
    await bearer(runtime, "web", "https://mcp.example.com/a", SHARED_TOKEN);
    expect(
      (await put(runtime, "web", "GH_TOKEN", { type: "environment_secret", value: GH_VALUE, allowedHosts: ["api.github.com"] })).status,
    ).toBe(200);
    const before = await audit(runtime, "web");
    const deleted = await call(runtime, "DELETE", "/v1/sessions/web");
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(deleted.body).toMatchObject({ sandboxDeleted: true });
    expect((await call(runtime, "GET", secretPath("web"))).status).toBe(404);
    const after = await withTestSessionStore(runtime, (store) =>
      store.tx(async (t) => ({
        vault: await t.getVault(before.vaultId),
        credentials: await t.credentialsForVault(before.vaultId),
      })),
    );
    expect(after.vault).toBeUndefined();
    expect(after.credentials).toEqual([]);

    // A session opened again with the id has a new, empty vault.
    await openSession(runtime, "web");
    expect((await call(runtime, "GET", secretPath("web"))).body).toEqual({ secrets: [] });
    expect((await audit(runtime, "web")).vaultId).not.toBe(before.vaultId);
  });

  it("keeps the host model vault out of reach, and has no vault Management routes", async () => {
    const runtime = await boot();
    const saved = await call(runtime, "PUT", "/v1/tenant/model", {
      body: {
        requestId: "host",
        idempotencyKey: "host",
        provider: "custom",
        model: "fixture",
        baseUrl: "https://models.example.test/v1",
        auth: { type: "api_key", key: "host-model-key-123456" },
      },
    });
    expect(saved.status).toBe(200);
    expect((await call(runtime, "GET", secretPath("host"))).status).toBe(404);
    expect((await call(runtime, "GET", secretPath("host", "custom"))).status).toBe(404);
    for (const [method, path] of [
      ["GET", "/v1/tenant/vaults"],
      ["POST", "/v1/tenant/vaults"],
      ["GET", "/v1/tenant/vaults/host"],
      ["GET", "/v1/tenant/vaults/host/credentials"],
    ] as const)
      expect((await call(runtime, method, path, method === "POST" ? { body: {} } : {})).status, `${method} ${path}`).toBe(404);
  });
});

describe("session secrets, through MCP", () => {
  it("sends a session's own credential, and nothing for another session without one", async () => {
    const remote = await remoteServer();
    const runtime = await boot({ mcpUrl: remote.url });
    await openSession(runtime, "s-a", "u:a");
    await bearer(runtime, "s-a", remote.url, PERSONAL_TOKEN);
    await openSession(runtime, "s-b", "u:a");

    const a = await runTurn(runtime, "s-a");
    expect(a.status).toBe("completed");
    expect(JSON.stringify(a)).not.toContain(PERSONAL_TOKEN);
    const forA = remote.requests.length;
    expect(forA).toBeGreaterThan(2); // initialize, tools/list, tools/call, …
    expect((await runTurn(runtime, "s-b")).status).toBe("completed");

    expect(remote.requests.slice(0, forA).every((item) => item.authorization === `Bearer ${PERSONAL_TOKEN}`)).toBe(true);
    expect(remote.requests.slice(forA).every((item) => item.authorization === null)).toBe(true);
  });

  it("fills a slot of a version with no sandbox from a value write, and sends it", async () => {
    const remote = await remoteServer();
    const runtime = await boot();
    const agent = Agent({ id: "bot", name: "Bot" }).mcp({ remote: { type: "streamable-http", url: remote.url } }).build();
    await saveManifest(
      runtime.url,
      server,
      manifestOf(agent, { name: "slotted", runtime: { kind: "none", secrets: { token: { type: "bearer", url: remote.url } } } }),
    );
    await openSession(runtime, "s-slot", "u:a", "slotted");
    // The sandbox has the version's slots: a value takes its type and URL from the slot.
    expect((await call(runtime, "GET", "/v1/sessions/s-slot/sandbox")).body).toMatchObject({
      kind: "none",
      recipe: null,
      agent: { name: "slotted", version: 1 },
    });
    const written = await put(runtime, "s-slot", "token", { value: SHARED_TOKEN });
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect(written.body).toMatchObject({ name: "token", type: "bearer", binding: { url: remote.url } });
    const undeclared = await put(runtime, "s-slot", "other", { value: "x" });
    expect(undeclared.status).toBe(409);
    expect(undeclared.body.code).toBe("secret_not_in_manifest");

    expect((await runTurn(runtime, "s-slot")).status).toBe("completed");
    expect(remote.requests.filter((item) => item.method === "tools/call")).toHaveLength(1);
    expect(remote.requests.every((item) => item.authorization === `Bearer ${SHARED_TOKEN}`)).toBe(true);
  });

  it("sends a rotated value from the next request, and nothing once the secret is deleted", async () => {
    const remote = await remoteServer();
    const runtime = await boot({ mcpUrl: remote.url });
    await openSession(runtime, "s-1", "u:a");
    await bearer(runtime, "s-1", remote.url, SHARED_TOKEN);
    expect((await runTurn(runtime, "s-1", 1)).status).toBe("completed");
    const first = remote.requests.length;
    await bearer(runtime, "s-1", remote.url, `${SHARED_TOKEN}-2`);
    expect((await runTurn(runtime, "s-1", 2)).status).toBe("completed");
    const second = remote.requests.length;
    expect((await call(runtime, "DELETE", secretPath("s-1", "token"))).status).toBe(200);
    expect((await runTurn(runtime, "s-1", 3)).status).toBe("completed");
    expect(remote.requests.slice(0, first).every((item) => item.authorization === `Bearer ${SHARED_TOKEN}`)).toBe(true);
    expect(remote.requests.slice(first, second).every((item) => item.authorization === `Bearer ${SHARED_TOKEN}-2`)).toBe(true);
    expect(remote.requests.slice(second).every((item) => item.authorization === null)).toBe(true);
    expect(remote.requests.length).toBeGreaterThan(second);
  });
});
