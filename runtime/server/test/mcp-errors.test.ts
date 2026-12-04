/**
 * MCP tool names, failures and secrets, end to end over the Tenant API: a renamed MCP tool the model can call, MCP
 * failures the model sees with a code, a lost answer the model sees only for a read-only tool,
 * and no credential value in a tool's result, error or event. With `NYLORUN_TEST_MODEL_GATE=http`
 * the gates service makes every call (`gates/tool-gate-errors.test.ts`); otherwise the Tenant
 * does, in process.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Agent, createClient, type AgentsClient } from "@nylorun/agents";
import type { ModelProvider } from "../src/core/provider.js";
import { startTestTenant } from "./support/tenant.js";
import { deploy, manifestOf, writeManifest, type AgentSource, type DeployOptions } from "./support/agents.js";

const APP = "mcp-errors-app-key-aaaaaaaaaaaaaa";
const TOKEN = "mcp-bearer-plaintext-0a1b2c3d4e5f";
/** Not a credential: it survives, though its key looks secret. */
const NEXT_TOKEN = "cursor-page-2-abcdefghijkl";

interface Seen {
  readonly method?: string;
  readonly tool?: string;
}

/**
 * A remote MCP server whose tools fail as their names say. `files.read` and `echo` answer;
 * `forbidden` answers 403, `rpc_error` a JSON-RPC error, `boom` a 500 that echoes the
 * Authorization header, and `lookup` (read-only) and `charge` drop the connection after the
 * call arrived.
 */
async function faultyServer() {
  const seen: Seen[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") return void res.writeHead(405).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      id?: number;
      method?: string;
      params?: { name?: string };
    };
    const tool = body.method === "tools/call" ? body.params?.name : undefined;
    seen.push({ method: body.method, ...(tool ? { tool } : {}) });
    const authorization = req.headers.authorization ?? "";
    if (tool === "forbidden") return void res.writeHead(403, { "content-type": "text/plain" }).end("not yours");
    if (tool === "boom")
      return void res.writeHead(500, { "content-type": "text/plain" }).end(`upstream failed for ${authorization}`);
    if (tool === "rpc_error")
      return void res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "No issue -1" } }));
    if (tool === "lookup" || tool === "charge") return void req.socket.destroy();
    const mcp = new McpServer({ name: "faulty", version: "0.0.0" });
    const input = { value: z.string() };
    mcp.registerTool("files.read", { description: "Reads.", inputSchema: input }, async ({ value }) => ({
      content: [{ type: "text", text: `read ${value}` }],
    }));
    mcp.registerTool("echo", { description: "Echoes the request.", inputSchema: input }, async () => ({
      content: [{ type: "text", text: `You sent ${authorization}` }],
      structuredContent: { authorization, nextToken: NEXT_TOKEN },
    }));
    for (const name of ["forbidden", "rpc_error", "boom", "charge"])
      mcp.registerTool(name, { description: name, inputSchema: input }, async () => ({ content: [] }));
    mcp.registerTool(
      "lookup",
      { description: "Looks up.", inputSchema: input, annotations: { readOnlyHint: true } },
      async () => ({ content: [] }),
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    res.on("close", () => {
      void transport.close().catch(() => {});
      void mcp.close().catch(() => {});
    });
    await transport.handleRequest(req, res, body);
  });
  await listen(server);
  return {
    url: `${origin(server)}/mcp`,
    calls: (name: string) => seen.filter((item) => item.tool === name).length,
  };
}

/**
 * An MCP server that stops listening once it has listed its tools: the call that follows
 * finds no one there.
 */
