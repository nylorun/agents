/**
 * The Tenant a database holds. One database is one
 * Tenant: its state in the schema `nylorun`, its record in `nylorun_streams`, and its
 * envelope in the one row of `nylorun.tenant`. There is no catalog.
 *
 * `openTenantDatabase` runs in one transaction, under the database's migration lock
 * (`migrate.ts`), so several processes starting at once migrate and create once:
 *
 * 1. Refuse an old layout (`database-layout-old`): `tenant_<id>` schemas or a record keyed by
 *    Tenant (a Runtime from before one Tenant per installation), or the `schema_version`
 *    tables of a pre-release build of it. It is never touched: this release starts fresh.
 * 2. Apply the missing migrations (`migrate.ts`). A database with migrations this Runtime
 *    does not know is `schema-too-new`; a migration Postgres rejects is `migration-failed`.
 *    `0016_mcp_oauth_removed` deletes the vault's MCP OAuth credentials (protocol 10), each
 *    with an audit row; the open returns them (`removedCredentials`) for a boot warning.
 * 3. When `nylorun.tenant` is empty, create the Tenant: its row (id, name, created time) and
 *    its first principals. A database whose row is gone but that holds a Tenant's data
 *    (principals, sessions, agents, vaults, keys) is `envelope-invalid`, never given a new
 *    Tenant. Principals given later that the Tenant does not have yet are added (the
 *    ephemeral Runtime's application key); existing ones are kept, as ordinary keys.
 * 4. Read the envelope back (`envelope-invalid` when it does not parse), and open the store.
 *
 * A lost connection or an unavailable server says nothing about the Tenant: it is thrown as
 * it is, never as a cause.
 */
import type { KeyRole } from "@nylorun/core/compatibility";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { isTenantId, newTenantId } from "@nylorun/core/compatibility";
import {
  TenantEnvelopeSchema,
  type TenantEnvelope,
} from "@nylorun/core/contracts";
import { openError, TenantOpenError } from "../../tenant/cause.js";
import type { SessionStore } from "../types.js";
import { ALL_TENANTS, database, driverError, inTenant, scopeTo, type Database, type Queryable, type Transaction } from "./db.js";
import {
  applyMigrations,
  assertCurrentLayout,
  isStatementError,
  lockMigrations,
  expectedSchemaVersion,
  shippedMigrations,
  type Migration,
} from "./migrate.js";
import {
  principals,
  sessions,
  signingKeys,
  TENANT_SCHEMA,
  tenant,
  TENANT_TABLES,
  vaultAudit,
  vaults,
} from "./schema.js";
import { createPostgresSessionStore } from "./store.js";

/** An application principal the Tenant is created with (or given later). */
export interface InitialPrincipal {
  id: string;
  /** SHA-256 hex of the principal's key. */
  credentialHash: string;
  /** What the key reaches; `application` when absent. */
  role?: KeyRole;
  /**
   * Its key comes from outside the database (the bootstrap file, or Studio's key derived from
   * the admin key): on later opens a principal of the same role takes this hash. Otherwise an
   * existing principal is kept as it is.
   */
  replace?: boolean;
}

/** Who the Tenant is when the database holds none yet. */
export interface TenantCreation {
  /** Default: a new id (`newTenantId()`). Ignored when the Tenant exists. */
  tenantId?: string;
  /** Ignored when the Tenant exists. */
  name: string;
  /**
   * The principals the Tenant must have, given its id. Created with the Tenant; on later
   * opens, the missing ones are added.
   */
  principals?(tenantId: string): readonly InitialPrincipal[];
}

export interface OpenTenantDatabaseOptions {
  /** The pool on the Tenant's database. The store never ends it. */
  sql: Sql;
  create: TenantCreation;
  /** Clock for the envelope and the principals' `createdAt`, and the store's. */
  now?: () => Date;
  /** Passed to the store (post-commit failures). */
  onError?: (error: unknown) => void;
  /** Tests only: the migrations this Runtime knows. Default: the shipped ones. */
  migrations?: readonly Migration[];
}

