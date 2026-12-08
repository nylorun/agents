import { and, asc, eq, gt, gte, inArray, lt, sql as sql_ } from "drizzle-orm";
import { currentEvent, storedEventTypes, type LiveEvent } from "@nylorun/core/contracts";
import type { Sql } from "postgres";
import type { LogHead, RecordReader, RecordRow } from "../../streams/relay/types.js";
import { ALL_TENANTS, database, driverError, inTenant, type Transaction } from "./db.js";
import { sessionEvents, sessionLogHeads, tenant } from "./schema.js";

/**
 * Reads the record back for the stream relay: a session's rows to
 * refill a gap in S2, every log head to reconcile after a fresh slot, and a Tenant's current
 * basin generation to tell obsolete rows apart. The trace projector reads a turn's start
 * (`createPostgresTurnMessages`).
 *
 * The record keeps each row's Tenant (`tenant_id`). A reader made for one Tenant (`tenantId`, a
 * store's `record()`) reads nothing for any other id; one made without reads every Tenant's, as
 * the Host's relay does. Each read is a transaction scoped to the Tenant it reads
 * (`inTenant`), heads to all of them.
 */
export function createPostgresRecordReader(
  sql: Sql,
  options: { tenantId?: string } = {},
): RecordReader {
  const own = options.tenantId;
  const db = database(sql);
  const read = <T>(tenantId: string, query: (tx: Transaction) => PromiseLike<T>): Promise<T> =>
    inTenant(db, tenantId, async (tx) => query(tx)).catch((error: unknown) => {
      throw driverError(error);
    });
  return {
    async readRange(tenantId, sessionId, from, to) {
      if (own !== undefined && tenantId !== own) return [];
      const rows = await read(tenantId, (tx) =>
        tx
          .select({
            seq: sessionEvents.seq,
            generation: sessionEvents.generation,
            body: sessionEvents.body,
          })
          .from(sessionEvents)
          .where(
            and(
              eq(sessionEvents.tenantId, tenantId),
              eq(sessionEvents.sessionId, sessionId),
              gte(sessionEvents.seq, from),
              lt(sessionEvents.seq, to),
            ),
          )
          .orderBy(asc(sessionEvents.seq)),
      );
      return rows.map((row): RecordRow => ({ tenantId, sessionId, ...row }));
    },

    async heads(after, limit) {
      // Heads are ordered by (Tenant, session).
      if (own !== undefined && after && after.tenantId > own) return [];
      const rows = await read(own ?? ALL_TENANTS, (tx) =>
        tx
          .select({
            tenantId: sessionLogHeads.tenantId,
            sessionId: sessionLogHeads.sessionId,
            generation: sessionLogHeads.generation,
            head: sessionLogHeads.head,
          })
          .from(sessionLogHeads)
          .where(
            and(
              gt(sessionLogHeads.head, 0),
              own === undefined ? undefined : eq(sessionLogHeads.tenantId, own),
              after === undefined
                ? undefined
                : sql_`(${sessionLogHeads.tenantId}, ${sessionLogHeads.sessionId}) > (${after.tenantId}, ${after.sessionId})`,
            ),
          )
          .orderBy(asc(sessionLogHeads.tenantId), asc(sessionLogHeads.sessionId))
          .limit(limit),
      );
      return rows.map((row): LogHead => ({ ...row }));
    },

    async hasSession(tenantId, sessionId) {
      if (own !== undefined && tenantId !== own) return false;
      const [row] = await read(tenantId, (tx) =>
        tx
          .select({ head: sessionLogHeads.head })
          .from(sessionLogHeads)
          .where(and(eq(sessionLogHeads.tenantId, tenantId), eq(sessionLogHeads.sessionId, sessionId))),
      );
      return row !== undefined;
    },

    async generation(tenantId) {
      if (own !== undefined && tenantId !== own) return undefined;
      const [row] = await read(tenantId, (tx) =>
        tx.select({ generation: tenant.basinGeneration }).from(tenant).where(eq(tenant.id, tenantId)),
      );
      // A Tenant whose row is not written yet is at generation 0.
      return row?.generation ?? 0;
    },
  };
}

/**
 * The trace projector's read of a turn's start: the `message.user` (or protocol 19's
 * `command.message`) that started turn
 * `turnId` of `sessionId`, or undefined when the log has none. One session's rows, filtered on
 * the turn id in the event (the record has no turn column; no index yet).
 */
export function createPostgresTurnMessages(
  sql: Sql,
): (tenantId: string, sessionId: string, turnId: string) => Promise<LiveEvent | undefined> {
  const db = database(sql);
  return async (tenantId, sessionId, turnId) => {
    const [row] = await inTenant(db, tenantId, (tx) => tx
      .select({ body: sessionEvents.body })
      .from(sessionEvents)
      .where(
        and(
          eq(sessionEvents.sessionId, sessionId),
          inArray(sessionEvents.type, storedEventTypes(["message.user"])),
          sql_`${sessionEvents.body}->>'turnId' = ${turnId}`,
        ),
      )
      .orderBy(asc(sessionEvents.seq))
      .limit(1))
      .catch((error: unknown) => {
        throw driverError(error);
      });
    return row ? currentEvent(row.body as LiveEvent) : undefined;
  };
}
