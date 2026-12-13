#!/usr/bin/env node
// The end-to-end test of a session's sandbox following the agent versions the session moves to, on
// a real cluster, as one scenario:
//
//   node scripts/sandbox/t3-exit.mjs --context docker-desktop
//   node scripts/sandbox/t3-exit.mjs --context kind-nylorun --host-address 172.17.0.1
//
// Starts a Tenant with its fixture model and sandbox pods, opens the kept session `evolve-1` on
// version 1 of the pod agent `evolve`, writes a secret into it, and runs a turn that writes a file
// on its sandbox's disk. Then:
//
// - an instruction change (version 2) moves no session: `evolve-1` keeps version 1 until it is
//   moved (`PUT /v1/sessions/{id}/agent`), and then runs version 2 on its sandbox as it is, file
//   included;
// - a runtime change a pod applies only when it starts (version 3, its resources): moving the
//   session to it repoints its sandbox at the next turn's start, which runs on a new pod on the
//   same volume: the file is still there (`sandbox.repointed`);
//
// Through all of it the sandbox keeps its id and its secrets, and the session names the version it
// runs.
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
  const sandbox = () => ok("GET", "/v1/sessions/evolve-1/sandbox");
  const publish = async (body) => (await ok("PUT", "/v1/agents/evolve", { requestId: randomUUID(), ...body })).manifest.version;
  /** Moves session `id` to `agent` (`name@n`) at its next turn. */
  const move = (id, agent) => ok("PUT", `/v1/sessions/${id}/agent`, { agent });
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

  step("session evolve-1 on version 1 with a secret writes a file on its sandbox's disk");
  check((await publish(manifest("Answer as version one."))) === 1, "published evolve version 1");
  await ok("PUT", "/v1/sessions/evolve-1", { requestId: randomUUID(), agent: "evolve", keep: true, ownerUserId: "t3-exit" });
  // Write the secret before the first turn; the version declares no slot, so send its type.
  await ok("PUT", "/v1/sessions/evolve-1/secrets/MODE", { requestId: randomUUID(), type: "environment_variable", value: "steady" });
  const first = await turn("evolve-1", 'echo "kept:$MODE" > /workspace/marker.txt; cat /workspace/marker.txt');
  check(first.end?.type === "turn.completed" && first.stdout === "kept:steady", `turn 1 wrote the file: ${JSON.stringify(first.stdout)}`);
  check((await pinned("evolve-1")) === 1, "evolve-1 pinned version 1");
  const before = await sandbox();
  check(before.keep === true && before.session === "evolve-1", "the session owns its kept sandbox");
  const volume = before.compute?.pod?.volumeGeneration;

  step("an instruction change moves no session; moved, the session runs it on the same sandbox");
  check((await publish(manifest("Answer as version two."))) === 2, "published evolve version 2");
  const kept = await turn("evolve-1", "cat /workspace/marker.txt");
  check((await pinned("evolve-1")) === 1 && kept.stdout === "kept:steady", `evolve-1 keeps version 1: ${JSON.stringify(kept.stdout)}`);
  await move("evolve-1", "evolve@2");
  const second = await turn("evolve-1", "cat /workspace/marker.txt");
  check((await pinned("evolve-1")) === 2 && second.stdout === "kept:steady", `evolve-1 runs version 2 with the file: ${JSON.stringify(second.stdout)}`);

  step("a runtime change: moving the session repoints its sandbox, on a new pod and the same volume");
  check((await publish(manifest("Answer as version three.", { resources: { cpus: 1, memory: "1GiB" } }))) === 3, "published evolve version 3");
  await move("evolve-1", "evolve@3");
  const third = await turn("evolve-1", "cat /workspace/marker.txt");
  const repointed = await sandbox();
  check(third.end?.type === "turn.completed" && third.stdout === "kept:steady", `version 3 ran with the file: ${JSON.stringify(third.stdout)}`);
  check(
    repointed.agent?.version === 3 && repointed.recipe?.resources?.cpus === 1 && repointed.compute?.pod?.volumeGeneration === volume,
    `the sandbox runs version ${repointed.agent?.version}'s settings on the same volume (generation ${repointed.compute?.pod?.volumeGeneration})`,
  );
  const { events } = await ok("GET", "/v1/sessions/evolve-1/sandbox/events?types=sandbox.repointed");
  check(events.at(-1)?.payload?.to?.version === 3, `sandbox.repointed names version 3: ${JSON.stringify(events.at(-1)?.payload ?? null)}`);

  step("the sandbox kept its id and its secrets");
  const secrets = (await ok("GET", "/v1/sessions/evolve-1/secrets")).secrets.map((secret) => secret.name);
  check(repointed.id === before.id && secrets.includes("MODE"), `sandbox ${repointed.id}, secrets ${secrets.join(",")}`);

  await api("DELETE", "/v1/sessions/evolve-1");
  if (failed) await stack.logs().catch(() => {});
});
console.log(failed ? "\nt3-exit: FAILED" : "\nt3-exit: passed");
process.exitCode = failed ? 1 : 0;
