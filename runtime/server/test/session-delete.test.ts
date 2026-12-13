/**
 * Deleting a session (`DELETE /v1/sessions/{id}`, Host feature `session-delete`) with its
 * sandbox, and a sandbox with its sessions (`deleteSandbox`, the Tenant sweep's): the rows, the
 * record and the artifacts go in one transaction, the artifacts' bytes and the session's stream
 * after it through the deletion outbox; the usage ledger stays; a running turn refuses the
 * delete; a caller limited to its own sessions cannot delete another's.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HOST_PROTOCOL } from "@nylorun/core/compatibility";
import { Agent } from "@nylorun/core/define";
import type { ModelProvider } from "../src/core/provider.js";
import type { TenantContext } from "../src/tenant/context.js";
import { deleteSandbox } from "../src/tenant/session-delete.js";
import { sessionStreamKey } from "../src/tenant/deletions.js";
import { RELAY_SLOT } from "../src/streams/relay/types.js";
import { VaultService } from "../src/vault/service.js";
import { manifestOf, saveManifest } from "./support/agents.js";
import { openTestSessionStore } from "./support/store.js";
import { startTestTenant } from "./support/tenant.js";

const APP = "session-delete-app-key-aaaaaaaaaaaa";
const KEK = Buffer.alloc(32, 7).toString("base64");

/** Turns of sessions named here wait until released. */
const holds = new Map<string, { promise: Promise<void>; release: () => void }>();
function hold(sessionId: string) {
  let release = () => {};
  const promise = new Promise<void>((resolve) => (release = resolve));
  holds.set(sessionId, { promise, release });
}
function release(sessionId: string) {
  holds.get(sessionId)?.release();
  holds.delete(sessionId);
}
const model: ModelProvider = async (effect) => {
  await holds.get(effect.sessionId)?.promise;
  return { output: [{ type: "text", text: "ok" }] };
};

let runtime: Awaited<ReturnType<typeof startTestTenant>>;
const bot = Agent({ id: "bot", name: "Bot" }).instructions("Answer.").build();
const appHeaders = { authorization: `Bearer ${APP}`, "content-type": "application/json" };

interface Reply {
  status: number;
  body: any;
}
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const response = await fetch(`${runtime.url}${path}`, {
    method,
    headers: { ...appHeaders, ...headers },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* empty */
  }
  return { status: response.status, body: parsed };
}

const actingFor = (subject: string) => ({ "nylorun-subject": subject, "nylorun-scopes": "sessions:own" });

/** Opens session `id` on agent `bot` for `owner`, with its own sandbox. */
async function open(id: string, owner = "app:ada"): Promise<void> {
  const opened = await call("PUT", `/v1/sessions/${id}`, { requestId: `open-${id}`, agent: "bot", ownerUserId: owner });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
}

let messages = 0;
async function message(sessionId: string): Promise<void> {
  messages += 1;
  const sent = await call("POST", `/v1/sessions/${sessionId}/commands`, {
    type: "message",
    requestId: `m${messages}`,
    idempotencyKey: `m${messages}`,
    content: "go",
  });
  expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
}

async function settled(sessionId: string): Promise<void> {
  for (let attempt = 0; attempt < 1600; attempt += 1) {
    const view = await call("GET", `/v1/sessions/${sessionId}`);
    if (view.body.status === "idle" && view.body.activeTurnId === null && view.body.lastTurnId) return;
    if (["completed", "failed", "cancelled"].includes(view.body.status)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`session ${sessionId} did not settle`);
}

async function upload(sessionId: string, name: string): Promise<string> {
  const uploaded = await call("POST", `/v1/artifacts?name=${name}&sessionId=${sessionId}`, "hello", {
    "content-type": "text/plain",
  });
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
  return uploaded.body.artifact.id as string;
}

/** A Tenant context over the test Tenant's store: enough to delete sandboxes. */
function contextOf(store: Awaited<ReturnType<typeof openTestSessionStore>>, removed: string[], blobs: string[]) {
  return {
    store,
    vault: new VaultService({ store, kek: () => Buffer.from(KEK, "base64") }),
    sandbox: { removeSandbox: async (id: string) => void removed.push(id) },
    blobs: { delete: async (key: string) => void blobs.push(key) },
    sessionStreams: {},
    config: { tenantId: runtime.tenantId, logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } },
  } as unknown as TenantContext;
}

beforeAll(async () => {
  runtime = await startTestTenant({ applicationKey: APP, vaultKek: KEK, modelProvider: model });
  await saveManifest(runtime.url, appHeaders, manifestOf(bot, { name: "bot" }));
});
afterAll(async () => {
  for (const id of [...holds.keys()]) release(id);
  await runtime?.close();
});

