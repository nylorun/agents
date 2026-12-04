/**
 * Workspaces (protocol 19, `/v1/workspaces/**`): create with an id (`PUT`) or a new one (`POST`,
 * idempotent on `idempotencyKey`), read, list by metadata, `keep` and state, change metadata,
 * `keep` and owner (`PATCH`), delete with every session in it, and the sandbox routes an Agent
 * had (secrets, events); `deleteAt` under the Tenant's retention; publishing at `/v1/agents/{name}`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import { DeleteWorkspaceResponseSchema, WorkspaceViewSchema } from "@nylorun/core/contracts";
import type { ModelProvider } from "../src/core/provider.js";
import { manifestOf } from "./support/agents.js";
import { p19Client, startP19Tenant, type P19Runtime } from "./support/p19.js";

const APP = "workspaces-v19-app-key-aaaaaaaaaaa";

/** Turns of sessions named here wait until released. */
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
const bot = Agent({ id: "bot", name: "Bot" }).instructions("Answer.").build();

beforeAll(async () => {
  runtime = await startP19Tenant({ applicationKey: APP, modelProvider: model });
  await api.publish(manifestOf(bot, { name: "bot" }));
});
afterAll(async () => {
  for (const id of [...holds.keys()]) release(id);
  await runtime?.close();
});

describe("creating and changing workspaces", () => {
  it("creates one with an id, finds it again, and changes it", async () => {
    const created = await call("PUT", "/v1/workspaces/users%2Fada%2Fbuild", { metadata: { team: "a" } });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(WorkspaceViewSchema.parse(created.body)).toMatchObject({
      id: "users/ada/build",
      keep: true,
      metadata: { team: "a" },
      kind: "none",
      sandbox: null,
      sandboxAgent: null,
      deleteAt: null,
      sessions: [],
    });
    const again = await call("PUT", "/v1/workspaces/users%2Fada%2Fbuild", {});
    expect(again.body.metadata).toEqual({ team: "a" });
    const patched = await call("PATCH", "/v1/workspaces/users%2Fada%2Fbuild", { metadata: { team: "b" }, keep: false, owner: "ada" });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    expect(patched.body).toMatchObject({ metadata: { team: "b" }, keep: false, owner: "ada" });
    expect((await call("PATCH", "/v1/workspaces/nope", { keep: true })).body.code).toBe("workspace_not_found");
    expect((await call("GET", "/v1/workspaces/nope")).status).toBe(404);
  });

  it("makes a new id with POST, once per idempotency key", async () => {
    const first = await call("POST", "/v1/workspaces", { idempotencyKey: "k-1", metadata: { via: "post" } });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.id).toMatch(/^ws_[0-9a-z]{26}$/);
    const retry = await call("POST", "/v1/workspaces", { idempotencyKey: "k-1", metadata: { via: "post" } });
    expect(retry.status).toBe(200);
    expect(retry.body.id).toBe(first.body.id);
    const other = await call("POST", "/v1/workspaces", {});
    expect(other.status).toBe(201);
    expect(other.body.id).not.toBe(first.body.id);
  });

  it("lists by metadata, keep and state, with pages", async () => {
    await call("PUT", "/v1/workspaces/list-a", { metadata: { group: "g", n: "1" } });
    await call("PUT", "/v1/workspaces/list-b", { metadata: { group: "g", n: "2" }, keep: false });
    const ids = (body: { workspaces: { id: string }[] }) => body.workspaces.map((workspace) => workspace.id);
    expect(ids((await call("GET", "/v1/workspaces?metadata.group=g")).body)).toEqual(["list-a", "list-b"]);
    expect(ids((await call("GET", "/v1/workspaces?metadata.group=g&metadata.n=2")).body)).toEqual(["list-b"]);
    expect(ids((await call("GET", "/v1/workspaces?metadata.group=g&keep=true")).body)).toEqual(["list-a"]);
    expect(ids((await call("GET", "/v1/workspaces?metadata.group=g&state=sleeping")).body)).toEqual(["list-a", "list-b"]);
    const page = await call("GET", "/v1/workspaces?metadata.group=g&limit=1");
    expect(ids(page.body)).toEqual(["list-a"]);
    const next = await call("GET", `/v1/workspaces?metadata.group=g&limit=1&cursor=${page.body.nextCursor}`);
    expect(ids(next.body)).toEqual(["list-b"]);
    expect((await call("GET", "/v1/workspaces?keep=maybe")).status).toBe(400);
  });

  it("says when an unkept workspace is deleted under the Tenant's retention", async () => {
    const set = await call("PUT", "/v1/tenant/sandbox", { lifecycle: { deleteAfter: "2d" } }, { authorization: `Bearer ${runtime.managementKey}` });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const view = (await call("GET", "/v1/workspaces/list-b")).body;
    expect(Date.parse(view.deleteAt) - Date.parse(view.lastUsedAt)).toBe(2 * 86_400_000);
    expect((await call("GET", "/v1/workspaces/list-a")).body.deleteAt).toBeNull();
    await call("PUT", "/v1/tenant/sandbox", {}, { authorization: `Bearer ${runtime.managementKey}` });
  });

  it("keeps an Agent's secrets and events routes, and none of its instance routes", async () => {
    const secret = await call("PUT", "/v1/workspaces/list-a/secrets/API_TOKEN", {
      type: "environment_secret",
      value: "s3cret",
      allowedHosts: ["api.example.com"],
    });
    expect(secret.status, JSON.stringify(secret.body)).toBe(200);
    expect((await call("GET", "/v1/workspaces/list-a/secrets")).body.secrets.map((s: { name: string }) => s.name)).toEqual(["API_TOKEN"]);
    expect((await call("GET", "/v1/workspaces/list-a/events")).status).toBe(200);
    expect((await call("POST", "/v1/workspaces/list-a/restart", {})).status).toBe(404);
    expect((await call("GET", "/v1/workspaces/list-a/triggers")).status).toBe(404);
  });

  it("takes { value } as a plain variable in a workspace with no secret slots yet", async () => {
    expect((await call("PUT", "/v1/workspaces/plain-vars", {})).status).toBe(200);
    const written = await call("PUT", "/v1/workspaces/plain-vars/secrets/REGION", { value: "eu-west-1" });
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect(written.body).toMatchObject({ name: "REGION", type: "environment_variable" });
    expect(JSON.stringify(written.body)).not.toContain("eu-west-1");
    // Headers and routing need a type that takes them: refused with what to send.
    const headers = await call("PUT", "/v1/workspaces/plain-vars/secrets/GATEWAY", { headers: { "x-key": "k" } });
    expect(headers.status).toBe(400);
    expect(headers.body.message).toMatch(/no slot to take its type from/);
  });
});

