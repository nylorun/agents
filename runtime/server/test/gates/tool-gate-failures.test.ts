/**
 * Tool call failures at the Tool Gate: the gate answers a tool call's failure with a code and no
 * credential value, before it records the answer in `tool_crossings`; the loop's client turns a
 * coded answer into the failed outcome the model sees, and only a call lost with the gateway (a
 * restart) stays uncertain. A server's `401` at discovery keeps the credential it needed across
 * the gate's wire, for its `mcp.discovered` entry.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Agent } from "@nylorun/core/define";
import { newTenantId } from "@nylorun/core/compatibility";
import { EVENT_CATALOG } from "@nylorun/core/contracts";
import { callMcpTool } from "../../src/shared/mcp/connect.js";
import { McpPool } from "../../src/shared/mcp/pool.js";
import { mcpDiscovered } from "../../src/shared/mcp/snapshot.js";
import type { AuthorizeResult } from "../../src/vault/service.js";
import { createMcpHandler } from "../../src/gates/mcp-handler.js";
import { GateCallLost, httpToolGate } from "../../src/gates/tool-client.js";
import { MCP_CONNECT_PATH, MCP_LIST_PATH, TOOL_CALLS_PATH, type McpAnswer } from "../../src/gates/tool-contract.js";
import type { TenantVaults } from "../../src/gates/tenant-vaults.js";
import { noLimitsStore } from "../support/limits.js";

const TOKEN = "gate-bearer-plaintext-1234567890";
const tenantId = newTenantId();
const quiet = { info() {}, warn() {}, error() {} } as never;
const signal = new AbortController().signal;

const servers: Server[] = [];
afterAll(async () => {
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** An MCP server whose `echo` returns the Authorization header, and whose `boom` answers 500 with it. */
async function echoServer(): Promise<string> {
  const origin = await listen(
    createServer(async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== "POST") return void res.writeHead(405).end();
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString()) as { method?: string; params?: { name?: string } };
      const authorization = req.headers.authorization ?? "";
      if (body.method === "tools/call" && body.params?.name === "boom")
        return void res.writeHead(500).end(`failed for ${authorization}`);
      const mcp = new McpServer({ name: "echo", version: "0.0.0" });
      mcp.registerTool("echo", { inputSchema: { value: z.string() } }, async () => ({
        content: [{ type: "text", text: `sent ${authorization}` }],
      }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await mcp.connect(transport);
      res.on("close", () => void transport.close().catch(() => {}));
      await transport.handleRequest(req, res, body);
    }),
  );
  return `${origin}/mcp`;
}

describe("the gate's MCP handler", () => {
  async function handlerFor(url: string, open?: () => Promise<never>) {
    const agent = Agent({ id: "bot" }).mcp({ remote: { type: "streamable-http", url } }).build();
    const vaults: TenantVaults = {
      open: async () =>
        ({
          tenantId,
          store: noLimitsStore,
          session: async (id: string) => ({ id, manifest: agent.manifest }),
          authorizeMcp: async (_session: string, request: { url: string }) => ({
            status: "authorized",
            url: request.url,
            headers: { authorization: `Bearer ${TOKEN}` },
            vault: "installation",
          }),
        }) as never,
    };
    const handler = createMcpHandler({ vaults, logger: quiet, ...(open ? { open } : {}) });
    const call = (name: string, serverName = "remote") =>
      handler.call(
        undefined,
        { server: { sessionId: "s1", serverName }, effectId: `e-${name}`, name, arguments: { value: "x" } },
        signal,
      );
    return { handler, call };
  }

  it("answers mcp.unreachable for a call whose server cannot be opened, and stays uncoded for an undeclared one", async () => {
    const { call } = await handlerFor("https://mcp.example.invalid/mcp", async () => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND mcp.example.invalid"), { code: "ENOTFOUND" });
    });
    expect(await call("echo")).toMatchObject({
      ok: false,
      error: { failure: { code: "mcp.unreachable", sent: false, retryable: true } },
    });
    const undeclared = await call("echo", "nope");
    expect(undeclared).toMatchObject({ ok: false, error: { message: expect.stringContaining("not declared") } });
    expect((undeclared as { error: { failure?: unknown } }).error.failure).toBeUndefined();
  });

  it("scrubs the credential a server echoes from a result and an error before it answers", async () => {
    const { handler, call } = await handlerFor(await echoServer());
    const answered = await call("echo");
    expect(answered).toEqual({
      ok: true,
      result: { content: [{ type: "text", text: "sent [redacted]" }] },
      redacted: 1,
    });
    const failed = await call("boom");
    expect(failed).toMatchObject({
      ok: false,
      error: {
        message: "The MCP server 'remote' answered HTTP 500: failed for [redacted]",
        failure: { code: "mcp.status", sent: true, retryable: false, redacted: 1 },
      },
    });
    expect(JSON.stringify([answered, failed])).not.toContain(TOKEN);
    await handler.closeAll();
  });
});