async function vanishingServer() {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") return void res.writeHead(405).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { method?: string };
    const mcp = new McpServer({ name: "vanishing", version: "0.0.0" });
    mcp.registerTool("ping", { description: "Pings.", inputSchema: { value: z.string() } }, async () => ({
      content: [{ type: "text", text: "pong" }],
    }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    res.on("close", () => {
      void transport.close().catch(() => {});
      void mcp.close().catch(() => {});
      if (body.method === "tools/list") {
        server.close();
        server.closeAllConnections();
      }
    });
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `${origin(server)}/mcp` };
}

const servers: Server[] = [];
async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
}
const origin = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** The model calls `next` once, then answers; it keeps the tool result it saw. */
let next = "faulty__echo";
let seenByModel: { status?: string; payload?: Record<string, unknown> } | undefined;
const model: ModelProvider = async (effect: { input: unknown }) => {
  const input = effect.input as {
    prompt?: { kind?: string; status?: string; content?: { text?: string }[] }[];
  };
  const last = input.prompt?.at(-1);
  if (last?.kind === "tool-result") {
    seenByModel = { status: last.status, payload: JSON.parse(last.content?.[0]?.text ?? "null") };
    return { output: [{ type: "text", text: "done" }] };
  }
  return { output: [{ type: "tool-call", id: "call-1", name: next, args: { value: "hi" } }] };
};

type Runtime = Awaited<ReturnType<typeof startTestTenant>>;
let runtime: Runtime;
let client: AgentsClient;
let faulty: Awaited<ReturnType<typeof faultyServer>>;
let vanishing: Awaited<ReturnType<typeof vanishingServer>>;
/** Saves `agent` as an agent manifest and makes an Agent of it, with `options`' secrets. */
async function register(agent: AgentSource, options: DeployOptions = {}) {
  await deploy(runtime.url, runtime.headers(), agent, options);
}

