/**
 * HTTP tools are no longer supported: `http()` is not exported, and `agentManifests.save` refuses
 * a manifest with an HTTP tool, an HTTP stage or an HTTP verifier before anything is sent, saying
 * to serve the tool from a remote MCP server. A code tool is refused the same way.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { HOST_PROTOCOL } from "@nylorun/core/compatibility";
import { DELEGATE_INPUT_SCHEMA } from "@nylorun/core/define";
import * as sdk from "../src/index.js";
import { Agent, tool } from "../src/index.js";
import { AgentsClient } from "../src/client.js";

function fake() {
  const sent: string[] = [];
  const client = new AgentsClient({
    url: "http://127.0.0.1:8787",
    key: "a".repeat(64),
    fetch: async (url, init) => {
      if (String(url).endsWith("/health"))
        return Response.json({ status: "ok", service: "nylorun-runtime", protocol: { ...HOST_PROTOCOL } });
      sent.push(`${init?.method} ${new URL(String(url)).pathname}`);
      return Response.json({ ok: true });
    },
  });
  return { client, sent };
}

const refund = {
  name: "refund",
  inputSchema: { type: "object", properties: { orderId: { type: "string" } }, required: ["orderId"] },
  http: { url: "https://billing.example.com/refunds", credential: "billing" },
};

describe("HTTP tools", () => {
  it("are not exported", () => {
    expect("http" in sdk).toBe(false);
  });

  it("are refused before anything is sent, and an agent's remote MCP server is saved", async () => {
    const { client, sent } = fake();
    await expect(
      client.agentManifests.save({ name: "orders", harness: { instructions: ["Refund."], tools: [refund] } }),
    ).rejects.toThrow(
      "HTTP tools are no longer supported: serve tool 'refund' from a remote MCP server, instead of the HTTP tool of agent 'orders'. See MIGRATION.md.",
    );
    // An embedded agent's, a flow's HTTP stage and a Loop's HTTP verifier too.
    const flow = {
      kind: "workflow",
      workflowSchemaVersion: 3,
      id: "pipeline",
      description: "Writes and publishes.",
      root: {
        chain: [
          { loop: { run: { agent: "writer" }, verify: { http: { url: "https://checks.example.com/verify" } }, max: 2 } },
          { tool: { name: "publish", inputSchema: { type: "object" }, http: { url: "https://cms.example.com/publish" } } },
        ],
      },
      agents: { writer: { manifestSchemaVersion: 7, id: "writer", instructions: ["Write."] } },
    };
    await expect(
      client.agentManifests.save({
        name: "desk",
        harness: { instructions: ["Pass it on."], tools: [{ name: "pipeline", description: "Writes and publishes.", inputSchema: DELEGATE_INPUT_SCHEMA, agent: flow }] },
      } as never),
    ).rejects.toThrow(/^HTTP tools are no longer supported: judge each attempt of the Loop with a verifier agent .* \(and 1 more\)/);
    expect(sent).toEqual([]);
    const billing = Agent({ id: "billing" })
      .mcp({ billing: { type: "streamable-http", url: "https://billing.example.com/mcp" } })
      .build();
    await client.agentManifests.save({ agent: billing });
    expect(sent).toEqual(["PUT /v1/agent-manifests/billing"]);
  });

  it("leave a code tool refused, saying to serve it from a remote MCP server", async () => {
    const { client, sent } = fake();
    const note = tool({ name: "note", input: z.object({ text: z.string() }), run: async ({ text }) => text });
    await expect(client.agentManifests.save({ agent: Agent({ id: "notes" }).tools(note).build() })).rejects.toThrow(
      "Tool 'note' of agent 'notes' runs your code, but the Runtime runs agents from their manifests alone. Serve it from a remote MCP server (see MIGRATION.md).",
    );
    expect(sent).toEqual([]);
  });
});
