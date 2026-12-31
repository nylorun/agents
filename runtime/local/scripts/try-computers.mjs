#!/usr/bin/env node
/**
 * Tries computers, tasks and runs with real virtual machines, which CI has none of. Build first, then:
 * `NYLORUN_LOCAL_HOME=<an empty folder> node runtime/local/scripts/try-computers.mjs`. It downloads the
 * base image there and deletes the runs, computers and image it made.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { runtimeClient } from "@nylorun/core/runtime-api";

const bin = join(import.meta.dirname, "../../../cli/nylorun/dist/cli.js");
const home = process.env.NYLORUN_LOCAL_HOME;
if (!home) throw new Error("Name an empty folder in NYLORUN_LOCAL_HOME");
const since = performance.now();
const say = (...words) => console.log(`[${((performance.now() - since) / 1000).toFixed(1)}s]`, ...words);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A model of our own, so no key is needed: one command, then an answer.
const model = createServer(async (q, s) => {
  let body = ""; for await (const c of q) body += c;
  const { messages, tools } = JSON.parse(body);
  const n = messages.filter((m) => m.role === "tool").length;
  const send = (delta, f = null) => s.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta, finish_reason: f }] })}\n\n`);
  s.writeHead(200, { "content-type": "text/event-stream" });
  if (n === 0) { send({ role: "assistant", tool_calls: [{ index: 0, id: "c", type: "function", function: { name: tools.map((t) => t.function.name).find((t) => t.endsWith("bash")), arguments: JSON.stringify({ command: "cd /workspace/shop && echo two >> a.txt && git status --short" }) } }] }); send({}, "tool_calls"); }
  else { send({ role: "assistant", content: "Added a line.\nMore." }); send({}, "stop"); }
  s.end("data: [DONE]\n\n");
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));

const server = spawn(process.execPath, [bin, "serve", "--exit-with-stdin"], { stdio: ["pipe", "pipe", "inherit"], env: process.env });
const secrets = { NYLORUN_MODEL_URL: { value: `http://127.0.0.1:${model.address().port}/v1` }, TEST_KEY: { value: "the-real-value", hosts: ["httpbin.org"] } };
server.stdin.write(`${JSON.stringify(secrets)}\n`);
await new Promise((r) => server.stdout.once("data", r));
say("the Runtime is ready");
const client = runtimeClient(() => JSON.parse(readFileSync(join(home, "runtime.json"), "utf8")));
const cli = async (...args) => {
  const at = performance.now();
  try {
    const ran = promisify(execFile)(process.execPath, [bin, ...args], { env: { ...process.env, CODEX_THREAD_ID: "t" }, timeout: 300_000, maxBuffer: 1e8 });
    ran.child.stdin.end();
    const { stdout } = await ran;
    say(`nylorun ${args.join(" ")} (${Math.round(performance.now() - at)} ms):`, stdout.trim().split("\n").slice(0, 6).join(" | "));
    return stdout;
  } catch (e) { say(`nylorun ${args.join(" ")} FAILED ${e.code}:`, String(e.stdout), String(e.stderr)); return ""; }
};
const step = async (name, work) => { try { const said = await work(); say("OK  ", name, said === undefined ? "" : typeof said === "string" ? said : JSON.stringify(said)); } catch (e) { say("FAIL", name, e.stack ?? e); } };
const status = async (name) => (await client.computers()).find((c) => c.name === name)?.status;
const until = async (done, ms = 120_000) => { for (const at = Date.now(); Date.now() - at < ms; await wait(100)) if (await done()) return; throw new Error("too long"); };

const files = mkdtempSync(join(tmpdir(), "nrt3-"));
try {
  const shop = join(files, "shop");
  mkdirSync(shop); writeFileSync(join(shop, "a.txt"), "one\n"); writeFileSync(join(shop, ".env"), "K=1");
  execFileSync("sh", ["-c", "git init -q && git add a.txt && git -c user.name=t -c user.email=t@example.com commit -qm first"], { cwd: shop });

  await step("download the base image", async () => {
    const shown = new Set();
    await client.downloadImage("base");
    await until(async () => { const i = (await client.images()).find((x) => x.name === "base"); shown.add(`${i.status} ${Math.round((i.done ?? 0) * 10) * 10}%`); if (i.status === "failed") throw new Error(i.problem); return i.status === "ready"; }, 900_000);
    return [...shown].join(", ");
  });
  await step("images, twice, for the update check", async () => { await client.images(); await wait(3000); return (await client.images()).map((i) => [i.name, i.status, i.bytes]); });
  await cli("computers", "create", "one", "--image", "base");
  await cli("exec", "one", "--", "sh", "-c", "uname -a; id -un; pwd; node --version; touch kept; exit 0");
  await cli("copy", shop, "one:");
  await cli("exec", "one", "--", "sh", "-c", "ls -A; cat a.txt; git log --oneline");
  await cli("exec", "one", "--", "curl", "-sS", "-m", "15", "-o", "/dev/null", "-w", "%{http_code}", "https://example.com");
  await cli("computers", "stop", "one");
  await cli("exec", "one", "--", "ls", "-A");
  await step("a terminal", async () => {
    const socket = await client.exec("one", { command: ["bash", "-l"], screen: { rows: 30, cols: 100 } });
    let out = "";
    return new Promise((done, fail) => {
      setTimeout(() => fail(new Error(`too long: ${out}`)), 20_000);
      socket.addEventListener("message", ({ data }) => {
        if (typeof data !== "string") return void (out += Buffer.from(data).subarray(1));
        const note = JSON.parse(data);
        if (note.started) { socket.send(Buffer.from("stty size\n")); setTimeout(() => { socket.send(JSON.stringify({ screen: { rows: 40, cols: 120 } })); socket.send(Buffer.from("stty size; exit\n")); }, 800); }
        else done({ note, sizes: out.match(/\d+ \d+/g) });
      });
    });
  });
  await step("many bytes through a command", async () => {
    execFileSync("sh", ["-c", `head -c 60000000 /dev/urandom > ${join(shop, "../big")}`]);
    const at = performance.now();
    await cli("copy", join(shop, "../big"), "one:big");
    const [here, there] = [execFileSync("shasum", ["-a", "256", join(shop, "../big")], { encoding: "utf8" }).slice(0, 64), (await cli("exec", "one", "--", "sha256sum", "big")).slice(0, 64)];
    if (here !== there) throw new Error(`${here} ${there}`);
    return `${Math.round(performance.now() - at)} ms for 60 MB`;
  });
  await step("a secret goes only to its site", async () => {
    await client.saveTask("secret", { files: { "AGENT.md": "---\nname: secret\ndescription: Uses a secret\n---\nUse it.\n", "environment.json": JSON.stringify({ image: "base", network: { access: "limited", allowedHosts: ["example.com"] }, credentials: [{ name: "TEST_KEY", hosts: ["httpbin.org"] }] }) } });
    const run = await client.startRun({ task: "secret", by: "Codex" });
    const out = await cli("exec", String(run.id), "--", "sh", "-c", 'echo "$TEST_KEY"; curl -sS -m 20 https://httpbin.org/headers -H "x-test: $TEST_KEY"; curl -sS -m 10 -o /dev/null -w "%{http_code}" https://example.com; curl -sS -m 10 https://github.com || echo blocked');
    await client.finishRun(run.id, { result: "Done" });
    if (out.split("\n")[0].includes("the-real-value") || !/"X-Test": "the-real-value"/i.test(out) || !out.includes("200") || !out.includes("blocked")) throw new Error(out);
  });
  await cli("tasks", "create", "demo", "--image", "base");
  await step("a run by another agent", async () => {
    await cli("run", "demo", "--add", shop, "--by", "Codex");
    const { id } = (await client.runs())[0];
    await cli("exec", String(id), "--", "sh", "-c", "pwd; cat a.txt; ls -A; echo three >> a.txt; echo hi > /workspace/report.txt; ls -A /workspace/.task");
    await cli("finish", String(id), "--result", "Added three", "--file", "/workspace/report.txt");
    await until(async () => (await client.run(id)).changed !== undefined);
    return { ...(await client.run(id)), environment: undefined, applied: await client.applyRun(id), now: readFileSync(join(shop, "a.txt"), "utf8") };
  });
  await step("a run by Nylorun's agent", async () => {
    const at = performance.now();
    const { id } = await client.startRun({ task: "demo", resources: [{ folder: shop }], model: "custom/m" });
    await until(async () => ["completed", "failed"].includes((await client.run(id)).status) && (await client.run(id)).changed !== undefined);
    const { status: now, result, changed } = await client.run(id);
    return { now, result, changed, ms: Math.round(performance.now() - at) };
  });
  await step("four computers of 4 GB with three places", async () => {
    await client.changeHost({ computersAtOnce: 3 });
    for (const { name } of await client.computers()) await client.stopComputer(name);
    const runs = [];
    for (let n = 0; n < 4; n += 1) runs.push(await client.startRun({ task: "demo", by: "Codex" }));
    await until(async () => (await client.computers()).filter((c) => c.status === "running").length === 3);
    for (const { id } of runs.slice(0, 3)) await cli("exec", String(id), "--", "sh", "-c", "free -m | sed -n 2p; head -c 1500000000 /dev/zero | tail -c 1 | wc -c");
    const last = await client.run(runs[3].id);
    await client.finishRun(runs[0].id, { result: "x" });
    await until(async () => (await client.run(runs[3].id)).status === "running" && (await status(runs[3].computer)) === "running");
    for (const { id } of runs.slice(1)) await client.finishRun(id, { result: "x" });
    return `the fourth was ${last.status}, then ran`;
  });
  await step("idle stop", async () => {
    await client.createComputer({ name: "short", environment: { image: "base" }, idleStop: 5 });
    await until(async () => (await status("short")) === "running");
    const at = performance.now();
    await cli("exec", "short", "--", "sleep", "8");
    if ((await status("short")) !== "running") throw new Error("it stopped while a command ran");
    await until(async () => (await status("short")) === "stopped");
    return `${Math.round((performance.now() - at) / 1000)} s after it began an 8 s command, with 5 s idle`;
  });
  await step("this Mac", async () => (await client.host()));
  await cli("runs"); await cli("computers");
  await step("delete everything", async () => {
    for (const { id } of await client.runs()) await client.deleteRun(id);
    for (const { name } of await client.computers()) await client.deleteComputer(name);
    await client.deleteImage("base");
    return (await client.images()).map((i) => i.status);
  });
} finally {
  server.stdin.end();
  await new Promise((r) => server.once("exit", (code) => (say("the Runtime stopped", code, existsSync(join(home, "runtime.json"))), r())));
  model.close();
  rmSync(files, { recursive: true });
}
