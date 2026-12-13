/**
 * `POST /v1/tenant/credential-coverage`: what a session would send running an agent version, for
 * each remote MCP server credential the version declares, decided as the session's calls decide
 * it: the session's secret bound to the URL, or none.
 */
import { afterEach, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import { credentialNeeds } from "../src/vault/coverage.js";
import { deploy, manifestOf, openSession, putSecret, saveManifest } from "./support/agents.js";
import { startTestTenant } from "./support/tenant.js";

const APP = "coverage-app-key-aaaaaaaaaaaaaaaaa";
const MANAGEMENT = "coverage-management-key-aaaaaaaaaa";
const KEK = Buffer.alloc(32, 9).toString("base64");
const TICKETS = "https://mcp.tickets.example/mcp";
const BILLING = "https://billing.example.com/mcp";
const DOCS = "https://docs.example.com/mcp/";
const SECRETS = ["tickets-secret-1a2b3c4d", "billing-secret-a-5e6f", "billing-secret-b-7a8b", "docs-secret-9c0d1e2f"];

const GATEWAY = "https://gateway.example.com/billing";

const management = { authorization: `Bearer ${MANAGEMENT}`, "content-type": "application/json" };
const application = { authorization: `Bearer ${APP}`, "content-type": "application/json" };

type Started = Awaited<ReturnType<typeof startTestTenant>>;
const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close().catch(() => undefined);
});

