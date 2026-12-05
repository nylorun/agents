/**
 * The developer's service behind an agent's tools, for runtime tests: the Runtime runs no code
 * of the developer's during a session, so a test's tool code runs here, served as a remote MCP
 * server the agent declares (`.mcp(service.mcp({ save: { input } }))`). It is a stateless
 * Streamable HTTP MCP server answering JSON, one path per `mcp()` call (`/mcp/<n>`) that lists
 * only the tools that call names, so each agent sees its own; each tool is answered by the test's
 * handler, and every call is kept. The model knows each tool as `tools__<name>`.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { normalizedSchemasFor, tool as defineTool, type McpServerSpec } from "@nylorun/core/define";

/** The name the agent declares the server by. */
export const TOOLS_SERVER = "tools";
/** The name the model calls tool `name` by. */
export const toolName = (name: string) => `${TOOLS_SERVER}__${name}`;

/** One call the Runtime made to a tool. */
export interface ToolCall {
  readonly name: string;
  readonly input: any;
  readonly headers: IncomingHttpHeaders;
}

export type ToolHandler = (input: any, call: ToolCall) => unknown;

/** A tool's schemas, as `tool()` takes them. */
export interface ToolSchemas {
  readonly input: unknown;
  readonly output?: unknown;
  readonly description?: string;
}

export interface ToolServer {
  readonly server: Server;
  /** The servers' base URL: each `mcp()` call's server is at `<url>/<n>`. */
  readonly url: string;
  /**
   * The MCP server to declare, `{ tools: … }`, listing `tools` with their schemas; each must have
   * a handler this server was started with.
   */
  mcp(tools: Readonly<Record<string, ToolSchemas>>): Record<string, McpServerSpec>;
  /** Every call, in order. */
  readonly calls: ToolCall[];
  /** The first call that matches (received already or later). */
  next(match?: (call: ToolCall) => boolean, timeoutMs?: number): Promise<ToolCall>;
  close(): Promise<void>;
}

type Listed = { name: string; description?: string; inputSchema: unknown; outputSchema?: unknown };

/** Serves `handlers`, one per tool name, on a local port. */
export async function startToolServer(handlers: Record<string, ToolHandler>): Promise<ToolServer> {
  const calls: ToolCall[] = [];
  /** Each `mcp()` call's tools, by its path's index. */
  const lists: Map<string, Listed>[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const path = /^\/mcp\/(\d+)$/.exec(new URL(request.url ?? "/", "http://x").pathname);
    const listed = path ? lists[Number(path[1])] : undefined;
    if (!listed) return void response.writeHead(404).end();
    // Stateless: no server-sent stream to open and no session to end.
    if (request.method !== "POST") return void response.writeHead(405, { allow: "POST" }).end();
    const message = JSON.parse(Buffer.concat(chunks).toString()) as { id?: number | string; method: string; params?: any };
    // A notification (`notifications/initialized`) has no id and gets no answer.
    if (message.id === undefined || message.id === null) return void response.writeHead(202).end();
    const answer = (body: Record<string, unknown>) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...body }));
    };
    if (message.method === "initialize")
      return answer({
        result: {
          protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: TOOLS_SERVER, version: "0.0.0" },
        },
      });
    if (message.method === "ping") return answer({ result: {} });
    if (message.method === "tools/list") return answer({ result: { tools: [...listed.values()] } });
    if (message.method !== "tools/call") return answer({ error: { code: -32601, message: `No method ${message.method}` } });
    const name = String(message.params?.name);
    const handler = handlers[name];
    if (!handler || !listed.has(name)) return answer({ error: { code: -32602, message: `No tool ${name}` } });
    const call: ToolCall = { name, input: message.params?.arguments ?? {}, headers: request.headers };
    calls.push(call);
    try {
      const output = await handler(call.input, call);
      // Text is the text; anything else is its JSON.
      const text = typeof output === "string" ? output : JSON.stringify(output ?? null);
      const structured = output && typeof output === "object" && !Array.isArray(output) && listed.get(name)!.outputSchema;
      answer({ result: { content: [{ type: "text", text }], ...(structured ? { structuredContent: output } : {}) } });
    } catch (error) {
      answer({ result: { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] } });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  return {
    server,
    url,
    mcp(tools) {
      const listed = new Map<string, Listed>();
      for (const [name, schemas] of Object.entries(tools)) {
        if (!handlers[name]) throw new Error(`No handler for tool ${name}`);
        // The schemas as a tool declares them, as JSON Schema.
        const normalized = normalizedSchemasFor(
          defineTool({ name, input: schemas.input as never, ...(schemas.output === undefined ? {} : { output: schemas.output as never }), run: async () => null }) as never,
        );
        const output = normalized.outputSchema?.jsonSchema as { type?: unknown } | undefined;
        listed.set(name, {
          name,
          ...(schemas.description === undefined ? {} : { description: schemas.description }),
          inputSchema: normalized.inputSchema.jsonSchema,
          ...(output?.type === "object" ? { outputSchema: output } : {}),
        });
      }
      lists.push(listed);
      return { [TOOLS_SERVER]: { type: "streamable-http", url: `${url}/${lists.length - 1}` } };
    },
    calls,
    async next(match = () => true, timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const found = calls.find(match);
        if (found) return found;
        if (Date.now() > deadline)
          throw new Error(`no matching tool call within ${timeoutMs}ms; received: ${calls.map((c) => c.name).join(", ")}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
