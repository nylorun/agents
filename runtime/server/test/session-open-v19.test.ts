/**
 * Protocol 19 sessions (`NYLORUN_RUNTIME_PROTOCOL=19`): a session names an agent (`name`, its
 * latest version, or `name@n`) and runs in a workspace it names by id or by another session's id,
 * or in one of its own (`keep: false`). It pins the version when it opens and keeps it when a
 * new one is published. Reads name its agent, workspace and metadata; the list filters on them,
 * and a delete by metadata deletes each match with the workspace it made for itself.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import { SessionViewV19Schema, WorkspaceViewSchema } from "@nylorun/core/contracts";
import type { ModelProvider } from "../src/core/provider.js";
import { manifestOf, storeVersion } from "./support/agents.js";
import { p19Client, startP19Tenant, type P19Runtime } from "./support/p19.js";

const APP = "session-open-v19-app-key-aaaaaaaaa";

/** What each model call saw as its instructions: the version a turn ran. */
const instructions: string[] = [];
const model: ModelProvider = async (effect) => {
  const seen = JSON.stringify(effect);
  instructions.push(seen.includes("Answer v2.") ? "v2" : seen.includes("Answer v1.") ? "v1" : "?");
  return { output: [{ type: "text", text: "ok" }] };
};

let runtime: P19Runtime;
const api = p19Client(() => runtime);
const { call } = api;
const v1 = Agent({ id: "bot", name: "Bot" }).instructions("Answer v1.").build();
const v2 = Agent({ id: "bot", name: "Bot" }).instructions("Answer v2.").build();

beforeAll(async () => {
  runtime = await startP19Tenant({ applicationKey: APP, modelProvider: model });
  await api.publish(manifestOf(v1, { name: "bot" }));
});
afterAll(async () => {
  await runtime?.close();
});

describe("opening a session on an agent", () => {
  it("takes the latest version for a name, and a workspace of its own", async () => {
    const opened = await api.open("s-latest", { agent: "bot", metadata: { ticket: "t-1" } });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const view = SessionViewV19Schema.parse(opened.body);
    expect(view.agent).toMatchObject({ name: "bot", version: 1 });
    expect(view.workspace).toMatch(/^ws_[0-9a-z]{26}$/);
    expect(view.metadata).toEqual({ ticket: "t-1" });
    expect(view.ownerUserId).toBe("application");
    const workspace = await call("GET", `/v1/workspaces/${view.workspace}`);
    expect(workspace.status).toBe(200);
    expect(WorkspaceViewSchema.parse(workspace.body)).toMatchObject({ keep: false, kind: "none", sessions: [{ id: "s-latest" }] });
  });

  it("pins name@n, and refuses an unknown agent or version", async () => {
    expect((await api.open("s-pinned", { agent: "bot@1" })).body.agent).toMatchObject({ name: "bot", version: 1 });
    const version = await api.open("s-no-version", { agent: "bot@9" });
    expect(version.status).toBe(404);
    expect(version.body.code).toBe("agent_version_not_found");
    const agent = await api.open("s-no-agent", { agent: "nobody" });
    expect(agent.status).toBe(404);
    expect(agent.body).toMatchObject({ code: "agent_not_found", fix: expect.stringContaining("PUT /v1/agents/nobody") });
  });

  it("is idempotent for the same body, and refuses another one", async () => {
    const again = await api.open("s-latest", { agent: "bot", metadata: { ticket: "t-1" } });
    expect(again.status).toBe(200);
    const other = await api.open("s-latest", { agent: "bot", metadata: { ticket: "t-2" } });
    expect(other.status).toBe(409);
  });

  it("runs in a workspace named by its id, or by another session's id", async () => {
    const created = await call("PUT", "/v1/workspaces/team-a", { metadata: { team: "a" } });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const byId = await api.open("s-team-1", { agent: "bot", workspace: "team-a" });
    expect(byId.body.workspace).toBe("team-a");
    const bySession = await api.open("s-team-2", { agent: "bot", workspace: "s-team-1" });
    expect(bySession.body.workspace).toBe("team-a");
    const missing = await api.open("s-nowhere", { agent: "bot", workspace: "no-such-thing" });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("workspace_not_found");
  });

  it("reads a workspace id before a session id", async () => {
    // A session and a workspace with the same id: the workspace wins.
    await api.open("shadow", { agent: "bot" });
    expect((await call("PUT", "/v1/workspaces/shadow", {})).status).toBe(200);
    const opened = await api.open("s-shadow", { agent: "bot", workspace: "shadow" });
    expect(opened.body.workspace).toBe("shadow");
  });

  it("keeps a workspace's owner guard, and a person's sessions to that person", async () => {
    expect((await call("PUT", "/v1/workspaces/ada-only", { owner: "ada" })).status).toBe(200);
    const app = await api.open("s-guard", { agent: "bot", workspace: "ada-only", ownerUserId: "bob" });
    expect(app.status).toBe(403);
    expect(app.body.code).toBe("workspace_owner_mismatch");
    const person = { "nylorun-subject": "bob", "nylorun-scopes": "sessions:own" };
    const hidden = await api.open("s-guard", { agent: "bot", workspace: "ada-only" }, person);
    expect(hidden.status).toBe(404);
    const own = await api.open("s-bob", { agent: "bot" }, person);
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body.ownerUserId).toBe("bob");
    // Its own workspace is guarded for its owner.
    expect((await call("GET", `/v1/workspaces/${own.body.workspace}`)).body.owner).toBe("bob");
    expect((await api.open("s-bob-other", { agent: "bot", ownerUserId: "ada" }, person)).status).toBe(403);
    // Another person's session is no workspace of bob's.
    const theirs = await api.open("s-bob-2", { agent: "bot", workspace: "s-latest" }, person);
    expect(theirs.status).toBe(404);
  });

  it("refuses a stored version that uses a removed built-in", async () => {
    await storeVersion(runtime, manifestOf(v1, { name: "remembers", memory: { access: "read_write", instructions: "Keep notes." } }));
    const opened = await api.open("s-memory", { agent: "remembers" });
    expect(opened.status).toBe(409);
    expect(opened.body).toMatchObject({ code: "builtin_unavailable", fix: expect.any(String) });
  });
});

