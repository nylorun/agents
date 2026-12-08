/**
 * Several Tenants in one database (migrations 0052–0054): every Tenant table keeps each row's
 * Tenant (`tenant_id`) under forced row-level security, so a store reads and writes only its own
 * Tenant's rows, a statement with no Tenant in scope reaches none, and deleting a hosted Tenant
 * deletes its rows and nothing else.
 */
import { afterEach, describe, expect, it } from "vitest";
import { newTenantId } from "@nylorun/core/compatibility";
import { shippedMigrations } from "../../src/store/postgres/migrate.js";
import { createPostgresReadStore } from "../../src/store/postgres/reads.js";
import { ALL_TENANTS, database, inTenant, TENANT_ROLE } from "../../src/store/postgres/db.js";
import { sql } from "drizzle-orm";
import {
  createHostedTenant,
  deleteHostedTenant,
  listTenants,
  openHostedTenant,
  openTenantDatabase,
  readTenantEnvelope,
  TenantExistsError,
} from "../../src/store/postgres/tenant.js";
import type { SessionStore } from "../../src/store/types.js";
import { createPostgresClient } from "../../src/store/postgres/connect.js";
import { emptyTestDatabase, newDatabaseName, onTestServer, testDatabaseUrl } from "../support/database.js";

const open: SessionStore[] = [];
afterEach(async () => {
  for (const store of open.splice(0)) await store.close();
});

/** A database with the Host's own Tenant and one hosted Tenant, each with its store. */
async function twoTenants() {
  const db = await emptyTestDatabase();
  const primary = await openTenantDatabase({
    sql: db.sql,
    create: { tenantId: newTenantId(), name: "own", principals: () => [] },
  });
  open.push(primary.store);
  const hostedId = newTenantId();
  await createHostedTenant(db.sql, { tenantId: hostedId, name: "hosted", principals: [] });
  const hosted = (await openHostedTenant({ sql: db.sql, tenantId: hostedId }))!;
  open.push(hosted.store);
  return { db, a: primary.store, b: hosted.store, aId: primary.envelope.id, bId: hostedId };
}

