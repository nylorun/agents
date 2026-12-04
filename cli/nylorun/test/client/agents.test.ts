import { PROTOCOL_FEATURES, PROTOCOL_VERSION } from "@nylorun/core/compatibility";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runStackCommand } from "../../src/stack/commands.js";
import { stackPaths } from "../../src/stack/paths.js";
import { agentsCommand } from "../../src/client/agents.js";
import { workspacesCommand } from "../../src/client/workspaces.js";
import {
  bearerIn,
  fakeDocker,
  fakeFetch,
  fakeOperate,
  json,
  temporaryHome,
  testDeps,
  readyResponse,
  type FakeKeys,
} from "../stack/support.js";

const hostId = (home: string) =>
  (JSON.parse(readFileSync(stackPaths(home).config, "utf8")) as { hostId: string }).hostId;

const psUp = {
  code: 0,
  stdout: JSON.stringify([
    { Service: "gateway", State: "running", Health: "healthy" },
    { Service: "runtime", State: "running", Health: "healthy" },
    { Service: "harness", State: "running", Health: "healthy" },
    { Service: "studio", State: "running", Health: "healthy" },
  ]),
  stderr: "",
};

const view = {
  attention: [],
  desired: "on",
  compute: { state: "ready" },
  limits: {
    artifacts: { fileBytes: 1, totalBytes: 1 },
    skills: { totalBytes: 1 },
    disk: { versionBytes: 1, versionEntries: 1 },
  },
  sandbox: null,
  deleteAt: null,
  lastUsedAt: "2026-10-03T00:00:00.000Z",
  createdAt: "2026-10-03T00:00:00.000Z",
  updatedAt: "2026-10-03T00:00:00.000Z",
};
const WORKSPACES = [
  {
    ...view,
    id: "team-a/proj-42",
    keep: true,
    kind: "pod",
    sandboxAgent: { name: "box", version: 1 },
    owner: "alice",
    metadata: { project: "acme" },
    state: "working",
    sessions: [{ id: "s1", ownerUserId: "alice", status: "running", activeTurnId: "t1" }],
  },
  {
    ...view,
    id: "ws_01",
    keep: false,
    kind: "none",
    sandboxAgent: null,
    owner: null,
    metadata: {},
    state: "sleeping",
    sessions: [],
  },
];
const MANIFESTS = [
  {
    name: "box",
    version: 2,
    hash: "h2",
    manifest: { manifestSchemaVersion: 8, name: "box", harness: { instructions: ["Help."] }, runtime: { kind: "pod" } },
    savedBy: { actor: "application" },
    createdAt: "2026-10-03T00:00:00.000Z",
    agents: 2,
  },
  {
    name: "desk",
    version: 1,
    hash: "h1",
    manifest: { manifestSchemaVersion: 8, name: "desk", harness: { kind: "workflow", root: {}, agents: {} } },
    savedBy: { actor: "application" },
    createdAt: "2026-10-03T00:00:00.000Z",
    agents: 0,
  },
];