describe("deleting a workspace", () => {
  it("deletes every session in it with their history, and refuses while a turn runs", async () => {
    await call("PUT", "/v1/workspaces/doomed", {});
    await api.open("d-1", { agent: "bot", workspace: "doomed" });
    await api.open("d-2", { agent: "bot", workspace: "doomed" });
    hold("d-1");
    expect((await api.message("d-1")).status).toBe(200);
    const busy = await call("DELETE", "/v1/workspaces/doomed");
    expect(busy.status).toBe(409);
    expect(busy.body).toMatchObject({ code: "workspace_busy", details: { sessions: ["d-1"] }, fix: expect.any(String) });
    release("d-1");
    await api.settled("d-1");
    const deleted = await call("DELETE", "/v1/workspaces/doomed");
    expect(DeleteWorkspaceResponseSchema.parse(deleted.body)).toEqual({ id: "doomed", deleted: true, sessions: 2 });
    expect((await call("GET", "/v1/sessions/d-1")).status).toBe(404);
    expect((await call("GET", "/v1/sessions/d-2")).status).toBe(404);
    expect((await call("GET", "/v1/workspaces/doomed")).status).toBe(404);
    expect((await call("DELETE", "/v1/workspaces/doomed")).body).toEqual({ id: "doomed", deleted: false, sessions: 0 });
  });
});

describe("files in a workspace", () => {
  const upload = (query: string) => call("POST", `/v1/artifacts?${query}`, "hello", { "content-type": "text/plain" });
  const ids = (body: { artifacts: { artifactId: string }[] }) => body.artifacts.map((artifact) => artifact.artifactId).sort();

  it("uploads into a workspace or a session's, lists them by workspace, and deletes them with it", async () => {
    await call("PUT", "/v1/workspaces/files", {});
    const loose = await upload("name=brief.txt&workspace=files");
    expect(loose.status, JSON.stringify(loose.body)).toBe(201);
    await api.open("f-1", { agent: "bot", workspace: "files" });
    const attached = await upload("name=notes.txt&sessionId=f-1");
    expect(attached.status).toBe(201);
    const elsewhere = await upload("name=other.txt");
    expect(elsewhere.status).toBe(201);
    const expected = [loose.body.artifact.artifactId, attached.body.artifact.artifactId].sort();
    expect(ids((await call("GET", "/v1/artifacts?workspace=files")).body)).toEqual(expected);
    expect(ids((await call("GET", "/v1/artifacts?workspace=files&limit=10")).body)).toEqual(expected);
    expect((await upload("name=x.txt&workspace=nowhere")).body.code).toBe("workspace_not_found");
    expect((await upload("name=x.txt&workspace=list-a&sessionId=f-1")).status).toBe(400);
    expect((await call("DELETE", "/v1/workspaces/files")).body).toMatchObject({ deleted: true, sessions: 1 });
    expect((await call("GET", `/v1/artifacts/${loose.body.artifact.artifactId}`)).status).toBe(404);
    expect((await call("GET", `/v1/artifacts/${attached.body.artifact.artifactId}`)).status).toBe(404);
    expect((await call("GET", `/v1/artifacts/${elsewhere.body.artifact.artifactId}`)).status).toBe(200);
  });
});

describe("agents as definitions", () => {
  it("publishes, lists and reads versions at /v1/agents, counting the sessions on each", async () => {
    const listed = await call("GET", "/v1/agents");
    expect(listed.body.manifests.map((m: { name: string }) => m.name)).toContain("bot");
    await api.open("count-1", { agent: "bot" });
    const versions = await call("GET", "/v1/agents/bot/versions");
    expect(versions.body).toMatchObject({ name: "bot", latest: 1 });
    expect(versions.body.versions[0].agents).toBeGreaterThanOrEqual(1);
  });

  it("warns that a version's own deleteAfter is ignored", async () => {
    const saved = await call(
      "PUT",
      "/v1/agents/temp",
      manifestOf(bot, { name: "temp", runtime: { kind: "none", lifecycle: { deleteAfter: "1d" } } as never }),
    );
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.warnings.map((w: { code: string }) => w.code)).toContain("lifecycle_delete_after_ignored");
    expect((await call("DELETE", "/v1/agents/temp")).body).toEqual({ name: "temp", deleted: true });
  });
});
