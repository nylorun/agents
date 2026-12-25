/**
 * Sharing a sandbox: a session's subagents run on its sandbox (`sandboxOf`), keyed by
 * the sandbox's id. Sessions share
 * no sandbox otherwise: `{ session }` sharing (protocol 10) and workspaces (protocol 21) are gone.
 */
import { afterEach, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import {
  sandboxWorkspaceOf,
  sessionHasSandbox,
  sessionSandboxSpec,
  type SessionSandboxRef,
} from "../src/sandbox/share.js";
import type { ModelProvider } from "../src/core/provider.js";
import { startTestTenant } from "./support/tenant.js";
import { deploy, openSession } from "./support/agents.js";

const agentManifest = () => ({ manifestSchemaVersion: 7 as const, id: "bot", name: "Bot" });

it("keys a session's /workspace folder by its sandbox, and its events by the session", () => {
  const spec = { network: { preset: "none" as const }, idle: "15m" };
  const sessions: SessionSandboxRef[] = [
    { id: "a", ownerUserId: "ada", manifest: agentManifest(), environmentId: "team/ws", sandbox: spec },
    { id: "b", ownerUserId: "bob", manifest: agentManifest(), environmentId: "team/ws", sandbox: spec },
  ];
  expect(sessions.map((session) => sandboxWorkspaceOf(session))).toEqual([
    { ownerId: "a", environmentId: "team/ws" },
    { ownerId: "b", environmentId: "team/ws" },
  ]);
  expect(sessionSandboxSpec(sessions[0]!)).toEqual(spec);
  expect(sessionHasSandbox(sessions[0]!)).toBe(true);
  // A version of kind none: no sandbox.
  const bare: SessionSandboxRef = { id: "c", ownerUserId: "ada", manifest: agentManifest() };
  expect(sandboxWorkspaceOf(bare)).toEqual({ ownerId: "c" });
  expect(sessionHasSandbox(bare)).toBe(false);
  const none: SessionSandboxRef = { ...bare, environmentId: "plain/ws" };
  expect(sessionHasSandbox(none)).toBe(false);
  // The spec is the one the session pinned at open (protocol 15): its manifest holds none.
  expect(sessionSandboxSpec(bare)).toBeUndefined();
});

const APP = "environment-share-app-key-aaaaaaaa";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** Model calls of every session but `free` wait until `open()`. */
function gated(free: string) {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const model: ModelProvider = async (effect) => {
    if (effect.sessionId !== free) await gate;
    return { output: [{ type: "text", text: "ok" }] };
  };
  return { model, open: () => open() };
}

async function boot(model: ModelProvider) {
  const tenant = await startTestTenant({ applicationKey: APP, modelProvider: model });
  cleanups.push(() => tenant.close());
  const headers = { ...tenant.headers(), "content-type": "application/json" };
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${tenant.url}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  };
  let n = 0;
  const message = (sessionId: string) => {
    n += 1;
    return call("POST", `/v1/sessions/${sessionId}/commands`, {
      type: "message",
      requestId: `m${n}`,
      idempotencyKey: `m${n}`,
      content: "go",
    });
  };
  const view = async (sessionId: string) => (await call("GET", `/v1/sessions/${sessionId}`)).body;
  const until = async <T>(read: () => Promise<T | undefined>): Promise<T> => {
    for (let attempt = 0; attempt < 1200; attempt += 1) {
      const value = await read();
      if (value !== undefined) return value;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("timed out");
  };
  const settled = (sessionId: string) =>
    until(async () => {
      const status = (await view(sessionId)).status as string;
      return ["completed", "failed", "cancelled"].includes(status) ? status : undefined;
    });
  /** Opens session `id` on agent `agent`, with its own sandbox. */
  const open = async (id: string, ownerUserId: string, agent: string) => {
    const opened = await openSession(tenant.url, headers, id, { agent, ownerUserId });
    expect(opened.status, await opened.clone().text()).toBe(200);
  };
  return { tenant, headers, call, open, message, view, until, settled };
}

it("refuses the protocol 10 { session } share and a workspace as unknown fields", { timeout: 60_000 }, async () => {
  const { model } = gated("none");
  const { tenant, headers, call, open } = await boot(model);
  await deploy(tenant.url, headers, Agent({ id: "bot", name: "bot" }).instructions("Work.").build(), {
    runtime: { kind: "pod" },
  });
  await open("lead-1", "ada", "bot");
  for (const extra of [{ sandbox: { session: "lead-1" } }, { workspace: "lead-1" }]) {
    const refused = await call("PUT", "/v1/sessions/helper-1", {
      requestId: "helper-1",
      agent: "bot",
      ownerUserId: "ada",
      ...extra,
    });
    expect(refused.status, JSON.stringify(extra)).toBe(400);
  }
  expect((await call("GET", "/v1/sessions/helper-1")).status).toBe(404);
});
