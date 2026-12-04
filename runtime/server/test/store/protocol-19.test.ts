/**
 * Migration `0056_workspaces`: an Agent's row is a workspace. It renames `agents` to
 * `workspaces` and `agent_events` to `workspace_events` with their constraints and indexes, so the
 * vaults' foreign key and row-level security follow; turns labels into metadata; keeps every
 * existing row (`keep`) with the manifest version it runs as the version its sandbox runs; and
 * names each session's workspace (`workspaceId`, its Agent's id), keeping the body's text.
 * Migration `0058_protocol_19_cleanup` then drops what a workspace kept of the Agent it was (its
 * manifest, move, start check and fork source), and keeps the memory and trigger tables.
 */
import { expect, it } from "vitest";
import { newTenantId } from "@nylorun/core/compatibility";
import { shippedMigrations } from "../../src/store/postgres/migrate.js";
import { openTenantDatabase } from "../../src/store/postgres/tenant.js";
import { emptyTestDatabase } from "../support/database.js";

const AT = "2030-01-01T00:00:00.000Z";

it("renames Agents to workspaces, keeps them, and names each session's workspace", async () => {
  const db = await emptyTestDatabase();
  const tenantId = newTenantId();
  const create = { tenantId, name: "upgrade", principals: () => [] };
  const at = shippedMigrations().findIndex((migration) => migration.tag === "0056_workspaces");
  expect(at).toBeGreaterThan(0);
  // The database as protocol 18 left it.
  const old = await openTenantDatabase({ sql: db.sql, create, migrations: shippedMigrations().slice(0, at) });
  await old.store.close();
  const sql = db.sql;
  await sql`insert into nylorun.agents (id, kind, labels, recipe, applied, created_at, updated_at,
      manifest_name, manifest_version, manifest_ref, manifest_hash, tenant_id)
    values ('a1', 'none', ${JSON.stringify({ team: "a" })}::json, ${JSON.stringify({})}::json, ${JSON.stringify({})}::json,
      ${AT}, ${AT}, 'bot', 3, 'tracking', 'sha256:bot-3', ${tenantId})`;
  await sql`insert into nylorun.vaults (id, name, created_at, environment_id, tenant_id)
    values ('v1', 'a1', ${AT}, 'a1', ${tenantId})`;
  await sql`insert into nylorun_streams.agent_events (agent_id, seq, type, body, tenant_id)
    values ('a1', 0, 'agent.created', ${JSON.stringify({ type: "agent.created" })}::json, ${tenantId})`;
  // Written as JSON.stringify writes it, with an escape `jsonb` would refuse.
  const onAgent = `{"id":"s1","agentId":"a1","environmentId":"a1","status":"idle","note":"\\u0000"}`;
  const flow = `{"id":"s2","agentId":"flow","status":"completed"}`;
  await sql`insert into nylorun.sessions (id, body, tenant_id) values
    ('s1', ${onAgent}::text::json, ${tenantId}), ('s2', ${flow}::text::json, ${tenantId})`;

  const current = await openTenantDatabase({ sql, create });
  try {
    expect(current.migrated.to).toBe(shippedMigrations().length);
    const table = async (name: string) => (await sql`select to_regclass(${name}) as t`)[0]!.t as string | null;
    for (const gone of ["nylorun.agents", "nylorun_streams.agent_events"]) expect(await table(gone), gone).toBeNull();
    for (const made of ["nylorun.workspaces", "nylorun_streams.workspace_events"])
      expect(await table(made), made).not.toBeNull();
    const constraints = await sql<{ name: string }[]>`
      select conname as name from pg_constraint
      where conrelid in ('nylorun.workspaces'::regclass, 'nylorun_streams.workspace_events'::regclass)
      order by 1`;
    expect(constraints.map((row) => row.name)).toEqual([
      "workspace_events_pkey",
      "workspace_events_tenant_id_check",
      "workspaces_kind_check",
      "workspaces_pkey",
      "workspaces_tenant_id_check",
    ]);
    const policies = await sql<{ table: string }[]>`
      select schemaname || '.' || tablename as table from pg_policies
      where policyname = 'tenant_rows' and tablename in ('workspaces', 'workspace_events') order by 1`;
    expect(policies.map((row) => row.table)).toEqual(["nylorun.workspaces", "nylorun_streams.workspace_events"]);
    // The relay still publishes the session record alone.
    const published = await sql<{ table: string }[]>`
      select schemaname || '.' || tablename as table from pg_publication_tables where pubname = 'nylorun_stream_relay'`;
    expect(published.map((row) => row.table)).toEqual(["nylorun_streams.session_events"]);

    const columns = await sql<{ name: string }[]>`
      select column_name as name from information_schema.columns
      where table_schema = 'nylorun' and table_name = 'workspaces'`;
    for (const dropped of [
      "manifest_name",
      "manifest_version",
      "manifest_ref",
      "manifest_hash",
      "target_version",
      "failed_version",
      "start_check",
      "forked_from",
    ])
      expect(columns.map((column) => column.name), dropped).not.toContain(dropped);
    for (const kept of ["nylorun.memories", "nylorun.memory_versions", "nylorun.agent_triggers", "nylorun.trigger_runs", "nylorun.wakes"])
      expect(await table(kept), kept).not.toBeNull();
    const [row] = await sql`select keep, metadata, sandbox_agent from nylorun.workspaces where id = 'a1'`;
    expect(row).toEqual({ keep: true, metadata: { team: "a" }, sandbox_agent: { name: "bot", version: 3, hash: "sha256:bot-3" } });
    // The session on an Agent names it as its workspace; its body's text is otherwise as written.
    const sessions = await sql<{ id: string; workspace_id: string | null; body: string }[]>`
      select id, workspace_id, body::text as body from nylorun.sessions order by id`;
    expect(sessions).toEqual([
      { id: "s1", workspace_id: "a1", body: `{"workspaceId":"a1",${onAgent.slice(1)}` },
      { id: "s2", workspace_id: null, body: flow },
    ]);

    await current.store.tx(async (t) => {
      expect(await t.environment("a1")).toMatchObject({
        id: "a1",
        keep: true,
        metadata: { team: "a" },
        sandboxAgent: { name: "bot", version: 3, hash: "sha256:bot-3" },
      });
      expect((await t.agentEvents("a1")).map((event) => event.type)).toEqual(["agent.created"]);
      expect((await t.sessionsInWorkspace("a1")).map((session) => session.id)).toEqual(["s1"]);
    });
    // The vault still goes with its workspace (the foreign key follows the rename).
    expect(await sql`select environment_id from nylorun.vaults where id = 'v1'`).toEqual([{ environment_id: "a1" }]);
    await current.store.tx((t) => t.deleteEnvironment("a1"));
    expect(await sql`select id from nylorun.vaults where id = 'v1'`).toEqual([]);
  } finally {
    await current.store.close();
  }
});
