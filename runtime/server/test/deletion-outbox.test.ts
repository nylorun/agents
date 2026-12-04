/**
 * The deletion outbox (`tenant/deletions.ts`): Object store keys and session streams a
 * committed transaction deleted are queued in it, deleted after the commit, tried again with
 * backoff when a delete fails, and a stream waits for the stream relay's slot to confirm past
 * the position it was queued at.
 */
import { afterEach, describe, expect, it } from "vitest";
import { newTenantId } from "@nylorun/core/compatibility";
import { MemoryStreams } from "../src/streams/memory.js";
import { basinOf } from "../src/streams/basin.js";
import type { SessionStore } from "../src/store/types.js";
import type { TenantContext } from "../src/tenant/context.js";
import {
  discardBlobs,
  drainDeletions,
  queueBlobDeletions,
  queueStreamDeletion,
  sessionStreamKey,
} from "../src/tenant/deletions.js";
import { createTestSessionStore, testTenantPool } from "./support/store.js";

const stores: SessionStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

interface Logged {
  level: string;
  message: string;
  fields?: Record<string, unknown>;
}

async function setup(options: { failing?: Set<string>; streams?: MemoryStreams } = {}) {
  const tenantId = newTenantId();
  const store = await createTestSessionStore(tenantId);
  stores.push(store);
  const deleted: string[] = [];
  const logged: Logged[] = [];
  const log = (level: string) => (message: string, fields?: Record<string, unknown>) =>
    void logged.push({ level, message, ...(fields ? { fields } : {}) });
  const ctx = {
    store,
    blobs: {
      async delete(key: string) {
        if (options.failing?.has(key)) throw new Error(`cannot delete ${key}`);
        deleted.push(key);
      },
    },
    sessionStreams: options.streams ? { wiring: { streams: options.streams } } : {},
    config: { tenantId, logger: { info: log("info"), warn: log("warn"), error: log("error"), debug: () => {} } },
  } as unknown as TenantContext;
  return { tenantId, store, ctx, deleted, logged };
}

describe("deletion outbox", () => {
  it("deletes queued keys after the commit, and nothing a rolled back transaction queued", async () => {
    const { store, ctx, deleted } = await setup();
    const items = await store.tx((t) => queueBlobDeletions(t, ["a", "b", "a"]));
    expect(items).toEqual([
      { kind: "blob", key: "a" },
      { kind: "blob", key: "b" },
    ]);
    await expect(
      store.tx(async (t) => {
        await queueBlobDeletions(t, ["rolled-back"]);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    await drainDeletions(ctx, { keys: [{ kind: "blob", key: "a" }] });
    expect(deleted).toEqual(["a"]);
    // The sweep takes the rest.
    await drainDeletions(ctx);
    expect(deleted).toEqual(["a", "b"]);
    expect(await store.tx((t) => t.dueDeletions({ limit: 10, relaySlot: "none" }))).toEqual([]);
  });

  it("tries a failed delete again later, counting attempts, and logs it", async () => {
    const failing = new Set(["stuck"]);
    const { store, ctx, deleted, logged } = await setup({ failing });
    await store.tx((t) => queueBlobDeletions(t, ["stuck"]));
    await drainDeletions(ctx);
    const [row] = await store.tx((t) => t.dueDeletions({ limit: 10, relaySlot: "none", keys: [{ kind: "blob", key: "stuck" }] }));
    // Not due again until its backoff passes.
    expect(row).toBeUndefined();
    expect(await store.tx((t) => t.deletionQueued({ kind: "blob", key: "stuck" }))).toBe(true);
    expect(logged).toContainEqual(
      expect.objectContaining({ level: "warn", fields: expect.objectContaining({ key: "stuck", attempts: 1 }) }),
    );
    // Once due and deletable, it goes.
    await testTenantPool(ctx.config.tenantId)`UPDATE nylorun.deletions SET due_at = now() - interval '1 second'`;
    const [due] = await store.tx((t) => t.dueDeletions({ limit: 10, relaySlot: "none" }));
    expect(due).toMatchObject({ kind: "blob", key: "stuck", attempts: 1, lastError: "cannot delete stuck" });
    failing.clear();
    await drainDeletions(ctx);
    expect(deleted).toEqual(["stuck"]);
    expect(await store.tx((t) => t.deletionQueued({ kind: "blob", key: "stuck" }))).toBe(false);
  });

  it("queues what an immediate delete could not remove", async () => {
    const { store, ctx, deleted } = await setup({ failing: new Set(["staged"]) });
    await discardBlobs(ctx, ["staged", "fine"]);
    expect(deleted).toEqual(["fine"]);
    expect(await store.tx((t) => t.deletionQueued({ kind: "blob", key: "staged" }))).toBe(true);
  });

  it("deletes a session's stream in its basin generation", async () => {
    const streams = new MemoryStreams();
    const { tenantId, store, ctx } = await setup({ streams });
    const basin = basinOf(tenantId, 0);
    await streams.ensureTenant(basin);
    await streams.append(basin, "sessions/s1", [{ seq: 0 }]);
    expect(await streams.tail(basin, "sessions/s1")).toBe(1);
    const item = await store.tx((t) => queueStreamDeletion(t, "s1"));
    expect(item).toEqual({ kind: "stream", key: sessionStreamKey(0, "s1") });
    await drainDeletions(ctx, { keys: [item] });
    expect(await streams.tail(basin, "sessions/s1")).toBe(0);
    expect(await store.tx((t) => t.deletionQueued(item))).toBe(false);
  });

  it("holds a stream's delete until the relay's slot confirms past it", async () => {
    const { tenantId, store } = await setup();
    const sql = testTenantPool(tenantId);
    const slot = `relay_${tenantId.toLowerCase().replace(/[^a-z0-9]/g, "")}`.slice(0, 60);
    await sql`SELECT pg_create_logical_replication_slot(${slot}, 'pgoutput')`;
    try {
      // A commit the relay has not confirmed yet, then the delete.
      await store.tx((t) => t.putSetting("unrelayed", "1"));
      const item = await store.tx((t) => queueStreamDeletion(t, "s1"));
      expect(await store.tx((t) => t.dueDeletions({ limit: 10, relaySlot: slot }))).toEqual([]);
      // Without the slot, at once.
      expect(await store.tx((t) => t.dueDeletions({ limit: 10, relaySlot: "none" }))).toHaveLength(1);
      await sql`SELECT pg_replication_slot_advance(${slot}, pg_current_wal_lsn())`;
      expect(await store.tx((t) => t.dueDeletions({ limit: 10, relaySlot: slot }))).toMatchObject([item]);
    } finally {
      await sql`SELECT pg_drop_replication_slot(${slot})`;
    }
  });
});
