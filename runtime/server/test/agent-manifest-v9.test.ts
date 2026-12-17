/**
 * Agent manifest v9 (Host feature `agent-manifest-v9`): `PUT /v1/agents/{name}` takes an agent
 * as an Agent Plugin with its Runtime Configuration, as JSON or as an agent plugin folder. The
 * Runtime lowers it to the agent manifest v8 it runs, keeps the v9 document as saved, and a
 * session pins a v9 version as it pins a v8 one.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HOST_PROTOCOL, hashManifest } from "@nylorun/core/compatibility";
import { AGENT_FOLDER_MEDIA_TYPE, type AgentManifestV8, type AgentManifestV9 } from "@nylorun/core/contracts";
import { lowerManifestV9 } from "@nylorun/core/define";
import { pluginOf } from "@nylorun/core/engine";
import { contextSessionId } from "../src/api/a2a/tasks.js";
import type { ModelProvider } from "../src/core/provider.js";
import { startTestTenant } from "./support/tenant.js";
import { openSession, putAgent, saveManifest, writeManifest } from "./support/agents.js";

const APP = "agent-manifest-v9-app-key-aaaaaaaaaaaaa";
const headers = { authorization: `Bearer ${APP}`, "content-type": "application/json", "nylorun-protocol": "23" };
const encoder = new TextEncoder();

/** The tool names of each model call. */
const calls: string[][] = [];
const model: ModelProvider = async (effect) => {
  calls.push(((effect.input as { tools?: { name: string }[] }).tools ?? []).map((tool) => tool.name));
  return { output: [{ type: "text", text: "ok" }] };
};

let runtime: Awaited<ReturnType<typeof startTestTenant>>;

beforeAll(async () => {
  runtime = await startTestTenant({ applicationKey: APP, modelProvider: model });
});

afterAll(async () => {
  await runtime?.close();
});

