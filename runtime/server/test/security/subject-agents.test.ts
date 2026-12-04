/**
 * The access acceptance's first two scenarios on a test Tenant (protocol 19): each subject of the
 * application key opens a session of the agent `desk` (which the app published) in its own
 * workspace (`users/<role>/desk`, owner-guarded), follows its events, and its turn pauses for the
 * Tenant's tool policy, whose rule names the calling agent (`agent: "desk"`), never the workspace
 * the session runs in.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { Agent, createClient } from "@nylorun/agents";
import type { ModelCall } from "@nylorun/core/define";
import type { ModelProvider } from "../../src/core/provider.js";
import { startToolServer, type ToolServer } from "../support/tool-server.js";
import { setToolPolicy } from "../support/tool-policy.js";
import { startTestTenant } from "../support/tenant.js";

const APP = "subject-suite-app-token-aaaaaaaa";
type SubjectTenant = { runtime: Awaited<ReturnType<typeof startTestTenant>>; close(): Promise<void> };

/** Calls `lookup_order` on a turn's first step, then answers. */
const model: ModelProvider = async (effect: { input: unknown }) => {
  const input = effect.input as ModelCall;
  if (input.prompt.at(-1)?.kind === "tool-result") return { output: [{ type: "text", text: "shipped" }] };
  return { output: [{ type: "tool-call", id: "call-1", name: "tools__lookup_order", args: { orderId: "o1" } }] };
};

let tenant: SubjectTenant;
let service: ToolServer;
beforeAll(async () => {
  const runtime = await startTestTenant({
    protocol: 19,
    applicationKey: APP,
    vaultKek: Buffer.alloc(32, 7).toString("base64"),
    modelProvider: model,
  });
  tenant = { runtime, close: () => runtime.close() };
  service = await startToolServer({ lookup_order: () => ({ status: "shipped" }) });
});
afterAll(async () => {
  await service?.close();
  await tenant?.close();
});

it("pauses a subject's turn in its own workspace for a rule naming the agent, and streams its events", async () => {
  const app = createClient({ url: tenant.runtime.url, key: APP });
  const desk = Agent({ id: "desk", name: "Desk" })
    .mcp(service.mcp({ lookup_order: { input: z.object({ orderId: z.string() }), output: z.object({ status: z.string() }) } }))
    .build();
  await app.agents.publish({ agent: desk });
  await setToolPolicy(tenant.runtime, [{ effect: "ask", tool: "lookup_order", agent: "desk" }]);
  const name = "app:admin";
  const client = app.as(name, { scopes: ["agents:publish", "sessions:own", "workspaces:write"] });
  await app.workspaces.put("users/admin/desk", { owner: name });
  const session = await client.createSession({
    id: "sess-admin",
    agent: "desk",
    workspace: "users/admin/desk",
    ownerUserId: name,
  });

  const streams = new AbortController();
  const seen: { type: string; sessionId: string }[] = [];
  const reading = (async () => {
    try {
      for await (const event of session.observe({ signal: streams.signal })) seen.push(event as never);
    } catch (error) {
      if (!streams.signal.aborted) throw error;
    }
  })();
  try {
    await session.input("Where is my order?", { idempotencyKey: "m1" });
    let view = await session.inspect();
    for (let i = 0; i < 400 && !["paused", "completed", "failed"].includes(view.status); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      view = await session.inspect();
    }
    expect(view.status, "the rule `agent: desk` holds the call in the workspace users/admin/desk").toBe("paused");
    expect(service.calls).toHaveLength(0);
    const interaction = (view.waits as { interaction?: { kind: string; id: string } }[]).find(
      (wait) => wait.interaction?.kind === "approval",
    )!.interaction!;
    await session.approve(interaction.id, true, { idempotencyKey: "approve-1" });
    for (let i = 0; i < 400 && !seen.some((event) => event.type === "turn.completed"); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 25));
    expect((await session.inspect()).status).toBe("completed");
    expect(service.calls.map((call) => call.name)).toEqual(["lookup_order"]);
    expect(seen.map((event) => event.type)).toContain("turn.completed");
    expect(new Set(seen.map((event) => event.sessionId))).toEqual(new Set(["sess-admin"]));
  } finally {
    streams.abort();
    await reading;
  }
});
