/**
 * Hosted Tenants (`NYLORUN_TENANT_CREATION=on`, `/v1/tenants`): the Host's own Tenant's
 * management key creates Tenants in the same database, each given its own management and
 * application keys. A request reaches one by naming it (`Nylorun-Tenant`) with one of its own
 * keys: no key of one Tenant authenticates in another, and each Tenant sees only its own Agents
 * and sessions. A deleted Tenant answers nothing and its rows are gone.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL_HEADER, PROTOCOL_VERSION, TENANT_HEADER } from "@nylorun/core/compatibility";
import { Agent } from "@nylorun/core/define";
import { startEphemeralRuntime } from "../../src/tenant/ephemeral.js";
import { deploy, openSession } from "../support/agents.js";
import { isolatedTestDatabase } from "../support/store.js";

const open: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close().catch(() => undefined);
});

async function startHost(tenantCreation = true) {
  const hostRoot = await mkdtemp(join(tmpdir(), "nylorun-hosted-"));
  const database = await isolatedTestDatabase();
  const runtime = await startEphemeralRuntime({ hostRoot, retainRoot: true, database: database.sql, tenantCreation });
  open.push(
    () => rm(hostRoot, { recursive: true, force: true }),
    database.drop,
    () => runtime.close(),
  );
  return runtime;
}

function headers(key: string, tenant?: string): Record<string, string> {
  return {
    authorization: `Bearer ${key}`,
    [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
    "content-type": "application/json",
    ...(tenant === undefined ? {} : { [TENANT_HEADER]: tenant }),
  };
}

async function send(url: string, method: string, path: string, h: Record<string, string>, body?: unknown) {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: h,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : undefined) as Record<string, any> };
}

async function settled(url: string, h: Record<string, string>, sessionId: string): Promise<string> {
  for (let attempt = 0; attempt < 1600; attempt += 1) {
    const view = await send(url, "GET", `/v1/sessions/${sessionId}`, h);
    if (["completed", "failed", "cancelled"].includes(view.body?.status)) return view.body.status;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`session ${sessionId} did not settle`);
}

const bot = Agent({ id: "bot", name: "Bot" }).instructions("Answer.").build();

describe("hosted Tenants", () => {
  it("are created with their own keys, and keep their Agents and sessions to themselves", async () => {
    const host = await startHost();
    const created = await send(host.url, "POST", "/v1/tenants", headers(host.managementKey), { name: "org-one" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { tenant, keys } = created.body as { tenant: { id: string; name: string }; keys: { management: string; application: string } };
    expect(tenant.name).toBe("org-one");
    expect(tenant.id).toMatch(/^tn_/);
    expect(keys.management).toMatch(/^[0-9a-f]{64}$/);
    expect(keys.application).toMatch(/^[0-9a-f]{64}$/);

    const listed = await send(host.url, "GET", "/v1/tenants", headers(host.managementKey));
    expect(listed.body.tenants.map((t: { id: string }) => t.id)).toEqual([tenant.id]);
    expect((await send(host.url, "GET", `/v1/tenants/${tenant.id}`, headers(host.managementKey))).body.name).toBe("org-one");

    // The same Agent id in both Tenants, and a session in each.
    const own = headers(host.applicationKey);
    const theirs = headers(keys.application, tenant.id);
    await deploy(host.url, own, bot);
    await deploy(host.url, theirs, bot);
    expect((await openSession(host.url, theirs, "s1", { agent: "bot", ownerUserId: "app:ada" })).status).toBe(200);
    const turn = await send(host.url, "POST", "/v1/sessions/s1/commands", theirs, {
      type: "message",
      requestId: "m1",
      idempotencyKey: "m1",
      content: "go",
    });
    expect(turn.status, JSON.stringify(turn.body)).toBeLessThan(300);
    expect(await settled(host.url, theirs, "s1")).toBe("completed");
    // The Host's own Tenant has no session s1; the hosted one's list has only its own.
    expect((await send(host.url, "GET", "/v1/sessions/s1", own)).status).toBe(404);
    const sessions = await send(host.url, "GET", "/v1/sessions", theirs);
    expect(sessions.body.sessions.map((s: { id: string }) => s.id)).toEqual(["s1"]);

    // No key of one Tenant authenticates in another.
    expect((await send(host.url, "GET", "/v1/agents", headers(host.applicationKey, tenant.id))).status).toBe(401);
    expect((await send(host.url, "GET", "/v1/agents", headers(keys.application))).status).toBe(401);
    // A hosted Tenant administers no Tenants, and its management key is its own.
    expect((await send(host.url, "GET", "/v1/tenants", headers(keys.management, tenant.id))).status).toBe(404);
    expect((await send(host.url, "GET", "/v1/tenant/keys", headers(keys.management, tenant.id))).status).toBe(200);
    // Naming an unknown Tenant, or every Tenant, reaches none.
    for (const named of ["tn_0123456789abcdefghjkmnpqrs", "*"])
      expect((await send(host.url, "GET", "/v1/agents", headers(keys.application, named))).status).toBe(404);

    // Deleted: it answers nothing, and the Host's own Tenant is untouched.
    const deleted = await send(host.url, "DELETE", `/v1/tenants/${tenant.id}`, headers(host.managementKey));
    expect(deleted.body).toEqual({ id: tenant.id, deleted: true });
    expect((await send(host.url, "GET", "/v1/agents", theirs)).status).toBe(404);
    expect((await send(host.url, "GET", "/v1/tenants", headers(host.managementKey))).body.tenants).toEqual([]);
    expect((await send(host.url, "GET", "/v1/agents/bot", own)).status).toBe(200);
  });

  it("export every Tenant's turn ends with their active time, and keep them after a session's delete", async () => {
    const host = await startHost();
    const created = await send(host.url, "POST", "/v1/tenants", headers(host.managementKey), { name: "org-two" });
    const { tenant, keys } = created.body as { tenant: { id: string; turnsRefused: string | null }; keys: { management: string; application: string } };
    expect(tenant.turnsRefused).toBeNull();
    const theirs = headers(keys.application, tenant.id);
    await deploy(host.url, theirs, bot);
    expect((await openSession(host.url, theirs, "s1", { agent: "bot", ownerUserId: "app:ada" })).status).toBe(200);
    await send(host.url, "POST", "/v1/sessions/s1/commands", theirs, { type: "message", requestId: "m1", idempotencyKey: "m1", content: "go" });
    expect(await settled(host.url, theirs, "s1")).toBe("completed");

    // The session read says what its turns used, without a replay.
    const view = await send(host.url, "GET", "/v1/sessions/s1", theirs);
    expect(view.body.usage).toEqual({ turns: 1, activeMs: expect.any(Number) });

    // The Host reads every Tenant's turn ends with one cursor; each names its Tenant.
    let page: Record<string, any> = { events: [] };
    for (let attempt = 0; attempt < 200 && page.events.length === 0; attempt += 1) {
      page = (await send(host.url, "GET", "/v1/tenants/turn-ends", headers(host.managementKey))).body;
      if (page.events.length === 0) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(page.events).toHaveLength(1);
    const [end] = page.events;
    expect(end).toMatchObject({ type: "turn.completed", tenantId: tenant.id, sessionId: "s1" });
    expect(end.payload.activeMs).toBe(end.payload.durationMs - end.payload.pausedMs);
    expect(end.payload.activeMs).toBe(view.body.usage.activeMs);
    // Nothing after the cursor, which stays where it was.
    const next = (await send(host.url, "GET", `/v1/tenants/turn-ends?after=${page.next}`, headers(host.managementKey))).body;
    expect(next).toMatchObject({ events: [], next: page.next, caughtUp: true });
    // The Tenant's own export has it too; a hosted Tenant reads no Host-wide export.
    const own = await send(host.url, "GET", "/v1/tenant/turn-ends", headers(keys.management, tenant.id));
    expect(own.body.events.map((e: { eventId: string }) => e.eventId)).toEqual([end.eventId]);
    expect((await send(host.url, "GET", "/v1/tenants/turn-ends", headers(keys.management, tenant.id))).status).toBe(404);
    // A cursor of one export is refused by the other.
    expect((await send(host.url, "GET", `/v1/tenant/turn-ends?after=${page.next}`, headers(keys.management, tenant.id))).status).toBe(400);

    // Deleting the session keeps its turn end for the export.
    expect((await send(host.url, "DELETE", "/v1/sessions/s1", theirs)).status).toBe(200);
    expect((await send(host.url, "GET", "/v1/sessions/s1", theirs)).status).toBe(404);
    const after = await send(host.url, "GET", "/v1/tenants/turn-ends", headers(host.managementKey));
    expect(after.body.events.map((e: { eventId: string }) => e.eventId)).toEqual([end.eventId]);
  });

  it("start no turn while the Host refuses them, and start them again once it allows them", async () => {
    const host = await startHost();
    const created = await send(host.url, "POST", "/v1/tenants", headers(host.managementKey), { name: "org-three" });
    const { tenant, keys } = created.body as { tenant: { id: string }; keys: { management: string; application: string } };
    const theirs = headers(keys.application, tenant.id);
    await deploy(host.url, theirs, bot);
    expect((await openSession(host.url, theirs, "s1", { agent: "bot", ownerUserId: "app:ada" })).status).toBe(200);

    // Only the Host refuses: not the Tenant's own management key.
    const reason = "This organization is out of credits.";
    expect((await send(host.url, "PATCH", `/v1/tenants/${tenant.id}`, headers(keys.management, tenant.id), { turnsRefused: reason })).status).toBe(404);
    const refused = await send(host.url, "PATCH", `/v1/tenants/${tenant.id}`, headers(host.managementKey), { turnsRefused: reason });
    expect(refused.body).toMatchObject({ id: tenant.id, turnsRefused: reason });
    expect((await send(host.url, "GET", `/v1/tenants/${tenant.id}`, headers(host.managementKey))).body.turnsRefused).toBe(reason);

    const message = (id: string) =>
      send(host.url, "POST", "/v1/sessions/s1/commands", theirs, { type: "message", requestId: id, idempotencyKey: id, content: "go" });
    const blocked = await message("m1");
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(402);
    expect(JSON.stringify(blocked.body)).toContain("turns_refused");
    expect(JSON.stringify(blocked.body)).toContain(reason);

    const allowed = await send(host.url, "PATCH", `/v1/tenants/${tenant.id}`, headers(host.managementKey), { turnsRefused: null });
    expect(allowed.body.turnsRefused).toBeNull();
    expect((await message("m2")).status).toBeLessThan(300);
    expect(await settled(host.url, theirs, "s1")).toBe("completed");
    expect((await send(host.url, "PATCH", "/v1/tenants/tn_0123456789abcdefghjkmnpqrs", headers(host.managementKey), { turnsRefused: null })).status).toBe(404);
  });

  it("take only the Host's own management key, and are not there unless creation is on", async () => {
    const host = await startHost();
    expect((await send(host.url, "POST", "/v1/tenants", headers(host.applicationKey), { name: "x" })).status).toBe(403);
    expect((await send(host.url, "POST", "/v1/tenants", headers(host.managementKey), { name: "x", id: "nope" })).status).toBe(400);
    const off = await startHost(false);
    expect((await send(off.url, "GET", "/v1/tenants", headers(off.managementKey))).status).toBe(404);
    expect((await send(off.url, "POST", "/v1/tenants", headers(off.managementKey), { name: "x" })).status).toBe(404);
  });
});