async function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${runtime.url}${path}`, { method, headers: { ...headers, ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json().catch(() => undefined) };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out; last ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** An agent as an Agent Plugin: planning, on a runtime without a computer. */
const PLANNER: AgentManifestV9 = {
  manifestSchemaVersion: 9,
  name: "planner",
  description: "Plans the week.",
  plugin: {
    instructions: ["Plan the person's week."],
    plugins: [{ name: "nylorun-plan" }],
  },
  runtime: { kind: "none", harness: { loop: { compaction: { threshold: 60000 } } } },
};

describe("saving agent manifest v9", () => {
  it("lists the Host feature", () => {
    expect(HOST_PROTOCOL.features).toContain("agent-manifest-v9");
  });

  it("plans, saves the lowered body, and answers the document as saved", async () => {
    const plan = await writeManifest(runtime.url, headers, PLANNER, { dryRun: true });
    expect(plan.status, JSON.stringify(plan.body)).toBe(200);
    expect(plan.body).toMatchObject({ name: "planner", from: null, to: 1, unchanged: false, errors: [], document: PLANNER });
    expect(plan.body.manifest).toEqual(lowerManifestV9(PLANNER));
    expect((await call("GET", "/v1/agents/planner")).status).toBe(404);

    expect(await saveManifest(runtime.url, headers, PLANNER)).toBe(1);
    const latest = await call("GET", "/v1/agents/planner");
    expect(latest.body).toMatchObject({ version: 1, hash: hashManifest(PLANNER as never), document: PLANNER });
    const lowered = latest.body.manifest as AgentManifestV8;
    expect(lowered).toEqual(lowerManifestV9(PLANNER));
    expect(lowered.harness).toMatchObject({
      loop: { compaction: { threshold: 60000 }, plan: true },
      engine: { plugins: [{ name: "nylorun-plan" }] },
    });
    expect(lowered.harness).not.toHaveProperty("memory");

    // The same document again changes nothing.
    const again = await writeManifest(runtime.url, headers, PLANNER);
    expect(again.body).toMatchObject({ unchanged: true, manifest: { version: 1 } });
  });

  it("refuses one that does not lower, naming why", async () => {
    const refused = await writeManifest(runtime.url, headers, {
      manifestSchemaVersion: 9,
      name: "shell",
      plugin: { instructions: ["Run it."], plugins: [{ name: "nylorun-sandbox" }] },
      runtime: { kind: "none" },
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain("nylorun-sandbox needs a computer");
    const flow = await writeManifest(runtime.url, headers, { manifestSchemaVersion: 9, name: "flow", plugin: { instructions: [], kind: "workflow" } } as never);
    expect(flow.status).toBe(400);
  });

  it("saves an agent plugin folder as agent manifest v9, keeping the folder as its source", async () => {
    const files: Record<string, string> = {
      "plugin.json": JSON.stringify({ name: "reader", description: "Reads files." }),
      "AGENT.md": "---\nname: reader\ndescription: Reads files.\nplugins:\n  - nylorun-sandbox: { tools: [read, grep] }\n---\nRead what the person asks for.\n",
      "runtime.json": JSON.stringify({ kind: "pod", harness: { toolSearch: false } }),
    };
    const hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    const entries = Object.entries(files).map(([path, text]) => {
      const bytes = encoder.encode(text);
      return { path, size: bytes.byteLength, sha256: hex(bytes), bytes };
    });
    for (const entry of entries) {
      const uploaded = await fetch(`${runtime.url}/v1/definition-files/sha256:${entry.sha256}`, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/octet-stream" },
        body: entry.bytes,
      });
      expect(uploaded.status).toBeLessThan(300);
    }
    const saved = await call(
      "PUT",
      "/v1/agents/reader",
      { format: "nylorun.folder.v2", entries: entries.map(({ path, size, sha256 }) => ({ path, size, sha256 })) },
      { "content-type": AGENT_FOLDER_MEDIA_TYPE },
    );
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.manifest).toMatchObject({ version: 1, source: { compiler: "agent-plugin/1", files: 3 } });
    const document = saved.body.manifest.document as AgentManifestV9;
    expect(document.plugin.plugins).toEqual([{ name: "nylorun-sandbox", tools: ["read", "grep"] }]);
    expect(document.runtime).toEqual({ kind: "pod", harness: { toolSearch: false } });
    expect(saved.body.manifest.manifest).toEqual(lowerManifestV9(document));
    expect(saved.body.manifest.hash).toBe(hashManifest(document as never));
  });
});

describe("an Agent on agent manifest v9", () => {
  it("runs a turn with the tools its Runtime plugins give", async () => {
    await saveManifest(runtime.url, headers, PLANNER);
    await putAgent(runtime.url, headers, "planner", {} as never);
    const opened = await openSession(runtime.url, headers, "plan-1", { agent: "planner", ownerUserId: "ada" });
    expect(opened.status, await opened.clone().text()).toBe(200);
    const before = calls.length;
    const sent = await call("POST", "/v1/sessions/plan-1/commands", { type: "message", requestId: "r1", idempotencyKey: "k1", content: "Plan Monday." });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await until(() => call("GET", "/v1/sessions/plan-1"), (value) => value.body.activeTurnId === null && value.body.queuedMessages === 0);
    expect(calls.length).toBeGreaterThan(before);
    const tools = calls.at(-1)!;
    expect(tools).toEqual(expect.arrayContaining(["nylorun__update_plan"]));
    // Only what it declares: no sandbox or artifact tool.
    expect(tools.some((name) => ["bash", "read", "nylorun__read", "read_artifact", "nylorun__read_artifact"].includes(name))).toBe(false);
  });

  it("pins a session to its version across v8 and v9 versions", async () => {
    // Version 1: agent manifest v8, what an agent-folder/3 folder with nylorun-plan compiles to.
    const v8: AgentManifestV8 = {
      manifestSchemaVersion: 8,
      name: "mover",
      harness: {
        instructions: ["Move."],
        loop: { plan: true },
        engine: {
          sandbox: [],
          artifacts: { read: false, save: false },
          plugins: [{ name: "nylorun-plan", tools: ["update_plan"], sha256: pluginOf("nylorun-plan").sha256 }],
        },
      },
    };
    expect(await saveManifest(runtime.url, headers, v8)).toBe(1);
    await putAgent(runtime.url, headers, "mover", {} as never);
    expect((await openSession(runtime.url, headers, "mover-1", { agent: "mover", ownerUserId: "ada" })).status).toBe(200);

    const v9: AgentManifestV9 = { manifestSchemaVersion: 9, name: "mover", plugin: { instructions: ["Move.", "Then rest."], plugins: [{ name: "nylorun-plan" }] } };
    const toV9 = await writeManifest(runtime.url, headers, v9);
    expect(toV9.status, JSON.stringify(toV9.body)).toBe(200);
    expect(toV9.body).toMatchObject({ manifest: { version: 2 }, warnings: [] });
    // The open session keeps version 1; a new one takes the v9 version.
    expect((await call("GET", "/v1/sessions/mover-1")).body).toMatchObject({ agent: { name: "mover", version: 1 } });
    expect((await openSession(runtime.url, headers, "mover-2", { agent: "mover", ownerUserId: "ada" })).status).toBe(200);
    expect((await call("GET", "/v1/sessions/mover-2")).body).toMatchObject({ agent: { name: "mover", version: 2 } });
  });

  it("carries v9 pod network, setup, and env into a channel session's sandbox recipe", async () => {
    const manifest: AgentManifestV9 = {
      manifestSchemaVersion: 9,
      name: "envrunner",
      plugin: { instructions: ["Run commands."], plugins: [{ name: "nylorun-sandbox" }] },
      runtime: {
        kind: "pod",
        network: { allowedHosts: ["registry.npmjs.org"] },
        setup: [{ command: "echo ready" }],
        env: { APP_MODE: "staging", FEATURE_FLAG: "1" },
      },
    };
    const saved = await writeManifest(runtime.url, headers, manifest);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const a2a = await call(
      "POST",
      "/v1/a2a/agents/envrunner",
      {
        jsonrpc: "2.0",
        id: 1,
        method: "SendMessage",
        params: { message: { messageId: "m-env-1", role: "ROLE_USER", parts: [{ text: "Hi" }] } },
      },
      {
        "a2a-version": "1.0",
        "nylorun-subject": "a2a:ada",
        "nylorun-scopes": "sessions:own",
      },
    );
    expect(a2a.status, JSON.stringify(a2a.body)).toBe(200);
    const task = a2a.body.result.task;
    expect(task.status.state).toBe("TASK_STATE_COMPLETED");
    const sessionId = contextSessionId("a2a:ada", "envrunner", task.contextId);
    const sandbox = await call("GET", `/v1/sessions/${sessionId}/sandbox`);
    expect(sandbox.status, JSON.stringify(sandbox.body)).toBe(200);
    expect(sandbox.body.recipe).toMatchObject({
      network: { allowedHosts: ["registry.npmjs.org"] },
      setup: [{ command: "echo ready" }],
      env: { APP_MODE: "staging", FEATURE_FLAG: "1" },
    });
  });
});
