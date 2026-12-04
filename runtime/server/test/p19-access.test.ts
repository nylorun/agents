/**
 * Who reaches what in protocol 19 (`NYLORUN_RUNTIME_PROTOCOL=19`): a token caller's `agents`
 * grants name the agents it opens sessions on, and its `workspaces` grants the workspaces it
 * reaches besides those whose owner guard is its subject, such as the workspace a session made
 * for it. Another subject's workspace is the 404 of a missing one. Subjects name protocol 19's
 * scopes, and an identity file of protocol 16–18 is refused rather than misread.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import { MeResponseV19Schema, SessionViewV19Schema } from "@nylorun/core/contracts";
import type { IncomingMessage } from "node:http";
import { createTrustedIssuers } from "../src/tenant/issuers.js";
import { protectedResourceMetadata } from "../src/tenant/resource-server.js";
import { IdentityFileError, parseIdentityFile } from "../src/tenant/identity-file.js";
import { manifestOf } from "./support/agents.js";
import { testIssuer, type TestIssuer } from "./support/issuer.js";
import { p19Client, startP19Tenant, type P19Runtime } from "./support/p19.js";

const APP = "p19-access-app-key-aaaaaaaaaaaaaaaa";

let runtime: P19Runtime;
let issuer: TestIssuer;
const api = p19Client(() => runtime);
const { call } = api;

const as = async (subject: string, scopes: string) => ({
  authorization: `Bearer ${await issuer.sign(subject, scopes)}`,
});

beforeAll(async () => {
  issuer = await testIssuer({ protocol: 19, agents: ["bot"], workspaces: ["shared/*"] });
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
  let own: string;

  it("opens a session on a granted agent in a workspace of its own, and reaches both", async () => {
    const alice = await as("alice", "sessions:own workspaces:read");
    const opened = await api.open("a-1", { agent: "bot" }, alice);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const view = SessionViewV19Schema.parse(opened.body);
    expect(view.ownerUserId).toBe("alice");
    own = view.workspace;
    expect((await call("GET", "/v1/sessions/a-1", undefined, alice)).status).toBe(200);
    const sent = await call(
      "POST",
      "/v1/sessions/a-1/commands",
      { type: "message", requestId: "a-m1", idempotencyKey: "a-m1", content: "go" },
      alice,
    );
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await api.settled("a-1");
    const workspace = await call("GET", `/v1/workspaces/${own}`, undefined, alice);
    expect(workspace.status, JSON.stringify(workspace.body)).toBe(200);
    expect(workspace.body).toMatchObject({ keep: false, owner: "alice" });
    const listed = await call("GET", "/v1/workspaces", undefined, alice);
    expect(listed.body.workspaces.map((w: { id: string }) => w.id)).toEqual([own]);
    const sessions = await call("GET", "/v1/sessions", undefined, alice);
    expect(sessions.body.sessions.map((s: { id: string }) => s.id)).toEqual(["a-1"]);
  });

  it("reads its workspace's events as workspace events", async () => {
    const alice = await as("alice", "sessions:own workspaces:read");
    const events = await call("GET", `/v1/workspaces/${own}/events`, undefined, alice);
    expect(events.status, JSON.stringify(events.body)).toBe(200);
    const types = (events.body.events as { type: string; workspaceId: string }[]).map((event) => event.type);
    expect(types.slice(0, 2)).toEqual(["workspace.created", "workspace.attached"]);
    expect(types.every((type) => type.startsWith("workspace."))).toBe(true);
    expect(events.body.events[0]).toMatchObject({ workspaceId: own, payload: { keep: false, metadata: {} } });
    const filtered = await call("GET", `/v1/workspaces/${own}/events?types=workspace.attached`, undefined, alice);
    expect(filtered.body.events.map((event: { type: string }) => event.type)).toEqual(["workspace.attached"]);
    expect((await call("GET", `/v1/workspaces/${own}/events?types=agent.attached`, undefined, alice)).status).toBe(400);
  });

  it("reaches neither another subject's workspace nor an agent its grants do not name", async () => {
    const bob = await as("bob", "sessions:own workspaces:read workspaces:write");
    expect((await call("GET", `/v1/workspaces/${own}`, undefined, bob)).status).toBe(404);
    expect((await call("GET", `/v1/workspaces/${own}/events`, undefined, bob)).status).toBe(404);
    expect((await call("DELETE", `/v1/workspaces/${own}`, undefined, bob)).status).toBe(404);
    expect((await call("GET", "/v1/sessions/a-1", undefined, bob)).status).toBe(404);
    const into = await api.open("b-into", { agent: "bot", workspace: own }, bob);
    expect(into.status).toBe(404);
    expect(into.body.code).toBe("workspace_not_found");
    const bySession = await api.open("b-by-session", { agent: "bot", workspace: "a-1" }, bob);
    expect(bySession.body.code).toBe("workspace_not_found");
    const ungranted = await api.open("b-other", { agent: "other" }, bob);
    expect(ungranted.status).toBe(404);
    expect(ungranted.body.code).toBe("agent_not_found");
  });

  it("opens a session in a workspace its grants name", async () => {
    expect((await call("PUT", "/v1/workspaces/shared%2Fteam", { requestId: "team" })).status).toBe(200);
    const bob = await as("bob", "sessions:own workspaces:read");
    const opened = await api.open("b-team", { agent: "bot", workspace: "shared/team" }, bob);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.workspace).toBe("shared/team");
    expect((await call("GET", "/v1/workspaces/shared%2Fteam", undefined, bob)).status).toBe(200);
  });

  it("makes a workspace of its own outside its grants, guarded for its subject", async () => {
    const carol = await as("carol", "sessions:own workspaces:write");
    const made = await call("POST", "/v1/workspaces", { requestId: "c-w", metadata: { team: "c" } }, carol);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({ owner: "carol", keep: true });
    expect((await call("GET", `/v1/workspaces/${made.body.id}`, undefined, carol)).status).toBe(200);
    const opened = await api.open("c-1", { agent: "bot", workspace: made.body.id }, carol);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    // Not one the grants reach that is guarded for another owner.
    const elsewhere = await call("PUT", "/v1/workspaces/other%2Fplace", { requestId: "c-o", owner: null }, carol);
    expect(elsewhere.status).toBe(404);
    const deleted = await call("DELETE", `/v1/sessions/c-1`, undefined, carol);
    expect(deleted.status).toBe(200);
  });

  it("reports its agent and workspace grants at /v1/me", async () => {
    const me = await call("GET", "/v1/me", undefined, await as("alice", "sessions:own workspaces:read"));
    expect(me.status).toBe(200);
    expect(MeResponseV19Schema.parse(me.body)).toEqual({
      subject: "alice",
      scopes: ["workspaces:read", "sessions:own"],
      agents: ["bot"],
      workspaces: ["shared/*"],
      via: "issuer:test",
    });
    const app = await call("GET", "/v1/me");
    expect(app.body).toMatchObject({ agents: "*", workspaces: "*" });
    expect(app.body.scopes).toEqual(["agents:read", "agents:publish", "workspaces:read", "workspaces:write", "sessions:own"]);
  });
});

describe("protected resource metadata", () => {
  it("names the workspace scopes the identity file allows", () => {
    const metadata = protectedResourceMetadata(
      { publicUrl: "https://agents.test", issuers: createTrustedIssuers(issuer.configs) },
      {} as IncomingMessage,
    );
    expect(metadata?.scopes_supported).toEqual(["agents:read", "workspaces:read", "workspaces:write", "sessions:own"]);
  });
});

describe("a subject's scopes", () => {
  it("are protocol 19's: agents:write and agent-manifests:write are refused with their new names", async () => {
    const subject = (scopes: string) => ({ "Nylorun-Subject": "dave", "Nylorun-Scopes": scopes });
    const renamed = await call("GET", "/v1/workspaces", undefined, subject("agents:write"));
    expect(renamed.status).toBe(400);
    expect(renamed.body.error ?? renamed.body.message ?? JSON.stringify(renamed.body)).toContain("workspaces:write");
    expect((await call("GET", "/v1/workspaces", undefined, subject("workspaces:read"))).status).toBe(200);
    expect((await call("GET", "/v1/agents", undefined, subject("workspaces:read"))).status).toBe(403);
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

describe("an identity file in protocol 19", () => {
  const file = (entry: string) => `
issuers:
  - name: idp
    issuer: https://idp.test
    audience: nylorun
    jwks: https://idp.test/jwks
${entry}`;
  const parse = (entry: string) => parseIdentityFile(file(entry), "identity.yaml", { protocol: 19 });

  it("reads agents as names and workspaces as workspace grants", () => {
    const [config] = parse(`    agents: [bot, "*"]\n    workspaces: ["{org}/*"]`);
    expect(config).toMatchObject({ agents: ["bot", "*"], workspaces: ["{org}/*"] });
    expect(config!.allowedScopes).toEqual(["agents:read", "workspaces:read", "workspaces:write", "sessions:own"]);
  });

  it("refuses a file of protocol 16–18 rather than misread it", () => {
    expect(() => parse(`    agents: ["{org}/*"]`)).toThrow(IdentityFileError);
    expect(() => parse(`    agents: ["{org}/*"]`)).toThrow(/move the grants of protocol 16–18/);
    expect(() => parse(`    agents: ["{org}/*"]\n    workspaces: []`)).toThrow(/an agent's name has no \//);
    expect(() => parse(`    workspaces: []\n    allowedScopes: [agents:write]`)).toThrow(/renamed workspaces:write/);
    expect(() =>
      parseIdentityFile(file(`    workspaces: ["{org}/*"]`), "identity.yaml", { protocol: 18 }),
    ).toThrow(/workspace grants are protocol 19's/);
  });
});
