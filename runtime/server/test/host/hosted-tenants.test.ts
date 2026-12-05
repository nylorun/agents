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

  it("take only the Host's own management key, and are not there unless creation is on", async () => {
    const host = await startHost();
    expect((await send(host.url, "POST", "/v1/tenants", headers(host.applicationKey), { name: "x" })).status).toBe(403);
    expect((await send(host.url, "POST", "/v1/tenants", headers(host.managementKey), { name: "x", id: "nope" })).status).toBe(400);
    const off = await startHost(false);
    expect((await send(off.url, "GET", "/v1/tenants", headers(off.managementKey))).status).toBe(404);
    expect((await send(off.url, "POST", "/v1/tenants", headers(off.managementKey), { name: "x" })).status).toBe(404);
  });
});
