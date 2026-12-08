/**
 * The Host's hosted Tenants: the database's Tenants other than its own (`tenant.primary`),
 * created through the Management API when the Host allows it (`NYLORUN_TENANT_CREATION=on`).
 *
 * Each is opened as the Host's own is (`openTenantRuntime` on a store scoped to it), on first use
 * and, once the Host's own Tenant is open, all of them: their sweeps and timers then run without a
 * request. One open at a time per Tenant; an open that fails is retried by the next use. A deleted
 * Tenant is closed, then its rows are deleted.
 */
import { isTenantId } from "@nylorun/core/compatibility";
import type { TenantEnvelope, TurnEndsExport } from "@nylorun/core/contracts";
import { mintBearerToken, hashToken } from "../core/bearer.js";
import type { PostgresClient } from "../store/postgres/connect.js";
import {
  createHostedTenant,
  deleteHostedTenant,
  listTenants,
  openHostedTenant,
  setTurnsRefused,
  TenantExistsError,
} from "../store/postgres/tenant.js";
import { createPostgresReadStore } from "../store/postgres/reads.js";
import { createPostgresReadClient } from "../store/postgres/connect.js";
import { database, ALL_TENANTS } from "../store/postgres/db.js";
import { exportTurnEnds } from "../store/postgres/turn-ends.js";
import { mkdirSync } from "node:fs";
import type { Logger, OpenTenantRuntime, TenantConfig, TenantHandle } from "./types.js";

export { TenantExistsError };

/** The keys a new hosted Tenant is given, each shown this once. */
export interface HostedTenantKeys {
  /** Its management key (principal `owner`): the Management API. */
  readonly management: string;
  /** Its application key (principal `backend`): the Runtime API. */
  readonly application: string;
}

export interface HostedTenants {
  /** The open hosted Tenant `tenantId`, opening it; undefined when there is no such Tenant. */
  resolve(tenantId: string): Promise<TenantHandle | undefined>;
  /** The ids of the hosted Tenants open now. */
  open(): readonly string[];
  /** Every hosted Tenant of the database, by id. */
  list(): Promise<HostedTenantView[]>;
  /** One hosted Tenant's envelope, or undefined. */
  get(tenantId: string): Promise<HostedTenantView | undefined>;
  /**
   * Refuses hosted Tenant `tenantId` new turns, saying why, or allows them again (`null`).
   * Undefined when there is no such Tenant.
   */
  refuseTurns(tenantId: string, reason: string | null): Promise<HostedTenantView | undefined>;
  /** Creates a hosted Tenant with its two keys, and opens it. Rejects with `TenantExistsError`. */
  create(input: { tenantId?: string; name: string }): Promise<{ envelope: TenantEnvelope; keys: HostedTenantKeys }>;
  /** Closes and deletes hosted Tenant `tenantId` with every row it has; false when there is none. */
  delete(tenantId: string): Promise<boolean>;
  /**
   * The turn ends of every Tenant of the database, the Host's own among them, in safe
   * transaction order (`store/postgres/turn-ends.ts`): an operator meters them with one cursor.
   */
  turnEnds(after: string | undefined, limit: number): Promise<TurnEndsExport>;
  /** Opens every hosted Tenant of the database (after the Host's own is open). */
  openAll(): Promise<void>;
  close(): Promise<void>;
}

/** A hosted Tenant's envelope, and why it starts no new turn (null while it may). */
export type HostedTenantView = TenantEnvelope & { turnsRefused: string | null };

export interface HostedTenantsOptions {
  hostRoot: string;
  sql: PostgresClient;
  openRuntime: OpenTenantRuntime;
  configFor: (tenantId: string) => TenantConfig;
  logger: Logger;
}

/** The principal ids of a hosted Tenant's first keys. */
export const HOSTED_MANAGEMENT_KEY = "owner";
export const HOSTED_APPLICATION_KEY = "backend";

