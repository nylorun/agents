#!/usr/bin/env node
// The end-to-end test of a workspace whose sandbox follows its sessions' agent versions, on a real
// cluster, as one scenario:
//
//   node scripts/sandbox/t3-exit.mjs --context docker-desktop
//   node scripts/sandbox/t3-exit.mjs --context kind-nylorun --host-address 172.17.0.1
//
// Starts a Tenant with its fixture model and sandbox pods, makes the workspace `evolve` with a
// secret in its vault, and opens a session on version 1 of the pod agent `evolve` in it, whose
// turn writes a file on the workspace's disk. Then:
//
// - an instruction change (version 2) moves no session: the first session keeps version 1, and a
//   new session on version 2 shares the sandbox as it is, file included;
// - a runtime change a pod applies only when it starts (version 3, its resources): a new session
//   on it repoints the workspace while no turn runs, and its turn runs on a new pod on the same
//   volume: the file is still there (`workspace.repointed`);
//
// Through all of it the workspace keeps its id, its vault and its sessions, and each session
// names the version it pinned.
//
// Needs what `npm run test:sandboxes` needs (kubectl, a context with agent-sandbox, the workspace
// builds, images the cluster's node can use: CI loads them with `kind load docker-image`).
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { ensureImages, eventually, runtimeHeaders, withStack } from "../lib/stack.mjs";

const { values: options } = parseArgs({
  options: {
    context: { type: "string", default: process.env.NYLORUN_SANDBOX_CONTEXT ?? "kind-nylorun" },
    "host-address": { type: "string", default: process.env.NYLORUN_SANDBOX_HOST_ADDRESS },
  },
});
const started = Date.now();
const step = (message) => console.log(`\n[t3-exit ${Math.round((Date.now() - started) / 1000)}s] ${message}`);

/** Agent `evolve` with `instructions` on a pod with `runtime`. */
const manifest = (instructions, runtime = {}) => ({
  manifestSchemaVersion: 8,
  name: "evolve",
  harness: { instructions: [instructions] },
  runtime: { kind: "pod", secrets: { MODE: { type: "environment_variable" } }, ...runtime },
});

