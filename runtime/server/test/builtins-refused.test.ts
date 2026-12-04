/**
 * The Runtime does not publish new versions that use the memory or triggers built-ins:
 * `PUT /v1/agents/{name}` answers `400 builtin_unavailable` with the fields and a `fix`, for
 * agent manifest v8 and v9 and for agent folders, and a dry run lists the refusal in its errors.
 * Versions saved before still read, but run nothing: a session does not open on one, and a
 * session opened on one before starts no new turn.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT_FOLDER_MEDIA_TYPE, type AgentManifestV9, type RuntimeSection } from "@nylorun/core/contracts";
import { Agent } from "@nylorun/core/define";
import type { ModelProvider } from "../src/core/provider.js";
import { startTestTenant } from "./support/tenant.js";
import { manifestOf, openSession, putAgent, saveManifest, storeVersion, writeManifest } from "./support/agents.js";
import { withTestSessionStore } from "./support/store.js";
import type { Session } from "../src/tenant/context.js";

const APP = "builtins-refused-app-key-aaaaaaaaaaaaa";
const headers = { authorization: `Bearer ${APP}`, "content-type": "application/json", "nylorun-protocol": "19" };
const encoder = new TextEncoder();
const model: ModelProvider = async () => ({ output: [{ type: "text", text: "ok" }] });
const bot = Agent({ id: "bot", name: "Bot" }).instructions("Answer.").build();
const trigger = { daily: { schedule: "0 9 * * *", session: "s", prompt: "Wake." } };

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

function expectRefused(saved: { status: number; body: any }, fields: string[]): void {
  expect(saved.status, JSON.stringify(saved.body)).toBe(400);
  expect(saved.body).toMatchObject({ status: "rejected", code: "builtin_unavailable", details: { fields } });
  expect(saved.body.fix).toMatch(/^Remove /);
}

/** Uploads `files` and saves them as agent folder `name`. */
async function saveFolder(name: string, files: Record<string, string>): Promise<{ status: number; body: any }> {
  const entries = Object.entries(files).map(([path, text]) => {
    const bytes = encoder.encode(text);
    return { path, size: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex"), bytes };
  });
  for (const entry of entries) {
    const uploaded = await fetch(`${runtime.url}/v1/files/sha256:${entry.sha256}`, {
      method: "PUT",
      headers: { ...headers, "content-type": "application/octet-stream" },
      body: entry.bytes,
    });
    expect(uploaded.status).toBeLessThan(300);
  }
  return call(
    "PUT",
    `/v1/agents/${name}`,
    { format: "nylorun.folder.v2", entries: entries.map(({ path, size, sha256 }) => ({ path, size, sha256 })) },
    { "content-type": AGENT_FOLDER_MEDIA_TYPE },
  );
}

const v9 = (name: string, plugin: string): AgentManifestV9 => ({
  manifestSchemaVersion: 9,
  name,
  plugin: { instructions: ["Answer."], plugins: [{ name: plugin }] },
  runtime: { kind: "none" },
});

describe("publish refuses memory, triggers and selfWake", () => {
  it("refuses each in agent manifest v8, saving nothing", async () => {
    const none = { kind: "none" } as RuntimeSection;
    expectRefused(await writeManifest(runtime.url, headers, manifestOf(bot, { name: "v8-memory", memory: { access: "read_write" } })), ["harness.memory"]);
    expectRefused(await writeManifest(runtime.url, headers, manifestOf(bot, { name: "v8-engine", runtime: none, engine: { triggers: true } })), [
      "harness.engine.triggers",
    ]);
    expectRefused(await writeManifest(runtime.url, headers, manifestOf(bot, { name: "v8-triggers", runtime: { kind: "none", triggers: trigger } as RuntimeSection })), [
      "runtime.triggers",
    ]);
    expectRefused(await writeManifest(runtime.url, headers, manifestOf(bot, { name: "v8-wake", runtime: { kind: "none", selfWake: true } as RuntimeSection })), [
      "runtime.selfWake",
    ]);
    const all = await writeManifest(
      runtime.url,
      headers,
      manifestOf(bot, { name: "v8-all", memory: {}, engine: { triggers: true }, runtime: { kind: "none", triggers: trigger, selfWake: true } as RuntimeSection }),
    );
    expectRefused(all, ["harness.memory", "harness.engine.triggers", "runtime.triggers", "runtime.selfWake"]);
    for (const name of ["v8-memory", "v8-engine", "v8-triggers", "v8-wake", "v8-all"])
      expect((await call("GET", `/v1/agents/${name}`)).status).toBe(404);
    // What it does not refuse: selfWake off, and no triggers.
    const plain = await writeManifest(runtime.url, headers, manifestOf(bot, { name: "v8-plain", runtime: { kind: "none", selfWake: false, triggers: {} } as RuntimeSection }));
    expect(plain.status, JSON.stringify(plain.body)).toBe(200);
  });

  it("refuses nylorun-memory and nylorun-triggers in agent manifest v9", async () => {
    expectRefused(await writeManifest(runtime.url, headers, v9("v9-memory", "nylorun-memory")), ["harness.memory"]);
    expectRefused(await writeManifest(runtime.url, headers, v9("v9-triggers", "nylorun-triggers")), ["harness.engine.triggers"]);
    expect((await writeManifest(runtime.url, headers, v9("v9-plan", "nylorun-plan"))).status).toBe(200);
  });

  it("refuses an agent plugin folder that declares either", async () => {
    for (const [plugin, field] of [
      ["nylorun-memory", "harness.memory"],
      ["nylorun-triggers", "harness.engine.triggers"],
    ] as const) {
      const name = `folder-${plugin}`;
      const saved = await saveFolder(name, {
        "plugin.json": JSON.stringify({ name, description: "Answers." }),
        "AGENT.md": `---\nname: ${name}\ndescription: Answers.\nplugins:\n  - ${plugin}\n---\nAnswer.\n`,
        "runtime.json": JSON.stringify({ kind: "none" }),
      });
      expectRefused(saved, [field]);
    }
  });

  it("lists the refusal in a dry run's errors", async () => {
    const plan = await writeManifest(runtime.url, headers, manifestOf(bot, { name: "dry", memory: {} }), { dryRun: true });
    expect(plan.status, JSON.stringify(plan.body)).toBe(200);
    expect((plan.body.errors as string[]).join(" ")).toContain("harness.memory");
  });

  it("still reads a version saved before, and runs nothing on it", async () => {
    const version = await storeVersion(
      runtime,
      manifestOf(bot, { name: "kept", memory: { access: "read_write" }, runtime: { kind: "none", triggers: trigger, selfWake: true } as RuntimeSection }),
    );
    const read = await call("GET", "/v1/agents/kept");
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ version, manifest: { harness: { memory: { access: "read_write" } } } });
    await putAgent(runtime.url, headers, "kept", {} as never);
    // A session does not open on it.
    const refused = await openSession(runtime.url, headers, "kept-0", { agent: "kept", ownerUserId: "ada" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "builtin_unavailable" });

    // A session opened on it before keeps its history, and its next turn is refused.
    await saveManifest(runtime.url, headers, manifestOf(bot, { name: "plain" }));
    const opened = await openSession(runtime.url, headers, "kept-1", { agent: "plain", workspace: "kept", ownerUserId: "ada" });
    expect(opened.status, await opened.clone().text()).toBe(200);
    await withTestSessionStore(runtime, (store) =>
      store.tx(async (t) => {
        const session = (await t.lockSession<Session>("kept-1"))!;
        session.definition = { name: "kept", version };
        await t.put("sessions", "kept-1", session);
      }),
    );
    const sent = await call("POST", "/v1/sessions/kept-1/commands", { type: "message", requestId: "r1", idempotencyKey: "k1", content: "Hi." });
    expect(sent.status, JSON.stringify(sent.body)).toBe(409);
    expect(sent.body).toMatchObject({ code: "builtin_unavailable", fix: expect.stringContaining("Publish a version without them") });
    expect((await call("GET", "/v1/sessions/kept-1")).status).toBe(200);
  });
});
