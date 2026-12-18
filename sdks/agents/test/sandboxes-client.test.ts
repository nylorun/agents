import { describe, expect, it } from "vitest";
import { HOST_PROTOCOL } from "@nylorun/core/compatibility";
import { AgentsClient } from "../src/client.js";

const KEY = "a".repeat(64);
const RUNTIME = "http://127.0.0.1:8787";

function fake(respond: (method: string, path: string, body: any) => Response = () => Response.json({})) {
  const sent: { method: string; path: string; search: string; body?: any }[] = [];
  const client = new AgentsClient({
    url: RUNTIME,
    key: KEY,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/health")
        return Response.json({ status: "ok", protocol: { ...HOST_PROTOCOL, features: [...HOST_PROTOCOL.features, "environment-disk-versions", "session-setup-steps"] } });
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

describe("client.sandboxes", () => {
  it("reads, changes, stops, resets, snapshots and restores a session's sandbox by its session id", async () => {
    const { client, sent } = fake((_method, path) =>
      path.endsWith("/events") ? Response.json({ events: [{ type: "sandbox.created" }] }) : Response.json({ session: "s/1" }),
    );
    await client.sandboxes.get("s/1");
    await client.sandboxes.patch("s/1", { computer: null });
    await client.sandboxes.stop("s/1");
    await client.sandboxes.reset("s/1");
    await client.sandboxes.snapshot("s/1");
    await client.sandboxes.restore("s/1", "latest");
    await client.sandboxes.versions("s/1");
    await client.sandboxes.deleteVersion("s/1", 2);
    expect(await client.sandboxes.events("s/1", { from: 3, types: ["sandbox.created"] })).toEqual([{ type: "sandbox.created" }]);
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /v1/sessions/s%2F1/sandbox",
      "PATCH /v1/sessions/s%2F1/sandbox",
      "POST /v1/sessions/s%2F1/sandbox/stop",
      "POST /v1/sessions/s%2F1/sandbox/reset",
      "POST /v1/sessions/s%2F1/sandbox/snapshot",
      "POST /v1/sessions/s%2F1/sandbox/restore",
      "GET /v1/sessions/s%2F1/sandbox/versions",
      "DELETE /v1/sessions/s%2F1/sandbox/versions/2",
      "GET /v1/sessions/s%2F1/sandbox/events",
    ]);
    expect(sent[1]!.body).toMatchObject({ computer: null });
    expect(sent[5]!.body).toMatchObject({ version: "latest" });
    expect(sent[8]!.search).toBe("?from=3&types=sandbox.created");
  });

  it("adds setup steps to a session's sandbox", async () => {
    const { client, sent } = fake(() => Response.json({ session: "s/1" }));
    await client.sandboxes.addSteps("s/1", [{ id: "git:repo", command: "git clone https://example.com/r.git repo" }]);
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual(["POST /v1/sessions/s%2F1/sandbox/steps"]);
    expect(sent[0]!.body).toEqual({ steps: [{ id: "git:repo", command: "git clone https://example.com/r.git repo" }] });
  });
});

describe("client.secrets", () => {
  it("writes, lists, reads and deletes a session's secrets", async () => {
    const { client, sent } = fake((_method, path) =>
      path.endsWith("/secrets") ? Response.json({ secrets: [{ name: "TOKEN" }] }) : Response.json({ name: "TOKEN" }),
    );
    await client.secrets.put("s1", "TOKEN", { value: "v", via: "https://gateway.test" });
    expect(await client.secrets.list("s1")).toEqual([{ name: "TOKEN" }]);
    await client.secrets.get("s1", "TOKEN");
    await client.secrets.delete("s1", "TOKEN");
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PUT /v1/sessions/s1/secrets/TOKEN",
      "GET /v1/sessions/s1/secrets",
      "GET /v1/sessions/s1/secrets/TOKEN",
      "DELETE /v1/sessions/s1/secrets/TOKEN",
    ]);
    expect(sent[0]!.body).toMatchObject({ value: "v", via: "https://gateway.test", requestId: expect.any(String) });
  });
});

describe("client.patchSession", () => {
  it("changes a session's metadata and keep", async () => {
    const { client, sent } = fake(() => Response.json({ id: "s1" }));
    await client.patchSession("s1", { metadata: { user: "alice" }, keep: true });
    expect(sent).toMatchObject([{ method: "PATCH", path: "/v1/sessions/s1", body: { metadata: { user: "alice" }, keep: true } }]);
  });
});
