/**
 * A workspace's sandbox follows its sessions' agent versions (protocol 19), with pod sandboxes
 * run as computers in this process:
 *
 * - a workspace with no sandbox gets a pod when a session on a pod version opens in it;
 * - sessions on versions with the same sandbox settings share it and its `/workspace`;
 * - other settings while another session's turn runs are `409 workspace_sandbox_mismatch`, with
 *   the sessions, the settings and a fix; with no turn, the workspace is repointed and keeps
 *   `/workspace`, at open and at a turn start;
 * - a version with no sandbox neither conflicts nor repoints a pod;
 * - another storage size is refused once the workspace has a volume.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import type { RuntimeSection } from "@nylorun/core/contracts";
import type { ModelProvider } from "../src/core/provider.js";
import { manifestOf } from "./support/agents.js";
import { p19Client, startP19Tenant, type P19Runtime } from "./support/p19.js";

const APP = "workspace-sandbox-app-key-aaaaaaaa";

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
const workspace = async (id: string) => (await call("GET", `/v1/workspaces/${id}`)).body;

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

describe("a workspace's sandbox follows its sessions", () => {
  it("gets a pod for the first session on a pod version, and shares it with the same settings", async () => {
    expect((await call("PUT", "/v1/workspaces/shared", {})).body.kind).toBe("none");
    expect((await api.open("a", { agent: "box", workspace: "shared" })).status).toBe(200);
    const view = await workspace("shared");
    expect(view).toMatchObject({ kind: "pod", sandboxAgent: { name: "box", version: 1 } });
    expect(view.sandbox.resources).toMatchObject({ cpus: 2 });
    const written = await write("a", "notes.txt", "kept");
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect((await api.open("b", { agent: "box", workspace: "shared" })).status).toBe(200);
    expect(await read("b", "notes.txt")).toContain("kept");
  });

  it("refuses other settings while another session's turn runs", async () => {
    hold("a");
    expect((await api.message("a")).status).toBe(200);
    const refused = await api.open("c", { agent: "small", workspace: "shared" });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: "workspace_sandbox_mismatch",
      details: {
        workspace: "shared",
        agent: { name: "small", version: 1 },
        sandboxAgent: { name: "box", version: 1 },
        running: [{ sessionId: "a", agent: { name: "box", version: 1 } }],
        differs: ["resources"],
      },
      fix: expect.stringContaining("another workspace"),
    });
    release("a");
    await api.settled("a");
  });

  it("repoints the workspace with no turn running, keeping /workspace", async () => {
    const opened = await api.open("c", { agent: "small", workspace: "shared" });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const view = await workspace("shared");
    expect(view).toMatchObject({ kind: "pod", sandboxAgent: { name: "small", version: 1 } });
    expect(view.sandbox.resources).toMatchObject({ cpus: 1 });
    expect(await read("c", "notes.txt")).toContain("kept");
    const events = (await call("GET", "/v1/workspaces/shared/events")).body.events as { type: string; payload: any }[];
    expect(events.every((event) => event.type.startsWith("workspace."))).toBe(true);
    expect(events.filter((event) => event.type === "workspace.repointed").map((event) => event.payload)).toEqual([
      { from: null, to: { name: "box", version: 1 }, kept: true },
      { from: { name: "box", version: 1 }, to: { name: "small", version: 1 }, kept: true },
    ]);
  });

  it("repoints back at a turn start of a session on the other version", async () => {
    expect((await api.message("b")).status).toBe(200);
    await api.settled("b");
    expect(await workspace("shared")).toMatchObject({ sandboxAgent: { name: "box", version: 1 }, sandbox: { resources: { cpus: 2 } } });
    // A message refused at its start leaves no turn: the other session's turn holds the sandbox.
    hold("b");
    expect((await api.message("b")).status).toBe(200);
    const sent = await api.message("c");
    expect(sent.status).toBe(409);
    expect(sent.body.code).toBe("workspace_sandbox_mismatch");
    release("b");
    await api.settled("b");
  });

  it("neither conflicts nor repoints for a version with no sandbox", async () => {
    hold("b");
    expect((await api.message("b")).status).toBe(200);
    const opened = await api.open("plain-1", { agent: "plain", workspace: "shared" });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(await workspace("shared")).toMatchObject({ kind: "pod", sandboxAgent: { name: "box", version: 1 } });
    release("b");
    await api.settled("b");
    await api.message("plain-1");
    await api.settled("plain-1");
    expect(await workspace("shared")).toMatchObject({ sandboxAgent: { name: "box", version: 1 } });
  });

  it("refuses another storage size once the workspace has a volume", async () => {
    const refused = await api.open("big-1", { agent: "big", workspace: "shared" });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "workspace_sandbox_mismatch", details: { differs: ["storage"] } });
    // In a workspace of its own it opens.
    expect((await api.open("big-2", { agent: "big" })).status).toBe(200);
  });
});
