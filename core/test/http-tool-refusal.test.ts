/**
 * HTTP tools are no longer supported: a definition with an HTTP tool, its own or that of an
 * agent it uses as a tool, is refused at save (`httpToolRefusal`), while a manifest saved before
 * still parses, so a pinned version and its sessions still read.
 */
import { describe, expect, it } from "vitest";
import { AgentManifestSchema, AgentManifestV8Schema, WorkflowManifestSchema } from "../src/contracts.js";
import { DELEGATE_INPUT_SCHEMA, HarnessError, agentFrom, httpToolRefusal, httpToolRemoved, httpToolsOf } from "../src/define.js";
import type { AgentManifest } from "../src/types/manifest.js";
import type { WorkflowManifest } from "../src/types/workflow.js";

const http = (path: string) => ({ url: `https://api.example.com/${path}`, method: "POST" as const });
const httpTool = (name: string) => ({ name, inputSchema: { type: "object" }, http: http(name) });
const agent = (id: string, extra: Partial<AgentManifest> = {}): AgentManifest => ({ manifestSchemaVersion: 7, id, instructions: ["Help."], ...extra });
const flow = (root: WorkflowManifest["root"], agents: WorkflowManifest["agents"] = { writer: agent("writer") }): WorkflowManifest => ({
  kind: "workflow",
  workflowSchemaVersion: 3,
  id: "pipeline",
  root,
  agents,
});

describe("httpToolRefusal", () => {
  it("refuses an agent's HTTP tool, saying to serve it from a remote MCP server", () => {
    const refusal = httpToolRefusal(agent("support", { tools: [httpTool("refund")] }));
    expect(refusal).toBe(
      "HTTP tools are no longer supported: serve tool 'refund' from a remote MCP server, instead of the HTTP tool of agent 'support'. See MIGRATION.md.",
    );
  });

  it("refuses the HTTP tool of an agent used as a tool", () => {
    const helper = agent("helper", { tools: [httpTool("lookup")] });
    const support = agent("support", { tools: [{ name: "helper", inputSchema: { type: "object" }, agent: helper }] });
    expect(httpToolRefusal(support)).toMatch(/^HTTP tools are no longer supported: serve tool 'lookup' from a remote MCP server, instead of the HTTP tool of agent 'helper'/);
  });

  it("names the first and counts the rest", () => {
    const support = agent("support", { tools: [httpTool("refund"), httpTool("lookup"), httpTool("cancel")] });
    expect(httpToolRefusal(support)).toContain("(and 2 more)");
    expect(httpToolsOf(support).map((item) => item.name)).toEqual(["refund", "lookup", "cancel"]);
  });

  it("finds none in a definition with MCP servers, and agents used as tools", () => {
    const support = agent("support", {
      mcpServers: { orders: { name: "orders", type: "streamable-http", url: "https://orders.example.com/mcp" } },
      tools: [{ name: "helper", inputSchema: { type: "object" }, agent: agent("helper") }],
    });
    expect(httpToolRefusal(support)).toBeUndefined();
  });
});

describe("a manifest saved before still reads", () => {
  it("parses an HTTP tool, an embedded agent's, an HTTP stage and an HTTP verifier", () => {
    const helper = agent("helper", { description: "Helps.", tools: [httpTool("lookup")] });
    const delegate = { name: "helper", description: "Helps.", inputSchema: DELEGATE_INPUT_SCHEMA, agent: helper };
    expect(AgentManifestSchema.safeParse(agent("support", { tools: [httpTool("refund"), delegate] })).error?.issues).toBeUndefined();
    const pipeline = flow({
      chain: [
        { tool: { name: "publish", inputSchema: { type: "object" }, http: http("publish") } },
        { loop: { run: { agent: "writer" }, verify: { http: http("check") }, max: 2 } },
      ],
    });
    expect(WorkflowManifestSchema.safeParse(pipeline).success).toBe(true);
    const v8 = AgentManifestV8Schema.safeParse({
      manifestSchemaVersion: 8,
      name: "support",
      harness: { instructions: ["Help."], tools: [httpTool("refund")] },
    });
    expect(v8.success).toBe(true);
  });

  it("rebuilds no HTTP tool without a host's own: the build says why", () => {
    const manifest = agent("support", { tools: [httpTool("refund")] });
    let error: unknown;
    try {
      agentFrom(manifest, { tools: {} });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(HarnessError);
    expect((error as HarnessError).code).toBe("agent.build-failed");
    expect((error as HarnessError).message).toContain(httpToolRemoved("refund"));
  });
});