export function createHostedTenants(options: HostedTenantsOptions): HostedTenants {
  const { logger } = options;
  const handles = new Map<string, TenantHandle>();
  const opening = new Map<string, Promise<TenantHandle | undefined>>();
  let closed = false;

  async function openOne(tenantId: string): Promise<TenantHandle | undefined> {
    const opened = await openHostedTenant({
      sql: options.sql,
      tenantId,
      onError: (error) =>
        logger.error("post-commit step failed", {
          tenantId,
          message: error instanceof Error ? error.message : String(error),
        }),
    });
    if (!opened) return undefined;
    const { store, envelope } = opened;
    let reads: ReturnType<typeof createPostgresReadStore> | undefined;
    try {
      reads = createPostgresReadStore(options.sql, tenantId);
      const config = options.configFor(tenantId);
      mkdirSync(config.paths.root, { recursive: true, mode: 0o700 });
      return await options.openRuntime(config, { store, envelope, reads });
    } catch (error) {
      await reads?.close().catch(() => undefined);
      await store.close().catch(() => undefined);
      throw error;
    }
  }

  async function resolve(tenantId: string): Promise<TenantHandle | undefined> {
    // A client names the Tenant: anything but a Tenant id (`*` names every Tenant) is none.
    if (closed || !isTenantId(tenantId)) return undefined;
    const known = handles.get(tenantId);
    if (known) return known;
    let pending = opening.get(tenantId);
    if (!pending) {
      pending = openOne(tenantId)
        .then(async (handle) => {
          if (handle && closed) {
            await handle.close().catch(() => undefined);
            return undefined;
          }
          if (handle) {
            handles.set(tenantId, handle);
            logger.info("tenant opened", { tenantId, hosted: true });
          }
          return handle;
        })
        .finally(() => opening.delete(tenantId));
      opening.set(tenantId, pending);
    }
    return pending;
  }

  /** The pool `turnEnds` reads with. */
  let readPool: PostgresClient | undefined;

  return {
    resolve,

    open: () => [...handles.keys()],

    async list() {
      return (await listTenants(options.sql)).filter((tenant) => !tenant.primary).map(({ primary: _p, ...envelope }) => envelope);
    },

    async get(tenantId) {
      const found = (await listTenants(options.sql)).find((tenant) => tenant.id === tenantId && !tenant.primary);
      if (!found) return undefined;
      const { primary: _p, ...envelope } = found;
      return envelope;
    },

    async refuseTurns(tenantId, reason) {
      if (!(await setTurnsRefused(options.sql, tenantId, reason))) return undefined;
      logger.info(reason === null ? "tenant turns allowed" : "tenant turns refused", { tenantId, hosted: true });
      return this.get(tenantId);
    },

    async create(input) {
      const keys = { management: mintBearerToken(), application: mintBearerToken() };
      const envelope = await createHostedTenant(options.sql, {
        ...(input.tenantId ? { tenantId: input.tenantId } : {}),
        name: input.name,
        principals: [
          { id: HOSTED_MANAGEMENT_KEY, role: "management", credentialHash: hashToken(keys.management) },
          { id: HOSTED_APPLICATION_KEY, role: "application", credentialHash: hashToken(keys.application) },
        ],
      });
      logger.info("tenant created", { tenantId: envelope.id, name: envelope.name, hosted: true });
      await resolve(envelope.id);
      return { envelope, keys };
    },

    async delete(tenantId) {
      await opening.get(tenantId)?.catch(() => undefined);
      const handle = handles.get(tenantId);
      handles.delete(tenantId);
      if (handle) {
        await handle.drain("cancel").catch(() => undefined);
        await handle.close().catch(() => undefined);
      }
      const deleted = await deleteHostedTenant(options.sql, tenantId);
      if (deleted) logger.info("tenant deleted", { tenantId, hosted: true });
      return deleted;
    },

    async turnEnds(after, limit) {
      // A read-only pool of its own, as each Tenant's reads have, opened on first use.
      readPool ??= createPostgresReadClient(options.sql);
      return exportTurnEnds(database(readPool), ALL_TENANTS, after, limit);
    },

    async openAll() {
      for (const tenant of await listTenants(options.sql)) {
        if (tenant.primary || closed) continue;
        await resolve(tenant.id).catch((error: unknown) =>
          logger.warn("tenant not opened", {
            tenantId: tenant.id,
            hosted: true,
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    },

    async close() {
      closed = true;
      await Promise.allSettled([...opening.values()]);
      const open = [...handles.values()];
      handles.clear();
      await Promise.allSettled(open.map((handle) => handle.close()));
      await readPool?.end({ timeout: 5 }).catch(() => undefined);
    },
  };
}

