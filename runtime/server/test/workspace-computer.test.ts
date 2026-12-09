/**
 * A workspace's own computer settings (`computer`): each one replaces the agent version's for
 * every session in the workspace, so sessions on versions that differ only there share the
 * computer with no repoint, and a change applies at the computer's next start:
 *
 * - set when the workspace is made, it is the recipe of every session's version;
 * - versions with other hosts or setup share the computer, even while another turn runs;
 * - a change is the recipe from the next start, without stopping the running computer;
 * - hosts outside the Tenant's network limit are refused;
 * - a session's own workspace takes them when it opens; a named one is refused them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import type { RuntimeSection } from "@nylorun/core/contracts";
import type { ModelProvider } from "../src/core/provider.js";
import { manifestOf } from "./support/agents.js";
import { p19Client, startP19Tenant, type P19Runtime } from "./support/p19.js";

const APP = "workspace-computer-app-key-aaaaaaa";

const holds = new Map<string, () => void>();
const held = new Map<string, Promise<void>>();
function hold(sessionId: string) {
  held.set(sessionId, new Promise<void>((resolve) => holds.set(sessionId, resolve)));
}
function release(sessionId: string) {
  holds.get(sessionId)?.();
  holds.delete(sessionId);
  held.delete(sessionId);
}
const model: ModelProvider = async (effect) => {
  await held.get((effect as { sessionId: string }).sessionId);
  return { output: [{ type: "text", text: "ok" }] };
};

let runtime: P19Runtime;
const api = p19Client(() => runtime);
const { call } = api;
const bot = Agent({ id: "bot", name: "Bot" }).instructions("Work.").build();
const publish = (name: string, runtimeSection: RuntimeSection) =>
  api.publish(manifestOf(bot, { name, runtime: runtimeSection }));
const workspace = async (id: string) => (await call("GET", `/v1/workspaces/${id}`)).body;
const repoints = async (id: string) =>
  ((await call("GET", `/v1/workspaces/${id}/events`)).body.events as { type: string }[]).filter(
    (event) => event.type === "workspace.repointed",
  ).length;

const computer = {
  network: { allowedHosts: ["pypi.org", "files.pythonhosted.org"] },
  setup: [{ command: "echo ready > /workspace/.ready" }],
  env: { LOG_LEVEL: "info" },
};

beforeAll(async () => {
  runtime = await startP19Tenant({ applicationKey: APP, modelProvider: model });
  await publish("one", { kind: "pod", network: { allowedHosts: ["api.github.com"] } });
  await publish("two", { kind: "pod", network: { allowedHosts: ["registry.npmjs.org"] }, setup: [{ command: "true" }] });
});
afterAll(async () => {
  for (const id of [...holds.keys()]) release(id);
  await runtime?.close();
});

describe("a workspace's own computer settings", () => {
  it("are the recipe of every session's version", async () => {
    const made = await call("PUT", "/v1/workspaces/box", { computer });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toMatchObject({ kind: "none", computer });
    expect((await api.open("a", { agent: "one", workspace: "box" })).status).toBe(200);
    expect(await workspace("box")).toMatchObject({
      kind: "pod",
      computer,
      sandbox: {
        network: { allowedHosts: ["files.pythonhosted.org", "pypi.org"] },
        setup: [{ command: "echo ready > /workspace/.ready" }],
        env: { LOG_LEVEL: "info" },
      },
    });
  });

  it("let versions with other hosts and setup share the computer, even while a turn runs", async () => {
    hold("a");
    expect((await api.message("a")).status).toBe(200);
    const opened = await api.open("b", { agent: "two", workspace: "box" });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    release("a");
    await api.settled("a");
    expect((await api.message("b")).status).toBe(200);
    await api.settled("b");
    // Only the first session pointed the workspace's sandbox: nothing repointed it since.
    expect(await repoints("box")).toBe(1);
  });

  it("change from the computer's next start, without stopping the running one", async () => {
    const before = await workspace("box");
    const changed = await call("PATCH", "/v1/workspaces/box", {
      computer: { ...computer, network: { allowedHosts: ["github.com"] }, env: {} },
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.sandbox.network).toEqual({ allowedHosts: ["github.com"] });
    expect(changed.body.sandbox).not.toHaveProperty("env");
    expect(changed.body.compute.pod.desired).toBe(before.compute.pod.desired);
    const cleared = await call("PATCH", "/v1/workspaces/box", { computer: null });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    // Cleared, each setting is again that of the version the sandbox follows (the last to start a turn).
    expect(cleared.body).toMatchObject({
      computer: null,
      sandboxAgent: { name: "two", version: 1 },
      sandbox: { network: { allowedHosts: ["registry.npmjs.org"] }, setup: [{ command: "true" }] },
    });
  });

  it("refuses hosts outside the Tenant's network limit", async () => {
    const refused = await call("PATCH", "/v1/workspaces/box", { computer: { network: { allowedHosts: ["*"] } } });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: "computer_invalid" });
    expect(String(refused.body.message ?? refused.body.error ?? JSON.stringify(refused.body))).toContain("*");
  });

  it("set up a session's own workspace, and are refused for a named one", async () => {
    const own = await api.open("c", { agent: "one", computer: { env: { MODE: "own" } } });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(await workspace(own.body.workspace)).toMatchObject({ computer: { env: { MODE: "own" } }, sandbox: { env: { MODE: "own" } } });
    const named = await api.open("d", { agent: "one", workspace: "box", computer: { env: { MODE: "x" } } });
    expect(named.status).toBe(400);
  });
});
