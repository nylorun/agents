/**
 * Sandbox lifecycle driven by the Tenant sweep: idle stop, stale record reset and the
 * once-per-process reconcile ("Timers").
 */
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { AgentManifest, SandboxManifest } from "@nylorun/core/define";
import { localBackend } from "../../src/adapters/sandbox/local.js";
import { SandboxManager } from "../../src/sandbox/manager.js";
import { storeSandboxRecords } from "../../src/sandbox/records.js";
import type { SandboxBackend } from "../../src/shared/sandbox/types.js";
import { createTestSessionStore } from "../support/store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

/** A session's manifest, and the sandbox spec it pinned at open (`Session.sandbox`). */
const manifest: AgentManifest = { manifestSchemaVersion: 7, id: "bot" };
const SPEC: SandboxManifest = { idle: "1m" };

/**
 * Sandboxes as directories under `root`, one per key, each a workspace the `local` backend runs
 * commands and files in; removing one deletes its directory.
 */
function directories(root: string): SandboxBackend {
  return {
    name: "local",
    isolation: "process",
    probe: async () => ({ name: "local", isolation: "process", available: true }),
    unmet: () => undefined,
    async open(spec) {
      const workspace = join(root, spec.key);
      await mkdir(workspace, { recursive: true });
      return localBackend({ env: { PATH: process.env.PATH }, workspace, shell: "/bin/sh" }).open(spec);
    },
    async remove(key) {
      await rm(join(root, key), { recursive: true, force: true });
    },
    async list(prefix) {
      return (await readdir(root)).filter((name) => name.startsWith(prefix));
    },
  };
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "nylorun-sandbox-sweep-"));
  roots.push(root);
  const store = await createTestSessionStore();
  const events: { sessionId: string; type: string; state?: string }[] = [];
  const manager = new SandboxManager({
    scope: "tn_sandbox",
    records: storeSandboxRecords(store),
    backends: [directories(root)],
    ephemeral: false,
    emit: (sessionId, _turnId, type, payload) => {
      events.push({ sessionId, type, state: (payload as { state?: string }).state });
    },
  });
  const spec = SPEC;
  const run = (sessionId: string, path: string) =>
    manager.run(
      { id: sessionId, activeTurnId: "t1", manifest },
      spec,
      "write",
      { path, content: "x" },
      new AbortController().signal
    );
  return { root, store, events, manager, run };
}

it("stops a sandbox once it has been idle for its timeout, and reattaches on the next call", async () => {
  const { root, store, events, manager, run } = await setup();
  const sessionExists = () => true;
  expect((await run("s1", "a.txt")).kind).toBe("completed");
  const key = manager.keyOf("s1");
  await manager.sweep({ now: Date.now() + 30_000, sessionExists });
  expect(await store.tx((t) => t.get("sandboxes", key))).toMatchObject({ state: "running" });

  await manager.sweep({ now: Date.now() + 61_000, sessionExists });
  expect(await store.tx((t) => t.get("sandboxes", key))).toMatchObject({ state: "stopped" });
  expect(events.at(-1)).toMatchObject({ sessionId: "s1", type: "sandbox.stopped", state: "stopped" });

  // The next call reattaches; the files are still there.
  expect((await run("s1", "b.txt")).kind).toBe("completed");
  expect((await readdir(join(root, key))).sort()).toEqual(["a.txt", "b.txt"]);
  expect(await store.tx((t) => t.get("sandboxes", key))).toMatchObject({ state: "running" });
  expect(events.filter((e) => e.state === "creating")).toHaveLength(2);
  await manager.close();
});

it("marks records of compute it does not hold as stopped and removes sandboxes of deleted sessions", async () => {
  const { root, store, manager, run } = await setup();
  expect((await run("gone", "a.txt")).kind).toBe("completed");
  const goneKey = manager.keyOf("gone");
  // A later process: same store and backend, no live compute.
  await manager.close();
  const restarted = new SandboxManager({
    scope: "tn_sandbox",
    records: storeSandboxRecords(store),
    backends: [directories(root)],
    ephemeral: false,
    emit: () => undefined,
  });
  await store.tx((t) =>
    t.put("sandboxes", "nylorun-tn_sandbox-stale", {
      key: "nylorun-tn_sandbox-stale",
      sessionId: "kept",
      backend: "local",
      image: "",
      state: "running",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
  );
  await restarted.sweep({ sessionExists: (id) => id === "kept" });
  expect(await store.tx((t) => t.get("sandboxes", "nylorun-tn_sandbox-stale"))).toMatchObject({
    state: "stopped",
  });
  // The session behind `gone` no longer exists: its sandbox and record are removed.
  expect(await store.tx((t) => t.get("sandboxes", goneKey))).toBeUndefined();
  expect(await readdir(root)).not.toContain(goneKey);
  await restarted.close();
});
