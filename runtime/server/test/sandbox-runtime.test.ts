/**
 * The sandbox tools of a session in a pod workspace, run in its computer: their events on the
 * session's log, files kept across a restart, a computer that cannot start or fails mid-command as
 * a tool result, and an ephemeral Runtime's SandboxManager deleting its sandboxes on close.
 */
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import { startTestTenant } from "./support/tenant.js";
import { manifestOf, openSession as open, putAgent, saveManifest } from "./support/agents.js";
import type { ModelProvider } from "../src/core/provider.js";
import { localBackend } from "../src/adapters/sandbox/local.js";
import { SandboxManager } from "../src/sandbox/manager.js";
import { memorySandboxRecords } from "../src/sandbox/records.js";
import { DEFAULT_HOST_TUNING, hostTuningOf, useHostTuning } from "../src/tuning.js";
import type { SandboxBackend } from "../src/shared/sandbox/types.js";
import { localComputers, type LocalComputers, type LocalComputersOptions } from "../src/testing/local-computers.js";

const APP = "server-token-value-aaaaaaaa";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
});

const serverHeaders = {
  authorization: `Bearer ${APP}`,
  "content-type": "application/json",
};

const agent = () => Agent({ id: "bot", name: "Bot" }).instructions("Use the sandbox.").build();

async function boot(
  options: {
    modelProvider: ModelProvider;
    /** The Tenant's computers; default the test Tenant's own. */
    computers?: LocalComputers;
    hostRoot?: string;
    tenantId?: string;
    retainRoot?: boolean;
  },
) {
  return startTestTenant({
    mode: "test",
    applicationKey: APP,
    vaultKek: null,
    modelProvider: options.modelProvider,
    ...(options.computers ? { pods: options.computers.pods } : {}),
    ...(options.hostRoot ? { hostRoot: options.hostRoot } : {}),
    ...(options.tenantId ? { tenantId: options.tenantId } : {}),
    ...(options.retainRoot ? { retainRoot: true } : {}),
  });
}

/** Saves bot as agent manifest `bot`, of kind pod. */
async function register(runtime: { url: string }) {
  await saveManifest(runtime.url, serverHeaders, manifestOf(agent(), { runtime: { kind: "pod" } }));
}

/** Opens session `id` on agent `bot` in a workspace of its own (`ws/<id>`). */
async function openSession(runtime: { url: string }, id: string) {
  await putAgent(runtime.url, serverHeaders, `ws/${id}`, {} as never);
  const response = await open(runtime.url, serverHeaders, id, { agent: "bot", ownerUserId: "ada" });
  expect(response.ok, await response.clone().text()).toBe(true);
}

async function say(runtime: { url: string }, id: string, content: string) {
  const response = await fetch(`${runtime.url}/v1/sessions/${id}/commands`, {
    method: "POST",
    headers: serverHeaders,
    body: JSON.stringify({
      type: "message",
      requestId: `msg-${id}-${content}`,
      idempotencyKey: `msg-${id}-${content}`,
      content,
    }),
  });
  expect(response.ok).toBe(true);
}

async function until(runtime: { url: string }, id: string, statuses: readonly string[]) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const body = await (await fetch(`${runtime.url}/v1/sessions/${id}`, { headers: serverHeaders })).json();
    if (statuses.includes(body.status)) return body;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`session ${id} did not reach ${statuses.join(", ")}`);
}

async function items(runtime: { url: string }, id: string) {
  const body = await (await fetch(`${runtime.url}/v1/sessions/${id}/items`, { headers: serverHeaders })).json();
  return body.items as { type: string; payload: any }[];
}

/** Computers of the test's own, in a directory of their own, closed and removed after it. */
async function computers(options: Partial<LocalComputersOptions> = {}): Promise<LocalComputers> {
  const root = await mkdtemp(join(tmpdir(), "sandbox-runtime-pods-"));
  const made = await localComputers({ root, env: { PATH: process.env.PATH }, ...options });
  cleanups.push(async () => {
    await made.close();
    await rm(root, { recursive: true, force: true });
  });
  return made;
}

/**
 * A sandbox gateway in front of `target` that passes everything through, but answers each start of
 * `command` with a failure once the computer has started it: the command runs, and its caller
 * learns nothing of how it ended. `runs` counts the starts.
 */