/** A running Tenant whose Runtime answers the agent and workspace routes. */
async function running(options: { up?: boolean; features?: readonly string[] } = {}) {
  const home = await temporaryHome();
  const keys: FakeKeys = new Map();
  const operate = fakeOperate(() => keys);
  const docker = fakeDocker({
    respond: (args) => (args.includes("ps") ? (options.up !== false ? psUp : undefined) : operate(args)),
  });
  const fetch = fakeFetch((url, init) => {
    if (url.endsWith("/health"))
      return json({
        status: "ok",
        version: "0.10.0-beta",
        hostId: hostId(home),
        protocol: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION, features: [...(options.features ?? PROTOCOL_FEATURES)] },
      });
    if (url.endsWith("/ready")) return readyResponse();
    if (url.endsWith("/_studio/login-tokens")) return json({ token: "t" }, 201);
    const path = new URL(url).pathname;
    if (path === "/v1/me")
      return bearerIn(keys.values(), init)
        ? json({ kind: "application" })
        : json({ status: "rejected", code: "not_found", message: "Not found" }, 404);
    if (path === "/v1/workspaces" && (init?.method ?? "GET") === "GET") return json({ workspaces: WORKSPACES });
    if (path === "/v1/workspaces" && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      return json({ ...WORKSPACES[1], id: "ws_02", metadata: body.metadata ?? {}, keep: body.keep ?? true }, 201);
    }
    if (path === "/v1/agents") return json({ manifests: MANIFESTS });
    if (path === "/v1/agents/box" && init?.method === "DELETE")
      return json({ status: "rejected", code: "agent_in_use", message: "A session runs a version of it." }, 409);
    if (path === "/v1/agents/gone" && init?.method === "DELETE") return json({ name: "gone", deleted: false });
    if (path === "/v1/agents/box/versions/2") return json(MANIFESTS[0]);
    if (path === "/v1/agents/box/source/diff") return json({ name: "box", from: 1, to: 2, added: [], removed: [], changed: [] });
    if (path === "/v1/workspaces/users%2Falice" && init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      return json({ ...WORKSPACES[0], id: "users/alice", owner: body.owner ?? null, metadata: body.metadata ?? {}, keep: body.keep ?? true }, 201);
    }
    if (path === "/v1/workspaces/team-a%2Fproj-42/secrets/GH_TOKEN") return json({ name: "GH_TOKEN" });
    if (path.startsWith("/v1/workspaces/bot/secrets/")) return json({ name: path.split("/").at(-1) });
    if (path === "/v1/workspaces/team-a%2Fproj-42" && init?.method === "DELETE")
      return json({ id: "team-a/proj-42", deleted: true, sessions: 1 });
    if (path.startsWith("/v1/workspaces/") && init?.method === "DELETE") return json({ id: "x", deleted: false, sessions: 0 });
    return undefined;
  });
  const deps = testDeps(home, { docker, fetch });
  await runStackCommand("start", ["--no-open"], deps);
  deps.lines.length = 0;
  deps.errors.length = 0;
  docker.streamed.length = 0;
  return { home, deps, fetch, docker, keys };
}

