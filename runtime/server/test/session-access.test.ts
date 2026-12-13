/**
 * Who reaches what in protocol 21: a token caller's `agents` grants name the agents it opens
 * sessions on, and it reaches its subject's own sessions and their sandboxes, nothing else.
 * Another subject's session is the 404 of a missing one. Subjects name protocol 21's scopes, and
 * an identity file with workspace grants, or of protocol 16–18, is refused rather than misread.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import { MeResponseSchema, SessionViewSchema } from "@nylorun/core/contracts";
import type { IncomingMessage } from "node:http";
import { createTrustedIssuers } from "../src/tenant/issuers.js";
import { protectedResourceMetadata } from "../src/tenant/resource-server.js";
import { IdentityFileError, parseIdentityFile } from "../src/tenant/identity-file.js";
import { manifestOf } from "./support/agents.js";
import { testIssuer, type TestIssuer } from "./support/issuer.js";
import { p19Client, startP19Tenant, type P19Runtime } from "./support/p19.js";
import { testTenantPool } from "./support/store.js";

const APP = "session-access-app-key-aaaaaaaaaaaa";

let runtime: P19Runtime;
let issuer: TestIssuer;
const api = p19Client(() => runtime);
const { call } = api;

const as = async (subject: string, scopes: string) => ({
  authorization: `Bearer ${await issuer.sign(subject, scopes)}`,
});

beforeAll(async () => {
  issuer = await testIssuer({ agents: ["bot"] });
  runtime = await startP19Tenant({
    applicationKey: APP,
    issuers: createTrustedIssuers(issuer.configs),
    modelProvider: async () => ({ output: [{ type: "text", text: "ok" }] }),
  });
  await api.publish(manifestOf(Agent({ id: "bot", name: "Bot" }).instructions("Answer.").build(), { name: "bot" }));
  await api.publish(manifestOf(Agent({ id: "other", name: "Other" }).instructions("Answer.").build(), { name: "other" }));
});
afterAll(async () => {
  await runtime?.close();
});

describe("a token caller", () => {
  it("opens a session on a granted agent, and reaches it and its sandbox", async () => {
    const alice = await as("alice", "sessions:own");
    const opened = await api.open("a-1", { agent: "bot" }, alice);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const view = SessionViewSchema.parse(opened.body);
    expect(view.ownerUserId).toBe("alice");
    expect(view.sandboxOf).toBe("a-1");
    expect((await call("GET", "/v1/sessions/a-1", undefined, alice)).status).toBe(200);
    const sent = await call(
      "POST",
      "/v1/sessions/a-1/commands",
      { type: "message", requestId: "a-m1", idempotencyKey: "a-m1", content: "go" },
      alice,
    );
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await api.settled("a-1");
    const sandbox = await call("GET", "/v1/sessions/a-1/sandbox", undefined, alice);
    expect(sandbox.status, JSON.stringify(sandbox.body)).toBe(200);
    expect(sandbox.body).toMatchObject({ session: "a-1", keep: false });
    expect(sandbox.body.owner).toBeUndefined();
    const sessions = await call("GET", "/v1/sessions", undefined, alice);
    expect(sessions.body.sessions.map((s: { id: string }) => s.id)).toEqual(["a-1"]);
  });

  it("owns its session's sandbox, so the credential provider is asked for its keys", async () => {
    // A person's session's sandbox names them as its owner (the credential provider's `owner`);
    // an application's session's sandbox names none.
    const sql = testTenantPool(runtime.tenantId);
    const owners = async (session: string) =>
      (await sql<{ owner: string | null }[]>`select owner_user_id as owner from nylorun.workspaces where session_id = ${session}`).map(
        (row) => row.owner,
      );
    expect(await owners("a-1")).toEqual(["alice"]);
    expect((await api.open("app-1", { agent: "bot", ownerUserId: "bob" })).status).toBe(200);
    expect(await owners("app-1")).toEqual([null]);
  });

  it("reads its session's sandbox events", async () => {
    const alice = await as("alice", "sessions:own");
    const events = await call("GET", "/v1/sessions/a-1/sandbox/events", undefined, alice);
    expect(events.status, JSON.stringify(events.body)).toBe(200);
    const types = (events.body.events as { type: string }[]).map((event) => event.type);
    expect(types.slice(0, 2)).toEqual(["sandbox.created", "sandbox.attached"]);
    expect(types.every((type) => type.startsWith("sandbox."))).toBe(true);
    expect(events.body.events[0]).toMatchObject({ sessionId: "a-1", payload: { keep: false } });
    expect(events.body.events[0].workspaceId).toBeUndefined();
    const filtered = await call("GET", "/v1/sessions/a-1/sandbox/events?types=sandbox.attached", undefined, alice);
    expect(filtered.body.events.map((event: { type: string }) => event.type)).toEqual(["sandbox.attached"]);
    expect((await call("GET", "/v1/sessions/a-1/sandbox/events?types=workspace.attached", undefined, alice)).status).toBe(400);
  });

  it("reaches neither another subject's session nor an agent its grants do not name", async () => {
    const bob = await as("bob", "sessions:own");
    expect((await call("GET", "/v1/sessions/a-1", undefined, bob)).status).toBe(404);
    expect((await call("GET", "/v1/sessions/a-1/sandbox", undefined, bob)).status).toBe(404);
    expect((await call("GET", "/v1/sessions/a-1/sandbox/events", undefined, bob)).status).toBe(404);
    expect((await call("GET", "/v1/sessions/a-1/secrets", undefined, bob)).status).toBe(404);
    expect((await call("PATCH", "/v1/sessions/a-1", { metadata: {} }, bob)).status).toBe(404);
    const from = await api.open("b-from", { agent: "bot", from: { session: "a-1", version: "latest" } }, bob);
    expect(from.status).toBe(404);
    // The opaque 404 of a missing session: it doesn't echo another subject's session id.
    expect(JSON.stringify(from.body)).not.toContain("a-1");
    const ungranted = await api.open("b-other", { agent: "other" }, bob);
    expect(ungranted.status).toBe(404);
    expect(ungranted.body.code).toBe("agent_not_found");
  });

  it("reports its agent grants at /v1/me, and no workspaces", async () => {
    const me = await call("GET", "/v1/me", undefined, await as("alice", "sessions:own"));
    expect(me.status).toBe(200);
    expect(MeResponseSchema.parse(me.body)).toEqual({
      subject: "alice",
      scopes: ["sessions:own"],
      agents: ["bot"],
      via: "issuer:test",
    });
    const app = await call("GET", "/v1/me");
    expect(app.body).toMatchObject({ agents: "*" });
    expect(app.body.workspaces).toBeUndefined();
    expect(app.body.scopes).toEqual(["agents:read", "agents:publish", "sessions:own"]);
  });
});

describe("protected resource metadata", () => {
  it("names the scopes the identity file allows", () => {
    const metadata = protectedResourceMetadata(
      { publicUrl: "https://agents.test", issuers: createTrustedIssuers(issuer.configs) },
      {} as IncomingMessage,
    );
    expect(metadata?.scopes_supported).toEqual(["agents:read", "sessions:own"]);
  });
});

describe("a subject's scopes", () => {
  it("are protocol 21's: workspaces:* and agents:write are refused with their new name", async () => {
    const subject = (scopes: string) => ({ "Nylorun-Subject": "dave", "Nylorun-Scopes": scopes });
    for (const old of ["agents:write", "workspaces:read", "workspaces:write"]) {
      const renamed = await call("GET", "/v1/sessions", undefined, subject(old));
      expect(renamed.status).toBe(400);
      expect(renamed.body.error ?? renamed.body.message ?? JSON.stringify(renamed.body)).toContain("sessions:own");
    }
    expect((await call("GET", "/v1/sessions", undefined, subject("sessions:own"))).status).toBe(200);
    expect((await call("GET", "/v1/agents", undefined, subject("sessions:own"))).status).toBe(403);
    expect((await call("GET", "/v1/agents", undefined, subject("agents:read"))).status).toBe(200);
    const publish = await call(
      "PUT",
      "/v1/agents/bot",
      manifestOf(Agent({ id: "bot", name: "Bot" }).instructions("Answer again.").build(), { name: "bot" }),
      subject("agents:read"),
    );
    expect(publish.status).toBe(403);
  });
});

describe("an identity file in protocol 21", () => {
  const file = (entry: string) => `
issuers:
  - name: idp
    issuer: https://idp.test
    audience: nylorun
    jwks: https://idp.test/jwks
${entry}`;
  const parse = (entry: string) => parseIdentityFile(file(entry), "identity.yaml");

  it("reads agents as names", () => {
    const [config] = parse(`    agents: [bot, "*"]`);
    expect(config).toMatchObject({ agents: ["bot", "*"] });
    expect((config as unknown as Record<string, unknown>).workspaces).toBeUndefined();
    expect(config!.allowedScopes).toEqual(["agents:read", "sessions:own"]);
  });

  it("refuses workspace grants and older files rather than misread them", () => {
    expect(() => parse(`    agents: [bot]\n    workspaces: ["{org}/*"]`)).toThrow(/workspaces: removed/);
    expect(() => parse(`    agents: ["{org}/*"]`)).toThrow(IdentityFileError);
    expect(() => parse(`    agents: ["{org}/*"]`)).toThrow(/an agent's name has no \//);
    expect(() => parse(`    allowedScopes: [workspaces:write]`)).toThrow(/renamed sessions:own/);
  });
});