async function failingGateway(target: string, command: string): Promise<{ url: string; runs: number }> {
  const gateway = {
    url: "",
    runs: 0,
  };
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers))
      if (typeof value === "string" && name !== "host" && name !== "content-length") headers[name] = value;
    const answer = await fetch(`${target}${request.url}`, {
      method: request.method!,
      headers,
      ...(body.length > 0 ? { body } : {}),
    });
    const bytes = Buffer.from(await answer.arrayBuffer());
    const started =
      request.method === "POST" && /\/v1\/exec$/.test(request.url ?? "") && JSON.parse(body.toString()).command === command;
    if (started) {
      gateway.runs += 1;
      response.writeHead(409, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: "connection_lost", message: "backend connection lost" }));
      return;
    }
    response.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/octet-stream" });
    response.end(bytes);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  gateway.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return gateway;
}

/** A model that plays a fixed list of tool calls, one per step, then answers. */
function script(calls: readonly { name: string; args: Record<string, unknown> }[], results: unknown[] = []): ModelProvider {
  const baseline = new Map<string, number>();
  return async (effect) => {
    const prompt = (effect.input as { prompt?: { kind?: string; content?: unknown }[] }).prompt ?? [];
    const all = prompt.filter((item) => item.kind === "tool-result");
    if (!baseline.has(effect.turnId)) baseline.set(effect.turnId, all.length);
    const step = all.length - baseline.get(effect.turnId)!;
    if (step > 0) results.push(all.at(-1));
    const next = calls[step];
    if (!next) return { output: [{ type: "text", text: "done" }] };
    return { output: [{ type: "tool-call", id: `call-${effect.turnId}-${step}`, name: next.name, args: next.args }] };
  };
}

it("runs built-in sandbox tools in the Agent's computer", async () => {
  const results: unknown[] = [];
  const runtime = await boot({
    retainRoot: true,
    modelProvider: script(
      [
        { name: "write", args: { path: "data.csv", content: "region,sales\nnorth,3\nsouth,4\n" } },
        { name: "bash", args: { command: "awk -F, 'NR>1{s+=$2} END{print s}' data.csv" } },
      ],
      results
    ),
  });
  try {
    const host = await (await fetch(`${runtime.url}/v1/tenant/sandbox`, { headers: runtime.managementHeaders() })).json();
    // Every sandbox is a pod, behind a container boundary.
    expect(host).toMatchObject({ isolation: "container", defaultImage: "python:3.13-slim" });
    await register(runtime);
    await openSession(runtime, "s1");
    await say(runtime, "s1", "sum the sales");
    const session = await until(runtime, "s1", ["completed", "failed", "uncertain"]);
    expect(session.status).toBe("completed");
    expect(JSON.stringify(results.at(-1))).toContain('\\"stdout\\":\\"7\\\\n\\"');
    const history = await items(runtime, "s1");
    expect(history.some((item) => item.type.startsWith("action."))).toBe(false);
    expect(
      history.filter((item) => item.type.startsWith("sandbox.") && !["sandbox.command_completed", "sandbox.attached"].includes(item.type)).map((item) => [item.payload.state, item.payload.backend])
    ).toEqual([
      ["creating", "computer"],
      ["running", "computer"],
    ]);
    const execs = history.filter((item) => item.type === "sandbox.command_completed");
    expect(execs.map((item) => item.payload.tool)).toEqual(["write", "bash"]);
    expect(execs[1]!.payload).toMatchObject({ exitCode: 0, outcome: "completed" });
  } finally {
    await runtime.close();
  }
  // Files persist across a Runtime restart, on the computer's disk; the new process opens it again.
  const again = await boot({
    hostRoot: runtime.root,
    tenantId: runtime.tenantId,
    modelProvider: script([{ name: "read", args: { path: "data.csv" } }], results),
  });
  try {
    await say(again, "s1", "read it back");
    const session = await until(again, "s1", ["completed", "failed", "uncertain"]);
    expect(session.status).toBe("completed");
    expect(JSON.stringify(results.at(-1))).toContain("north,3");
    const history = await items(again, "s1");
    expect(history.filter((item) => item.type.startsWith("sandbox.") && !["sandbox.command_completed", "sandbox.attached"].includes(item.type)).map((item) => item.payload.state)).toEqual([
      "creating",
      "running",
      "creating",
      "running",
    ]);
  } finally {
    await again.close();
    await rm(runtime.root, { recursive: true, force: true });
  }
});