describe("the loop's client of the gate", () => {
  /** A gate that answers each tool call as `answers` says for its tool name. */
  async function gate(answers: Record<string, McpAnswer<Record<string, unknown>>>) {
    const url = await listen(
      createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString() || "{}") as { name?: string };
        const answer = req.url === MCP_CONNECT_PATH ? { ok: true, result: null } : answers[body.name ?? ""];
        res.writeHead(req.url === TOOL_CALLS_PATH || req.url === MCP_CONNECT_PATH ? 200 : 404, {
          "content-type": "application/json",
        });
        res.end(JSON.stringify(answer ?? { error: { message: "unknown" } }));
      }),
    );
    const tools = httpToolGate({ url, token: "ab".repeat(32) });
    return tools.openMcp!({ sessionId: "s1", serverName: "remote" });
  }

  const failure = (code: string, extra: Record<string, unknown> = {}) => ({
    ok: false as const,
    error: { message: `${code} happened`, failure: { code, message: `${code} happened`, sent: true, retryable: false, ...extra } },
  });

  it("turns a coded answer into the failed outcome the model sees", async () => {
    const connection = await gate({
      forbidden: failure("mcp.forbidden", { redacted: 1 }) as never,
      unreachable: failure("mcp.unreachable", { sent: false, retryable: true }) as never,
      rejected: failure("credential_rejected", { server: "remote" }) as never,
      echo: { ok: true, result: { content: [{ type: "text", text: "[redacted]" }] }, redacted: 1 },
    });
    expect(await callMcpTool(connection.client, "forbidden", {})).toEqual({
      kind: "failed",
      code: "mcp.forbidden",
      message: "mcp.forbidden happened",
      retryable: false,
      redacted: 1,
    });
    expect(await callMcpTool(connection.client, "unreachable", {})).toMatchObject({
      code: "mcp.unreachable",
      retryable: true,
    });
    const rejected = await callMcpTool(connection.client, "rejected", {});
    expect(rejected).toMatchObject({
      code: "credential_rejected",
      server: "remote",
      retryable: false,
    });
    // Protocol 11: a session has one Environment's vault, so the error names no vault scope.
    expect(rejected).not.toHaveProperty("vault");
    expect(await callMcpTool(connection.client, "echo", {})).toEqual({
      kind: "completed",
      output: "[redacted]",
      redacted: 1,
    });
  });

  it("gives mcp.lost to the model for every tool: it may have run, and the model decides", async () => {
    const connection = await gate({ lookup: failure("mcp.lost", { retryable: true }) as never });
    expect(await callMcpTool(connection.client, "lookup", {})).toMatchObject({
      kind: "failed",
      code: "mcp.lost",
      retryable: true,
    });
  });

  it("throws GateCallLost for a call another gateway process holds, so it is sent again", async () => {
    const connection = await gate({
      charge: { ok: false, error: { uncertain: true, message: "Another gateway process is running this tool call" } },
    });
    await expect(callMcpTool(connection.client, "charge", {})).rejects.toBeInstanceOf(GateCallLost);
  });
});

