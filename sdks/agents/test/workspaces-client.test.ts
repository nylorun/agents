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
      // The raw path: a workspace id's slash travels percent-encoded.
      const raw = String(input).slice(RUNTIME.length).split("?")[0]!;
      sent.push({ method, path: raw, search: url.search, body });
      return respond(method, raw, body);
    },
  });
  return { client, sent };
}

describe("client.workspaces", () => {
  it("creates, puts, patches, reads, lists by metadata, keep and state, stops, resets and deletes by an id with slashes", async () => {
    const { client, sent } = fake((method, path) =>
      path === "/v1/workspaces" && method === "GET"
        ? Response.json({ workspaces: [{ id: "users/alice/triage" }] })
        : method === "DELETE"
          ? Response.json({ id: "users/alice/triage", deleted: true, sessions: 2 })
          : Response.json({ id: "users/alice/triage" }),
    );
    await client.workspaces.create({ metadata: { user: "alice" }, idempotencyKey: "k1" });
    await client.workspaces.put("users/alice/triage", { metadata: { user: "alice" }, owner: "alice" });
    await client.workspaces.patch("users/alice/triage", { keep: false });
    await client.workspaces.get("users/alice/triage");
    expect(
      await client.workspaces.list({ metadata: { user: "alice", team: "a" }, keep: true, state: "working" }),
    ).toEqual([{ id: "users/alice/triage" }]);
    await client.workspaces.stop("users/alice/triage");
    await client.workspaces.reset("users/alice/triage");
    expect(await client.workspaces.delete("users/alice/triage")).toEqual({ id: "users/alice/triage", deleted: true, sessions: 2 });
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /v1/workspaces",
      "PUT /v1/workspaces/users%2Falice%2Ftriage",
      "PATCH /v1/workspaces/users%2Falice%2Ftriage",
      "GET /v1/workspaces/users%2Falice%2Ftriage",
      "GET /v1/workspaces",
      "POST /v1/workspaces/users%2Falice%2Ftriage/stop",
      "POST /v1/workspaces/users%2Falice%2Ftriage/reset",
      "DELETE /v1/workspaces/users%2Falice%2Ftriage",
    ]);
    expect(sent[0]!.body).toMatchObject({ metadata: { user: "alice" }, idempotencyKey: "k1" });
    expect(sent[1]!.body).toMatchObject({ metadata: { user: "alice" }, owner: "alice" });
    expect(typeof sent[1]!.body.requestId).toBe("string");
    expect(sent[2]!.body).toMatchObject({ keep: false });
    const query = new URLSearchParams(sent[4]!.search);
    expect(query.get("metadata.user")).toBe("alice");
    expect(query.get("metadata.team")).toBe("a");
    expect(query.get("keep")).toBe("true");
    expect(query.get("state")).toBe("working");
  });

  it("pages workspaces", async () => {
    const { client, sent } = fake(() => Response.json({ workspaces: [], nextCursor: null }));
    expect(await client.workspaces.page({ limit: 10, cursor: "c1", keep: false })).toEqual({ workspaces: [], nextCursor: null });
    const query = new URLSearchParams(sent[0]!.search);
    expect([query.get("limit"), query.get("cursor"), query.get("keep")]).toEqual(["10", "c1", "false"]);
  });

  it("writes, lists and deletes secrets by name; values are sent, never read", async () => {
    const { client, sent } = fake((_method, path) =>
      path.endsWith("/secrets")
        ? Response.json({ secrets: [{ name: "GH_TOKEN", type: "environment_secret" }] })
        : Response.json({ name: "GH_TOKEN", type: "environment_secret" }),
    );
    await client.workspaces.secrets.put("users/alice/triage", "GH_TOKEN", { value: "ghp_x" });
    await client.workspaces.secrets.put("users/alice/triage", "linear", {
      type: "bearer",
      url: "https://mcp.linear.app/mcp",
      value: "lin_x",
    });
    expect(await client.workspaces.secrets.list("users/alice/triage")).toEqual([
      { name: "GH_TOKEN", type: "environment_secret" },
    ]);
    await client.workspaces.secrets.get("users/alice/triage", "GH_TOKEN");
    await client.workspaces.secrets.delete("users/alice/triage", "GH_TOKEN");
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PUT /v1/workspaces/users%2Falice%2Ftriage/secrets/GH_TOKEN",
      "PUT /v1/workspaces/users%2Falice%2Ftriage/secrets/linear",
      "GET /v1/workspaces/users%2Falice%2Ftriage/secrets",
      "GET /v1/workspaces/users%2Falice%2Ftriage/secrets/GH_TOKEN",
      "DELETE /v1/workspaces/users%2Falice%2Ftriage/secrets/GH_TOKEN",
    ]);
    expect(sent[0]!.body).toMatchObject({ value: "ghp_x" });
    expect(sent[1]!.body).toMatchObject({ type: "bearer", url: "https://mcp.linear.app/mcp" });
  });

  it("writes a slot's value with this installation's via and tool prefix (secret-routing)", async () => {
    const { client, sent } = fake(() =>
      Response.json({ name: "web", type: "headers", binding: { url: "https://mcp.parallel.ai/mcp" }, via: "http://localhost:4100/mcp/web" }),
    );
    const view = await client.workspaces.secrets.put("bot", "web", {
      headers: { "x-litellm-api-key": "sk-x" },
      via: "http://localhost:4100/mcp/web",
    });
    expect(view.via).toBe("http://localhost:4100/mcp/web");
    await client.workspaces.secrets.put("bot", "delegate", { value: "t", via: "https://bot.example.com/delegate", toolPrefix: "x-" });
    expect(sent[0]!.body).toMatchObject({ headers: { "x-litellm-api-key": "sk-x" }, via: "http://localhost:4100/mcp/web" });
    expect(sent[1]!.body).toMatchObject({ value: "t", via: "https://bot.example.com/delegate", toolPrefix: "x-" });
  });

  it("snapshots, restores, lists and deletes disk versions, and reads events", async () => {
    const { client, sent } = fake((_method, path) =>
      path.endsWith("/events") ? Response.json({ events: [{ type: "workspace.created" }] }) : Response.json({}),
    );
    await client.workspaces.snapshot("projects/acme");
    await client.workspaces.restore("projects/acme", 2);
    await client.workspaces.versions("projects/acme");
    await client.workspaces.deleteVersion("projects/acme", 1);
    expect(
      await client.workspaces.events("projects/acme", {
        from: 3,
        types: ["workspace.egress", "workspace.lost"],
        since: new Date(0),
      }),
    ).toEqual([{ type: "workspace.created" }]);
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /v1/workspaces/projects%2Facme/snapshot",
      "POST /v1/workspaces/projects%2Facme/restore",
      "GET /v1/workspaces/projects%2Facme/versions",
      "DELETE /v1/workspaces/projects%2Facme/versions/1",
      "GET /v1/workspaces/projects%2Facme/events",
    ]);
    expect(sent[1]!.body).toMatchObject({ version: 2 });
    const query = new URLSearchParams(sent[4]!.search);
    expect(query.get("from")).toBe("3");
    expect(query.get("types")).toBe("workspace.egress,workspace.lost");
    expect(query.get("since")).toBe("1970-01-01T00:00:00.000Z");
  });

  it("refuses an id the Runtime would refuse, before sending anything", async () => {
    const { client, sent } = fake();
    await expect(client.workspaces.put("bad id!", {})).rejects.toThrow(TypeError);
    expect(sent).toEqual([]);
  });
});
