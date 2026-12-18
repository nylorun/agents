/**
 * The agent a session runs, read for the credential provider (`store/postgres/session-agent.ts`):
 * the name and version of the manifest the session pinned, from its own Tenant's row only.
 */
import { afterEach, describe, expect, it } from "vitest";
import { newTenantId } from "@nylorun/core/compatibility";
import { postgresSessionAgent } from "../../src/store/postgres/session-agent.js";
import { createHostedTenant, openHostedTenant, openTenantDatabase } from "../../src/store/postgres/tenant.js";
import type { SessionStore } from "../../src/store/types.js";
import { emptyTestDatabase } from "../support/database.js";

const open: SessionStore[] = [];
afterEach(async () => {
  for (const store of open.splice(0)) await store.close();
});

describe("postgresSessionAgent", () => {
  it("reads a session's pinned agent in its own Tenant, and nothing for another Tenant's or an unknown id", async () => {
    const db = await emptyTestDatabase();
    const own = await openTenantDatabase({ sql: db.sql, create: { tenantId: newTenantId(), name: "own", principals: () => [] } });
    open.push(own.store);
    const otherId = newTenantId();
    await createHostedTenant(db.sql, { tenantId: otherId, name: "other", principals: [] });
    const other = (await openHostedTenant({ sql: db.sql, tenantId: otherId }))!;
    open.push(other.store);
    await own.store.tx((t) =>
      t.put("sessions", "a2a0123", { id: "a2a0123", agentId: "support", status: "idle", definition: { name: "support", version: 3 } }),
    );
    await own.store.tx((t) => t.put("sessions", "legacy", { id: "legacy", agentId: "old", status: "idle" }));

    const agentOf = postgresSessionAgent(db.sql);
    expect(await agentOf(own.envelope.id, "a2a0123")).toEqual({ name: "support", version: 3 });
    expect(await agentOf(otherId, "a2a0123")).toBeUndefined();
    expect(await agentOf(own.envelope.id, "legacy")).toBeUndefined();
    expect(await agentOf(own.envelope.id, "missing")).toBeUndefined();
  });
});
