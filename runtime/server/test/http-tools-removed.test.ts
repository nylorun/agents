/**
 * HTTP tools are no longer supported. Saving a new agent manifest version with one is
 * `400 http_tools_removed`, naming it and saying to serve it from a remote MCP server: an agent's
 * tool with `http`, an embedded agent's, a flow's HTTP stage and a Loop's HTTP verifier alike, and
 * a dry run lists it among its errors. No protocol changes: a version saved before still reads.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DELEGATE_INPUT_SCHEMA } from "@nylorun/core/define";
import type { AgentManifestV8 } from "@nylorun/core/contracts";
import { startTestTenant } from "./support/tenant.js";
import { writeManifest } from "./support/agents.js";
import { storeFlowVersion } from "./support/flows.js";

let runtime: Awaited<ReturnType<typeof startTestTenant>>;
let headers: Record<string, string>;
beforeAll(async () => {
  runtime = await startTestTenant({ applicationKey: "http-tools-removed-app-key-aaaaaaa" });
  headers = runtime.headers();
});
afterAll(async () => {
  await runtime?.close();
});

const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${runtime.url}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : undefined) as any };
};

const lookup = {
  name: "lookup_order",
  inputSchema: { type: "object", properties: { orderId: { type: "string" } }, required: ["orderId"] },
  http: { url: "https://orders.example.com/lookup" },
};

/** A manifest whose harness section is `harness`. */
const manifest = (name: string, harness: Record<string, unknown>): AgentManifestV8 =>
  ({ manifestSchemaVersion: 8, name, harness }) as AgentManifestV8;

/** A subagent whose body is `body`, as `.subagents()` declares it. */
const subagent = (name: string, body: Record<string, unknown>) => ({
  name,
  description: "Does the work.",
  inputSchema: DELEGATE_INPUT_SCHEMA,
  agent: { ...body, description: "Does the work." },
});

const flow = (root: Record<string, unknown>) => ({
  kind: "workflow",
  workflowSchemaVersion: 3,
  id: "pipeline",
  root,
  agents: {
    writer: { manifestSchemaVersion: 7, id: "writer", instructions: ["Write."] },
    editor: { manifestSchemaVersion: 7, id: "editor", instructions: ["Edit."] },
  },
});

describe("HTTP tools", { timeout: 30_000 }, () => {
  it.each([
    [
      "an agent's tool",
      manifest("orders", { instructions: ["Look orders up."], tools: [lookup] }),
      "serve tool 'lookup_order' from a remote MCP server, instead of the HTTP tool of agent 'orders'",
    ],
    [
      "an embedded agent's tool",
      manifest("desk", {
        instructions: ["Pass it on."],
        tools: [subagent("clerk", { manifestSchemaVersion: 7, id: "clerk", instructions: ["Look up."], tools: [lookup] })],
      }),
      "serve tool 'lookup_order' from a remote MCP server, instead of the HTTP tool of agent 'clerk'",
    ],
    [
      "a flow's HTTP stage",
      manifest("desk", {
        instructions: ["Pass it on."],
        tools: [subagent("pipeline", flow({ chain: [{ agent: "writer" }, { tool: { name: "publish", http: { url: "https://cms.example.com/publish" } } }] }))],
      }),
      "serve tool 'publish' from a remote MCP server and call it from an agent, instead of the HTTP stage in the flow of 'pipeline'",
    ],
    [
      "a Loop's HTTP verifier",
      manifest("desk", {
        instructions: ["Pass it on."],
        tools: [subagent("pipeline", flow({ loop: { run: { agent: "writer" }, verify: { http: { url: "https://checks.example.com/verify" } }, max: 2 } }))],
      }),
      "judge each attempt of the Loop with a verifier agent instead of the HTTP verifier in the flow of 'pipeline'",
    ],
  ])("are refused at save, %s included, as 400 http_tools_removed", async (_, body, reason) => {
    const refused = await writeManifest(runtime.url, headers, body);
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(refused.body).toMatchObject({ code: "http_tools_removed" });
    expect(String(refused.body.message)).toBe(`HTTP tools are no longer supported: ${reason}. See MIGRATION.md.`);
    // The dry run says so among its errors, and nothing is saved.
    const planned = await writeManifest(runtime.url, headers, body, { dryRun: true });
    expect(planned.status, JSON.stringify(planned.body)).toBe(200);
    expect(planned.body.errors).toContain(refused.body.message);
    expect((await call("GET", `/v1/agent-manifests/${body.name}`)).status).toBe(404);
  });

  it("are refused before the gaps between the sections", async () => {
    // An HTTP tool's credential that names no secret slot is no longer a gap: the tool is refused.
    const body = manifest("billing", { tools: [{ ...lookup, http: { ...lookup.http, credential: "NOPE" } }] });
    const refused = await writeManifest(runtime.url, headers, body);
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: "http_tools_removed" });
  });

  it("in a version saved before still read", async () => {
    const before = manifest("legacy", { instructions: ["Look orders up."], tools: [lookup] });
    const version = await storeFlowVersion(runtime, before);
    const read = await call("GET", `/v1/agent-manifests/legacy/versions/${version}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.manifest.harness.tools).toEqual([lookup]);
  });
});