const images = await ensureImages({ only: ["runtime", "sandboxes"] });
let failed = false;
const check = (ok, detail) => {
  console.log(`${ok ? "pass" : "fail"} ${detail}`);
  if (!ok) failed = true;
};
await withStack({ name: "nylorun-t3-exit", images }, async (stack) => {
  let tenant = await stack.tenant();
  const manage = async (method, path, body) => {
    const response = await fetch(`${stack.runtimeUrl}${path}`, {
      method,
      headers: runtimeHeaders(tenant.managementKey, { "content-type": "application/json" }),
      body: JSON.stringify({ requestId: randomUUID(), ...body }),
    });
    assert.ok(response.ok, `${method} ${path}: ${response.status} ${await response.text()}`);
  };
  const api = async (method, path, body) => {
    const response = await fetch(`${stack.runtimeUrl}${path}`, {
      method,
      headers: runtimeHeaders(tenant.key, { "content-type": "application/json" }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  };
  const ok = async (method, path, body) => {
    const answer = await api(method, path, body);
    assert.ok(answer.status < 300, `${method} ${path}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const workspace = () => ok("GET", "/v1/workspaces/evolve");
  const publish = async (body) => (await ok("PUT", "/v1/agents/evolve", { requestId: randomUUID(), ...body })).manifest.version;
  /** Opens session `id` on agent `evolve` (its latest version now) in workspace `evolve`. */
  const open = (id) =>
    ok("PUT", `/v1/sessions/${id}`, { requestId: randomUUID(), agent: "evolve", workspace: "evolve", ownerUserId: "t3-exit" });
  const turns = new Map();
  /** Runs `command` in a turn of session `id`: its end, and what bash printed. */
  const turn = async (id, command) => {
    const requestId = randomUUID();
    await ok("POST", `/v1/sessions/${id}/commands`, {
      type: "message",
      requestId,
      idempotencyKey: requestId,
      content: `fixture:tool bash ${JSON.stringify({ command })}`,
    });
    const count = (turns.get(id) ?? 0) + 1;
    turns.set(id, count);
    const ends = await eventually(
      async () => {
        const { items } = await ok("GET", `/v1/sessions/${id}/items`);
        const ended = items.filter((item) => /^turn\.(completed|failed|cancelled)$/.test(item.type));
        return ended.length >= count && { ended, items };
      },
      { timeout: 600_000, interval: 1000, message: `turn ${count} of ${id} to end` },
    );
    const end = ends.ended.at(-1);
    const ran = ends.items.filter((item) => item.type === "tool.completed" && item.payload?.toolName === "bash").at(-1);
    return { end, stdout: String(ran?.payload?.output?.stdout ?? "").trim() };
  };
  /** The version session `id` pinned. */
  const pinned = async (id) => (await ok("GET", `/v1/sessions/${id}`)).agent?.version;

  step(`nylorun local sandbox enable --context ${options.context}`);
  const enable = ["local", "sandbox", "enable", "--context", options.context, "--no-pull"];
  if (options["host-address"]) enable.push("--host-address", options["host-address"]);
  await stack.nylorun(enable, { timeout: 900_000 });
  tenant = await stack.tenant();
  await manage("PUT", "/v1/tenant/sandbox", { limits: { idle: "10m" }, lifecycle: { stopGrace: "10s" } });
  await manage("PUT", "/v1/tenant/config/seed", { fixtureModel: true });

  step("workspace evolve with a secret; a session on version 1 writes a file on its disk");
  check((await publish(manifest("Answer as version one."))) === 1, "published evolve version 1");
  const made = await ok("PUT", "/v1/workspaces/evolve", { requestId: randomUUID() });
  check(made.keep === true, "a workspace made with PUT stays until it is deleted");
  // The workspace has no sandbox yet, so it knows no slots: write the typed secret.
  await ok("PUT", "/v1/workspaces/evolve/secrets/MODE", { requestId: randomUUID(), type: "environment_variable", value: "steady" });
  await open("evolve-1");
  const first = await turn("evolve-1", 'echo "kept:$MODE" > /workspace/marker.txt; cat /workspace/marker.txt');
  check(first.end?.type === "turn.completed" && first.stdout === "kept:steady", `turn 1 wrote the file: ${JSON.stringify(first.stdout)}`);
  check((await pinned("evolve-1")) === 1, "evolve-1 pinned version 1");
  const volume = (await workspace()).compute?.pod?.volumeGeneration;

  step("an instruction change moves no session; a new session on it shares the sandbox");
  check((await publish(manifest("Answer as version two."))) === 2, "published evolve version 2");
  const kept = await turn("evolve-1", "cat /workspace/marker.txt");
  check((await pinned("evolve-1")) === 1 && kept.stdout === "kept:steady", `evolve-1 keeps version 1: ${JSON.stringify(kept.stdout)}`);
  await open("evolve-2");
  const second = await turn("evolve-2", "cat /workspace/marker.txt");
  check((await pinned("evolve-2")) === 2 && second.stdout === "kept:steady", `evolve-2 runs version 2 with the file: ${JSON.stringify(second.stdout)}`);

  step("a runtime change: a new session repoints the workspace, on a new pod and the same volume");
  check((await publish(manifest("Answer as version three.", { resources: { cpus: 1, memory: "1GiB" } }))) === 3, "published evolve version 3");
  await open("evolve-3");
  const third = await turn("evolve-3", "cat /workspace/marker.txt");
  const repointed = await workspace();
  check(third.end?.type === "turn.completed" && third.stdout === "kept:steady", `evolve-3 ran with the file: ${JSON.stringify(third.stdout)}`);
  check(
    repointed.sandboxAgent?.version === 3 && repointed.sandbox?.resources?.cpus === 1 && repointed.compute?.pod?.volumeGeneration === volume,
    `the workspace runs version ${repointed.sandboxAgent?.version}'s sandbox on the same volume (generation ${repointed.compute?.pod?.volumeGeneration})`,
  );
  const { events } = await ok("GET", "/v1/workspaces/evolve/events?types=workspace.repointed");
  check(events.at(-1)?.payload?.to?.version === 3, `workspace.repointed names version 3: ${JSON.stringify(events.at(-1)?.payload ?? null)}`);

  step("the workspace kept its id, vault and sessions");
  const secrets = (await ok("GET", "/v1/workspaces/evolve/secrets")).secrets.map((secret) => secret.name);
  const { sessions } = await ok("GET", "/v1/sessions?workspace=evolve");
  check(
    secrets.includes("MODE") && sessions.length === 3 && sessions.every((session) => session.workspace === "evolve"),
    `vault ${secrets.join(",")}, ${sessions.length} sessions in evolve`,
  );

  await api("DELETE", "/v1/workspaces/evolve");
  if (failed) await stack.logs().catch(() => {});
});
console.log(failed ? "\nt3-exit: FAILED" : "\nt3-exit: passed");
process.exitCode = failed ? 1 : 0;
