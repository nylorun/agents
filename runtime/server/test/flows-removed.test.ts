/**
 * Flows are no longer supported. A version that is one, or has one as a tool, is refused at save
 * (`400 flows_removed`). One saved before stays readable; no session opens on a flow
 * (`409 agent_is_flow`), a turn an older Runtime left running on one fails, and an agent's call of
 * one fails to the model as `tool.unavailable`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@nylorun/agents";
import { newSandboxId } from "@nylorun/core/compatibility";
import type { AgentManifestV8 } from "@nylorun/core/contracts";
import { DELEGATE_INPUT_SCHEMA } from "@nylorun/core/define";
import type { HostEffect } from "@nylorun/harness/run";
import type { ModelProvider } from "../src/core/provider.js";
import { emptyRecipe } from "../src/tenant/sandboxes.js";
import { openSession, putAgent, writeManifest } from "./support/agents.js";
import { storeOf, storeVersion } from "./support/stored-versions.js";
import { startTestTenant } from "./support/tenant.js";

/** Calls `desk` once, then answers with what came back. */
const model = (async (effect: HostEffect) => {
  const prompt = (effect.input as { prompt?: { kind?: string }[] }).prompt ?? [];
  const result = prompt.find((item) => item.kind === "tool-result");
  if (!result) return { output: [{ type: "tool-call", id: "c1", name: "desk", args: { task: "go" } }] };
  return { output: [{ type: "text", text: JSON.stringify(result) }] };
}) as ModelProvider;

const root = { chain: [{ agent: "drafter" }, { agent: "editor" }] };
const agents = {
  drafter: { manifestSchemaVersion: 7, id: "drafter", instructions: ["Draft."] },
  editor: { manifestSchemaVersion: 7, id: "editor", instructions: ["Edit."] },
};
const flow = { kind: "workflow", workflowSchemaVersion: 3, id: "desk", description: "Drafts, then edits.", root, agents };
const desk = { manifestSchemaVersion: 8, name: "desk", harness: { kind: "workflow", root, agents } } as unknown as AgentManifestV8;
const lead = {
  manifestSchemaVersion: 8,
  name: "lead",
  harness: {
    instructions: ["Call desk."],
    tools: [{ name: "desk", description: "Drafts, then edits.", inputSchema: DELEGATE_INPUT_SCHEMA, agent: flow }],
  },
} as unknown as AgentManifestV8;

let runtime: Awaited<ReturnType<typeof startTestTenant>>;
let headers: Record<string, string>;
beforeAll(async () => {
  runtime = await startTestTenant({ applicationKey: "flows-removed-app-key-aaaaaaaaaaaaa", modelProvider: model });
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
const client = () => createClient({ url: runtime.url, key: runtime.applicationKey, tenant: runtime.tenantId });

/** The last event of the session's turn. */
async function ending(sessionId: string): Promise<{ type: string; payload: any }> {
  for await (const event of client().session(sessionId).observe())
    if (event.type === "turn.completed" || event.type === "turn.failed") return { type: event.type, payload: event.payload };
  throw new Error("The log ended before the turn");
}

describe("flows", { timeout: 30_000 }, () => {
  it.each([
    ["a flow", desk],
    ["an agent with a flow as a tool", lead],
  ])("refuses to save %s", async (_, manifest) => {
    const refused = await writeManifest(runtime.url, headers, manifest);
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(refused.body).toMatchObject({ code: "flows_removed" });
    expect(String(refused.body.message)).toMatch(/'desk' is a flow, and flows are no longer supported/);
    const planned = await writeManifest(runtime.url, headers, manifest, { dryRun: true });
    expect(planned.status, JSON.stringify(planned.body)).toBe(200);
    expect(planned.body.errors).toContain(refused.body.message);
    expect((await call("GET", `/v1/agents/${manifest.name}`)).status).toBe(404);
  });

  it("keeps a flow saved before readable, and opens no session on it", async () => {
    const version = await storeVersion(runtime, desk);
    expect((await call("GET", `/v1/agents/desk/versions/${version}`)).body).toMatchObject({
      name: "desk",
      version,
      manifest: { harness: { kind: "workflow" } },
    });
    await putAgent(runtime.url, headers, "desk", { manifest: "desk" });
    const opened = await openSession(runtime.url, headers, "desk-1", { agent: "desk", ownerUserId: "user-1" });
    expect(opened.status).toBe(409);
    expect(await opened.json()).toMatchObject({ code: "agent_is_flow" });
  });

  it("fails a stored agent's call of a flow to the model, not the turn", async () => {
    await storeVersion(runtime, lead);
    await putAgent(runtime.url, headers, "lead", { manifest: "lead" });
    const session = await client().createSession({ id: "lead-1", agent: "lead", ownerUserId: "user-1" });
    await session.input("go", { idempotencyKey: "m1" });
    const ended = await ending("lead-1");
    expect(ended.type, JSON.stringify(ended.payload)).toBe("turn.completed");
    expect(String(ended.payload.output)).toContain("'desk' is a flow, and flows are no longer supported");
  });

  it("fails a turn an older Runtime left running on a flow, and refuses the session's next message", async () => {
    const now = new Date().toISOString();
    const sandboxId = newSandboxId();
    await storeOf(runtime).tx(async (t) => {
      await t.createEnvironment(
        {
          id: sandboxId,
          kind: "none",
          metadata: {},
          keep: false,
          sessionId: "desk-open",
          recipe: emptyRecipe(),
          applied: emptyRecipe(),
          version: 1,
          appliedVersion: 1,
          lastUsedAt: now,
          createdAt: now,
          updatedAt: now,
          desiredState: "on",
        },
        1000,
      );
      await t.put("sessions", "desk-open", {
        id: "desk-open",
        agentId: sandboxId,
        workspaceId: sandboxId,
        ownerUserId: "user-1",
        manifest: flow,
        manifestHash: "h",
        status: "runnable",
        activeTurnId: "t1",
        checkpoint: { turnId: "t1", segment: 0, manifestHash: "h" },
        creation: { agent: "desk", ownerUserId: "user-1" },
        turnStartedAt: now,
        pausedMs: 0,
      });
      await t.wake("desk-open", { reason: "message", dedupeKey: "message:t1:0" });
    });
    const ended = await ending("desk-open");
    expect(ended.type).toBe("turn.failed");
    expect(JSON.stringify(ended.payload)).toContain("flows are no longer supported");
    const next = await call("POST", "/v1/sessions/desk-open/commands", {
      type: "message",
      requestId: "m2",
      idempotencyKey: "m2",
      content: "again",
    });
    expect(next.status).toBe(409);
    expect(next.body).toMatchObject({ code: "agent_is_flow" });
  });
});