async function call(
  runtime: Started,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = path.startsWith("/v1/tenant") ? management : application,
): Promise<{ status: number; body: any; text: string }> {
  const response = await fetch(`${runtime.url}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined, text };
}

const researcher = Agent({ id: "researcher", description: "Reads the docs." })
  .instructions("Read the docs.")
  // The default port is dropped when the vault compares URLs.
  .mcp({ docs: { type: "streamable-http", url: "https://docs.example.com:443/mcp/" } });
const triage = Agent({ id: "triage" })
  .instructions("Triage.")
  .mcp({ tickets: { type: "streamable-http", url: TICKETS }, billing: { type: "streamable-http", url: BILLING } })
  .subagents(researcher)
  .build();

/**
 * Publishes `triage` with its secret slots (`billing`, the billing server's, a bearer through a
 * gateway) and opens session `triage`, whose secrets hold nothing.
 */
async function boot() {
  const runtime = await startTestTenant({ applicationKey: APP, managementKey: MANAGEMENT, vaultKek: KEK });
  open.push(() => runtime.close());
  await saveManifest(
    runtime.url,
    application,
    manifestOf(triage, {
      runtime: {
        kind: "none",
        secrets: {
          tickets: { type: "bearer", url: TICKETS },
          docs: { type: "bearer", url: DOCS },
          billing: { type: "bearer", url: BILLING, via: GATEWAY },
        },
      },
    }),
  );
  await agent(runtime, "triage");
  return runtime;
}

/** Opens session `id` on `triage`. */
async function agent(runtime: Started, id: string) {
  expect((await openSession(runtime.url, application, id, { agent: "triage", ownerUserId: "ada" })).status).toBe(200);
}

/** The typed body of each slot. */
const SLOTS: Record<string, Record<string, unknown>> = {
  tickets: { type: "bearer", url: TICKETS },
  docs: { type: "bearer", url: DOCS },
  billing: { type: "bearer", url: BILLING, via: GATEWAY },
};

/** Writes slot `name`'s value into session `session`'s secrets. */
async function secret(runtime: Started, session: string, name: string, token: string) {
  await putSecret(runtime.url, application, session, name, { ...SLOTS[name], value: token } as never);
}

const coverage = (runtime: Started, body: Record<string, unknown>) =>
  call(runtime, "POST", "/v1/tenant/credential-coverage", { agent: "triage", session: "triage", ...body });

/** The entries by name, with what a test compares. */
const byName = (body: { entries: any[] }) =>
  Object.fromEntries(
    body.entries.map((entry) => [entry.name, { status: entry.status, credential: entry.credential }]),
  );

describe("credentialNeeds", () => {
  it("lists an agent's MCP servers, then its agents'", () => {
    expect(credentialNeeds(triage.manifest)).toEqual([
      { kind: "mcp", name: "tickets", serverName: "tickets", url: TICKETS },
      { kind: "mcp", name: "billing", serverName: "billing", url: BILLING },
      {
        kind: "mcp",
        agentId: "researcher",
        name: "docs",
        serverName: "docs",
        url: "https://docs.example.com:443/mcp/",
      },
    ]);
  });
});

describe("POST /v1/tenant/credential-coverage", () => {
  it("says what each declared URL would get in a session, and what a missing one does", async () => {
    const runtime = await boot();
    await agent(runtime, "support-triage");
    await secret(runtime, "support-triage", "tickets", SECRETS[0]!);
    // The manifest's `:443` is dropped, as the vault compares URLs.
    await secret(runtime, "support-triage", "docs", SECRETS[3]!);

    // A session whose secrets hold nothing: nothing is sent.
    const none = await coverage(runtime, {});
    expect(none.status, none.text).toBe(200);
    expect(none.body).toMatchObject({ agent: { name: "triage", version: 1 }, complete: false });
    expect(none.body).not.toHaveProperty("agentId");
    expect(byName(none.body)).toEqual({
      tickets: { status: "missing", credential: undefined },
      billing: { status: "missing", credential: undefined },
      docs: { status: "missing", credential: undefined },
    });
    const missing = none.body.entries.find((entry: { name: string }) => entry.name === "billing");
    expect(missing).toMatchObject({ kind: "mcp", required: false, serverName: "billing", url: BILLING });
    const tickets = none.body.entries.find((entry: { name: string }) => entry.name === "tickets");
    expect(tickets).toMatchObject({ kind: "mcp", required: false });
    expect(tickets.message).toContain("only a public server accepts");

    // The session covers two of three.
    const some = await coverage(runtime, { session: "support-triage" });
    expect(some.status, some.text).toBe(200);
    expect(some.body).toMatchObject({ session: "support-triage", complete: false });
    expect(byName(some.body)).toEqual({
      tickets: { status: "covered", credential: { session: "support-triage", name: "tickets" } },
      billing: { status: "missing", credential: undefined },
      docs: { status: "covered", credential: { session: "support-triage", name: "docs" } },
    });
    expect(some.body.entries.find((entry: { name: string }) => entry.name === "docs")).toMatchObject({
      agentId: "researcher",
      url: DOCS,
      message: "Sends 'docs' from session support-triage's secrets.",
    });
    expect(some.body.entries.find((entry: { name: string }) => entry.name === "billing").message).toContain(
      "only a public server accepts",
    );

    // With the billing key, through the slot's gateway, it is complete.
    await secret(runtime, "support-triage", "billing", SECRETS[1]!);
    const all = await coverage(runtime, { session: "support-triage" });
    expect(all.body.complete).toBe(true);
    expect(all.body.entries.find((entry: { name: string }) => entry.name === "billing")).toMatchObject({
      status: "covered",
      credential: { session: "support-triage", name: "billing", via: GATEWAY },
      message: `Sends 'billing' from session support-triage's secrets through ${GATEWAY}.`,
    });

    // Another session's secrets are not this one's.
    await agent(runtime, "support-other");
    await secret(runtime, "support-other", "billing", SECRETS[2]!);
    expect(byName((await coverage(runtime, { session: "support-other" })).body)).toEqual({
      tickets: { status: "missing", credential: undefined },
      billing: { status: "covered", credential: { session: "support-other", name: "billing", via: GATEWAY } },
      docs: { status: "missing", credential: undefined },
    });

    // Nothing holds a secret.
    for (const answer of [none, some, all])
      for (const value of SECRETS) expect(answer.text).not.toContain(value);
  });

  it("refuses a missing agent, version or session, and is the Management API's", async () => {
    const runtime = await boot();
    expect((await coverage(runtime, { session: "missing" })).body).toMatchObject({ code: "not_found" });
    expect((await coverage(runtime, { agent: "missing" })).body).toMatchObject({ code: "agent_not_found" });
    expect((await coverage(runtime, { agent: "triage@9" })).body).toMatchObject({ code: "agent_version_not_found" });
    expect((await coverage(runtime, { agent: "not an id" })).status).toBe(400);
    // The old requests' fields are gone (protocols 11, 16, 19 and 21).
    expect((await coverage(runtime, { vaultIds: [] })).status).toBe(400);
    expect((await coverage(runtime, { environmentId: "support-triage" })).status).toBe(400);
    expect((await coverage(runtime, { agentId: "triage" })).status).toBe(400);
    expect((await coverage(runtime, { workspace: "triage" })).status).toBe(400);

    const app = await call(runtime, "POST", "/v1/tenant/credential-coverage", { agent: "triage", session: "triage" }, application);
    expect(app.status).toBe(403);
    expect(app.body.code).toBe("key_role_mismatch");
  });

  it("is empty and complete for an agent that names no credentials", async () => {
    const runtime = await boot();
    await deploy(runtime.url, application, Agent({ id: "plain" }).instructions("Hi.").build());
    const answer = await coverage(runtime, { agent: "plain" });
    expect(answer.body).toEqual({ agent: { name: "plain", version: 1 }, session: "triage", complete: true, entries: [] });
  });
});
