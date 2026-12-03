import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ToolDefinition } from "@nylorun/core/define";
import { afterEach, describe, expect, it } from "vitest";
import { catalog } from "../agents/shared/tools/index.js";
import { toolsService } from "../agents/shared/tools/service.js";
import { createToolUse } from "../agents/tool-use/agent.js";
import { lookupOrderCode } from "../agents/shared/orders.js";
import { invokeTool } from "./support.js";

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((root) => rm(root, { recursive: true, force: true }))
  );
});

async function catalogTool(name: string): Promise<ToolDefinition> {
  const found = (await catalog()).find((tool) => tool.name === name);
  if (!found) throw new Error(`Missing tool ${name}`);
  return found;
}

describe("the tools service", () => {
  it("loads calculate from the tools catalog", async () => {
    await expect(
      invokeTool(await catalogTool("calculate"), {
        expression: "19 * 7",
      })
    ).resolves.toEqual({
      kind: "completed",
      output: { expression: "19 * 7", value: 133 },
    });
  });

  it("converts compatible units and rejects incompatible ones", async () => {
    const convert = await catalogTool("convert");
    await expect(
      invokeTool(convert, { value: 25, from: "celsius", to: "fahrenheit" })
    ).resolves.toEqual({
      kind: "completed",
      output: { value: 25, from: "celsius", to: "fahrenheit", result: 77 },
    });
    await expect(
      invokeTool(convert, { value: 1, from: "celsius", to: "meter" })
    ).resolves.toEqual({
      kind: "failed",
      code: "convert.incompatible",
      message: "Cannot convert celsius to meter.",
    });
  });

  it("returns UTC iso and unixMs from now", async () => {
    const result = await invokeTool(await catalogTool("now"), {});
    expect(result).toMatchObject({
      kind: "completed",
      output: {
        iso: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
        unixMs: expect.any(Number),
      },
    });
  });

  it("omits tools when the directory has no catalog modules", async () => {
    const root = await mkdtemp(join(tmpdir(), "tools-test-"));
    temps.push(root);
    await expect(catalog({ directory: root })).resolves.toEqual([]);
  });

  it("serves the catalog and lookup_order to the Runtime as MCP servers", async () => {
    const service = toolsService({ orders: [lookupOrderCode], catalog: await catalog() });
    let id = 0;
    const rpc = async (group: string, method: string, params?: unknown) => {
      const response = await service(
        new Request(`http://localhost/${group}/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, ...(params === undefined ? {} : { params }) }),
        })
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { result: any }).result;
    };
    await expect(rpc("catalog", "initialize", { protocolVersion: "2025-06-18" })).resolves.toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
    });
    const listed = (await rpc("catalog", "tools/list")).tools as { name: string; inputSchema: { type: string } }[];
    expect(listed.map((tool) => tool.name).sort()).toEqual(["calculate", "convert", "now"]);
    expect(listed.every((tool) => tool.inputSchema.type === "object")).toBe(true);
    await expect(rpc("catalog", "tools/call", { name: "calculate", arguments: { expression: "19 * 7" } })).resolves.toMatchObject({
      structuredContent: { expression: "19 * 7", value: 133 },
    });
    await expect(rpc("orders", "tools/call", { name: "lookup_order", arguments: { orderId: "demo-123" } })).resolves.toMatchObject({
      structuredContent: { orderId: "demo-123", status: "shipped" },
    });
    // A tool's failure is a tool error the model reads.
    await expect(
      rpc("catalog", "tools/call", { name: "convert", arguments: { value: 1, from: "celsius", to: "meter" } })
    ).resolves.toEqual({ isError: true, content: [{ type: "text", text: "Cannot convert celsius to meter." }] });
    // A notification gets no answer, and a group the service does not have is not found.
    const notified = await service(
      new Request("http://localhost/orders/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      })
    );
    expect(notified.status).toBe(202);
    expect((await service(new Request("http://localhost/missing/mcp", { method: "POST", body: "{}" }))).status).toBe(404);
  });

  it("builds the tool-use agent with the catalog as a remote MCP server", async () => {
    const agent = await createToolUse({} as never);
    // The Runtime lists and calls the catalog's tools on the tools service; no code of the examples runs in it.
    expect(agent.manifest.tools ?? []).toEqual([]);
    expect(agent.manifest.mcpServers).toEqual({
      catalog: expect.objectContaining({ name: "catalog", type: "streamable-http", url: "http://localhost:3001/catalog/mcp" }),
    });
  });
});