export interface OpenedTenantDatabase {
  store: SessionStore;
  envelope: TenantEnvelope;
  /** This call created the Tenant. */
  created: boolean;
  /** The schema versions (applied migrations) before and after. */
  migrated: { from: number; to: number };
  /**
   * The MCP OAuth credentials this call's migration `0016_mcp_oauth_removed` deleted (protocol
   * 10), from the audit rows it wrote: the Host names each in a boot warning. Empty otherwise.
   */
  removedCredentials: RemovedCredential[];
}

/** A vault credential a migration deleted. */
export interface RemovedCredential {
  vaultId: string;
  credentialId: string;
  /** The URL it was bound to. */
  url: string | null;
}

/** The migration that deletes the vault's `oauth` credentials, each with an audit row. */
const OAUTH_REMOVED_MIGRATION = "0016_mcp_oauth_removed";

/**
 * Migrates the database, creates its Tenant when it has none, and opens its Session Store.
 * Throws a `TenantOpenError` with the cause when the Tenant cannot be opened (see above).
 */
export async function openTenantDatabase(
  options: OpenTenantDatabaseOptions,
): Promise<OpenedTenantDatabase> {
  const { sql: pool } = options;
  const db = database(pool);
  const now = options.now ?? (() => new Date());
  const migrations = options.migrations ?? shippedMigrations();
  let outcome: Omit<OpenedTenantDatabase, "store" | "envelope">;
  try {
    outcome = await db.transaction(async (tx) => {
      await lockMigrations(tx);
      await assertCurrentLayout(tx);
      const migrated = await applyMigrations(tx, migrations);
      await scopeTo(db, tx, ALL_TENANTS);
      if (!(await holdsTenants(tx))) {
        // Only tests open with fewer migrations than this Runtime ships.
        const created = await ensureOnlyTenant(tx, options.create, migrated, now);
        const removedCredentials = await removedBy(tx, migrations, migrated);
        return { created, migrated, removedCredentials };
      }
      const { tenantId, created } = await ensurePrimary(tx, options.create, migrated, now);
      await scopeTo(db, tx, tenantId);
      await ensurePrincipals(tx, options.create.principals?.(tenantId) ?? [], now);
      const removedCredentials = await removedBy(tx, migrations, migrated);
      return { created, migrated, removedCredentials };
    });
  } catch (thrown) {
    const error = driverError(thrown);
    if (!(error instanceof TenantOpenError) && !isStatementError(error)) throw error;
    // A statement of the bootstrap itself (the layout check, the Tenant row) was rejected.
    const failure =
      error instanceof TenantOpenError
        ? error
        : openError("open-failed", `Opening the Tenant database failed: ${(error as Error).message}`);
    // Name the Tenant when its row reads (a database newer than this Runtime, say).
    if (failure.code !== "database-layout-old")
      failure.envelope ??= await readTenantEnvelope(db).catch(() => undefined);
    throw failure;
  }
  const envelope = await readTenantEnvelope(db);
  if (!envelope) throw openError("envelope-invalid", "The Tenant row is missing");
  const store = createPostgresSessionStore({
    sql: pool,
    tenantId: envelope.id,
    schemaVersion: migrations.length,
    ...(options.now ? { now: options.now } : {}),
    ...(options.onError ? { onError: options.onError } : {}),
  });
  return { store, envelope, ...outcome };
}

/**
 * The Host's own Tenant's envelope (the `primary` row), or with `tenantId` that Tenant's; undefined
 * when the database holds no such Tenant (no `nylorun` schema, or no row). Throws
 * `envelope-invalid` when the row does not parse. Reads in a transaction of its own, scoped to
 * every Tenant.
 */
export async function readTenantEnvelope(
  q: Sql | Database,
  tenantId?: string,
): Promise<TenantEnvelope | undefined> {
  const db = typeof q === "function" ? database(q) : q;
  try {
    const [table] = await db.execute<{ exists: boolean }>(sql`
      SELECT to_regclass(${`${TENANT_SCHEMA}.tenant`}) IS NOT NULL AS exists`);
    if (!table?.exists) return undefined;
    return await inTenant(db, ALL_TENANTS, async (tx) =>
      (await holdsTenants(tx)) ? envelopeIn(tx, tenantId) : onlyEnvelopeIn(tx),
    );
  } catch (error) {
    throw driverError(error);
  }
}

