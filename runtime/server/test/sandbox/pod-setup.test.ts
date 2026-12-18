/**
 * Pod setup against an in-memory sandboxes service: a pod sandbox's `setup` and `files` (the
 * runtime section of the version its sandbox runs). The join hands the engine its disk's plan;
 * input files come only through the host routes, indexed into the applied recipe; a failed setup
 * fails the pod (and stays failed while the pod is ready) until a turn start asks it to run
 * again; a session's file (protocol 23: definition files are named by hash) is refused when the
 * agent is published, and so
 * is setup with no sandbox (kind none) and kind virtual, which was removed. A session on a new
 * version repoints its sandbox: its setup runs at the pod's next start on the same volume. A setup
 * that ran is a `sandbox.setup_completed` event on the session that owns the sandbox, with its
 * steps; setup commands get the session's vault variables as stand-ins, as a turn's commands do.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import type { RuntimeSection } from "@nylorun/core/contracts";
import type { ModelProvider } from "../../src/core/provider.js";
import type { CredentialProvider } from "../../src/gates/credential-provider.js";
import { startHarnessListener, type HarnessListener } from "../../src/harness-api/ws-server.js";
import type { HostAuthority } from "../../src/sandbox/join.js";
import { podName } from "../../src/sandbox/pods/name.js";
import { fakeSandboxes, type FakeSandboxes } from "../../src/testing/fake-sandboxes.js";
import { startTestTenant } from "../support/tenant.js";
import { manifestOf, writeManifest } from "../support/agents.js";

const APP = "sandbox-setup-app-key-aaaaaaaaaaaa";
const KEK = Buffer.alloc(32, 9).toString("base64");

let runtime: Awaited<ReturnType<typeof startTestTenant>>;
let fake: FakeSandboxes;
let hosts: HostAuthority;
let listener: HarnessListener;
let tenantId: string;
let seed: string;
const seedFiles = () => [{ path: "/workspace/seed", files: { "seed.txt": seed } }];

const model: ModelProvider = async () => ({ output: [{ type: "text", text: "core" }] });
/** Names GITHUB_TOKEN for the session of key `setup/keys` only, and NPM_TOKEN as one it can't use. */
const credentialProvider: CredentialProvider = {
  url: "http://provider.test",
  async sessionVariables(_tenantId, sessionId) {
    if (sessionId !== owner("setup/keys")) return { variables: [], unavailable: [] };
    return {
      variables: [
        { name: "GITHUB_TOKEN", hosts: ["github.com"], header: "Authorization" },
        { name: "REGION", hosts: ["region.test"], header: "Authorization" },
      ],
      unavailable: [{ name: "NPM_TOKEN", hosts: ["registry.npmjs.org"], header: "Authorization", reason: "needs_value" }],
    };
  },
  async sessionCredential() {
    return { status: "none" };
  },
};