describe("Tenant tables", () => {
  it("every table but the Tenants' and the relay's keeps tenant_id under forced row-level security", async () => {
    const db = await emptyTestDatabase();
    const opened = await openTenantDatabase({
      sql: db.sql,
      create: { tenantId: newTenantId(), name: "own", principals: () => [] },
    });
    open.push(opened.store);
    const tables = await db.sql<{ name: string; keyed: boolean; secured: boolean; forced: boolean; policy: boolean }[]>`
      SELECT n.nspname || '.' || c.relname AS name,
        EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS keyed,
        c.relrowsecurity AS secured, c.relforcerowsecurity AS forced,
        EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname
          AND p.policyname = 'tenant_rows') AS policy
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('nylorun', 'nylorun_streams') AND c.relkind = 'r'
        AND c.relname <> '__drizzle_migrations'
      ORDER BY 1`;
    const unsecured = tables.filter((t) => !(t.secured && t.forced && t.policy)).map((t) => t.name);
    expect(unsecured).toEqual(["nylorun_streams.relay_slots"]);
    const unkeyed = tables.filter((t) => !t.keyed).map((t) => t.name);
    expect(unkeyed).toEqual(["nylorun.tenant", "nylorun_streams.relay_slots"]);
  });

  it("keeps each Tenant to its own rows, under the same ids", async () => {
    const { db, a, b, aId } = await twoTenants();
    await a.tx((t) => t.put("sessions", "s1", { id: "s1", agentId: "bot", status: "idle", ownerUserId: "ann" }));
    await b.tx((t) => t.put("sessions", "s1", { id: "s1", agentId: "other", status: "idle", ownerUserId: "bob" }));
    await b.tx((t) => t.put("sessions", "s2", { id: "s2", agentId: "other", status: "idle", ownerUserId: "bob" }));

    expect((await a.tx((t) => t.get<{ agentId: string }>("sessions", "s1")))?.agentId).toBe("bot");
    expect((await b.tx((t) => t.get<{ agentId: string }>("sessions", "s1")))?.agentId).toBe("other");
    expect(await a.tx((t) => t.get("sessions", "s2"))).toBeUndefined();
    expect((await a.tx((t) => t.listSessions())).map((s) => s.id)).toEqual(["s1"]);

    // Principals: the same id in both; a key works only in its own Tenant's store.
    await a.tx((t) => t.putPrincipal("backend", "hash-a", "2030-01-01T00:00:00.000Z"));
    await b.tx((t) => t.putPrincipal("backend", "hash-b", "2030-01-01T00:00:00.000Z"));
    expect(await a.tx((t) => t.principalByTokenHash("hash-b"))).toBeUndefined();
    expect((await b.tx((t) => t.principalByTokenHash("hash-b")))?.id).toBe("backend");

    // Deleting in one leaves the other's row of the same id.
    await a.tx((t) => t.delete("sessions", "s1"));
    expect(await a.tx((t) => t.get("sessions", "s1"))).toBeUndefined();
    expect(await b.tx((t) => t.get("sessions", "s1"))).toBeDefined();

    // The read pool's projections too.
    const reads = createPostgresReadStore(db.sql, aId);
    try {
      await a.tx((t) => t.put("sessions", "s3", { id: "s3", agentId: "bot", status: "idle", ownerUserId: "ann" }));
      const listed = await reads.sessions({}, { limit: 50 }, {});
      expect(listed.sessions.map((s) => s.id)).toEqual(["s3"]);
    } finally {
      await reads.close();
    }
  });

  it("reaches no row from a statement with no Tenant in scope, and writes none", async () => {
    const { db, a } = await twoTenants();
    await a.tx((t) => t.put("sessions", "s1", { id: "s1", agentId: "bot", status: "idle" }));
    const drizzle = database(db.sql);
    // As the Runtime's statements run: the unprivileged role, here with no Tenant named.
    const seen = await drizzle.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('role', ${TENANT_ROLE}, true)`);
      return tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM nylorun.sessions`);
    });
    expect(seen[0]!.n).toBe(0);
    await expect(
      drizzle.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('role', ${TENANT_ROLE}, true)`);
        await tx.execute(sql`INSERT INTO nylorun.commands (id, body) VALUES ('c1', '{}')`);
      }),
    ).rejects.toThrow();
    // Naming every Tenant reads them all, and still writes no row without its Tenant.
    const all = await inTenant(drizzle, ALL_TENANTS, (tx) =>
      tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM nylorun.sessions`),
    );
    expect(all[0]!.n).toBe(1);
    await expect(
      inTenant(drizzle, ALL_TENANTS, (tx) => tx.execute(sql`INSERT INTO nylorun.commands (id, body) VALUES ('c1', '{}')`)),
    ).rejects.toMatchObject({ cause: { constraint_name: "commands_tenant_id_check" } });
  });

  it("lists the Tenants, the Host's own first, and deletes a hosted one with its rows only", async () => {
    const { db, a, b, aId, bId } = await twoTenants();
    await a.tx((t) => t.put("sessions", "s1", { id: "s1", agentId: "bot", status: "idle" }));
    await b.tx((t) => t.put("sessions", "s1", { id: "s1", agentId: "other", status: "idle" }));
    await b.tx((t) => t.putPrincipal("backend", "hash-b", "2030-01-01T00:00:00.000Z"));

    expect((await listTenants(db.sql)).map((t) => [t.id, t.primary])).toEqual([
      [aId, true],
      [bId, false],
    ]);
    expect((await readTenantEnvelope(db.sql))?.id).toBe(aId);
    expect((await readTenantEnvelope(db.sql, bId))?.name).toBe("hosted");
    await expect(createHostedTenant(db.sql, { tenantId: bId, name: "again", principals: [] })).rejects.toBeInstanceOf(
      TenantExistsError,
    );

    expect(await deleteHostedTenant(db.sql, aId)).toBe(false);
    expect(await deleteHostedTenant(db.sql, bId)).toBe(true);
    expect(await deleteHostedTenant(db.sql, bId)).toBe(false);
    expect((await listTenants(db.sql)).map((t) => t.id)).toEqual([aId]);
    expect(await openHostedTenant({ sql: db.sql, tenantId: bId })).toBeUndefined();
    expect(await a.tx((t) => t.get("sessions", "s1"))).toBeDefined();
    const left = await inTenant(database(db.sql), bId, (tx) =>
      tx.execute<{ n: number }>(sql`
        SELECT (SELECT count(*) FROM nylorun.sessions) + (SELECT count(*) FROM nylorun.principals) AS n`),
    );
    expect(Number(left[0]!.n)).toBe(0);
  });
});

