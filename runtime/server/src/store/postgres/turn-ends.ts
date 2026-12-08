/**
 * The turn-end export: the session events that ended a turn (`TURN_END_TYPES`), which carry the
 * time it worked (`activeMs`, `tenant/turn-timing.ts`), in the order their transactions
 * committed. Only rows below every transaction still running are read (`pg_snapshot_xmin`), as
 * the model call export does, so an event that commits later never sorts before one a reader
 * already passed. The partial index `session_events_turn_ends` (migration 0060) serves it.
 *
 * One Tenant's (`GET /v1/tenant/turn-ends`) or, scoped to `ALL_TENANTS`, every Tenant's of the
 * database (the Host's `GET /v1/tenants/turn-ends`): an operator meters every hosted Tenant with
 * one cursor instead of one per Tenant.
 */
import { and, asc, inArray, isNotNull, sql } from "drizzle-orm";
import type { LiveEvent, TurnEndsExport } from "@nylorun/core/contracts";
import { readCursor } from "../../reads/cursor.js";
import { fail } from "../../tenant/http.js";
import { driverError, inTenant, type Database } from "./db.js";
import { sessionEvents, TURN_END_TYPES } from "./schema.js";

const MAX_XID8 = 18446744073709551615n;

/** A page of turn ends after cursor `after`, at most `limit`, in `scope` (a Tenant or `ALL_TENANTS`). */
export async function exportTurnEnds(
  db: Database,
  scope: string,
  after: string | undefined,
  limit: number,
): Promise<TurnEndsExport> {
  const cursor = readCursor(scope, "turn-ends", {});
  // A cursor holds at most three keys: the row's Tenant and session share one, `<tenant>/<session>`
  // (a Tenant id has no `/`).
  const key = cursor.decode(after);
  const slash = key?.[1]?.indexOf("/") ?? -1;
  if (
    key &&
    (key.length !== 3 ||
      key[0] === null ||
      !/^\d+$/.test(key[0]) ||
      BigInt(key[0]) > MAX_XID8 ||
      slash < 1 ||
      key[2] === null ||
      !/^\d+$/.test(key[2]))
  )
    fail(400, "Invalid export cursor", { code: "cursor_invalid" });
  const position = key
    ? { txid: key[0]!, tenantId: key[1]!.slice(0, slash), sessionId: key[1]!.slice(slash + 1), seq: Number(key[2]) }
    : undefined;
  try {
    const rows = await inTenant(
      db,
      scope,
      (tx) =>
        tx
          .select({
            body: sessionEvents.body,
            txid: sessionEvents.txid,
            tenantId: sessionEvents.tenantId,
            sessionId: sessionEvents.sessionId,
            seq: sessionEvents.seq,
          })
          .from(sessionEvents)
          .where(
            and(
              isNotNull(sessionEvents.txid),
              inArray(sessionEvents.type, [...TURN_END_TYPES]),
              sql`${sessionEvents.txid} < pg_snapshot_xmin(pg_current_snapshot())`,
              position
                ? sql`(${sessionEvents.txid}, ${sessionEvents.tenantId}, ${sessionEvents.sessionId}, ${sessionEvents.seq}) > (${position.txid}::xid8, ${position.tenantId}, ${position.sessionId}, ${position.seq})`
                : undefined,
            ),
          )
          .orderBy(asc(sessionEvents.txid), asc(sessionEvents.tenantId), asc(sessionEvents.sessionId), asc(sessionEvents.seq))
          .limit(limit + 1),
      { accessMode: "read only" },
    );
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      events: items.map((row) => row.body as LiveEvent),
      next: last ? cursor.encode([last.txid!, `${last.tenantId}/${last.sessionId}`, String(last.seq)]) : (after ?? null),
      caughtUp: rows.length <= limit,
      asOf: new Date().toISOString(),
    };
  } catch (error) {
    throw driverError(error);
  }
}
