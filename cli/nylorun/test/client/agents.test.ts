import { PROTOCOL_FEATURES, PROTOCOL_VERSION } from "@nylorun/core/compatibility";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runStackCommand } from "../../src/stack/commands.js";
import { stackPaths } from "../../src/stack/paths.js";
import { agentsCommand } from "../../src/client/agents.js";
import { sessionsCommand } from "../../src/client/sessions.js";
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

/** A running Tenant whose Runtime answers the agent, session sandbox and secrets routes. */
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
    if (path === "/v1/agents") return json({ manifests: MANIFESTS });
    if (path === "/v1/agents/box" && init?.method === "DELETE")
      return json({ status: "rejected", code: "agent_in_use", message: "A session runs a version of it." }, 409);
    if (path === "/v1/agents/gone" && init?.method === "DELETE") return json({ name: "gone", deleted: false });
    if (path === "/v1/agents/box/versions/2") return json(MANIFESTS[0]);
    if (path === "/v1/agents/box/source/diff") return json({ name: "box", from: 1, to: 2, added: [], removed: [], changed: [] });
    if (path.startsWith("/v1/sessions/s1/secrets/")) return json({ name: path.split("/").at(-1) });
    if (path === "/v1/sessions/s1/sandbox") return json({ id: "sbx_1", session: "s1", kind: "pod" });
    return undefined;
  });
  const deps = testDeps(home, { docker, fetch });
  await runStackCommand("start", ["--no-open"], deps);
  deps.lines.length = 0;
  deps.errors.length = 0;
  docker.streamed.length = 0;
  return { home, deps, fetch, docker, keys };
}

describe("nylorun sessions secrets and sandbox", () => {
  it("writes a slot's value from standard input", async () => {
    const { deps, fetch } = await running();
    const piped = { ...deps, stdin: { isTTY: false, text: async () => "ghp_example\n" } };
    expect(await sessionsCommand(piped, ["secrets", "put", "s1", "GH_TOKEN"])).toBe(0);
    const written = fetch.requests.find((item) => item.url.endsWith("/secrets/GH_TOKEN"))!;
    expect(new URL(written.url).pathname).toBe("/v1/sessions/s1/secrets/GH_TOKEN");
    expect(JSON.parse(String(written.init!.body))).toMatchObject({ value: "ghp_example" });
  });

  it("writes a slot's value with this installation's via and tool prefix", async () => {
    const { deps, fetch } = await running();
    const piped = { ...deps, stdin: { isTTY: false, text: async () => "sk-example\n" } };
    expect(
      await sessionsCommand(piped, ["secrets", "put", "s1", "DELEGATE", "--via", "https://bot.example.com/delegate", "--tool-prefix", "x-"]),
    ).toBe(0);
    const written = fetch.requests.find((item) => item.url.endsWith("/secrets/DELEGATE"))!;
    expect(JSON.parse(String(written.init!.body))).toMatchObject({ value: "sk-example", via: "https://bot.example.com/delegate", toolPrefix: "x-" });
    const file = join(mkdtempSync(join(tmpdir(), "nylorun-secret-")), "web.json");
    writeFileSync(file, JSON.stringify({ headers: { "x-litellm-api-key": "sk-x" } }));
    expect(await sessionsCommand(deps, ["secrets", "put", "s1", "WEB_KEY", file, "--via", "http://localhost:4100/mcp/web"])).toBe(0);
    const slot = fetch.requests.find((item) => item.url.endsWith("/secrets/WEB_KEY"))!;
    expect(JSON.parse(String(slot.init!.body))).toMatchObject({ headers: { "x-litellm-api-key": "sk-x" }, via: "http://localhost:4100/mcp/web" });
  });

  it("reads a session's sandbox with the application key cli", async () => {
    const { deps } = await running();
    expect(await sessionsCommand(deps, ["sandbox", "get", "s1"])).toBe(0);
    expect(JSON.parse(deps.lines.join("\n"))).toMatchObject({ id: "sbx_1", session: "s1" });
  });

  it("never starts a stopped Tenant", async () => {
    const { deps, docker } = await running({ up: false });
    await expect(sessionsCommand(deps, ["sandbox", "get", "s1"])).rejects.toMatchObject({ exitCode: 3 });
    expect(docker.streamed).toEqual([]);
  });

  it("checks its arguments", async () => {
    const { deps } = await running();
    await expect(sessionsCommand(deps, ["sandbox"])).rejects.toMatchObject({ exitCode: 2 });
    await expect(sessionsCommand(deps, ["sandbox", "get"])).rejects.toMatchObject({ exitCode: 2 });
    await expect(sessionsCommand(deps, ["sandbox", "restore", "s1", "v2"])).rejects.toMatchObject({ exitCode: 2 });
    await expect(sessionsCommand(deps, ["secrets", "rm", "s1"])).rejects.toMatchObject({ exitCode: 2 });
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

  it("refuses the verbs of the Agents of protocol 16–18, naming nylorun sessions sandbox and secrets", async () => {
    const { deps, fetch } = await running();
    const before = fetch.requests.length;
    for (const verb of ["stop", "reset", "snapshot", "restore", "events", "delete-version"])
      await expect(agentsCommand(deps, [verb, "x"])).rejects.toMatchObject({
        exitCode: 2,
        message: `Agents are definitions now; this is nylorun sessions sandbox ${verb}, by session.`,
      });
    await expect(agentsCommand(deps, ["secrets", "x"])).rejects.toMatchObject({
      exitCode: 2,
      message: "Agents are definitions now; this is nylorun sessions secrets, by session.",
    });
    await expect(agentsCommand(deps, ["put", "x"])).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining("nylorun apply") });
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