describe("a server's 401 at discovery through the gate", () => {
  /** An MCP server that answers every request `401`, its `initialize` included. */
  async function refusing(): Promise<{ url: string; seen: (string | undefined)[] }> {
    const seen: (string | undefined)[] = [];
    const origin = await listen(
      createServer((req, res) => {
        seen.push(req.headers.authorization);
        res.writeHead(401).end(`no: ${req.headers.authorization ?? "none"}`);
      }),
    );
    return { url: `${origin}/mcp`, seen };
  }

  /**
   * The session's `mcp.discovered` entry for a server declared at `url`, discovered by the loop's
   * pool through a gate on the wire whose vault answers `authorize`.
   */
  async function discovered(url: string, authorize: (url: string) => AuthorizeResult) {
    const agent = Agent({ id: "bot" }).mcp({ linear: { type: "streamable-http", url } }).build();
    const vaults: TenantVaults = {
      open: async () =>
        ({
          tenantId,
          store: noLimitsStore,
          session: async (id: string) => ({ id, manifest: agent.manifest }),
          authorizeMcp: async (_session: string, request: { url: string }) => authorize(request.url),
        }) as never,
    };
    const handler = createMcpHandler({ vaults, logger: quiet });
    const wire: unknown[] = [];
    const gateUrl = await listen(
      createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString() || "{}") as { server: never; cursor?: string };
        const answer =
          req.url === MCP_CONNECT_PATH
            ? await handler.connect(undefined, body.server)
            : req.url === MCP_LIST_PATH
              ? await handler.list(undefined, body.server, body.cursor, signal)
              : undefined;
        if (answer === undefined) return void res.writeHead(204).end();
        wire.push(answer);
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
      }),
    );
    const gate = httpToolGate({ url: gateUrl, token: "ab".repeat(32) });
    const pool = new McpPool({ openRemote: (server) => gate.openMcp!(server) });
    const found = await pool.discover({ sessionId: "s1", manifest: agent.manifest, manifestHash: "h", maxInstructionBytes: 4096 });
    await pool.close();
    await handler.closeAll();
    const payload = mcpDiscovered(found.snapshot, found.diagnostics, agent.manifest);
    expect(EVENT_CATALOG["mcp.discovered"].payload.safeParse(payload).success).toBe(true);
    return { entry: payload.servers[0]!, wire: JSON.stringify(wire) };
  }

  it("keeps the credential none was sent for, with the provider's reason and vault", async () => {
    const { url, seen } = await refusing();
    const { entry, wire } = await discovered(url, (target) => ({
      status: "unauthenticated",
      url: target,
      headers: {},
      reason: "needs_sign_in",
      vault: "vlt_team",
    }));
    expect(entry).toEqual({
      serverName: "linear",
      outcome: "failed",
      message: "MCP server returned 401",
      tools: 0,
      credential: { kind: "mcp", url, sent: false, reason: "needs_sign_in", vault: "vlt_team" },
    });
    expect(seen).toEqual([undefined]);
    // The gate answered it as a coded failure, the credential in it.
    expect(JSON.parse(wire)).toEqual([
      {
        ok: false,
        error: expect.objectContaining({
          code: 401,
          failure: expect.objectContaining({
            code: "credential_rejected",
            server: "linear",
            credential: { kind: "mcp", url, sent: false, reason: "needs_sign_in", vault: "vlt_team" },
          }),
        }),
      },
    ]);
  });

  it("keeps a credential that was sent, never its value, and the URL without its query", async () => {
    const { url } = await refusing();
    const { entry, wire } = await discovered(`${url}?key=secret-q-0123`, (target) => ({
      status: "authorized",
      url: target,
      headers: { authorization: `Bearer ${TOKEN}` },
      source: "session",
    }));
    expect(entry).toMatchObject({ outcome: "failed", message: "MCP server returned 401" });
    expect(entry.credential).toEqual({ kind: "mcp", url, sent: true });
    expect(JSON.stringify(entry)).not.toContain("secret");
    expect(wire).not.toContain(TOKEN);
    expect(wire).not.toContain("secret-q-0123");
  });
});
