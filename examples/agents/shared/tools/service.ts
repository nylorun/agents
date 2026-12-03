import { normalizedSchemasFor, type ToolDefinition } from "@nylorun/core/define";

/**
 * The examples' tools service: the Runtime runs agents from their manifests alone, so a tool's
 * code runs here, served as remote MCP servers the agents declare with `.mcp(...)`. Each group
 * of tools is one Streamable HTTP MCP server at `<TOOLS_URL>/<group>/mcp`; the Runtime lists
 * its tools and calls them over MCP. `src/tools/server.ts` serves it (root `npm run dev` starts
 * it).
 */
export const TOOLS_PORT = Number(process.env.TOOLS_PORT ?? 3001);
/**
 * Where the Runtime reaches the service. On a local Tenant the Runtime runs in Docker and
 * `localhost` means this machine; elsewhere set TOOLS_URL to the service's public URL.
 */
export const TOOLS_URL = (process.env.TOOLS_URL ?? `http://localhost:${TOOLS_PORT}`).replace(/\/$/, "");

/** The MCP server an agent declares for the tool group `group` of the service at `base`. */
export function toolsServer(group: string, base = TOOLS_URL) {
  return { type: "streamable-http" as const, url: `${base.replace(/\/$/, "")}/${encodeURIComponent(group)}/mcp` };
}

type Tools = readonly ToolDefinition<any, any, any>[];
type JsonRpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };

/**
 * A web-standard handler that serves each group of `groups` (code tools) as a stateless MCP
 * server answering JSON: `POST /<group>/mcp` takes `initialize`, `tools/list` and `tools/call`.
 * A tool's failure is a tool error the model reads (`isError`), not a protocol error.
 */
export function toolsService(groups: Readonly<Record<string, Tools>>) {
  const servers = new Map(Object.entries(groups).map(([group, tools]) => [group, new Map(tools.map((tool) => [tool.name, tool]))]));
  return async (request: Request): Promise<Response> => {
    const match = /^\/([^/]+)\/mcp$/.exec(new URL(request.url).pathname);
    const tools = match ? servers.get(decodeURIComponent(match[1]!)) : undefined;
    if (!tools) return new Response("Not found", { status: 404 });
    // Stateless: no server-sent stream to open and no session to end.
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    let message: JsonRpc;
    try {
      message = (await request.json()) as JsonRpc;
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
    }
    // A notification (`notifications/initialized`) has no id and gets no answer.
    if (message.id === undefined || message.id === null) return new Response(null, { status: 202 });
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
    switch (message.method) {
      case "initialize":
        return reply({
          protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: match![1], version: "1.0.0" },
        });
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: [...tools.values()].map(listed) });
      case "tools/call": {
        const tool = tools.get(String(message.params?.name));
        if (!tool)
          return Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: `No tool ${message.params?.name}` } });
        return reply(await call(tool, message.params?.arguments ?? {}, request.signal));
      }
      default:
        return Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `No method ${message.method}` } });
    }
  };
}

/** A tool as `tools/list` describes it: its name, description and JSON Schemas. */
function listed(tool: ToolDefinition<any, any, any>) {
  const schemas = normalizedSchemasFor(tool);
  const output = schemas.outputSchema?.jsonSchema;
  return {
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    inputSchema: schemas.inputSchema.jsonSchema,
    // MCP declares an output schema only for an object.
    ...(output?.type === "object" ? { outputSchema: output } : {}),
  };
}

/** Runs `tool` with `input`: its output as structured content, or its failure as a tool error. */
async function call(tool: ToolDefinition<any, any, any>, input: unknown, signal: AbortSignal) {
  const run = tool.execute ?? tool.run;
  const failed = (message: string) => ({ isError: true, content: [{ type: "text", text: message }] });
  try {
    // These tools read nothing from their context.
    let output = (await run!(input as never, { signal } as never)) as unknown;
    if (output && typeof output === "object" && "kind" in output) {
      const result = output as { kind: string; output?: unknown; message?: string };
      if (result.kind !== "completed") return failed(result.message ?? result.kind);
      output = result.output;
    }
    const text = JSON.stringify(output ?? null);
    return output && typeof output === "object" && !Array.isArray(output)
      ? { content: [{ type: "text", text }], structuredContent: output }
      : { content: [{ type: "text", text }] };
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}
