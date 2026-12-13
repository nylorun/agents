/**
 * Owner enforcement: two subjects on one Tenant never reach each other's sessions, nor their
 * sandboxes and secrets.
 * Another owner's resource answers exactly what a missing one does, so a subject cannot learn
 * which ids exist. Requests without `Nylorun-Subject` keep today's answers.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  createSession,
  createOwnedSession,
  settle,
  startSubjectTenant,
  type SubjectTenant,
} from "./subjects.js";

const ada = { subject: "app:ada", scopes: ["sessions:own"] } as const;
const bao = { subject: "app:bao", scopes: ["sessions:own"] } as const;

let tenant: SubjectTenant;
let adaOwned: { sessionId: string; secretName: string };

beforeAll(async () => {
  tenant = await startSubjectTenant();
  expect((await createSession(tenant, "ada-s", ada)).status).toBe(200);
  expect((await createSession(tenant, "bao-s", bao)).status).toBe(200);
  const turn = await tenant.call("POST", "/v1/sessions/ada-s/commands", {
    as: ada,
    body: { requestId: "m1", idempotencyKey: "m1", type: "message", content: "hi" },
  });
  expect(turn.status).toBe(200);
  await settle(tenant, "ada-s");
  adaOwned = await createOwnedSession(tenant, ada);
});
afterAll(async () => {
  await tenant.close();
});

const ids = (reply: { body: { sessions: { id: string }[] } }) =>
  reply.body.sessions.map((s) => s.id).sort();

it("lists only the subject's own sessions", async () => {
  expect(ids(await tenant.call("GET", "/v1/sessions", { as: ada }))).toEqual(["ada-s", "own-app-ada"]);
  expect(ids(await tenant.call("GET", "/v1/sessions", { as: bao }))).toEqual(["bao-s"]);
  expect(ids(await tenant.call("GET", "/v1/sessions"))).toEqual(["ada-s", "bao-s", "own-app-ada"]);
});

it("answers another owner's session exactly as a missing one", async () => {
  for (const suffix of ["", "/items", "/events"]) {
    const other = await tenant.call("GET", `/v1/sessions/ada-s${suffix}`, { as: bao });
    const missing = await tenant.call("GET", `/v1/sessions/nobody${suffix}`, { as: bao });
    expect(other.status, suffix).toBe(404);
    expect(other.text, suffix).toBe(missing.text);
  }
  expect((await tenant.call("GET", "/v1/sessions/ada-s", { as: ada })).status).toBe(200);
  expect((await tenant.call("GET", "/v1/sessions/ada-s/items", { as: ada })).status).toBe(200);
});

it("opens the event stream for the owner only", async () => {
  const abort = new AbortController();
  const response = await fetch(`${tenant.runtime.url}/v1/sessions/ada-s/events`, {
    headers: {
      authorization: `Bearer ${tenant.runtime.applicationKey}`,
      "Nylorun-Subject": ada.subject,
      "Nylorun-Scopes": ada.scopes.join(" "),
    },
    signal: abort.signal,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  abort.abort();
  await response.body?.cancel().catch(() => undefined);
});

it("refuses every command on another owner's session without acting on it", async () => {
  const before = await tenant.call("GET", "/v1/sessions/ada-s/items", { as: ada });
  const commands = [
    { type: "message", content: "take over" },
    { type: "approve", interactionId: "i1", approved: true },
    { type: "respond", interactionId: "i1", value: "yes" },
    { type: "cancel" },
  ];
  for (const [index, command] of commands.entries()) {
    const key = `bao-${index}`;
    const other = await tenant.call("POST", "/v1/sessions/ada-s/commands", {
      as: bao,
      body: { requestId: key, idempotencyKey: key, ...command },
    });
    const missing = await tenant.call("POST", "/v1/sessions/nobody/commands", {
      as: bao,
      body: { requestId: key, idempotencyKey: key, ...command },
    });
    expect(other.status, command.type).toBe(404);
    expect(other.text, command.type).toBe(missing.text);
  }
  const after = await tenant.call("GET", "/v1/sessions/ada-s/items", { as: ada });
  expect(after.body.items.length).toBe(before.body.items.length);
  expect((await tenant.call("GET", "/v1/sessions/ada-s")).body.status).toBe("completed");
});

it("answers PUT on another owner's session id with 404, not 409", async () => {
  const taken = await createSession(tenant, "ada-s", bao);
  const fresh = await createSession(tenant, "never-made", { ...bao, subject: "app:x" });
  expect(taken.status).toBe(404);
  expect(taken.text).toBe(
    (await tenant.call("GET", "/v1/sessions/nobody", { as: bao })).text
  );
  expect(fresh.status).toBe(200);
  // Naming someone else as the owner is refused before any lookup.
  const forged = await tenant.call("PUT", "/v1/sessions/forged", {
    as: bao,
    body: { requestId: "forged", agent: "bot", ownerUserId: ada.subject },
  });
  expect(forged.status).toBe(403);
  expect((await tenant.call("GET", "/v1/sessions/forged")).status).toBe(404);
  // Without a subject, a mismatch is still the 409 it was.
  const mismatch = await tenant.call("PUT", "/v1/sessions/ada-s", {
    body: { requestId: "again", agent: "bot", ownerUserId: bao.subject },
  });
  expect(mismatch.status).toBe(409);
});

it("answers another owner's sandbox and secrets exactly as a missing session's, and changes nothing", async () => {
  const { sessionId, secretName } = adaOwned;
  const body = { requestId: "steal", type: "bearer", url: "https://mcp.example.com/tools", value: "mine" };
  for (const [method, suffix, sent] of [
    ["GET", "/sandbox", undefined],
    ["PATCH", "/sandbox", { requestId: "take", computer: null }],
    ["GET", "/sandbox/events", undefined],
    ["GET", "/secrets", undefined],
    ["PUT", `/secrets/${secretName}`, body],
    ["DELETE", `/secrets/${secretName}`, undefined],
    ["PATCH", "", { requestId: "tag", metadata: { taken: "yes" } }],
    ["DELETE", "", undefined],
  ] as const) {
    const other = await tenant.call(method, `/v1/sessions/${sessionId}${suffix}`, { as: bao, ...(sent ? { body: sent } : {}) });
    const missing = await tenant.call(method, `/v1/sessions/nobody${suffix}`, { as: bao, ...(sent ? { body: sent } : {}) });
    expect(other.status, `${method} ${suffix}`).toBe(404);
    expect(other.text, `${method} ${suffix}`).toBe(missing.text);
  }
  // Nothing changed: the session and its secret are still there.
  expect((await tenant.call("GET", `/v1/sessions/${sessionId}`)).body.metadata ?? {}).not.toHaveProperty("taken");
  expect(
    (await tenant.call("GET", `/v1/sessions/${sessionId}/secrets`)).body.secrets.map(
      (secret: { name: string }) => secret.name
    )
  ).toEqual([secretName]);
  // Its owner writes its secrets.
  const own = await tenant.call("PUT", `/v1/sessions/${sessionId}/secrets/other`, {
    as: ada,
    body: { ...body, url: "https://mcp.example.com/other" },
  });
  expect(own.status, own.text).toBe(200);
});

it("refuses the Management API to a subject (protocol 8)", async () => {
  for (const [method, path, body] of [
    ["POST", "/v1/tenant/credential-coverage", { agent: "bot", session: adaOwned.sessionId }],
    ["POST", "/v1/tenant/mcp/preview", { url: "https://mcp.example.com/tools", session: adaOwned.sessionId }],
    ["GET", "/v1/tenant", undefined],
  ] as const)
    for (const as of [ada, bao]) {
      // The Management API takes no application key, acting for a subject or not.
      const reply = await tenant.call(method, path, { as, ...(body ? { body } : {}) });
      expect(reply.status, `${method} ${path}`).toBe(403);
      expect(reply.body.code).toBe("key_role_mismatch");
      // Nor a management key acting for one.
      const managed = await tenant.call(method, path, {
        as,
        key: tenant.runtime.managementKey,
        ...(body ? { body } : {}),
      });
      expect(managed.status, `${method} ${path}`).toBe(403);
      expect(managed.body.code).toBe("subject_invalid");
    }
});

it("refuses the removed session fields, not ignores them", async () => {
  // Vaults (protocol 11), sandboxes by session (protocol 11), an Environment (protocol 16), a
  // workspace (protocol 21).
  for (const extra of [
    { vaultIds: ["vlt_x"] },
    { sandbox: { session: "ada-s" } },
    { credentialSelections: {} },
    { environment: "env-x" },
    { workspace: "ws-x" },
  ]) {
    const refused = await createSession(tenant, "bao-x", bao, extra);
    expect(refused.status, JSON.stringify(extra)).toBe(400);
  }
  expect((await tenant.call("GET", "/v1/sessions/bao-x")).status).toBe(404);
});