describe("a session keeps the version it pinned", () => {
  it("runs its turns on it after a new version is published; a new session takes the new one", async () => {
    await api.open("s-keeps", { agent: "bot" });
    await api.publish(manifestOf(v2, { name: "bot" }));
    instructions.length = 0;
    expect((await api.message("s-keeps")).status).toBe(200);
    const settled = await api.settled("s-keeps");
    expect(settled.agent).toMatchObject({ name: "bot", version: 1 });
    expect(instructions).toEqual(["v1"]);
    const fresh = await api.open("s-fresh", { agent: "bot" });
    expect(fresh.body.agent).toMatchObject({ name: "bot", version: 2 });
    instructions.length = 0;
    await api.message("s-fresh");
    await api.settled("s-fresh");
    expect(instructions).toEqual(["v2"]);
    // Deleting the agent is refused while sessions run its versions.
    const deleted = await call("DELETE", "/v1/agents/bot");
    expect(deleted.status).toBe(409);
    expect(deleted.body).toMatchObject({ code: "manifest_in_use", fix: expect.any(String) });
  });
});

describe("listing and deleting sessions", () => {
  it("filters on agent, workspace, status and metadata, with and without pages", async () => {
    const byMetadata = await call("GET", "/v1/sessions?metadata.ticket=t-1");
    expect(byMetadata.body.sessions.map((s: { id: string }) => s.id)).toEqual(["s-latest"]);
    expect(byMetadata.body.sessions[0]).toMatchObject({ agent: { name: "bot", version: 1 }, metadata: { ticket: "t-1" } });
    expect(byMetadata.body.sessions[0].agentId).toBeUndefined();
    const inTeam = await call("GET", "/v1/sessions?workspace=team-a");
    expect(inTeam.body.sessions.map((s: { id: string }) => s.id).sort()).toEqual(["s-team-1", "s-team-2"]);
    const paged = await call("GET", "/v1/sessions?workspace=team-a&limit=1");
    expect(paged.body.sessions).toHaveLength(1);
    expect(paged.body.sessions[0]).toMatchObject({ workspace: "team-a", agent: { name: "bot" } });
    expect(paged.body.nextCursor).toEqual(expect.any(String));
    const pagedMetadata = await call("GET", "/v1/sessions?metadata.ticket=t-1&limit=5");
    expect(pagedMetadata.body.sessions.map((s: { id: string }) => s.id)).toEqual(["s-latest"]);
    const byAgent = await call("GET", "/v1/sessions?agent=nobody");
    expect(byAgent.body.sessions).toEqual([]);
    const old = await call("GET", "/v1/sessions?agentId=team-a");
    expect(old.status).toBe(400);
    expect(old.body.fix).toContain("workspace");
  });

  it("deletes a session with the workspace it made for itself, and leaves a kept one", async () => {
    const own = (await call("GET", "/v1/sessions/s-pinned")).body.workspace as string;
    const deleted = await call("DELETE", "/v1/sessions/s-pinned");
    expect(deleted.body).toEqual({ id: "s-pinned", deleted: true, workspaceDeleted: true });
    expect((await call("GET", `/v1/workspaces/${own}`)).status).toBe(404);
    const kept = await call("DELETE", "/v1/sessions/s-team-2");
    expect(kept.body.workspaceDeleted).toBe(false);
    expect((await call("GET", "/v1/workspaces/team-a")).status).toBe(200);
  });

  it("deletes by metadata, and asks for at least one key", async () => {
    await api.open("s-bulk-1", { agent: "bot", metadata: { batch: "b" } });
    await api.open("s-bulk-2", { agent: "bot", metadata: { batch: "b", other: "x" } });
    const all = await call("DELETE", "/v1/sessions");
    expect(all.status).toBe(400);
    const deleted = await call("DELETE", "/v1/sessions?metadata.batch=b");
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect([...deleted.body.deleted].sort()).toEqual(["s-bulk-1", "s-bulk-2"]);
    expect((await call("GET", "/v1/sessions/s-bulk-1")).status).toBe(404);
  });
});

describe("the protocol switch", () => {
  it("serves agents as definitions, and none of protocol 18's Agent routes", async () => {
    expect((await call("GET", "/v1/agents/bot")).body).toMatchObject({ name: "bot", version: 2 });
    expect((await call("GET", "/v1/agent-manifests")).status).toBe(404);
    expect((await call("POST", "/v1/workspaces/team-a/fork", {})).status).toBe(404);
    expect((await call("GET", "/v1/workspaces/team-a/memories")).status).toBe(404);
  });
});