/** The envelope of `tenantId`, or of the primary Tenant, in `tx` (scoped to it or to all). */
async function envelopeIn(tx: Queryable, tenantId?: string): Promise<TenantEnvelope | undefined> {
  const [row] = await tx
    .select(ENVELOPE)
    .from(tenant)
    .where(tenantId === undefined ? eq(tenant.primary, true) : eq(tenant.id, tenantId));
  return row ? envelopeOf(row) : undefined;
}

/**
 * Whether the database keeps several Tenants (migration 0053: `tenant.primary`, `tenant_id` on
 * every row). Before, it held one, in the one row of `tenant`.
 */
async function holdsTenants(tx: Queryable): Promise<boolean> {
  const [row] = await tx.execute<{ holds: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = ${TENANT_SCHEMA} AND table_name = 'tenant' AND column_name = 'primary'
    ) AS holds`);
  return row?.holds === true;
}

/** The one Tenant's envelope, in a database from before migration 0053. */
async function onlyEnvelopeIn(tx: Queryable): Promise<TenantEnvelope | undefined> {
  const [row] = await tx.execute<Record<string, unknown>>(sql`
    SELECT id, name, created_at AS "createdAt", updated_at AS "updatedAt", schema_version AS "schemaVersion"
    FROM ${sql.raw(`"${TENANT_SCHEMA}"."tenant"`)} LIMIT 1`);
  return row ? envelopeOf(row) : undefined;
}

/**
 * Creates the one Tenant of a database from before migration 0053, when it has none, with the
 * statements of that layout. Only tests open one, and with no principals.
 */
async function ensureOnlyTenant(
  tx: Transaction,
  create: TenantCreation,
  migrated: { from: number; to: number },
  now: () => Date,
): Promise<boolean> {
  const table = sql.raw(`"${TENANT_SCHEMA}"."tenant"`);
  const [existing] = await tx.execute<{ id: string }>(sql`SELECT id FROM ${table} LIMIT 1`);
  if (existing) {
    if (migrated.from !== migrated.to) await tx.execute(sql`UPDATE ${table} SET schema_version = ${migrated.to}`);
    return false;
  }
  if ((create.principals?.(create.tenantId ?? "") ?? []).length > 0)
    throw new Error("A database from before migration 0053 is opened with no principals");
  const tenantId = create.tenantId ?? newTenantId();
  if (!isTenantId(tenantId)) throw new Error(`Invalid Tenant id: ${tenantId}`);
  const createdAt = now().toISOString();
  await tx.execute(sql`
    INSERT INTO ${table} (id, name, created_at, updated_at, schema_version)
    VALUES (${tenantId}, ${create.name}, ${createdAt}, ${createdAt}, ${migrated.to})`);
  return true;
}

const ENVELOPE = {
  id: tenant.id,
  name: tenant.name,
  createdAt: tenant.createdAt,
  updatedAt: tenant.updatedAt,
  schemaVersion: tenant.schemaVersion,
};

function envelopeOf(row: unknown): TenantEnvelope {
  const parsed = TenantEnvelopeSchema.safeParse(row);
  if (!parsed.success || !isTenantId(parsed.data.id))
    throw openError("envelope-invalid", "The Tenant row is not valid");
  return parsed.data;
}

/**
 * The credentials `0016_mcp_oauth_removed` deleted, when this transaction applied it: its
 * audit rows (actor `migration`). Empty when it ran before, or is not among `migrations`.
 */
async function removedBy(
  tx: Transaction,
  migrations: readonly Migration[],
  migrated: { from: number; to: number },
): Promise<RemovedCredential[]> {
  const index = migrations.findIndex((migration) => migration.tag === OAUTH_REMOVED_MIGRATION);
  if (index < migrated.from || index >= migrated.to) return [];
  const rows = await tx
    .select({ vaultId: vaultAudit.vaultId, credentialId: vaultAudit.credentialId, url: vaultAudit.target })
    .from(vaultAudit)
    .where(and(eq(vaultAudit.actor, "migration"), eq(vaultAudit.action, "delete")))
    .orderBy(vaultAudit.ord);
  return rows.flatMap((row) =>
    row.vaultId && row.credentialId
      ? [{ vaultId: row.vaultId, credentialId: row.credentialId, url: row.url }]
      : [],
  );
}

/**
 * Creates the Host's own Tenant when the database has none, in `tx` scoped to every Tenant.
 * Records the schema version on every Tenant row when this transaction migrated.
 */
async function ensurePrimary(
  tx: Transaction,
  create: TenantCreation,
  migrated: { from: number; to: number },
  now: () => Date,
): Promise<{ tenantId: string; created: boolean }> {
  const [existing] = await tx.select({ id: tenant.id }).from(tenant).where(eq(tenant.primary, true));
  if (existing) {
    if (migrated.from !== migrated.to) await tx.update(tenant).set({ schemaVersion: migrated.to });
    return { tenantId: existing.id, created: false };
  }
  const [data] = await tx.execute<{ held: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM ${tenant})
      OR EXISTS (SELECT 1 FROM ${principals})
      OR EXISTS (SELECT 1 FROM ${sessions})
      OR EXISTS (SELECT 1 FROM ${vaults})
      OR EXISTS (SELECT 1 FROM ${signingKeys}) AS held`);
  if (data?.held)
    throw openError(
      "envelope-invalid",
      "The Tenant row is missing from a database that holds a Tenant's data: restore it from a backup",
    );
  const tenantId = create.tenantId ?? newTenantId();
  if (!isTenantId(tenantId)) throw new Error(`Invalid Tenant id: ${tenantId}`);
  if (!create.name) throw new Error("A Tenant needs a name");
  const createdAt = now().toISOString();
  // Named columns only: a test opens a database with fewer migrations than this Runtime ships, whose
  // `tenant` lacks later columns (an insert of the table's every column would name them).
  await tx.execute(sql`
    INSERT INTO ${tenant} (id, name, created_at, updated_at, schema_version, "primary")
    VALUES (${tenantId}, ${create.name}, ${createdAt}, ${createdAt}, ${migrated.to}, true)`);
  return { tenantId, created: true };
}