async function call(method: string, path: string, body?: unknown, key = APP) {
  const response = await fetch(`${runtime.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : {} };
}
/** Each test's sandbox, by a key of its own: the session that owns it opens on agent `key` with `-` for `/`. */
const owner = (key: string) => `open-${key.replaceAll("/", "-")}`;
const path = (key: string) => `/v1/sessions/${encodeURIComponent(owner(key))}/sandbox`;
/** The sandbox id of each key's owner session, as `createPod` read it. */
const sandboxIds = new Map<string, string>();
const sbx = (key: string) => sandboxIds.get(key)!;
const headers = { authorization: `Bearer ${APP}`, "content-type": "application/json" };
const bot = Agent({ id: "bot", name: "bot" }).instructions("Work.").build();
/** Publishes agent `name` (a key with `-` for `/`): bot's loop on `runtime`. */
const save = (id: string, section: RuntimeSection) =>
  writeManifest(runtime.url, headers, manifestOf(bot, { name: id.replaceAll("/", "-"), runtime: section }));

async function until<T>(what: string, read: () => Promise<T>, ok: (value: T) => boolean, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`${what}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Opens key `key`'s owner session, with a sandbox of its own, on agent `agent` (default the key's). */
const open = (key: string, agent = key.replaceAll("/", "-")) =>
  call("PUT", `/v1/sessions/${owner(key)}`, { requestId: owner(key), agent, ownerUserId: "app:ada" });

/** Publishes a pod agent for `key` and opens its owner session, which gives the session's sandbox its pod. */
async function createPod(key: string, section: Omit<RuntimeSection, "kind">) {
  const saved = await save(key, { kind: "pod", ...section });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const opened = await open(key);
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  const view = (await call("GET", path(key))).body;
  sandboxIds.set(key, view.id);
  const name = podName(tenantId, view.id, view.compute.pod.volumeGeneration);
  await until("the pod runs", async () => fake.podUid(name), (uid) => uid !== undefined);
  return { name, view };
}

beforeAll(async () => {
  fake = fakeSandboxes();
  runtime = await startTestTenant({
    applicationKey: APP,
    vaultKek: KEK,
    modelProvider: model,
    credentialProvider,
    pods: { client: fake, harnessImage: "nylorun-runtime:test" },
  });
  hosts = runtime.handle.hostAuthority!()!;
  tenantId = runtime.handle.envelope.id;
  listener = await startHarnessListener({
    host: "127.0.0.1",
    port: 0,
    allowedHosts: [],
    attach: async () => (channel, peer) => runtime.handle.attachHarness!(channel, peer),
    hosts: async () => runtime.handle.hostAuthority?.(),
    logger: { info: () => undefined, warn: () => undefined },
  });
  // Definition files are named by hash (protocol 23: a session's files are not).
  seed = `sha256:${createHash("sha256").update("seed bytes\n").digest("hex")}`;
  const uploaded = await fetch(`${runtime.url}/v1/definition-files/${seed}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${APP}`, "content-type": "application/octet-stream" },
    body: "seed bytes\n",
  });
  expect(uploaded.status, await uploaded.clone().text()).toBe(201);
});

afterAll(async () => {
  await listener?.close();
  await runtime?.close();
});

