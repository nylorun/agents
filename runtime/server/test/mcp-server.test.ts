/**
 * An agent as an MCP server (`/v1/mcp/agents/{agentId}`), called by the MCP SDK's own client the
 * way an IDE or chat app would: `run_agent` answers, a run that waits for an approval is answered
 * with `answer`, and `check_run` reads a run. The caller is an application acting for a subject,
 * as over A2A.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Agent, createClient } from "@nylorun/agents";
import { runView } from "../src/api/mcp/server.js";
import type { ModelProvider } from "../src/core/provider.js";
import { startTestTenant } from "./support/tenant.js";
import { startToolServer, type ToolServer } from "./support/tool-server.js";
import { setToolPolicy } from "./support/tool-policy.js";

const APP = "mcp-server-app-token-aaaaaaaaaaaaaaaa";

type Step = { call?: { name: string; args: object } };
const SCRIPTS: Record<string, { steps: Step[]; closing: string }> = {
  support: { steps: [], closing: "Hello from support." },
  guarded: { steps: [{ call: { name: "tools__save", args: { note: "hi" } } }], closing: "Saved." },
};

function scriptedModel(): ModelProvider {
  const baseline = new Map<string, number>();
  return async (effect) => {
    const script = SCRIPTS[effect.agentId]!;
    const prompt = (effect.input as { prompt?: { kind?: string }[] }).prompt ?? [];
    const results = prompt.filter((item) => item.kind === "tool-result");
    if (!baseline.has(effect.turnId)) baseline.set(effect.turnId, results.length);
    const index = results.length - baseline.get(effect.turnId)!;
    const step = script.steps[index];
    if (!step?.call) return { output: [{ type: "text", text: script.closing }] };
    return {
      output: [{ type: "tool-call", id: `call-${effect.turnId}-${index}`, name: step.call.name, args: step.call.args }],
    };
  };
}

let runtime: Awaited<ReturnType<typeof startTestTenant>>;
let service: ToolServer;

beforeAll(async () => {
  runtime = await startTestTenant({ applicationKey: APP, vaultKek: null, modelProvider: scriptedModel() });
  const client = createClient({ url: runtime.url, key: runtime.applicationKey, tenant: runtime.tenantId });
  service = await startToolServer({ save: () => ({ saved: true }) });
  await client.agents.publish({
    agent: Agent({ id: "support", name: "Support", description: "Helps with billing questions." }).build(),
  });
  await client.agents.publish({
    agent: Agent({ id: "guarded", name: "Guarded" })
      .mcp(service.mcp({ save: { input: z.object({ note: z.string() }) } }))
      .build(),
  });
  await setToolPolicy(runtime, [{ effect: "ask", tool: "save", agent: "guarded" }]);
}, 60_000);

afterAll(async () => {
  await service?.close();
  await runtime?.close();
});

/** An MCP client of one agent, as `subject`. No `Nylorun-Protocol`: MCP clients don't send it. */
async function connect(agent: string, subject = "u:org:ada"): Promise<Client> {
  const headers = { ...runtime.headers(), "Nylorun-Subject": subject, "Nylorun-Scopes": "sessions:own" };
  delete (headers as Record<string, string>)["Nylorun-Protocol"];
  const transport = new StreamableHTTPClientTransport(new URL(`${runtime.url}/v1/mcp/agents/${agent}`), {
    requestInit: { headers },
  });
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

async function tool(client: Client, name: string, args: Record<string, unknown>) {
  const answer = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { type: string; text: string }[];
  };
  if (answer.isError) return { error: answer.content[0]!.text };
  return JSON.parse(answer.content[0]!.text);
}

