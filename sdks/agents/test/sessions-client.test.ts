import { describe, expect, it } from "vitest";
import { HOST_PROTOCOL } from "@nylorun/core/compatibility";
import { AgentsClient } from "../src/client.js";

const KEY = "a".repeat(64);
const RUNTIME = "http://127.0.0.1:8787";

function fake(
  respond: (method: string, path: string, body: any) => Response = () => Response.json({}),
) {
  const sent: { method: string; path: string; search: string; body?: any }[] = [];
  const client = new AgentsClient({
    url: RUNTIME,
    key: KEY,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/health")
        return Response.json({ status: "ok", protocol: HOST_PROTOCOL });
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const method = init?.method ?? "GET";
      // The raw path: an id's slash travels percent-encoded.
      const raw = String(input).slice(RUNTIME.length).split("?")[0]!;
      sent.push({ method, path: raw, search: url.search, body });
      return respond(method, raw, body);
    },
  });
  return { client, sent };
}

describe("client sessions", () => {
  it("opens a session on an agent, by an id the app chooses", async () => {
    const { client, sent } = fake();
    const session = await client.createSession({ id: "inbox-alice", agent: "triage", ownerUserId: "alice", info: { plan: "pro" } });
    expect(session.id).toBe("inbox-alice");
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual(["PUT /v1/sessions/inbox-alice"]);
    expect(sent[0]!.body).toEqual({
      requestId: expect.any(String),
      agent: "triage",
      ownerUserId: "alice",
      info: { plan: "pro" },
    });
  });

  it("opens a session on a pinned version from another session's disk, with metadata, keep and a role, then sends its first message", async () => {
    const { client, sent } = fake((method) =>
      method === "POST" ? Response.json({ status: "accepted", turnId: "t1" }) : Response.json({}),
    );
    const session = await client.createSession({
      agent: "triage@3",
      from: { session: "inbox-alice", version: "latest" },
      keep: true,
      metadata: { ticket: "42" },
      role: "builder",
      message: "Say hello.",
    });
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `PUT /v1/sessions/${session.id}`,
      `POST /v1/sessions/${session.id}/commands`,
    ]);
    expect(sent[0]!.body).toEqual({
      requestId: expect.any(String),
      agent: "triage@3",
      keep: true,
      from: { session: "inbox-alice", version: "latest" },
      metadata: { ticket: "42" },
      role: "builder",
    });
    expect(sent[1]!.body).toMatchObject({ type: "message", content: "Say hello.", idempotencyKey: `${session.id}:first` });
  });

  it("lists sessions by agent, status and metadata, and deletes them by metadata", async () => {
    const { client, sent } = fake((method) =>
      method === "DELETE" ? Response.json({ deleted: ["s1"] }) : Response.json({ sessions: [] }),
    );
    expect(
      await client.listSessions({ agent: "triage", status: "idle", metadata: { ticket: "42" } }),
    ).toEqual({ sessions: [] });
    expect(await client.deleteSessions({ metadata: { ticket: "42" } })).toEqual({ deleted: ["s1"] });
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual(["GET /v1/sessions", "DELETE /v1/sessions"]);
    const query = new URLSearchParams(sent[0]!.search);
    expect([query.get("agent"), query.get("workspace"), query.get("status"), query.get("metadata.ticket")]).toEqual([
      "triage",
      null,
      "idle",
      "42",
    ]);
    expect(new URLSearchParams(sent[1]!.search).get("metadata.ticket")).toBe("42");
    await expect(client.deleteSessions({ metadata: {} })).rejects.toThrow(TypeError);
  });
});
