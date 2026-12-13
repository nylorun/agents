/**
 * Sessions (protocol 21): a session names an agent (`name`, its latest version, or `name@n`) and
 * gets a sandbox of its own, deleted with it. It pins the version when it opens and keeps it when
 * a new one is published. Reads name its agent, the session whose sandbox it runs on and its
 * metadata; the list filters on agent, status and metadata, and a delete by metadata deletes each
 * match with its sandbox.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import { SandboxViewSchema, SessionViewSchema } from "@nylorun/core/contracts";
import type { ModelProvider } from "../src/core/provider.js";
import { manifestOf, storeVersion } from "./support/agents.js";
import { p19Client, startP19Tenant, type P19Runtime } from "./support/p19.js";

const APP = "session-open-app-key-aaaaaaaaaaaaa";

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
  it("takes the latest version for a name, and a sandbox of its own", async () => {
    const opened = await api.open("s-latest", { agent: "bot", metadata: { ticket: "t-1" } });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const view = SessionViewSchema.parse(opened.body);
    expect(view.agent).toMatchObject({ name: "bot", version: 1 });
    expect(view.sandboxOf).toBe("s-latest");
    expect(view.metadata).toEqual({ ticket: "t-1" });
    expect(view.ownerUserId).toBe("application");
    expect(opened.body.workspace).toBeUndefined();
    const sandbox = await call("GET", "/v1/sessions/s-latest/sandbox");
    expect(sandbox.status, JSON.stringify(sandbox.body)).toBe(200);
    expect(SandboxViewSchema.parse(sandbox.body)).toMatchObject({ session: "s-latest", keep: false, kind: "none", sessions: [{ id: "s-latest" }] });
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

  it("refuses a workspace, and keeps a person's sessions to that person", async () => {
    // Protocol 21 has no workspaces: a session owns its sandbox.
    const named = await api.open("s-named", { agent: "bot", workspace: "w1" } as never);
    expect(named.status).toBe(400);
    const person = { "nylorun-subject": "bob", "nylorun-scopes": "sessions:own" };
    const own = await api.open("s-bob", { agent: "bot" }, person);
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body.ownerUserId).toBe("bob");
    expect((await call("GET", "/v1/sessions/s-bob/sandbox", undefined, person)).status).toBe(200);
    expect((await call("GET", "/v1/sessions/s-latest/sandbox", undefined, person)).status).toBe(404);
    expect((await api.open("s-bob-other", { agent: "bot", ownerUserId: "ada" }, person)).status).toBe(403);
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
    expect(deleted.body).toMatchObject({ code: "agent_in_use", fix: expect.any(String) });
  });
});

describe("listing and deleting sessions", () => {
  it("filters on agent, status and metadata, with and without pages", async () => {
    const byMetadata = await call("GET", "/v1/sessions?metadata.ticket=t-1");
    expect(byMetadata.body.sessions.map((s: { id: string }) => s.id)).toEqual(["s-latest"]);
    expect(byMetadata.body.sessions[0]).toMatchObject({ agent: { name: "bot", version: 1 }, sandboxOf: "s-latest", metadata: { ticket: "t-1" } });
    expect(byMetadata.body.sessions[0].agentId).toBeUndefined();
    const paged = await call("GET", "/v1/sessions?agent=bot&limit=1");
    expect(paged.body.sessions).toHaveLength(1);
    expect(paged.body.sessions[0]).toMatchObject({ agent: { name: "bot" } });
    expect(paged.body.nextCursor).toEqual(expect.any(String));
    const pagedMetadata = await call("GET", "/v1/sessions?metadata.ticket=t-1&limit=5");
    expect(pagedMetadata.body.sessions.map((s: { id: string }) => s.id)).toEqual(["s-latest"]);
    const byAgent = await call("GET", "/v1/sessions?agent=nobody");
    expect(byAgent.body.sessions).toEqual([]);
    const old = await call("GET", "/v1/sessions?workspace=team-a");
    expect(old.status).toBe(400);
    expect(old.body.fix).toContain("metadata");
  });

  it("changes a session's metadata and keep", async () => {
    const patched = await call("PATCH", "/v1/sessions/s-pinned", { metadata: { ticket: "t-9" }, keep: true });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    expect(patched.body.metadata).toEqual({ ticket: "t-9" });
    expect((await call("GET", "/v1/sessions/s-pinned/sandbox")).body.keep).toBe(true);
  });

  it("deletes a session with its sandbox", async () => {
    const deleted = await call("DELETE", "/v1/sessions/s-pinned");
    expect(deleted.body).toEqual({ id: "s-pinned", deleted: true, sandboxDeleted: true });
    expect((await call("GET", "/v1/sessions/s-pinned/sandbox")).status).toBe(404);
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
  it("serves agents as definitions, and no workspace routes", async () => {
    expect((await call("GET", "/v1/agents/bot")).body).toMatchObject({ name: "bot", version: 2 });
    expect((await call("GET", "/v1/agent-manifests")).status).toBe(404);
    expect((await call("GET", "/v1/workspaces")).status).toBe(404);
    expect((await call("PUT", "/v1/workspaces/team-a", {})).status).toBe(404);
    expect((await call("GET", "/v1/workspaces/team-a/secrets")).status).toBe(404);
  });
});

describe("agents as definitions", () => {
  it("publishes, lists and reads versions at /v1/agents, counting the sessions on each", async () => {
    const listed = await call("GET", "/v1/agents");
    expect(listed.body.manifests.map((m: { name: string }) => m.name)).toContain("bot");
    const versions = await call("GET", "/v1/agents/bot/versions");
    expect(versions.body).toMatchObject({ name: "bot", latest: 2 });
    expect(versions.body.versions.some((v: { agents: number }) => v.agents >= 1)).toBe(true);
  });

  it("warns that a version's own deleteAfter is ignored", async () => {
    const saved = await call(
      "PUT",
      "/v1/agents/temp",
      manifestOf(v1, { name: "temp", runtime: { kind: "none", lifecycle: { deleteAfter: "1d" } } as never }),
    );
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.warnings.map((w: { code: string }) => w.code)).toContain("lifecycle_delete_after_ignored");
    expect((await call("DELETE", "/v1/agents/temp")).body).toEqual({ name: "temp", deleted: true });
  });
});
