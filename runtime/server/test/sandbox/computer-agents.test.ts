/**
 * Computer Agents in the Runtime against an in-memory sandboxes service
 * (`fake-sandboxes.ts`) and a sandbox gateway that serves each computer's routes
 * (`harness/computer.ts`) from a local workspace:
 *
 * - A turn does not wake a sleeping computer; its first command does, and a failed one is
 *   still asked to run by a turn.
 * - An idle suspend measures the disk first (`diskBytes` on `agent.suspended`), at most hourly,
 *   and a wake logs how long it waited; each stretch of awake time starts with `agent.resumed`.
 * - A command that outlives its turn holds the computer awake: the idle suspend waits until no
 *   command has started or ended for the idle period.
 * - An Agent saved with kind `virtual` (a removed kind) runs nothing, and moves to a pod with an
 *   explicit `PUT`, keeping its sessions, memory, vault and triggers, seeded from a disk version of
 *   its own or of another Agent; a save alone does not move it, and every refusal.
 * - Disk versions copy the computer's own disk (`POST /v1/disk`): a snapshot holds its files, and
 *   a restore and a seed write them onto the computer's new volume, never this machine's.
 */
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import type { RuntimeSection } from "@nylorun/core/contracts";
import { localBackend } from "../../src/adapters/sandbox/local.js";
import { computerHandler } from "../../src/harness/computer.js";
import { DISK_MEASURE_COMMAND, signTicket } from "../../src/sandbox/computer.js";
import { podName } from "../../src/sandbox/pods/name.js";
import type { ExecRequest, SandboxHandle } from "../../src/sandbox/types.js";
import type { Logger } from "../../src/tenant/types.js";
import { fakeSandboxes, type FakeSandboxes } from "../../src/testing/fake-sandboxes.js";
import { startTestTenant } from "../support/tenant.js";
import { testTenantPool } from "../support/store.js";
import { manifestOf, saveManifest, storeVersion, writeManifest } from "../support/agents.js";
import { asVirtual, moveDiskVersions } from "../support/virtual-agents.js";

const APP = "computer-agents-app-key-aaaaaaaaaaa";
const KEK = Buffer.alloc(32, 5).toString("base64");

let runtime: Awaited<ReturnType<typeof startTestTenant>>;
/** While set, model calls wait for it: a turn that keeps running. */
let gate: Promise<void> | undefined;
let fake: FakeSandboxes;
let gateway: Server;
/** The private half of the computers' ticket key: what core signs with. */
let ticketKey: import("node:crypto").KeyObject;
/** Every command each computer ran, by sandbox name. */
const ran = new Map<string, string[]>();
/** Each computer's workspace on this machine, by sandbox name. */
const workspaces = new Map<string, string>();
const logged: { message: string; fields?: Record<string, unknown> }[] = [];
const logger: Logger = {
  info: (message, fields) => void logged.push({ message, ...(fields ? { fields } : {}) }),
  warn: (message, fields) => void logged.push({ message, ...(fields ? { fields } : {}) }),
  error: () => undefined,
};

const headers = { authorization: `Bearer ${APP}`, "content-type": "application/json" };
const bot = Agent({ id: "bot", name: "Bot" }).instructions("Answer.").build();
/** Saves a version; one with memory, which a save refuses, is inserted as one saved before was. */
const save = (name: string, section: RuntimeSection, options: { memory?: boolean } = {}) => {
  const manifest = manifestOf(bot, {
    name,
    runtime: section,
    ...(options.memory ? { memory: { access: "read_write" as const, instructions: "Keep notes." } } : {}),
  });
  return options.memory ? storeVersion(runtime, manifest) : saveManifest(runtime.url, headers, manifest);
};