describe("a pod sandbox's setup and input files", { timeout: 90_000 }, () => {
  it("refuses setup and files without a pod, kind virtual, and a session's file, at save", async () => {
    const none = await save("setup/none", {
      kind: "none",
      setup: [{ command: "true" }],
      files: seedFiles(),
    });
    expect(none.status).toBe(400);
    expect(String(none.body.message)).toMatch(/setup is for an Agent with a sandbox: kind none has none/);
    expect(String(none.body.message)).toMatch(/files is for an Agent with a sandbox: kind none has none/);
    const virtual = await save("setup/virtual", { kind: "virtual", setup: [{ command: "true" }] });
    expect(virtual.status).toBe(400);
    expect(virtual.body.code).toBe("virtual_sandbox_removed");
    const missing = await save("setup/missing", {
      kind: "pod",
      files: [{ artifactId: `af_${"0".repeat(26)}`, version: 1, path: "/workspace/seed.txt" }],
    });
    expect(missing.status).toBe(400);
    expect(String(missing.body.message)).toMatch(/is a session file; name definition files by hash instead/);
    const outside = await save("setup/outside", {
      kind: "pod",
      files: [{ path: "/etc", files: { "seed.txt": seed } }],
    });
    expect(outside.status).toBe(400);
    for (const name of ["setup-none", "setup-virtual", "setup-missing", "setup-outside"])
      expect((await call("GET", `/v1/agent-manifests/${name}`)).status).toBe(404);
  });

  it("hands the plan to the engine at join, and serves only the recipe's input files", async () => {
    const { name, view } = await createPod("setup/one", {
      setup: [{ command: "npm ci", cwd: "/workspace/app", timeout: "15m" }, { command: "echo ready" }],
      files: seedFiles(),
    });
    expect(view.recipe.setup).toHaveLength(2);
    expect(view.recipe.files).toEqual(seedFiles());
    await call("PUT", `/v1/sessions/${owner("setup/one")}/secrets/REGION`, { type: "environment_variable", value: "eu-west-1" });
    const joined = await hosts.join({ sandboxId: sbx("setup/one"), podUid: fake.podUid(name)!, joinToken: fake.joinToken(name)! });
    expect(joined.setup).toEqual({
      // The sandbox's first recipe is empty; its session's version's is its second.
      recipeVersion: 2,
      setupHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      commands: [
        { command: "npm ci", cwd: "/workspace/app", timeoutMs: 15 * 60_000 },
        { command: "echo ready", cwd: "/workspace", timeoutMs: 10 * 60_000 },
      ],
      files: [{ index: 0, path: "/workspace/seed" }],
      environment: { REGION: "eu-west-1" },
    });

    const base = listener.url.replace(/^ws/, "http");
    const get = (suffix: string, token = joined.hostToken) =>
      fetch(`${base}/host/${suffix}`, { headers: { authorization: `Bearer ${token}` } });
    const listing = await get("files/0");
    expect(listing.status).toBe(200);
    expect(listing.headers.get("x-nylorun-artifact-kind")).toBe("folder");
    expect(await (await get("files/0/seed.txt")).text()).toBe("seed bytes\n");
    expect((await get("files/1")).status).toBe(404);
    expect((await get("files/0/inside")).status).toBe(404);
    expect((await get("files/0", "not-a-token")).status).toBe(401);
    const state = (await (await get("setup")).json()) as { retry: boolean };
    expect(state.retry).toBe(true);
  });

  it("copies files by content hash: refused until the Tenant holds them, then served as a folder", async () => {
    const { createHash } = await import("node:crypto");
    const bytes = "#!/bin/sh\necho kit\n";
    const sha256 = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const files = [{ path: "/workspace/kit", files: { "bin/run.sh": sha256, "README.md": sha256 } }];
    const missing = await save("setup/hashed", { kind: "pod", files });
    expect(missing.status).toBe(400);
    expect(String(missing.body.message)).toContain(`names ${sha256}, which the Tenant does not hold`);
    const escape = await save("setup/hashed", { kind: "pod", files: [{ path: "/workspace/kit", files: { "../x": sha256 } }] });
    expect(escape.status).toBe(400);
    const uploaded = await fetch(`${runtime.url}/v1/definition-files/${sha256}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${APP}`, "content-type": "application/octet-stream" },
      body: bytes,
    });
    expect(uploaded.status).toBe(201);

    const { name, view } = await createPod("setup/hashed", { files });
    expect(view.recipe.files).toEqual(files);
    const joined = await hosts.join({ sandboxId: sbx("setup/hashed"), podUid: fake.podUid(name)!, joinToken: fake.joinToken(name)! });
    expect(joined.setup?.files).toEqual([{ index: 0, path: "/workspace/kit" }]);
    const base = listener.url.replace(/^ws/, "http");
    const get = (suffix: string) => fetch(`${base}/host/${suffix}`, { headers: { authorization: `Bearer ${joined.hostToken}` } });
    const listing = await get("files/0");
    expect(listing.headers.get("x-nylorun-artifact-kind")).toBe("folder");
    expect(((await listing.json()) as { entries: unknown[] }).entries).toEqual([
      { path: "bin/run.sh", size: bytes.length },
      { path: "README.md", size: bytes.length },
    ]);
    expect(await (await get(`files/0/${encodeURIComponent("bin/run.sh")}`)).text()).toBe(bytes);
    // As the engine asks for it: each segment encoded.
    expect(await (await get("files/0/bin/run.sh")).text()).toBe(bytes);
    expect((await get("files/0/other.txt")).status).toBe(404);
  });

  it("a failed setup fails the pod and stays failed while the pod is ready, until a turn start", async () => {
    const { name } = await createPod("setup/fails", { setup: [{ command: "exit 3" }] });
    const joined = await hosts.join({ sandboxId: sbx("setup/fails"), podUid: fake.podUid(name)!, joinToken: fake.joinToken(name)! });
    await hosts.reportSetup(joined.hostToken, { status: "failed", index: 0, exitCode: 3, output: "boom\n" });
    const failed = (await call("GET", path("setup/fails"))).body;
    expect(failed.compute.pod).toMatchObject({ observed: "failed" });
    expect(failed.state).toBe("failing");
    expect(failed.compute.pod.reason).toMatch(/^setup: command 1 \(exit 3\) exited 3: boom/);
    const events = (await call("GET", `${path("setup/fails")}/events`)).body.events as { type: string; payload: any }[];
    expect(events.at(-1)).toMatchObject({
      type: "sandbox.failed",
      payload: { setup: { index: 0, exitCode: 3, output: "boom\n" } },
    });
    // A reconcile with the pod ready keeps the failure.
    await runtime.handle.worker!.sandbox!(sbx("setup/fails"), "reconcile", new AbortController().signal);
    expect((await call("GET", path("setup/fails"))).body.compute.pod.observed).toBe("failed");
    expect((await hosts.setup(joined.hostToken)).retry).toBe(false);
    // A success clears nothing by itself.
    await hosts.reportSetup(joined.hostToken, { status: "ok" });
    expect((await call("GET", path("setup/fails"))).body.compute.pod.observed).toBe("failed");

    // A turn start asks the pod to run again: the engine is told to run its setup again.
    const sent = await call("POST", `/v1/sessions/${owner("setup/fails")}/commands`, {
      type: "message",
      requestId: "m1",
      idempotencyKey: "m1",
      content: "go",
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    // The pod is kept: a reconcile applies nothing new, and the engine's host token still serves.
    await runtime.handle.worker!.sandbox!(sbx("setup/fails"), "reconcile", new AbortController().signal);
    const again = await until("retry", () => hosts.setup(joined.hostToken), (state) => state.retry);
    expect(again.setup?.commands).toEqual([{ command: "exit 3", cwd: "/workspace", timeoutMs: 10 * 60_000 }]);
  });

  it("runs a new version's setup at the pod's next start, on the same volume, when a session repoints it", async () => {
    const id = "setup/moves";
    const { name } = await createPod(id, { setup: [{ command: "echo one" }] });
    const first = await hosts.join({ sandboxId: sbx(id), podUid: fake.podUid(name)!, joinToken: fake.joinToken(name)! });
    await hosts.reportSetup(first.hostToken, { status: "ok" });

    // The session moves to version 2: at its next turn its sandbox is repointed, and the pod
    // starts again on version 2.
    expect((await save(id, { kind: "pod", setup: [{ command: "exit 4" }] })).status).toBe(200);
    const moved = await call("PUT", `/v1/sessions/${owner(id)}/agent`, { agent: `${id.replaceAll("/", "-")}@2` });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);

    // A turn wakes it on the same volume, and the engine runs the new setup.
    const sent = await call("POST", `/v1/sessions/${owner(id)}/commands`, { type: "message", requestId: "m1", idempotencyKey: "m1", content: "go" });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await until("the pod runs again", async () => fake.podUid(name), (uid) => uid !== undefined);
    expect((await call("GET", path(id))).body).toMatchObject({ agent: { version: 2 }, recipe: { setup: [{ command: "exit 4" }] } });
    const second = await hosts.join({ sandboxId: sbx(id), podUid: fake.podUid(name)!, joinToken: fake.joinToken(name)! });
    expect(second.setup?.commands).toEqual([{ command: "exit 4", cwd: "/workspace", timeoutMs: 10 * 60_000 }]);
    expect(second.setup?.setupHash).not.toBe(first.setup?.setupHash);

    // Its setup fails: the pod fails, on the version it was pointed at.
    await hosts.reportSetup(second.hostToken, { status: "failed", index: 0, exitCode: 4, output: "no\n" });
    const failed = (await call("GET", path(id))).body;
    expect(failed).toMatchObject({
      agent: { version: 2 },
      state: "failing",
      compute: { pod: { volumeGeneration: 0, observed: "failed" } },
    });
    await call("POST", `/v1/sessions/${owner(id)}/commands`, { type: "cancel", requestId: "c1", idempotencyKey: "c1" });
    await until("settled", async () => (await call("GET", `/v1/sessions/${owner(id)}`)).body, (body) => body.activeTurnId === null, 60_000);
  });

  it("gives setup commands the owner session's vault variables as stand-ins, under the sandbox's own", async () => {
    const id = "setup/keys";
    const { name } = await createPod(id, { setup: [{ command: "git clone https://github.com/acme/app" }] });
    await call("PUT", `/v1/sessions/${owner(id)}/secrets/REGION`, { type: "environment_variable", value: "eu-west-1" });
    const joined = await hosts.join({ sandboxId: sbx(id), podUid: fake.podUid(name)!, joinToken: fake.joinToken(name)! });
    expect(joined.setup?.environment).toEqual({
      GITHUB_TOKEN: "nylorun_managed",
      NPM_TOKEN: "nylorun_managed",
      // The sandbox's own value wins.
      REGION: "eu-west-1",
    });
    // The stand-ins are not the setup: they don't change its hash.
    const again = await hosts.setup(joined.hostToken);
    expect(again.setup?.environment).toEqual(joined.setup?.environment);
    expect(again.setup?.setupHash).toBe(joined.setup?.setupHash);
  });

  it("records a setup that ran on the owner session: its steps, or its failure from an older engine", async () => {
    const id = "setup/events";
    const { name } = await createPod(id, { setup: [{ command: "echo one" }, { command: "exit 5" }] });
    const joined = await hosts.join({ sandboxId: sbx(id), podUid: fake.podUid(name)!, joinToken: fake.joinToken(name)! });
    const setupEvents = async () =>
      ((await call("GET", `/v1/sessions/${owner(id)}/items?limit=200`)).body.items as { type: string; payload: any }[]).filter(
        (event) => event.type === "sandbox.setup_completed",
      );
    // An older engine's success says nothing ran: no event.
    await hosts.reportSetup(joined.hostToken, { status: "ok" });
    expect(await setupEvents()).toEqual([]);

    const steps = [
      { kind: "file", path: "/workspace/seed", durationMs: 4 },
      { kind: "command", command: "echo one", cwd: "/workspace", exitCode: 0, durationMs: 12 },
    ];
    await hosts.reportSetup(joined.hostToken, { status: "ok", reason: "new_disk", durationMs: 20, steps });
    expect(await setupEvents()).toMatchObject([{ payload: { status: "ok", reason: "new_disk", durationMs: 20, steps } }]);

    const failed = [...steps, { kind: "command", command: "exit 5", cwd: "/workspace", exitCode: 5, durationMs: 3 }];
    await hosts.reportSetup(joined.hostToken, {
      status: "failed",
      index: 1,
      exitCode: 5,
      output: "nope\n",
      reason: "setup_changed",
      durationMs: 25,
      steps: failed,
    });
    const recorded = await setupEvents();
    expect(recorded).toHaveLength(2);
    expect(recorded[1]!.payload).toEqual({
      status: "failed",
      reason: "setup_changed",
      durationMs: 25,
      steps: failed,
      failedStep: 2,
      output: "nope\n",
    });
    // The sandbox's own record is as before.
    const events = (await call("GET", `${path(id)}/events`)).body.events as { type: string; payload: any }[];
    expect(events.at(-1)).toMatchObject({ type: "sandbox.failed", payload: { setup: { index: 1, exitCode: 5 } } });

    // An older engine's failure, with no steps, is still recorded.
    await hosts.reportSetup(joined.hostToken, { status: "failed", index: 0, exitCode: 1, output: "old\n" });
    expect((await setupEvents()).at(-1)!.payload).toEqual({ status: "failed", output: "old\n" });
  });
});
