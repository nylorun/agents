/**
 * A session's own sandbox (protocol 21), with pod sandboxes run as computers in this process:
 *
 * - each session gets a sandbox of its own, a pod for a pod version, with its own `/workspace`;
 * - a session opened `from` another starts on a copy of that session's disk version;
 * - its settings, events, secrets and disk versions are read and changed through the session;
 * - a version with no sandbox gets kind `none`;
 * - every sandbox's events export with the session that owns it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import type { RuntimeSection } from "@nylorun/core/contracts";
import type { ModelProvider } from "../src/core/provider.js";
import { manifestOf } from "./support/agents.js";
import { p19Client, startP19Tenant, type P19Runtime } from "./support/p19.js";

const APP = "session-sandbox-app-key-aaaaaaaaaa";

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
const publish = (name: string, runtimeSection?: RuntimeSection) =>
  api.publish(manifestOf(bot, { name, ...(runtimeSection === undefined ? {} : { runtime: runtimeSection }) }));

const write = (sessionId: string, path: string, content: string) =>
  call("POST", `/v1/sessions/${sessionId}/sandbox/write`, { path, content });
const read = async (sessionId: string, path: string): Promise<string> => {
  const answer = await call("POST", `/v1/sessions/${sessionId}/sandbox/read`, { path });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return String(answer.body.output);
};
const sandbox = async (sessionId: string) => (await call("GET", `/v1/sessions/${sessionId}/sandbox`)).body;

beforeAll(async () => {
  runtime = await startP19Tenant({ applicationKey: APP, modelProvider: model });
  await publish("box", { kind: "pod" });
  await publish("small", { kind: "pod", resources: { cpus: 1 } });
  await publish("big", { kind: "pod", storage: "20GiB" });
  await publish("plain");
});
afterAll(async () => {
  for (const id of [...holds.keys()]) release(id);
  await runtime?.close();
});

describe("a session's own sandbox", { timeout: 60_000 }, () => {
  it("gets a pod for a pod version, with a /workspace no other session shares", async () => {
    expect((await api.open("a", { agent: "box" })).status).toBe(200);
    const view = await sandbox("a");
    expect(view).toMatchObject({ session: "a", kind: "pod", agent: { name: "box", version: 1 }, sessions: [{ id: "a" }] });
    expect(view.id).toMatch(/^sbx_/);
    expect(view.recipe.resources).toMatchObject({ cpus: 2 });
    const written = await write("a", "notes.txt", "kept");
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect((await api.open("b", { agent: "box" })).status).toBe(200);
    const other = await call("POST", "/v1/sessions/b/sandbox/read", { path: "notes.txt" });
    expect(JSON.stringify(other.body)).not.toContain("kept");
  });

  it("starts a session from another session's disk version", async () => {
    const snapshot = await call("POST", "/v1/sessions/a/sandbox/snapshot", {});
    expect(snapshot.status, JSON.stringify(snapshot.body)).toBe(201);
    expect(snapshot.body).toMatchObject({ sessionId: "a", version: 1 });
    expect(snapshot.body.agentId).toBeUndefined();
    const versions = await call("GET", "/v1/sessions/a/sandbox/versions");
    expect(versions.body).toMatchObject({ sessionId: "a", versions: [{ version: 1 }] });
    const opened = await api.open("c", { agent: "box", from: { session: "a", version: "latest" } });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(await read("c", "notes.txt")).toContain("kept");
    const missing = await api.open("d", { agent: "box", from: { session: "nobody", version: "latest" } });
    expect(missing.status).toBe(404);
  });

  it("keeps each session's secrets apart", async () => {
    // With no secret slots, `{ value }` is a plain variable.
    const put = await call("PUT", "/v1/sessions/a/secrets/REGION", { value: "eu" });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toMatchObject({ name: "REGION", type: "environment_variable" });
    expect(JSON.stringify(put.body)).not.toContain('"eu"');
    const headers = await call("PUT", "/v1/sessions/a/secrets/GATEWAY", { headers: { "x-key": "k" } });
    expect(headers.status).toBe(400);
    expect(headers.body.message).toMatch(/no slot to take its type from/);
    expect((await call("GET", "/v1/sessions/a/secrets")).body.secrets.map((s: { name: string }) => s.name)).toEqual(["REGION"]);
    expect((await call("GET", "/v1/sessions/b/secrets")).body.secrets).toEqual([]);
    expect((await call("DELETE", "/v1/sessions/a/secrets/REGION")).status).toBe(200);
  });

  it("names its lifecycle as sandbox events, and changes its computer", async () => {
    const events = (await call("GET", "/v1/sessions/a/sandbox/events")).body.events as { type: string; sessionId: string; payload: any }[];
    expect(events.every((event) => event.type.startsWith("sandbox.") && event.sessionId === "a")).toBe(true);
    expect(events.filter((event) => event.type === "sandbox.repointed").map((event) => event.payload)).toEqual([
      { from: null, to: { name: "box", version: 1 }, kept: true },
    ]);
    const patched = await call("PATCH", "/v1/sessions/a/sandbox", { computer: { network: { allowedHosts: [] } } });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    expect(patched.body.computer).toMatchObject({ network: { allowedHosts: [] } });
    const stopped = await call("POST", "/v1/sessions/a/sandbox/stop", {});
    expect(stopped.status, JSON.stringify(stopped.body)).toBe(200);
  });

  it("is kind none for a version with no sandbox", async () => {
    expect((await api.open("plain-1", { agent: "plain" })).status).toBe(200);
    expect(await sandbox("plain-1")).toMatchObject({ kind: "none" });
    await api.message("plain-1");
    await api.settled("plain-1");
  });

  it("exports every sandbox's events with the session that owns it", async () => {
    const management = runtime.managementHeaders();
    const response = await fetch(`${runtime.url}/v1/tenant/sandbox-events?types=sandbox.created`, { headers: management });
    const body = (await response.json()) as { events: { type: string; sessionId: string }[] };
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.events.map((event) => event.sessionId)).toEqual(expect.arrayContaining(["a", "b", "c", "plain-1"]));
    expect(body.events.every((event) => event.type === "sandbox.created")).toBe(true);
  });

  it("says when an unkept session is deleted under the Tenant's retention", async () => {
    const management = runtime.managementHeaders();
    const set = await call("PUT", "/v1/tenant/sandbox", { lifecycle: { deleteAfter: "2d" } }, management);
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const view = await sandbox("c");
    expect(Date.parse(view.deleteAt) - Date.parse(view.lastUsedAt)).toBe(2 * 86_400_000);
    expect((await call("PATCH", "/v1/sessions/c", { keep: true })).status).toBe(200);
    expect((await sandbox("c")).deleteAt).toBeNull();
    await call("PUT", "/v1/tenant/sandbox", {}, management);
  });

  it("is deleted with its session", async () => {
    expect((await call("DELETE", "/v1/sessions/b")).body).toMatchObject({ deleted: true, sandboxDeleted: true });
    expect((await call("GET", "/v1/sessions/b/sandbox")).status).toBe(404);
  });
});