async function call(method: string, path: string, body?: unknown, management = false): Promise<{ status: number; body: any }> {
  const response = await fetch(`${runtime.url}${path}`, {
    method,
    headers: { ...headers, ...(management ? { authorization: `Bearer ${runtime.managementKey}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    return { status: response.status, body: text };
  }
}
const path = (id: string) => `/v1/agents/${encodeURIComponent(id)}`;
const view = async (id: string) => (await call("GET", path(id))).body;
const events = async (id: string) =>
  ((await call("GET", `${path(id)}/events`)).body.events as { type: string; payload: any }[]);

async function until<T>(what: string, read: () => Promise<T>, ok: (value: T) => boolean, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`${what}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

let messages = 0;
async function send(sessionId: string): Promise<void> {
  messages += 1;
  const sent = await call("POST", `/v1/sessions/${sessionId}/commands`, {
    type: "message",
    requestId: `m${messages}`,
    idempotencyKey: `m${messages}`,
    content: "hello",
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
}
async function message(sessionId: string): Promise<void> {
  await send(sessionId);
  await until("the turn ends", async () => (await call("GET", `/v1/sessions/${sessionId}`)).body, (body) =>
    ["completed", "failed", "cancelled"].includes(body.status) && body.activeTurnId === null, 30_000);
}
async function open(sessionId: string, agent: string): Promise<void> {
  const opened = await call("PUT", `/v1/sessions/${sessionId}`, { requestId: `open-${sessionId}`, agent, ownerUserId: "app:ada" });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
}
const bash = (sessionId: string, command: string) => call("POST", `/v1/sessions/${sessionId}/sandbox/bash`, { command });

/** A computer's handle: a local workspace, with `/workspace` mapped onto it and the disk measure answered. */
function computerHandle(name: string, local: SandboxHandle, root: string): SandboxHandle {
  const mapped = (path: string) => path.replace(/^\/workspace(?=\/|$)/, join(root, "workspace")).replace(/^\/harness(?=\/|$)/, join(root, "harness"));
  return new Proxy(local, {
    get(target, prop) {
      if (prop === "exec")
        return async (request: ExecRequest, signal: AbortSignal) => {
          ran.set(name, [...(ran.get(name) ?? []), request.command]);
          if (request.command === DISK_MEASURE_COMMAND)
            return { exitCode: 0, stdout: "12\t/workspace\n4\t/skills\n", stderr: "", killed: false, timedOut: false };
          return target.exec({ ...request, cwd: mapped(request.cwd) }, signal);
        };
      if (prop === "readFile" || prop === "readBytes" || prop === "writeFile" || prop === "listFiles")
        return (file: string, ...rest: unknown[]) => (target as any)[prop](mapped(file), ...rest);
      if (prop === "workspace") return "/workspace";
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

beforeAll(async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  ticketKey = privateKey;
  const handlers = new Map<string, Promise<ReturnType<typeof computerHandler>>>();
  const handlerOf = (name: string) => {
    let handler = handlers.get(name);
    if (!handler) {
      handler = (async () => {
        const root = mkdtempSync(join(tmpdir(), "computer-agent-"));
        mkdirSync(join(root, "workspace"));
        mkdirSync(join(root, "harness"));
        workspaces.set(name, join(root, "workspace"));
        const local = await localBackend({
          env: { PATH: process.env.PATH },
          workspace: join(root, "workspace"),
          harnessRoot: join(root, "harness"),
          shell: "/bin/sh",
        }).open({ key: name, cpus: 1, memoryMiB: 512, network: { preset: "none", hosts: [], suffixes: [] } });
        return computerHandler({ handle: computerHandle(name, local, root), key: publicKey, name, ready: () => true });
      })();
      handlers.set(name, handler);
    }
    return handler;
  };
  // The sandbox gateway: `/<sandbox>/<route>` to that computer's routes.
  gateway = createServer((request, response) => {
    const match = /^\/([^/?]+)(.*)$/.exec(request.url ?? "/");
    if (!match) return void response.writeHead(404).end();
    request.url = match[2]!.startsWith("/") ? match[2]! : `/${match[2]!}`;
    void handlerOf(match[1]!).then((handler) => handler(request, response));
  });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  fake = fakeSandboxes();
  runtime = await startTestTenant({
    applicationKey: APP,
    vaultKek: KEK,
    modelProvider: async () => {
      await gate;
      return { output: [{ type: "text", text: "no command" }] };
    },
    logger,
    // The Tenant sweep writes pending seeds, through each computer's own disk route.
    sweepIntervalMs: 1_000,
    pods: {
      client: fake,
      harnessImage: "nylorun-runtime:test",
      computer: {
        gatewayUrl: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`,
        ticketKey: privateKey,
        ttlMs: 600_000,
      },
    },
  });
  expect((await call("PUT", "/v1/tenant/sandbox", { requestId: "cfg", limits: { idle: "2s" } }, true)).status).toBe(200);
}, 60_000);

afterAll(async () => {
  await runtime?.close();
  await new Promise((resolve) => gateway?.close(resolve));
});

/** A computer Agent `id`, running, then suspended as idle (the Tenant's idle is 2 s). */
async function sleepingComputer(id: string, manifest: string): Promise<string> {
  await save(manifest, { kind: "pod" });
  const made = await until("created", () => call("PUT", path(id), { manifest }), (reply) => reply.status !== 409);
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  await until("idle suspended", () => view(id), (body) => body.compute.pod.desired === "suspended" && body.compute.pod.observed === "suspended", 30_000);
  return nameOf(id);
}
/** The sandbox name of Agent `id`'s first computer. */
const nameOf = (id: string) => podName(runtime.handle.envelope.id, id, 0);

describe("a computer wakes on its first command", { timeout: 90_000 }, () => {
  it("measures the disk before an idle suspend", async () => {
    await sleepingComputer("wake/one", "wake-one");
    // Its awake time starts with agent.resumed and ends with the suspend.
    const lifecycle = (await events("wake/one")).filter((event) => ["agent.resumed", "agent.suspended"].includes(event.type));
    expect(lifecycle.map((event) => event.type)).toEqual(["agent.resumed", "agent.suspended"]);
    expect(lifecycle[0]?.payload).toEqual({ cause: "use" });
    const suspended = (await events("wake/one")).find((event) => event.type === "agent.suspended");
    expect(suspended?.payload).toEqual({ reason: "idle", diskBytes: 16 * 1024 });
    expect(logged.find((line) => line.message === "computer suspended")?.fields).toEqual({ agentId: "wake/one", diskBytes: 16 * 1024 });
  });

  it("runs a turn without waking a sleeping computer, and wakes it for its first command", async () => {
    await open("wake-s1", "wake/one");
    const before = (await events("wake/one")).length;
    await message("wake-s1");
    expect((await call("GET", "/v1/sessions/wake-s1")).body.status).toBe("completed");
    const slept = await view("wake/one");
    expect(slept.compute.pod).toMatchObject({ desired: "suspended", observed: "suspended" });
    expect((await events("wake/one")).slice(before).map((event) => event.type)).not.toContain("agent.running");

    // The first command wakes it, and the wake is logged with how long it waited.
    const answer = await bash("wake-s1", "echo awake > woke.txt; cat woke.txt");
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(JSON.stringify(answer.body)).toContain("awake");
    expect((await view("wake/one")).compute.pod).toMatchObject({ desired: "running", observed: "running" });
    const ready = logged.find((line) => line.message === "computer ready" && line.fields?.agentId === "wake/one");
    expect(ready?.fields?.waitedMs).toEqual(expect.any(Number));

    // Running, a turn counts as use: it stays running.
    await message("wake-s1");
    expect((await view("wake/one")).compute.pod.desired).toBe("running");
  });

  it("asks a failed computer to run at the next turn", async () => {
    await sleepingComputer("wake/failed", "wake-failed");
    await testTenantPool(runtime.tenantId)`UPDATE nylorun.workspaces SET observed = 'failed', reason = 'Crashed: test' WHERE id = 'wake/failed'`;
    await open("wake-s2", "wake/failed");
    await message("wake-s2");
    await until("asked to run", () => view("wake/failed"), (body) => body.compute.pod.desired === "running");
  });
});

describe("disk versions of a computer", { timeout: 90_000 }, () => {
  it("snapshots the computer's own disk, and restores it onto its new volume", async () => {
    await sleepingComputer("disk/computer", "disk-computer");
    await open("disk-computer-s", "disk/computer");
    const wrote = await bash("disk-computer-s", "mkdir -p app && echo kept > app/notes.txt && chmod 640 app/notes.txt");
    expect(wrote.status, JSON.stringify(wrote.body)).toBe(200);
    const name = nameOf("disk/computer");
    writeFileSync(join(dirname(workspaces.get(name)!), "harness", "volume-id"), `${name}\n`);

    const snapshot = await call("POST", `${path("disk/computer")}/snapshot`);
    expect(snapshot.status, JSON.stringify(snapshot.body)).toBe(201);
    expect(snapshot.body).toMatchObject({ version: 1, files: 1, unchanged: false });
    const tree = JSON.stringify((await call("GET", `/v1/artifacts/${snapshot.body.artifactId}/versions/1/tree`)).body);
    expect(tree).toContain("workspace/app/notes.txt");
    expect(tree).not.toContain("volume-id");

    // A file written after the version is gone once it is restored onto the new volume.
    expect((await bash("disk-computer-s", "echo later > later.txt")).status).toBe(200);
    const restored = await call("POST", `${path("disk/computer")}/restore`, { version: 1 });
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body).toMatchObject({ restored: 1, status: "pending", volumeGeneration: 1 });
    await until("seeded", () => view("disk/computer"), (body) => body.disk.operation === null, 30_000);
    const next = podName(runtime.handle.envelope.id, "disk/computer", 1);
    const workspace = workspaces.get(next)!;
    expect(readFileSync(join(workspace, "app", "notes.txt"), "utf8")).toBe("kept\n");
    expect(statSync(join(workspace, "app", "notes.txt")).mode & 0o777).toBe(0o640);
    expect(existsSync(join(workspace, "later.txt"))).toBe(false);
  });
});

describe("an Agent saved with kind virtual moves to a pod", { timeout: 90_000 }, () => {
  /**
   * Agent `id` of manifest `manifest`, kind `virtual` as stored before that kind was removed, with
   * a session `session` opened before, a memory, a secret and a trigger.
   */
  async function virtualAgent(id: string, manifest: string, session?: string): Promise<void> {
    await save(manifest, { kind: "none" }, { memory: true });
    expect((await call("PUT", path(id), { manifest, owner: "app:ada" })).status).toBe(200);
    expect((await call("PUT", `${path(id)}/memories/notes.md`, { content: "remember this" })).status).toBe(200);
    expect((await call("PUT", `${path(id)}/secrets/REGION`, { type: "environment_variable", value: "eu-west-1" })).status).toBe(200);
    const trigger = await call("PUT", `${path(id)}/triggers/weekly`, { schedule: "0 9 * * 1", session: "new", prompt: "Report." });
    expect(trigger.status, JSON.stringify(trigger.body)).toBe(200);
    if (session) await open(session, id);
    await asVirtual(runtime.tenantId, id, manifest, { root: runtime.root, ...(session ? { sessions: [session] } : {}) });
  }
  /** A pod Agent `id` with a file in its disk's version 1. */
  async function withDiskVersion(id: string, manifest: string, owner: string, file: string): Promise<void> {
    await save(manifest, { kind: "pod" });
    expect((await call("PUT", path(id), { manifest, owner })).status).toBe(200);
    const session = `${manifest}-s`;
    expect((await call("PUT", `/v1/sessions/${session}`, { requestId: `open-${session}`, agent: id, ownerUserId: owner })).status).toBe(200);
    const wrote = await call("POST", `/v1/sessions/${session}/sandbox/bash`, { command: `echo from ${id} > ${file}` });
    expect(wrote.status, JSON.stringify(wrote.body)).toBe(200);
    const snapshot = await call("POST", `${path(id)}/snapshot`);
    expect(snapshot.status, JSON.stringify(snapshot.body)).toBe(201);
  }

  it("runs nothing until it moves, then keeps its sessions, memory, vault and triggers, seeded from a disk version", async () => {
    await withDiskVersion("move/source", "move-source", "app:ada", "seeded.txt");
    await virtualAgent("move/bot", "move-bot", "move-s1");
    expect(await view("move/bot")).toMatchObject({ kind: "virtual", compute: { state: "stopped" } });

    // It runs no turn, opens no session and copies no disk until it moves.
    const turn = await call("POST", "/v1/sessions/move-s1/commands", { type: "message", requestId: "v1", idempotencyKey: "v1", content: "hi" });
    expect(turn.status).toBe(409);
    expect(turn.body).toMatchObject({ code: "virtual_sandbox_removed", details: { agentId: "move/bot" } });
    expect(turn.body.message).toContain('save move-bot with runtime.kind "pod", then PUT /v1/agents/move%2Fbot');
    const second = await call("PUT", "/v1/sessions/move-s2", { requestId: "open-move-s2", agent: "move/bot", ownerUserId: "app:ada" });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("virtual_sandbox_removed");
    expect((await call("POST", `${path("move/bot")}/snapshot`)).body.code).toBe("virtual_sandbox_removed");
    // Its version makes no new Agent, and a save of kind virtual is refused.
    const made = await call("PUT", path("move/new"), { manifest: "move-bot@1" });
    expect(made.status).toBe(409);
    expect(made.body.code).toBe("virtual_sandbox_removed");
    const refused = await writeManifest(runtime.url, headers, manifestOf(bot, { name: "move-bot", runtime: { kind: "virtual" } }));
    expect(refused).toMatchObject({ status: 400, body: { code: "virtual_sandbox_removed" } });

    // A save of a pod version moves nothing: the Agent stays virtual on version 1.
    await save("move-bot", { kind: "pod" }, { memory: true });
    expect((await view("move/bot")).kind).toBe("virtual");
    expect((await view("move/bot")).resolvedVersion).toBe(1);

    const moved = await call("PUT", path("move/bot"), { manifest: "move-bot", from: { agent: "move/source", version: 1 } });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toMatchObject({ kind: "pod", resolvedVersion: 2, compute: { pod: { desired: "running" } } });
    expect(moved.body.disk.operation).toMatchObject({ kind: "seed", version: 1 });
    const changed = (await events("move/bot")).find((event) => event.type === "agent.version_changed");
    expect(changed?.payload).toEqual({ from: 1, to: 2, kindFrom: "virtual", kindTo: "pod" });

    // What it keeps.
    expect((await call("GET", "/v1/sessions/move-s1")).body.agentId).toBe("move/bot");
    expect((await call("GET", `${path("move/bot")}/memories/notes.md`)).body.content).toBe("remember this");
    expect((await call("GET", `${path("move/bot")}/secrets`)).body.secrets.map((secret: { name: string }) => secret.name)).toEqual(["REGION"]);
    expect((await call("GET", `${path("move/bot")}/triggers`)).body.triggers.map((trigger: { id: string }) => trigger.id)).toContain("weekly");

    // The seed is written onto the pod's own disk (the sweep, or its first open in a harness).
    const name = nameOf("move/bot");
    expect(fake.sandboxes.has(name)).toBe(true);
    await until("seeded", () => view("move/bot"), (body) => body.disk.operation === null);
    expect(readFileSync(join(workspaces.get(name)!, "seeded.txt"), "utf8")).toBe("from move/source\n");

    // Its session's next command and turn run on the pod.
    const answer = await bash("move-s1", "echo on the pod");
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(JSON.stringify(answer.body)).toContain("on the pod");
    expect(ran.get(name)).toContain("echo on the pod");
    await message("move-s1");
    expect((await call("GET", "/v1/sessions/move-s1")).body.status).toBe("completed");
  });

  it("starts its new volume from a disk version of its own", async () => {
    // Its disk versions, made before the upgrade, stay: here, taken over from a pod Agent.
    await withDiskVersion("own/disk", "own-disk", "app:ada", "kept.txt");
    await virtualAgent("own/bot", "own-bot");
    await moveDiskVersions(runtime.tenantId, "own/disk", "own/bot");
    await save("own-bot", { kind: "pod" }, { memory: true });
    const moved = await call("PUT", path("own/bot"), { manifest: "own-bot", from: { agent: "own/bot", version: "latest" } });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.disk.operation).toMatchObject({ kind: "seed", version: 1 });
    await until("seeded", () => view("own/bot"), (body) => body.disk.operation === null);
    expect(readFileSync(join(workspaces.get(nameOf("own/bot"))!, "kept.txt"), "utf8")).toBe("from own/disk\n");
  });

  it("refuses another kind change, and a from of another owner", async () => {
    // From a pod to virtual: the kind is refused at save, before any move.
    await sleepingComputer("move/pod", "move-pod");
    const back = await writeManifest(runtime.url, headers, manifestOf(bot, { name: "move-pod", runtime: { kind: "virtual" } }));
    expect(back).toMatchObject({ status: 400, body: { code: "virtual_sandbox_removed" } });

    // From virtual to none: a fixed field.
    await virtualAgent("move/none", "move-none");
    await save("move-none", { kind: "none" });
    const none = await call("PUT", path("move/none"), { manifest: "move-none@2" });
    expect(none.status).toBe(409);
    expect(none.body).toMatchObject({ code: "agent_fixed_field", details: { fields: [{ field: "kind", from: "virtual", to: "none" }] } });

    // A disk version of an Agent with another owner.
    await withDiskVersion("move/other", "move-other", "app:bob", "x.txt");
    await virtualAgent("move/guarded", "move-guarded");
    await save("move-guarded", { kind: "pod" }, { memory: true });
    const refused = await call("PUT", path("move/guarded"), { manifest: "move-guarded", from: { agent: "move/other", version: 1 } });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("agent_owner_mismatch");
    expect((await view("move/guarded")).kind).toBe("virtual");

    // from on an existing Agent whose kind does not change.
    const plain = await call("PUT", path("move/other"), { manifest: "move-other", from: { agent: "move/other", version: 1 } });
    expect(plain.status).toBe(409);
  });
});

describe("a command that outlives its turn", { timeout: 90_000 }, () => {
  it("holds the computer awake until no command has run for the idle period", async () => {
    const name = await sleepingComputer("hold/one", "hold-one");
    await open("hold-s1", "hold/one");
    // A command wakes it; then one is left running past its turn, as a build would be.
    expect((await bash("hold-s1", "true")).status).toBe(200);
    const gatewayUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
    const started = await fetch(`${gatewayUrl}/${name}/v1/exec`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-nylorun-ticket": signTicket(ticketKey, name, Date.now() + 600_000) },
      body: JSON.stringify({ id: "build", command: "sleep 5", timeoutMs: 30_000, waitMs: 0 }),
    });
    expect(await started.json()).toEqual({ state: "running" });
    const ends = Date.now() + 5_000;
    // Past the 2 s idle period, while it runs: still awake.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect((await view("hold/one")).compute.pod).toMatchObject({ desired: "running", observed: "running" });
    // Once it has ended and the idle period has passed, it suspends, and not before the end.
    await until("idle suspended after the command", () => view("hold/one"), (body) => body.compute.pod.desired === "suspended", 30_000);
    expect(Date.now()).toBeGreaterThanOrEqual(ends);
    const kinds = (await events("hold/one")).filter((event) => ["agent.resumed", "agent.suspended"].includes(event.type));
    expect(kinds.map((event) => event.type)).toEqual(["agent.resumed", "agent.suspended", "agent.resumed", "agent.suspended"]);
    // Measured within the hour already: the second suspend doesn't wait for du.
    expect(kinds[1]?.payload.diskBytes).toBe(16 * 1024);
    expect(kinds[3]?.payload).toEqual({ reason: "idle" });
  });
});