/** Adds the principals the Tenant `tx` is scoped to is missing. */
async function ensurePrincipals(
  tx: Transaction,
  wanted: readonly InitialPrincipal[],
  now: () => Date,
): Promise<void> {
  const createdAt = now().toISOString();
  for (const principal of wanted) {
    const insert = tx.insert(principals).values({
      id: principal.id,
      role: principal.role ?? "application",
      tokenHash: principal.credentialHash,
      idempotencyKey: null,
      createdAt,
    });
    if (principal.replace)
      // The bootstrap key or Studio's: a principal of the same role takes the current key.
      await insert.onConflictDoUpdate({
        target: [principals.id, principals.tenantId],
        set: { tokenHash: principal.credentialHash, createdAt },
        setWhere: and(
          eq(principals.role, principal.role ?? "application"),
          ne(principals.tokenHash, principal.credentialHash),
        ),
      });
    // A principal with this id or this key already exists: it is kept as it is.
    else await insert.onConflictDoNothing();
  }
}

// ---------------------------------------------------------------------------
// Hosted Tenants: the database's other Tenants, created through the Management API.

/** A Tenant to create beside the Host's own. */
export interface HostedTenantCreation {
  /** Default: a new id (`newTenantId()`). */
  tenantId?: string;
  name: string;
  /** Its first principals: the keys its owner is given. */
  principals: readonly InitialPrincipal[];
  now?: () => Date;
}

/** Thrown by `createHostedTenant` when the id is taken. */
export class TenantExistsError extends Error {
  constructor(readonly tenantId: string) {
    super(`Tenant ${tenantId} exists`);
    this.name = "TenantExistsError";
  }
}