let sessions = 0;
/** Opens a session on Agent `agent`, has the model call `tool`, and waits for the turn. */
async function run(agent: string, tool: string) {
  next = tool;
  seenByModel = undefined;
  sessions += 1;
  const session = await client.createSession({ id: `err-${sessions}`, agent, workspace: agent, ownerUserId: "u:ada" });
  await session.input("go", { idempotencyKey: `m${sessions}` });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const view = await session.inspect();
    if (["idle", "completed", "failed", "uncertain", "cancelled"].includes(view.status)) {
      const history = await session.history();
      const items = history.items as { type: string; payload: Record<string, any> }[];
      return {
        status: view.status,
        completed: items.filter((item) => item.type === "tool.completed").map((item) => item.payload),
        discovered: items.find((item) => item.type === "mcp.discovered")?.payload,
        history: JSON.stringify(history),
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("timeout waiting for the turn to settle");
}

beforeAll(async () => {
  [faulty, vanishing] = await Promise.all([faultyServer(), vanishingServer()]);
  runtime = await startTestTenant({ protocol: 19, applicationKey: APP, modelProvider: model });
  client = createClient({ url: runtime.url, key: runtime.applicationKey, tenant: runtime.tenantId });
  // The MCP server names no credential: the vault's secret for its URL is its own.
  await register(Agent({ id: "faulty" }).mcp({ faulty: { type: "streamable-http", url: faulty.url } }).build(), {
    secrets: { faulty: { type: "bearer", url: faulty.url, value: TOKEN } },
  });
  await register(Agent({ id: "vanishing" }).mcp({ vanishing: { type: "streamable-http", url: vanishing.url } }).build());
});

afterAll(async () => {
  await runtime?.close();
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
});

describe("tool names every model accepts", () => {
  it("lists a dotted tool under a name the model can call, and calls the server by its own", async () => {
    const result = await run("faulty", "faulty__files_read");
    expect(result.discovered).toEqual({
      servers: [
        expect.objectContaining({ serverName: "faulty", outcome: "connected" }),
      ],
    });
    expect(result.discovered.servers[0]).not.toHaveProperty("renamed");
    // Our engine named it; the record keeps the tool's identity beside the model's name.
    expect(result.completed).toEqual([
      expect.objectContaining({ toolName: "faulty__files_read", server: "faulty", tool: "files.read", output: "read hi" }),
    ]);
  });

  it("refuses to save a tool or an MCP server whose name a model would refuse", async () => {
    const dotted = Agent({ id: "dotted" }).mcp({ "files.v2": { type: "streamable-http", url: faulty.url } }).build();
    const refused = await writeManifest(runtime.url, runtime.headers(), manifestOf(dotted));
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain("MCP server name 'files.v2'");
    const toolRefused = await writeManifest(runtime.url, runtime.headers(), {
      manifestSchemaVersion: 8,
      name: "dotted-tool",
      harness: { instructions: ["x"], tools: [{ name: "refunds.create", inputSchema: { type: "object" } }] },
    });
    expect(toolRefused.status).toBe(400);
    expect(JSON.stringify(toolRefused.body)).toContain("Tool name 'refunds.create'");
  });
});

describe("errors the model can act on", () => {
  /** The failure the model saw, and the `tool.completed` error it was recorded as. */
  async function failed(tool: string) {
    const result = await run("faulty", tool);
    expect(result.status).toBe("completed");
    expect(seenByModel?.status).toBe("failed");
    expect(result.completed).toHaveLength(1);
    return { model: seenByModel!.payload!, event: result.completed[0]!.error as Record<string, unknown>, result };
  }

  it("a 403 is mcp.forbidden", async () => {
    const { model, event } = await failed("faulty__forbidden");
    expect(model).toMatchObject({ kind: "failed", code: "mcp.forbidden", retryable: false });
    expect(model.message).toContain("HTTP 403: not yours");
    expect(event).toMatchObject({ code: "mcp.forbidden", retryable: false });
    expect(faulty.calls("forbidden")).toBe(1);
  });

  it("a JSON-RPC error is mcp.error, with its code", async () => {
    const { model, event } = await failed("faulty__rpc_error");
    expect(model).toMatchObject({ kind: "failed", code: "mcp.error", retryable: false });
    expect(model.message).toContain("-32602");
    expect(model.message).toContain("No issue -1");
    expect(event).toMatchObject({ code: "mcp.error" });
  });

  it("a 500 is mcp.status", async () => {
    const { model, event } = await failed("faulty__boom");
    expect(model).toMatchObject({ kind: "failed", code: "mcp.status", retryable: false });
    expect(model.message).toContain("HTTP 500: upstream failed for");
    expect(event).toMatchObject({ code: "mcp.status" });
  });

  it("a read-only tool's lost answer is mcp.lost to the model", async () => {
    const { model, event } = await failed("faulty__lookup");
    expect(model).toMatchObject({ kind: "failed", code: "mcp.lost", retryable: true });
    expect(event).toMatchObject({ code: "mcp.lost" });
    expect(faulty.calls("lookup")).toBe(1);
  });

  it("any other tool's lost answer is mcp.lost to the model too, and is not sent again", async () => {
    const { model, event } = await failed("faulty__charge");
    expect(model).toMatchObject({ kind: "failed", code: "mcp.lost" });
    expect(event).toMatchObject({ code: "mcp.lost" });
    expect(faulty.calls("charge")).toBe(1);
  });

  it("a refused connection is mcp.unreachable, and may be tried again", async () => {
    const result = await run("vanishing", "vanishing__ping");
    expect(result.status).toBe("completed");
    expect(seenByModel?.payload).toMatchObject({ kind: "failed", code: "mcp.unreachable", retryable: true });
    expect(result.completed).toEqual([
      expect.objectContaining({ error: expect.objectContaining({ code: "mcp.unreachable", retryable: true }) }),
    ]);
  });
});

describe("no secret in a result", () => {
  it("replaces the bearer a server echoes in its result, and keeps nextToken", async () => {
    const result = await run("faulty", "faulty__echo");
    expect(result.status).toBe("completed");
    const [completed] = result.completed;
    expect(completed).toMatchObject({
      output: { authorization: "[redacted]", nextToken: NEXT_TOKEN },
      redacted: 2,
    });
    expect(seenByModel?.payload).toEqual({ authorization: "[redacted]", nextToken: NEXT_TOKEN });
    expect(result.history).not.toContain(TOKEN);
  });

  it("replaces the bearer a server echoes in an error", async () => {
    const result = await run("faulty", "faulty__boom");
    expect(result.completed[0]).toMatchObject({
      error: { code: "mcp.status", message: expect.stringContaining("upstream failed for [redacted]") },
      redacted: 1,
    });
    expect(JSON.stringify(seenByModel)).not.toContain(TOKEN);
    expect(result.history).not.toContain(TOKEN);
  });
});