describe("DELETE /v1/sessions/{id}", { timeout: 60_000 }, () => {
  it("is a Host feature", () => {
    expect(HOST_PROTOCOL.features).toContain("session-delete");
  });

  it("deletes the session, its sandbox, history and artifacts, keeps the usage ledger, and lets the id open again", async () => {
    await open("s1");
    expect((await call("GET", "/v1/sessions/s1/sandbox")).status).toBe(200);
    await message("s1");
    await settled("s1");
    const artifact = await upload("s1", "a.txt");
    expect((await call("GET", "/v1/sessions/s1/items")).status).toBe(200);
    const store = await openTestSessionStore({ root: runtime.root, tenantId: runtime.tenantId });
    try {
      // A model call the session made, as the model gate records it.
      await store.tx((t) =>
        t.recordModelUsage({
          id: "u-s1",
          effectKey: "s1:turn:model",
          sessionId: "s1",
          turnId: "turn-1",
          manifestName: "bot",
          provider: "openai",
          model: "gpt-test",
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          cachedTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          costUsd: 0.25,
          createdAt: new Date().toISOString(),
        }),
      );
      const usage = await store.tx((t) => t.modelUsageTotals({ scope: "manifest", id: "bot" }));
      expect(usage.calls).toBeGreaterThan(0);

      const deleted = await call("DELETE", "/v1/sessions/s1");
      expect(deleted).toEqual({ status: 200, body: { id: "s1", deleted: true, sandboxDeleted: true } });
      expect((await call("GET", "/v1/sessions/s1")).status).toBe(404);
      expect((await call("GET", "/v1/sessions/s1/items")).status).toBe(404);
      expect((await call("GET", `/v1/artifacts/${artifact}`)).status).toBe(404);
      // Its sandbox went with it.
      expect((await call("GET", "/v1/sessions/s1/sandbox")).status).toBe(404);
      await store.tx(async (t) => {
        expect(await t.listArtifacts({ sessionId: "s1" })).toEqual([]);
        // The ledger keeps the session's calls: the Tenant's usage does not change.
        expect(await t.modelUsageTotals({ scope: "manifest", id: "bot" })).toEqual(usage);
        // The bytes and the stream went after the commit.
        const generation = (await t.basinGenerations()).current;
        expect(await t.deletionQueued({ kind: "stream", key: sessionStreamKey(generation, "s1") })).toBe(false);
        expect(await t.dueDeletions({ limit: 10, relaySlot: "none" })).toEqual([]);
      });
      const audit = await call("GET", "/v1/tenant/audit?types=session.deleted", undefined, {
        authorization: `Bearer ${runtime.managementKey}`,
      });
      expect(audit.body.events.at(0)).toMatchObject({
        type: "session.deleted",
        payload: { sessionId: "s1", linked: [], sandboxDeleted: true },
      });
    } finally {
      await store.close();
    }
    // A second delete finds nothing.
    expect(await call("DELETE", "/v1/sessions/s1")).toEqual({
      status: 200,
      body: { id: "s1", deleted: false, sandboxDeleted: false },
    });
    // The id opens again, as a new session with no history.
    await open("s1");
    expect((await call("GET", "/v1/sessions/s1")).body.lastTurnId ?? null).toBeNull();
  });

  it("is refused while a turn runs", async () => {
    await open("busy");
    hold("busy");
    await message("busy");
    for (let attempt = 0; attempt < 400; attempt += 1) {
      if ((await call("GET", "/v1/sessions/busy")).body.activeTurnId) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const refused = await call("DELETE", "/v1/sessions/busy");
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "session_busy", details: { sessions: ["busy"] } });
    expect(refused.body.fix).toContain("cancel");
    release("busy");
    await settled("busy");
    expect((await call("DELETE", "/v1/sessions/busy")).body.deleted).toBe(true);
  });

  it("deletes only a subject's own sessions: another's is the 404 of a missing one", async () => {
    await open("ada-1", "ada");
    const other = await call("DELETE", "/v1/sessions/ada-1", undefined, actingFor("bob"));
    expect(other.status).toBe(404);
    expect((await call("DELETE", "/v1/sessions/missing", undefined, actingFor("bob"))).status).toBe(404);
    expect((await call("GET", "/v1/sessions/ada-1")).status).toBe(200);
    expect((await call("DELETE", "/v1/sessions/ada-1", undefined, actingFor("ada"))).body).toEqual({
      id: "ada-1",
      deleted: true,
      sandboxDeleted: true,
    });
  });

});

describe("deleteSandbox", { timeout: 60_000 }, () => {
  it("deletes the sandbox with the session on it, refused while a turn runs", async () => {
    await open("c-1");
    const sandboxId = (await call("GET", "/v1/sessions/c-1/sandbox")).body.id as string;
    await upload("c-1", "b.txt");
    hold("c-1");
    await message("c-1");
    for (let attempt = 0; attempt < 400; attempt += 1) {
      if ((await call("GET", "/v1/sessions/c-1")).body.activeTurnId) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const store = await openTestSessionStore({ root: runtime.root, tenantId: runtime.tenantId });
    const removed: string[] = [];
    const blobs: string[] = [];
    const ctx = contextOf(store, removed, blobs);
    try {
      await expect(deleteSandbox(ctx, sandboxId, "sweep")).rejects.toMatchObject({
        status: 409,
        rejection: { code: "sandbox_busy", details: { sessions: ["c-1"] } },
      });
      release("c-1");
      await settled("c-1");
      expect(await deleteSandbox(ctx, sandboxId, "sweep")).toEqual({ id: sandboxId, deleted: true, sessions: 1 });
      expect(await deleteSandbox(ctx, sandboxId, "sweep")).toEqual({ id: sandboxId, deleted: false, sessions: 0 });
      // The uploaded file's bytes went after the commit: by this request's own drain, or by the
      // running Tenant's sweep when it drained the row first (it takes every due row).
      expect(blobs.length).toBeLessThanOrEqual(1);
      let queued = 1;
      for (let attempt = 0; attempt < 200 && queued > 0; attempt += 1) {
        const due = await store.tx((t) => t.dueDeletions({ limit: 1000, relaySlot: RELAY_SLOT }));
        queued = due.filter((row) => row.kind === "blob").length;
        if (queued > 0) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(queued).toBe(0);
    } finally {
      await store.close();
    }
    expect(removed).toEqual([sandboxId]);
    expect((await call("GET", "/v1/sessions/c-1")).status).toBe(404);
  });
});