/** Creates a hosted Tenant and its first principals, in one transaction. Returns its envelope. */
export async function createHostedTenant(
  pool: Sql,
  create: HostedTenantCreation,
): Promise<TenantEnvelope> {
  const db = database(pool);
  const tenantId = create.tenantId ?? newTenantId();
  if (!isTenantId(tenantId)) throw new Error(`Invalid Tenant id: ${tenantId}`);
  if (!create.name) throw new Error("A Tenant needs a name");
  const now = create.now ?? (() => new Date());
  const createdAt = now().toISOString();
  try {
    return await db.transaction(async (tx) => {
      await scopeTo(db, tx, tenantId);
      const inserted = await tx
        .insert(tenant)
        .values({
          id: tenantId,
          name: create.name,
          createdAt,
          updatedAt: createdAt,
          schemaVersion: expectedSchemaVersion(),
        })
        .onConflictDoNothing()
        .returning({ id: tenant.id });
      if (inserted.length === 0) throw new TenantExistsError(tenantId);
      await ensurePrincipals(tx, create.principals, now);
      return (await envelopeIn(tx, tenantId))!;
    });
  } catch (error) {
    throw driverError(error);
  }
}

/** Every Tenant's envelope, the Host's own first, then by id. */
export async function listTenants(
  pool: Sql | Database,
): Promise<(TenantEnvelope & { primary: boolean; turnsRefused: string | null })[]> {
  const db = typeof pool === "function" ? database(pool) : pool;
  const rows = await inTenant(db, ALL_TENANTS, (tx) =>
    tx
      .select({ ...ENVELOPE, primary: tenant.primary, turnsRefused: tenant.turnsRefused })
      .from(tenant)
      .orderBy(desc(tenant.primary), asc(tenant.id)),
  ).catch((error: unknown) => {
    throw driverError(error);
  });
  return rows.map(({ primary, turnsRefused, ...row }) => ({ ...envelopeOf(row), primary, turnsRefused }));
}

/**
 * Refuses hosted Tenant `tenantId` new turns, saying why (`reason`), or allows them again
 * (`null`). False when there is no such hosted Tenant. Turn starts read it in their transaction
 * (`Tx.turnsRefused`), so it holds from the next one on every process.
 */
export async function setTurnsRefused(pool: Sql, tenantId: string, reason: string | null): Promise<boolean> {
  const db = database(pool);
  try {
    const rows = await inTenant(db, tenantId, (tx) =>
      tx
        .update(tenant)
        .set({ turnsRefused: reason, updatedAt: new Date().toISOString() })
        .where(and(eq(tenant.id, tenantId), eq(tenant.primary, false)))
        .returning({ id: tenant.id }),
    );
    return rows.length > 0;
  } catch (error) {
    throw driverError(error);
  }
}

/**
 * Opens the Session Store of hosted Tenant `tenantId`; undefined when the database has no such
 * Tenant, or it is the Host's own (which `openTenantDatabase` opens).
 */
export async function openHostedTenant(
  options: { sql: Sql; tenantId: string; now?: () => Date; onError?: (error: unknown) => void },
): Promise<{ store: SessionStore; envelope: TenantEnvelope } | undefined> {
  const db = database(options.sql);
  const row = await inTenant(db, options.tenantId, (tx) =>
    tx.select({ ...ENVELOPE, primary: tenant.primary }).from(tenant).where(eq(tenant.id, options.tenantId)),
  ).catch((error: unknown) => {
    throw driverError(error);
  });
  const [found] = row;
  if (!found || found.primary) return undefined;
  const { primary: _primary, ...envelopeRow } = found;
  const envelope = envelopeOf(envelopeRow);
  const store = createPostgresSessionStore({
    sql: options.sql,
    tenantId: envelope.id,
    ...(options.now ? { now: options.now } : {}),
    ...(options.onError ? { onError: options.onError } : {}),
  });
  return { store, envelope };
}

/**
 * Deletes hosted Tenant `tenantId` and every row it has, in one transaction: each Tenant table
 * is emptied of that Tenant's rows (row-level security keeps the statement to them). The Host's
 * own Tenant is never deleted. Returns whether there was one.
 */
export async function deleteHostedTenant(pool: Sql, tenantId: string): Promise<boolean> {
  const db = database(pool);
  try {
    return await db.transaction(async (tx) => {
      await scopeTo(db, tx, tenantId);
      const [row] = await tx.select({ primary: tenant.primary }).from(tenant).where(eq(tenant.id, tenantId));
      if (!row || row.primary) return false;
      for (const table of TENANT_TABLES) await tx.delete(table);
      await tx.delete(tenant).where(eq(tenant.id, tenantId));
      return true;
    });
  } catch (error) {
    throw driverError(error);
  }
}
