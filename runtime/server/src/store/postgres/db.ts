/**
 * Drizzle on the Tenant database's pool: `drizzle-orm/postgres-js` over
 * the postgres.js pool `connect.ts` opens, with the snake_case column names `schema.ts`
 * defines. One Drizzle instance per pool.
 *
 * Drizzle hands timestamps to its own column types: on the pool it is given, postgres.js stops
 * parsing date and time values, so a raw query on that pool reads a `timestamptz` as text.
 */
import { DrizzleQueryError, sql as query } from "drizzle-orm";
import {
  drizzle,
  type PostgresJsDatabase,
  type PostgresJsQueryResultHKT,
} from "drizzle-orm/postgres-js";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { Sql } from "postgres";

export type Database = PostgresJsDatabase<Record<string, never>>;

/** A database or one of its transactions: anything a query can run on. */
export type Queryable = PgDatabase<PostgresJsQueryResultHKT, Record<string, never>>;

/** A transaction of `Database` (`db.transaction`). */
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const databases = new WeakMap<Sql, Database>();

/** The Drizzle database on `sql`. */
export function database(sql: Sql): Database {
  let db = databases.get(sql);
  if (!db) {
    db = drizzle({ client: sql, casing: "snake_case" });
    databases.set(sql, db);
  }
  return db;
}

/**
 * The driver's error behind a Drizzle query error. Drizzle wraps every failed query in a
 * `DrizzleQueryError` whose message holds the query and its parameters (secrets among them);
 * the store surfaces the postgres.js error with its SQLSTATE `code`, as callers expect.
 */
export function driverError(error: unknown): unknown {
  return error instanceof DrizzleQueryError && error.cause !== undefined ? error.cause : error;
}

/** Names every Tenant: the Host's own reads across them (`scopeTo(tx, ALL_TENANTS)`). */
export const ALL_TENANTS = "*";

/** The role a login that bypasses row-level security runs Tenant statements as (migration 0054). */
export const TENANT_ROLE = "nylorun_tenant";

/**
 * Scopes transaction `tx` to Tenant `tenantId` (or `ALL_TENANTS`) until it ends: its statements
 * read and write that Tenant's rows only (row-level security, migration 0054), and its inserts
 * take that id. A login that bypasses row-level security, as a superuser does, runs them as
 * `TENANT_ROLE`, which does not, once the database has that role (migration 0054). Decided on the
 * transaction's own connection, so a migration in the same transaction counts.
 */
export async function scopeTo(_db: Queryable, tx: Queryable, tenantId: string): Promise<void> {
  if (tenantId === "") throw new Error("A transaction is scoped to a Tenant id, never to the empty one");
  await tx.execute(query`
    SELECT set_config('nylorun.tenant_id', ${tenantId}, true),
      CASE WHEN (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)
          AND CASE WHEN to_regrole(${TENANT_ROLE}) IS NULL THEN false
            ELSE has_schema_privilege(${TENANT_ROLE}, 'nylorun', 'USAGE') END
        THEN set_config('role', ${TENANT_ROLE}, true) END`);
}

/** Runs `fn` in a transaction of `db` scoped to `tenantId` (`scopeTo`). */
export function inTenant<T>(
  db: Database,
  tenantId: string,
  fn: (tx: Transaction) => Promise<T>,
  config?: Parameters<Database["transaction"]>[1],
): Promise<T> {
  return db.transaction(async (tx) => {
    await scopeTo(db, tx, tenantId);
    return fn(tx);
  }, config);
}
