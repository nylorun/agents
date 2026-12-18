/**
 * The agent a session runs: the name and version of the agent manifest it pinned, read from its
 * row in its own Tenant. The credential provider is told it with each session call, so a provider
 * can answer with the agent's own credentials for a session it never saw opened, such as one an
 * agent's A2A, MCP or AG-UI endpoint started.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { database, driverError, inTenant } from "./db.js";
import { sessions } from "./schema.js";

export interface SessionAgent {
  readonly name: string;
  readonly version: number;
}

/** Reads session `sessionId`'s agent in Tenant `tenantId`; undefined for none or no such session. */
export type SessionAgentOf = (tenantId: string, sessionId: string) => Promise<SessionAgent | undefined>;

export function postgresSessionAgent(pool: Sql): SessionAgentOf {
  const db = database(pool);
  return async (tenantId, sessionId) => {
    try {
      const rows = await inTenant(db, tenantId, (tx) =>
        tx
          .select({ name: sessions.manifestName, version: sql<string | null>`${sessions.body}::jsonb->'definition'->>'version'` })
          .from(sessions)
          .where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)))
          .limit(1),
      );
      const row = rows[0];
      const version = Number(row?.version);
      if (!row?.name || !Number.isSafeInteger(version) || version < 1) return undefined;
      return { name: row.name, version };
    } catch (error) {
      throw driverError(error);
    }
  };
}
