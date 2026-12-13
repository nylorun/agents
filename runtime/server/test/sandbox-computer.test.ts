/**
 * A session's own computer settings (`computer`, on `PUT /v1/sessions/{id}` and
 * `PATCH /v1/sessions/{id}/sandbox`): each one replaces the agent version's for its sandbox, and
 * a change applies at the computer's next start:
 *
 * - set when the session opens, it is its sandbox's recipe;
 * - a change is the recipe from the next start, without stopping the running computer;
 * - cleared, each setting is again the version's;
 * - hosts outside the Tenant's network limit are refused.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import type { RuntimeSection } from "@nylorun/core/contracts";
import type { ModelProvider } from "../src/core/provider.js";
import { manifestOf } from "./support/agents.js";
import { p19Client, startP19Tenant, type P19Runtime } from "./support/p19.js";

const APP = "sandbox-computer-app-key-aaaaaaaaa";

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
const sandbox = async (id: string) => (await call("GET", `/v1/sessions/${id}/sandbox`)).body;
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

describe("a session's own computer settings", () => {
  it("are its sandbox's recipe", async () => {
    const opened = await api.open("a", { agent: "one", computer });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(await sandbox("a")).toMatchObject({
      kind: "pod",
      computer,
      recipe: {
        network: { allowedHosts: ["files.pythonhosted.org", "pypi.org"] },
        setup: [{ command: "echo ready > /workspace/.ready" }],
        env: { LOG_LEVEL: "info" },
      },
    });
    expect((await api.message("a")).status).toBe(200);
    await api.settled("a");
  });

  it("change from the computer's next start, without stopping the running one", async () => {
    const before = await sandbox("a");
    const changed = await call("PATCH", "/v1/sessions/a/sandbox", {
      computer: { ...computer, network: { allowedHosts: ["github.com"] }, env: {} },
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.recipe.network).toEqual({ allowedHosts: ["github.com"] });
    expect(changed.body.recipe).not.toHaveProperty("env");
    expect(changed.body.compute.pod.desired).toBe(before.compute.pod.desired);
    const cleared = await call("PATCH", "/v1/sessions/a/sandbox", { computer: null });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    // Cleared, each setting is again that of the session's version.
    expect(cleared.body).toMatchObject({
      computer: null,
      agent: { name: "one", version: 1 },
      recipe: { network: { allowedHosts: ["api.github.com"] } },
    });
  });

  it("refuses hosts outside the Tenant's network limit", async () => {
    const refused = await call("PATCH", "/v1/sessions/a/sandbox", { computer: { network: { allowedHosts: ["*"] } } });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: "computer_invalid" });
    expect(String(refused.body.message ?? refused.body.error ?? JSON.stringify(refused.body))).toContain("*");
  });
});