describe("a login that is not a superuser", () => {
  it("owns the tables and is kept to the Tenant in scope by FORCE alone", async () => {
    const suffix = newTenantId().replace(/[^a-z0-9]/g, "").slice(-12);
    const role = `nylorun_owner_${suffix}`;
    const name = newDatabaseName(`nylorun_owner_${suffix}`);
    await onTestServer(async (server) => {
      await server.unsafe(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD 'owner'`);
      await server.unsafe(`CREATE DATABASE ${name} OWNER ${role}`);
    });
    const url = new URL(testDatabaseUrl(name));
    url.username = role;
    url.password = "owner";
    const pool = createPostgresClient(url.toString(), { max: 2 });
    try {
      const primary = await openTenantDatabase({
        sql: pool,
        create: { tenantId: newTenantId(), name: "own", principals: () => [] },
      });
      open.push(primary.store);
      const hostedId = newTenantId();
      await createHostedTenant(pool, { tenantId: hostedId, name: "hosted", principals: [] });
      const hosted = (await openHostedTenant({ sql: pool, tenantId: hostedId }))!;
      open.push(hosted.store);
      await primary.store.tx((t) => t.put("sessions", "s1", { id: "s1", agentId: "bot", status: "idle" }));
      expect(await hosted.store.tx((t) => t.get("sessions", "s1"))).toBeUndefined();
      // Unscoped, the owner sees nothing: FORCE applies the policies to it.
      const [seen] = await pool<{ n: number }[]>`SELECT count(*)::int AS n FROM nylorun.sessions`;
      expect(seen!.n).toBe(0);
    } finally {
      for (const store of open.splice(0)) await store.close();
      await pool.end({ timeout: 5 });
      await onTestServer(async (server) => {
        await server.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        await server.unsafe(`DROP ROLE IF EXISTS ${role}`);
      });
    }
  });
});

describe("upgrading a database of one Tenant", () => {
  it("gives every row that Tenant's id and makes it the Host's own", async () => {
    const db = await emptyTestDatabase();
    const tenantId = newTenantId();
    const create = { tenantId, name: "upgrade", principals: () => [] };
    const at = shippedMigrations().findIndex((migration) => migration.tag === "0052_tenant_scope");
    expect(at).toBeGreaterThan(0);
    // The database as the release before left it.
    const old = await openTenantDatabase({ sql: db.sql, create, migrations: shippedMigrations().slice(0, at) });
    await old.store.close();
    await db.sql`insert into nylorun.sessions (id, body) values ('s1', ${JSON.stringify({ id: "s1", agentId: "bot", status: "idle" })}::text::json)`;
    await db.sql`insert into nylorun.principals (id, role, token_hash, created_at)
      values ('backend', 'application', 'hash', '2030-01-01T00:00:00.000Z')`;

    const current = await openTenantDatabase({ sql: db.sql, create });
    open.push(current.store);
    expect(current.envelope.id).toBe(tenantId);
    expect((await current.store.tx((t) => t.get<{ agentId: string }>("sessions", "s1")))?.agentId).toBe("bot");
    expect((await current.store.tx((t) => t.principalByTokenHash("hash")))?.id).toBe("backend");
    expect(await listTenants(db.sql)).toEqual([expect.objectContaining({ id: tenantId, primary: true })]);
    const [row] = await db.sql<{ tenant_id: string }[]>`select tenant_id from nylorun.sessions where id = 's1'`;
    expect(row!.tenant_id).toBe(tenantId);
  });
});

describe("turn ends", () => {
  /** Writes session `sessionId`'s event `type` at `seq`, committed `daysAgo` days ago, in Tenant `tenantId`. */
  async function event(sqlClient: Awaited<ReturnType<typeof emptyTestDatabase>>["sql"], tenantId: string, sessionId: string, seq: number, type: string, daysAgo: number) {
    await inTenant(database(sqlClient), tenantId, (tx) =>
      tx.execute(sql`INSERT INTO nylorun_streams.session_events (session_id, seq, generation, type, body, committed_at)
        VALUES (${sessionId}, ${seq}, 0, ${type}, ${JSON.stringify({ type, sessionId, seq, tenantId })}::json, now() - make_interval(days => ${daysAgo}))`),
    );
  }

  it("are exported across Tenants in commit order, and pruned only once their session is gone and they are old", async () => {
    const { db, a, b, aId, bId } = await twoTenants();
    await event(db.sql, aId, "s1", 0, "command.message", 40);
    await event(db.sql, aId, "s1", 1, "turn.completed", 40);
    await event(db.sql, bId, "s2", 0, "turn.failed", 40);
    await event(db.sql, bId, "s3", 0, "turn.cancelled", 1);
    const { exportTurnEnds } = await import("../../src/store/postgres/turn-ends.js");
    // The export reads only rows below every running transaction (`pg_snapshot_xmin`). On a
    // server other test files share, a transaction of theirs can hold that back for a moment.
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if ((await exportTurnEnds(database(db.sql), ALL_TENANTS, undefined, 10)).events.length === 3) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const all = await exportTurnEnds(database(db.sql), ALL_TENANTS, undefined, 2);
    expect(all.events.map((e) => (e as unknown as { seq: number; sessionId: string }).sessionId)).toEqual(["s1", "s2"]);
    expect(all.caughtUp).toBe(false);
    const rest = await exportTurnEnds(database(db.sql), ALL_TENANTS, all.next!, 10);
    expect(rest.events.map((e) => (e as unknown as { sessionId: string }).sessionId)).toEqual(["s3"]);
    expect((await exportTurnEnds(database(db.sql), bId, undefined, 10)).events).toHaveLength(2);

    // None of the three sessions exists: only the turn ends older than the cutoff go, one Tenant's at a time.
    const cutoff = new Date(Date.now() - 35 * 24 * 3_600_000);
    expect(await a.tx((t) => t.pruneTurnEnds(cutoff, 10))).toBe(1);
    expect(await b.tx((t) => t.pruneTurnEnds(cutoff, 10))).toBe(1);
    const left = await exportTurnEnds(database(db.sql), ALL_TENANTS, undefined, 10);
    expect(left.events.map((e) => (e as unknown as { sessionId: string }).sessionId)).toEqual(["s3"]);
    // An event that ends no turn is not the sweep's.
    const [{ count }] = await db.sql<{ count: number }[]>`SELECT count(*)::int AS count FROM nylorun_streams.session_events WHERE type = 'command.message'`;
    expect(count).toBe(1);
  });
});