describe("an agent as an MCP server", () => {
  it("lists four tools, includes the agent description, and sets listChanged false", async () => {
    const client = await connect("support");
    expect(client.getServerCapabilities()?.tools?.listChanged).toBe(false);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["answer", "cancel_run", "check_run", "run_agent"]);
    expect(tools.find((t) => t.name === "run_agent")?.description).toContain("Helps with billing questions.");
    await client.close();
  });

  it("runs the agent and answers, and continues the conversation", async () => {
    const client = await connect("support");
    const run = await tool(client, "run_agent", { message: "Hi" });
    expect(run).toMatchObject({ state: "completed", answer: "Hello from support." });
    expect(run.run_id).toEqual(expect.any(String));
    const again = await tool(client, "run_agent", { message: "Again", conversation_id: run.conversation_id });
    expect(again).toMatchObject({ state: "completed", conversation_id: run.conversation_id });
    expect(again.run_id).not.toBe(run.run_id);
    expect(await tool(client, "check_run", { run_id: run.run_id })).toMatchObject({ state: "completed" });
    await client.close();
  });

  it("waits for an approval, cancels or answers it, and maps unknown runs", async () => {
    const client = await connect("guarded");
    const toCancel = await tool(client, "run_agent", { message: "Save a note" });
    expect(toCancel).toMatchObject({ state: "waiting", waiting_for: { kind: "approval" } });
    expect(await tool(client, "cancel_run", { run_id: toCancel.run_id })).toMatchObject({
      run_id: toCancel.run_id,
      state: "cancelled",
    });

    const run = await tool(client, "run_agent", { message: "Save a note" });
    expect(run).toMatchObject({ state: "waiting", waiting_for: { kind: "approval" } });
    const done = await tool(client, "answer", {
      run_id: run.run_id,
      interaction_id: run.waiting_for.interaction_id,
      approve: true,
    });
    expect(done).toMatchObject({ state: "completed", answer: "Saved." });
    expect(await tool(client, "check_run", { run_id: "nonexistent-run" })).toEqual({ error: "Run not found" });
    await client.close();
  });

  it("extracts written files and folders from task artifacts", () => {
    const view = runView({
      id: "task-1",
      contextId: "ctx-1",
      status: { state: "TASK_STATE_COMPLETED" },
      artifacts: [
        { artifactId: "output", parts: [{ text: "Created the archive." }] },
        {
          artifactId: "art_1:report.pdf",
          name: "report.pdf",
          parts: [{ url: "https://runtime.example.com/v1/a2a/files/art_1/versions/1", mediaType: "application/pdf", filename: "report.pdf" }],
          metadata: {
            "https://docs.nylorun.com/a2a/files/v1": {
              kind: "file",
              path: "report.pdf",
              version: 1,
              size: 120,
              sha256: "abc",
            },
          },
        },
        {
          artifactId: "art_2:outputs",
          name: "outputs",
          parts: [{ url: "https://runtime.example.com/v1/a2a/files/art_2/versions/2", mediaType: "application/zip", filename: "outputs.zip" }],
          metadata: {
            "https://docs.nylorun.com/a2a/files/v1": {
              kind: "folder",
              path: "outputs",
              version: 2,
              size: 340,
              sha256: "def",
              fileCount: 4,
            },
          },
        },
      ],
    });
    expect(view).toEqual({
      run_id: "task-1",
      conversation_id: "ctx-1",
      state: "completed",
      answer: "Created the archive.",
      files: [
        {
          name: "report.pdf",
          url: "https://runtime.example.com/v1/a2a/files/art_1/versions/1",
          media_type: "application/pdf",
          kind: "file",
          version: 1,
          size: 120,
          sha256: "abc",
        },
        {
          name: "outputs",
          url: "https://runtime.example.com/v1/a2a/files/art_2/versions/2",
          media_type: "application/zip",
          kind: "folder",
          version: 2,
          size: 340,
          sha256: "def",
          file_count: 4,
        },
      ],
    });
  });

  it("answers 405 with Allow: POST for GET and DELETE, 404 for unknown agents, and relaxes JSON Accept", async () => {
    const baseHeaders = {
      authorization: `Bearer ${APP}`,
      "Nylorun-Subject": "u:org:ada",
      "Nylorun-Scopes": "sessions:own",
    };
    for (const method of ["GET", "DELETE"] as const) {
      const response = await fetch(`${runtime.url}/v1/mcp/agents/support`, { method, headers: baseHeaders });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
      expect(await response.json()).toMatchObject({ status: "rejected", code: "method_not_allowed" });
    }

    for (const mcpMethod of ["initialize", "tools/list"] as const) {
      const missing = await fetch(`${runtime.url}/v1/mcp/agents/does-not-exist`, {
        method: "POST",
        headers: { ...baseHeaders, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: mcpMethod, params: mcpMethod === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } : {} }),
      });
      expect(missing.status).toBe(404);
    }

    const jsonOnly = await fetch(`${runtime.url}/v1/mcp/agents/support`, {
      method: "POST",
      headers: { ...baseHeaders, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(jsonOnly.status).toBe(200);
    expect((await jsonOnly.json()).result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "answer",
      "cancel_run",
      "check_run",
      "run_agent",
    ]);

    const noAccept = await fetch(`${runtime.url}/v1/mcp/agents/support`, {
      method: "POST",
      headers: { ...baseHeaders, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    });
    expect(noAccept.status).toBe(200);

    const htmlOnly = await fetch(`${runtime.url}/v1/mcp/agents/support`, {
      method: "POST",
      headers: { ...baseHeaders, "content-type": "application/json", accept: "text/html" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }),
    });
    expect(htmlOnly.status).toBe(406);
  });

  it("keeps runs to their subject", async () => {
    const ada = await connect("support");
    const run = await tool(ada, "run_agent", { message: "Hi" });
    const bob = await connect("support", "u:org:bob");
    expect(await tool(bob, "check_run", { run_id: run.run_id })).toHaveProperty("error");
    await ada.close();
    await bob.close();
  });

  it("refuses a caller with no subject", async () => {
    const response = await fetch(`${runtime.url}/v1/mcp/agents/support`, {
      method: "POST",
      headers: { authorization: `Bearer ${APP}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});