it("returns a computer that cannot start as a failed tool result the model can read", async () => {
  const results: unknown[] = [];
  // Its pod is never ready, and a start fails after a second.
  useHostTuning(hostTuningOf({ pods: { readyDeadlineMs: 1_000, pollMs: 100 } }));
  cleanups.push(async () => useHostTuning(DEFAULT_HOST_TUNING));
  const pods = await computers();
  pods.sandboxes.readyAfterMs = 10 * 60_000;
  const runtime = await boot({ modelProvider: script([{ name: "bash", args: { command: "ls" } }], results), computers: pods });
  try {
    await register(runtime);
    await openSession(runtime, "s1");
    await say(runtime, "s1", "list");
    const session = await until(runtime, "s1", ["completed", "failed", "uncertain"]);
    expect(session.status).toBe("completed");
    expect(results.at(-1)).toMatchObject({ toolName: "bash", status: "failed" });
    expect(JSON.stringify(results.at(-1))).toContain("sandbox.start_failed");
    expect(JSON.stringify(results.at(-1))).toContain("The pod was not ready within 1 s");
  } finally {
    await runtime.close();
  }
});

it("fails a computer failure during a write tool to the model as tool.interrupted, and never re-runs it", async () => {
  // The command runs, but the way back from the computer fails for good.
  const pods = await computers();
  const gateway = await failingGateway(pods.pods.computer!.gatewayUrl, "rm -rf build");
  const results: unknown[] = [];
  const runtime = await boot({
    modelProvider: script([{ name: "bash", args: { command: "rm -rf build" } }], results),
    computers: { ...pods, pods: { ...pods.pods, computer: { ...pods.pods.computer!, gatewayUrl: gateway.url } } },
  });
  try {
    await register(runtime);
    await openSession(runtime, "s1");
    await say(runtime, "s1", "clean");
    const session = await until(runtime, "s1", ["completed", "failed", "uncertain"]);
    expect(session.status).toBe("completed");
    expect(JSON.stringify(results.at(-1))).toContain("tool.interrupted");
    expect(gateway.runs).toBe(1);
    const completed = (await items(runtime, "s1")).filter((item) => item.type === "tool.completed");
    expect(completed.map((item) => item.payload)).toEqual([
      expect.objectContaining({
        toolName: "bash",
        status: "failed",
        kind: "sandbox",
        attempts: 1,
        error: expect.objectContaining({ code: "tool.interrupted" }),
      }),
    ]);
  } finally {
    await runtime.close();
  }
});

it("deletes the sandboxes of an ephemeral Runtime's SandboxManager on close", async () => {
  const root = await mkdtemp(join(tmpdir(), "sandbox-ephemeral-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  // Sandboxes as directories under `root`, one per key, each run by the `local` backend.
  const backend: SandboxBackend = {
    name: "local",
    isolation: "process",
    probe: async () => ({ name: "local", isolation: "process", available: true }),
    unmet: () => undefined,
    async open(spec) {
      const workspace = join(root, spec.key);
      await mkdir(workspace, { recursive: true });
      return localBackend({ env: { PATH: process.env.PATH }, workspace, shell: "/bin/sh" }).open(spec);
    },
    async remove(key) {
      await rm(join(root, key), { recursive: true, force: true });
    },
    async list(prefix) {
      return (await readdir(root)).filter((name) => name.startsWith(prefix));
    },
  };
  const events: string[] = [];
  const manager = new SandboxManager({
    scope: "tn_ephemeral",
    records: memorySandboxRecords(),
    backends: [backend],
    ephemeral: true,
    emit: (_sessionId, _turnId, type) => void events.push(type),
  });
  const outcome = await manager.run(
    { id: "s1", activeTurnId: "t1" },
    { idle: "1m" },
    "write",
    { path: "a.txt", content: "a" },
    new AbortController().signal,
  );
  expect(outcome.kind).toBe("completed");
  expect(events).toContain("sandbox.command_completed");
  const key = manager.keyOf("s1");
  expect(readFileSync(join(root, key, "a.txt"), "utf8")).toBe("a");
  await manager.close();
  expect(await readdir(root)).toEqual([]);
  expect(existsSync(join(root, key))).toBe(false);
});