describe("nylorun workspaces", () => {
  it("list prints the Tenant's workspaces with the application key cli, put once and kept in the Host root", async () => {
    const { home, deps, fetch, docker, keys } = await running();
    expect(await workspacesCommand(deps, ["list", "--metadata", "project=acme", "--state", "working", "--keep"])).toBe(0);
    expect(deps.lines).toEqual([
      "ID              KEEP  KIND  SANDBOX  STATE     SESSIONS  OWNER  METADATA",
      "team-a/proj-42  yes   pod   box@1    working   1         alice  project=acme",
      "ws_01           no    none  -        sleeping  0         -      -",
    ]);
    const request = fetch.requests.find((item) => item.url.includes("/v1/workspaces"))!;
    // The SDK checks the Runtime's protocol once, before its first request.
    expect(fetch.requests.filter((item) => item.url.endsWith("/health")).length).toBeGreaterThan(0);
    const query = new URL(request.url).searchParams;
    expect(query.get("metadata.project")).toBe("acme");
    expect(query.get("state")).toBe("working");
    expect(query.get("keep")).toBe("true");
    const headers = new Headers(request.init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${keys.get("cli")!.key}`);
    expect(headers.get("nylorun-protocol")).toBe(String(PROTOCOL_VERSION));
    const file = stackPaths(home).cliCredentials;
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      format: 1,
      applicationKey: keys.get("cli")!.key,
      principalId: "cli",
      managementKey: keys.get("cli-management")!.key,
      managementPrincipalId: "cli-management",
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // A later command reuses the kept keys: no second put.
    expect(await workspacesCommand(deps, ["list"])).toBe(0);
    expect(docker.calls.filter((args) => args.includes("keys"))).toHaveLength(2);
  });

  it("list --json prints the workspaces, and --no-keep asks for those sessions made for themselves", async () => {
    const { deps, fetch } = await running();
    expect(await workspacesCommand(deps, ["list", "--json"])).toBe(0);
    expect(JSON.parse(deps.lines.join("\n"))).toEqual(WORKSPACES);
    fetch.requests.length = 0;
    expect(await workspacesCommand(deps, ["list", "--no-keep", "--json"])).toBe(0);
    const request = fetch.requests.find((item) => new URL(item.url).pathname === "/v1/workspaces")!;
    expect(new URL(request.url).searchParams.get("keep")).toBe("false");
  });

  it("puts a workspace with its owner, metadata and keep, and creates one with an id the Runtime makes", async () => {
    const { deps, fetch } = await running();
    expect(
      await workspacesCommand(deps, ["put", "users/alice", "--owner", "alice", "--metadata", "team=a", "--no-keep"]),
    ).toBe(0);
    const put = fetch.requests.find((item) => item.init?.method === "PUT" && item.url.includes("/v1/workspaces/"))!;
    expect(new URL(put.url).pathname).toBe("/v1/workspaces/users%2Falice");
    expect(JSON.parse(String(put.init!.body))).toEqual({
      requestId: expect.any(String),
      owner: "alice",
      metadata: { team: "a" },
      keep: false,
    });
    expect(deps.errors).toEqual(["Workspace users/alice on Tenant home-root."]);
    deps.errors.length = 0;
    expect(await workspacesCommand(deps, ["create", "--metadata", "team=b"])).toBe(0);
    const created = fetch.requests.find((item) => item.init?.method === "POST" && item.url.endsWith("/v1/workspaces"))!;
    expect(JSON.parse(String(created.init!.body))).toMatchObject({ metadata: { team: "b" } });
    expect(deps.errors).toEqual(["Made workspace ws_02 on Tenant home-root."]);
  });

  it("rm deletes a workspace by an id with slashes, with its sessions, and says when there is none", async () => {
    const { deps, fetch } = await running();
    expect(await workspacesCommand(deps, ["rm", "team-a/proj-42"])).toBe(0);
    expect(deps.lines).toEqual(["Deleted workspace team-a/proj-42: 1 session, its sandbox, files and vault."]);
    const request = fetch.requests.find((item) => item.init?.method === "DELETE")!;
    expect(new URL(request.url).pathname).toBe("/v1/workspaces/team-a%2Fproj-42");
    expect(await workspacesCommand(deps, ["rm", "ghost"])).toBe(1);
    expect(deps.errors).toEqual(["No workspace ghost on Tenant home-root."]);
  });

  it("refuses the verbs a workspace has no counterpart for", async () => {
    const { deps } = await running();
    for (const verb of ["pin", "track", "fork", "restart", "triggers", "runs", "memories"])
      await expect(workspacesCommand(deps, [verb, "x"])).rejects.toMatchObject({
        exitCode: 2,
        message: expect.stringMatching(new RegExp(`^nylorun workspaces ${verb} was removed: `)),
      });
  });

  it("writes a slot's value from standard input", async () => {
    const { deps, fetch } = await running();
    const piped = { ...deps, stdin: { isTTY: false, text: async () => "ghp_example\n" } };
    expect(await workspacesCommand(piped, ["secrets", "put", "team-a/proj-42", "GH_TOKEN"])).toBe(0);
    const written = fetch.requests.find((item) => item.url.endsWith("/secrets/GH_TOKEN"))!;
    expect(new URL(written.url).pathname).toBe("/v1/workspaces/team-a%2Fproj-42/secrets/GH_TOKEN");
    expect(JSON.parse(String(written.init!.body))).toMatchObject({ value: "ghp_example" });
  });

  it("writes a slot's value with this installation's via and tool prefix", async () => {
    const { deps, fetch } = await running();
    const piped = { ...deps, stdin: { isTTY: false, text: async () => "sk-example\n" } };
    expect(
      await workspacesCommand(piped, ["secrets", "put", "bot", "DELEGATE", "--via", "https://bot.example.com/delegate", "--tool-prefix", "x-"]),
    ).toBe(0);
    const written = fetch.requests.find((item) => item.url.endsWith("/secrets/DELEGATE"))!;
    expect(JSON.parse(String(written.init!.body))).toMatchObject({ value: "sk-example", via: "https://bot.example.com/delegate", toolPrefix: "x-" });
    const file = join(mkdtempSync(join(tmpdir(), "nylorun-secret-")), "web.json");
    writeFileSync(file, JSON.stringify({ headers: { "x-litellm-api-key": "sk-x" } }));
    expect(await workspacesCommand(deps, ["secrets", "put", "bot", "WEB_KEY", file, "--via", "http://localhost:4100/mcp/web"])).toBe(0);
    const slot = fetch.requests.find((item) => item.url.endsWith("/secrets/WEB_KEY"))!;
    expect(JSON.parse(String(slot.init!.body))).toMatchObject({ headers: { "x-litellm-api-key": "sk-x" }, via: "http://localhost:4100/mcp/web" });
  });

  it("never starts a stopped Tenant", async () => {
    const { deps, docker } = await running({ up: false });
    await expect(workspacesCommand(deps, ["list"])).rejects.toMatchObject({ exitCode: 3 });
    expect(docker.streamed).toEqual([]);
  });

  it("checks its arguments", async () => {
    const { deps } = await running();
    await expect(workspacesCommand(deps, [])).rejects.toMatchObject({ exitCode: 2 });
    await expect(workspacesCommand(deps, ["rm"])).rejects.toMatchObject({ exitCode: 2 });
    await expect(workspacesCommand(deps, ["list", "--metadata", "nokey"])).rejects.toMatchObject({ exitCode: 2 });
  });
});

describe("nylorun agents", () => {
  it("list prints each agent's latest version, kind, harness and sessions", async () => {
    const { deps } = await running();
    expect(await agentsCommand(deps, ["list"])).toBe(0);
    expect(deps.lines).toEqual([
      "NAME  VERSION  KIND  HARNESS         SESSIONS",
      "box   2        pod   nylorun         2",
      "desk  1        none  nylorun (flow)  0",
    ]);
  });

  it("get reads a version by name@n, diff compares two, and rm says when an agent is in use or gone", async () => {
    const { deps, fetch } = await running();
    expect(await agentsCommand(deps, ["get", "box@2"])).toBe(0);
    expect(fetch.requests.some((item) => item.url.endsWith("/v1/agents/box/versions/2"))).toBe(true);
    expect(JSON.parse(deps.lines.join("\n"))).toMatchObject({ name: "box", version: 2 });
    deps.lines.length = 0;
    expect(await agentsCommand(deps, ["diff", "box", "1", "2"])).toBe(0);
    expect(fetch.requests.some((item) => item.url.endsWith("/v1/agents/box/source/diff?from=1&to=2"))).toBe(true);
    await expect(agentsCommand(deps, ["diff", "box", "one", "2"])).rejects.toMatchObject({ exitCode: 2 });
    await expect(agentsCommand(deps, ["rm", "box"])).rejects.toThrow(/A session runs a version of it \(agent_in_use\)\. HTTP 409\./);
    expect(await agentsCommand(deps, ["rm", "gone"])).toBe(1);
    expect(deps.errors).toEqual(["No agent gone on Tenant home-root."]);
  });

  it("refuses the verbs of the Agents of protocol 16–18, naming nylorun workspaces", async () => {
    const { deps, fetch } = await running();
    const before = fetch.requests.length;
    for (const verb of ["put", "stop", "reset", "snapshot", "restore", "secrets", "events", "delete-version"])
      await expect(agentsCommand(deps, [verb, "x"])).rejects.toMatchObject({
        exitCode: 2,
        message: `Agents are definitions now; this is nylorun workspaces ${verb}.`,
      });
    for (const verb of ["pin", "track", "fork", "restart", "triggers", "runs", "memories"])
      await expect(agentsCommand(deps, [verb, "x"])).rejects.toMatchObject({
        exitCode: 2,
        message: expect.stringMatching(new RegExp(`^nylorun agents ${verb} was removed: `)),
      });
    expect(fetch.requests.length).toBe(before);
  });

  it("checks its arguments", async () => {
    const { deps } = await running();
    await expect(agentsCommand(deps, [])).rejects.toMatchObject({ exitCode: 2 });
    await expect(agentsCommand(deps, ["rm"])).rejects.toMatchObject({ exitCode: 2 });
    await expect(agentsCommand(deps, ["save", "agent.json"])).rejects.toMatchObject({ exitCode: 2 });
    await expect(agentsCommand(deps, ["get", "no/such"])).rejects.toMatchObject({ exitCode: 2 });
  });
});
