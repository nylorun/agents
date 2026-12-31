/** Computers, tasks and runs over the API, as the app and the `nylorun` command use them. Needs `NYLORUN_LOG_PROGRAM`. */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { runtimeClient, type Run } from "@nylorun/core/runtime-api";
import { commands } from "../../../cli/nylorun/src/commands.js";
import { copy, execute } from "../../../cli/nylorun/src/exec.js";
import { listen } from "../src/http.js";
import { openLocal } from "../src/open.js";
import { SettingsSchema, type Settings } from "../src/settings.js";
import { folderMachine, folderOf, scriptedModel, type ModelRequest, type Reply } from "./fixtures.js";

const KEY = "k".repeat(32);
const AGENT = "---\nname: fixer\ndescription: Fix what is asked\nmodel: custom/scripted\n---\nFix it.\n";
const PLUGIN = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

interface Options {
  readonly home?: string;
  readonly settings?: Partial<Settings>;
  readonly keys?: Record<string, string>;
  readonly images?: string[];
}
async function open(script: (request: ModelRequest) => Reply | Promise<Reply> = () => "Done.", { home = mkdtempSync(join(tmpdir(), "nylorun-home-")), settings = {}, keys = {}, images = ["ghcr.io/nylorun/computer-core:1"] }: Options = {}) {
  const model = await scriptedModel(script);
  const local = await openLocal({
    home,
    version: "1.0.0",
    settings: { ...SettingsSchema.parse({ computersAtOnce: 3, freeBytes: 0 }), ...settings },
    keys: { NYLORUN_MODEL_URL: model.url, ...keys },
    program: process.env.NYLORUN_LOG_PROGRAM!,
    load: () => Promise.reject(new Error("No virtual machines in tests")),
    machine: folderMachine,
    images: { list: async () => [], has: async (reference) => images.includes(reference), download: async () => ({}) as never, remove: async () => undefined },
  });
  const server = await listen(local, KEY, 0);
  const url = `http://127.0.0.1:${server.port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.close();
    await local.close();
    model.close();
  };
  closing.push(close);
  const client = runtimeClient(() => ({ url, key: KEY }));
  await client.saveTask("fix", { files: { "AGENT.md": AGENT } });
  /** The run once `done` says so. */
  const until = async (id: number, done: (run: Run) => boolean): Promise<Run> => {
    for (;;) {
      const run = await client.run(id);
      if (done(run)) return run;
      await new Promise((next) => setTimeout(next, 10));
    }
  };
  const ended = (id: number) => until(id, ({ status, changed }) => ["completed", "failed"].includes(status) && changed !== undefined);
  const exec = async (name: string | number, command: string[], input?: string) => {
    const [output, error] = [new PassThrough(), new PassThrough()];
    const notes: string[] = [];
    const given = input === undefined ? undefined : PassThrough.from([Buffer.from(input)]);
    const code = await execute(client, String(name), { command }, { ...(given ? { input: given } : {}), output, error }, (line) => notes.push(line));
    return { code, out: String(output.read() ?? ""), error: String(error.read() ?? ""), notes };
  };
  return { client, url, home, close, until, ended, exec };
}
const results = ({ messages }: ModelRequest) => messages.filter(({ role }) => role === "tool").length;

describe.skipIf(!process.env.NYLORUN_LOG_PROGRAM)("computers, tasks and runs", () => {
  it("runs a task with Nylorun's agent on a copy, and applies what it changed", async () => {
    const seen: string[] = [];
    const { client, ended, close, home } = await open((request) => {
      seen.push(JSON.stringify(request.messages));
      return results(request) === 0 ? { tool: "bash", input: { command: "echo two >> /workspace/shop/a.txt" } } : "**Fixed.** It counts to two.\n\nMore.";
    });
    const shop = join(folderOf({ "shop/a.txt": "one\n" }), "shop");
    const begun = await client.startRun({ task: "fix", resources: [{ folder: shop }] });
    expect(begun).toMatchObject({ id: 1, task: "fix", by: "Nylorun", computer: "fix-1" });
    expect(await ended(1)).toMatchObject({ status: "completed", result: "Fixed. It counts to two.", changed: 1, description: "Fix what is asked" });
    expect(seen[0]).toContain("/workspace/shop");
    expect(await (await client.runFile(1, "changes.patch")).text()).toContain("+two");
    expect(readFileSync(join(shop, "a.txt"), "utf8")).toBe("one\n");
    expect(await client.applyRun(1)).toEqual({ applied: ["a.txt"] });
    expect(readFileSync(join(shop, "a.txt"), "utf8")).toBe("one\ntwo\n");
    await expect(client.applyRun(1)).rejects.toMatchObject({ status: 409 });
    await close();
    // The list comes without reading the run's record; a message reads it and goes on.
    const again = await open(() => "Here again.", { home });
    expect(await again.client.runs()).toMatchObject([{ id: 1, status: "completed", appliedAt: expect.any(String) }]);
    await again.client.sendMessage(1, "More");
    await again.until(1, ({ result }) => result === "Here again.");
    expect((await again.client.startRun({ task: "fix" })).id).toBe(2);
  });

  it("lets a person's own agent do a run, and records what it did", async () => {
    const { client, exec, ended } = await open();
    const shop = join(folderOf({ "shop/a.txt": "one\n" }), "shop");
    const { id } = await client.startRun({ task: "fix", by: "Codex", resources: [{ folder: shop }] });
    expect(await exec(id, ["sh", "-c", "pwd; cat; echo two >> a.txt; exit 3"], "in\n")).toMatchObject({ code: 3, out: expect.stringMatching(/work\/shop\nin\n$/), notes: [] });
    expect((await exec(id, ["cat", "/workspace/.task/AGENT.md"])).out).toBe(AGENT);
    expect((await client.run(id)).doing).toBe("cat /workspace/.task/AGENT.md");
    await exec(id, ["sh", "-c", "echo '<h1>ok</h1>' > /workspace/report.html"]);
    await expect(client.finishRun(id, { result: "x", files: ["/workspace/nope"] })).rejects.toThrow("no file /workspace/nope");
    await client.finishRun(id, { result: "One problem.\nMore.", failed: true, files: ["/workspace/report.html"] });
    const run = await ended(id);
    expect(run).toMatchObject({ status: "failed", by: "Codex", result: "One problem.", changed: 1, files: [{ name: "report.html", contentType: "text/html" }] });
    expect(await (await client.runFile(id, run.files[0]!.id)).text()).toBe("<h1>ok</h1>\n");
    expect((await client.computers())[0]).toMatchObject({ name: "fix-1", status: "stopped", run: 1, by: "Codex" });
    const types: string[] = [];
    for await (const { event } of client.events(id)) {
      types.push(event.type);
      if (event.type === "changes.saved") break;
    }
    expect(types.filter((type) => type === "tool.started")).toHaveLength(4);
    expect(types).toEqual(expect.arrayContaining(["session.created", "message.user", "turn.started", "computer.started", "agent.message", "turn.failed"]));
    await expect(client.finishRun(id, { result: "x" })).rejects.toThrow("has ended");
    await expect(client.sendMessage(id, "x")).rejects.toThrow("Codex");
    // Its computer can still be used, and says it had stopped.
    expect(await exec(id, ["true"])).toMatchObject({ code: 0, notes: [expect.stringContaining("started again")] });
  });

  it("takes the end of a run that a person's own agent started a moment ago", async () => {
    const { client, ended } = await open();
    for (let id = 1; id <= 5; id += 1) {
      await client.startRun({ task: "fix", by: "Codex" });
      await client.finishRun(id, { result: "Done" });
      expect(await ended(id)).toMatchObject({ status: "completed", result: "Done" });
    }
  });

  it("says what a task needs before it runs, and starts nothing", async () => {
    const { client } = await open(undefined, { keys: { READY: "v" } });
    await client.savePlugin("shop", { files: { "plugin.json": JSON.stringify({ $schema: PLUGIN, name: "shop", version: "1.0.0", description: "Shop", extensions: { "com.nylorun": { credentials: [{ name: "SHOP_KEY", hosts: ["api.shop.example"] }, { name: "READY", hosts: ["a.example"] }] } } }), "skills/shop/SKILL.md": "---\nname: shop\ndescription: Shop\n---\nShop.\n" } });
    await client.saveTask("pay", { files: { "AGENT.md": AGENT.replace("custom/scripted", "anthropic/claude-sonnet-5-5").replace("fixer", "pay"), "environment.json": '{"image":"swe"}' }, addPlugins: ["shop"] });
    const needs = [{ image: "swe", bytes: 462_000_000 }, { secret: "SHOP_KEY", hosts: ["api.shop.example"], plugin: "shop" }, { model: "anthropic/claude-sonnet-5-5" }];
    expect((await client.task("pay")).problem).toBeUndefined();
    expect(await client.task("pay")).toMatchObject({ plugins: ["shop"], newer: [], needs });
    await expect(client.startRun({ task: "pay" })).rejects.toMatchObject({ status: 409, needs });
    await expect(client.startRun({ task: "pay", by: "Codex" })).rejects.toMatchObject({ needs: needs.slice(0, 2) });
    expect(await client.runs()).toEqual([]);
    expect((await client.plugins())[0]).toMatchObject({ name: "shop", secrets: [{ name: "SHOP_KEY", ready: false }, { name: "READY", ready: true }] });
  });

  it("gives a new run the place of a finished one whose computer is still on", async () => {
    const { client, ended } = await open(() => "Done.", { settings: { computersAtOnce: 1 } });
    await client.startRun({ task: "fix" });
    await ended(1);
    await client.startRun({ task: "fix" });
    await ended(2);
    expect((await client.computers()).find(({ run }) => run === 1)!.status).toBe("stopped");
  });

  it("queues a run while others hold every place, and goes on when one is free", async () => {
    const { client, until, exec, ended } = await open(undefined, { settings: { computersAtOnce: 1 } });
    await client.startRun({ task: "fix", by: "Codex" });
    await until(1, ({ status }) => status === "running");
    await client.startRun({ task: "fix" });
    await client.startRun({ task: "fix", by: "Codex" });
    expect((await until(2, ({ status }) => status === "queued")).computer).toBe("fix-2");
    await until(3, ({ status }) => status === "queued");
    expect((await client.computers()).map(({ status }) => status).sort()).toEqual(["queued", "queued", "running"]);
    // A run stopped in the queue leaves it.
    await client.stopRun(3);
    expect(await ended(3)).toMatchObject({ status: "failed", result: "Stopped" });
    await client.finishRun(1, { result: "Done" });
    expect(await ended(2)).toMatchObject({ status: "completed", result: "Done." });
    expect((await exec(2, ["true"])).code).toBe(0);
  });

  it("ends an outside run that was open when Nylorun closed", async () => {
    const first = await open();
    await first.client.startRun({ task: "fix", by: "Codex" });
    await first.until(1, ({ status }) => status === "running");
    await first.close();
    const second = await open(undefined, { home: first.home });
    expect(await second.ended(1)).toMatchObject({ status: "failed", result: "Nylorun was closed before Codex finished this run" });
  });

  it("deletes the computer of an old run and keeps what came out", async () => {
    const first = await open();
    const shop = join(folderOf({ "shop/a.txt": "one\n" }), "shop");
    await first.client.startRun({ task: "fix", by: "Codex", resources: [{ folder: shop }] });
    await first.exec(1, ["sh", "-c", "echo two > a.txt"]);
    await expect(first.client.deleteComputer("fix-1")).rejects.toThrow("stop it first");
    await first.client.finishRun(1, { result: "Done" });
    await first.ended(1);
    await first.client.deleteComputer("fix-1");
    expect(await first.client.run(1)).toMatchObject({ cleared: true, result: "Done", changed: 1 });
    expect(await first.client.computers()).toEqual([]);
    expect(existsSync(join(first.home, "runs/1/work"))).toBe(false);
    expect(await first.client.applyRun(1)).toEqual({ applied: ["a.txt"] });
    await expect(first.exec(1, ["true"])).rejects.toThrow("was deleted");
    await first.client.deleteRun(1);
    await expect(first.client.run(1)).rejects.toMatchObject({ status: 404 });
    expect(existsSync(join(first.home, "runs/1"))).toBe(false);
  });

  it("makes a computer for a person, and copies files both ways", async () => {
    const { client, exec } = await open();
    expect(await client.createComputer({ name: "scratch", by: "You", environment: { image: "base", network: { access: "open" } } })).toMatchObject({ name: "scratch", idleStop: 60, environment: { image: "ghcr.io/nylorun/computer-core:1" } });
    // The person's own agent thinks between its commands, so its computer waits longer.
    expect(await client.createComputer({ name: "theirs", by: "Codex" })).toMatchObject({ idleStop: 600 });
    await client.deleteComputer("theirs");
    expect((await client.createComputer({})).name).toBe("computer-1");
    await expect(client.createComputer({ name: "scratch" })).rejects.toMatchObject({ status: 409 });
    await expect(client.createComputer({ name: "12" })).rejects.toMatchObject({ status: 400 });
    const [from, to] = [folderOf({ "a.txt": "a", "d/b.txt": "b", ".env": "K=1", "node_modules/x.js": "" }), folderOf({})];
    const terminal = { cwd: from, out: () => undefined, err: () => undefined };
    await copy(client, ".", "scratch:", terminal);
    await copy(client, "a.txt", "scratch:c.txt", terminal);
    expect((await exec("scratch", ["sh", "-c", "cat a.txt c.txt d/b.txt; ls -A"])).out).toBe("aab.\na.txt\nc.txt\nd\n".replace(".\n", ""));
    expect((await client.computers()).find(({ name }) => name === "scratch")).toMatchObject({ doing: "cat a.txt c.txt d/b.txt; ls -A", by: "You" });
    await copy(client, "scratch:d", to, terminal);
    expect(readFileSync(join(to, "b.txt"), "utf8")).toBe("b");
    expect((await client.stopComputer("scratch")).status).toBe("stopped");
    await client.deleteComputer("scratch");
    expect((await client.computers()).map(({ name }) => name)).toEqual(["computer-1"]);
  });

  it("keeps task and plugin folders", async () => {
    const { client, home } = await open();
    await expect(client.saveTask("../x", {})).rejects.toMatchObject({ status: 400 });
    await expect(client.saveTask("fix", { files: { "../../x": "y" } })).rejects.toThrow("not a path in the folder");
    const zip = Buffer.from(zipSync({ "crm-main/plugin.json": Buffer.from(JSON.stringify({ $schema: PLUGIN, name: "crm", version: "1.0.0", description: "C" })), "crm-main/skills/crm/SKILL.md": Buffer.from("---\nname: crm\ndescription: C\n---\nC.\n"), "__MACOSX/x": Buffer.from("") })).toString("base64");
    expect(await client.savePlugin("anything", { zip })).toMatchObject({ name: "crm", version: "1.0.0", files: [{ path: "plugin.json" }, { path: "skills/crm/SKILL.md" }] });
    await expect(client.savePlugin("crm", { zip })).rejects.toMatchObject({ status: 409 });
    await client.savePlugin("crm", { zip, replace: true });
    expect(await client.saveTask("fix", { addPlugins: ["crm"] })).toMatchObject({ plugins: ["crm"], newer: [] });
    await client.savePlugin("crm", { files: { "README.md": "New" } });
    expect((await client.task("fix")).newer).toEqual(["crm"]);
    await client.saveTask("copy", { from: "fix" });
    expect((await client.task("copy")).problem).toBeUndefined();
    expect((await client.saveTask("fix", { removePlugins: ["crm"] })).files.map(({ path }) => path)).toEqual(["AGENT.md"]);
    const mine = folderOf({ "AGENT.md": AGENT });
    expect(await client.saveTask("mine", { folder: mine })).toMatchObject({ linked: true });
    await client.saveTask("broken", { files: { "AGENT.md": AGENT, "environment.json": "{" } });
    expect((await client.tasks()).map(({ name, linked, problem }) => [name, linked, Boolean(problem)])).toEqual([["broken", false, true], ["copy", false, false], ["fix", false, false], ["mine", true, false]]);
    await client.deleteTask("mine");
    expect(existsSync(join(mine, "AGENT.md"))).toBe(true);
    await client.deletePlugin("crm");
    expect(existsSync(join(home, "plugins/crm"))).toBe(false);
  });

  it("changes this computer's limits, and refuses a caller without the key", async () => {
    const { client, url, home } = await open();
    expect(await client.changeHost({ computersAtOnce: 2, defaultModel: "custom/scripted" })).toMatchObject({ settings: { computersAtOnce: 2, defaultModel: "custom/scripted" }, space: { used: expect.any(Number) } });
    expect(JSON.parse(readFileSync(join(home, "settings.json"), "utf8"))).toEqual({ computersAtOnce: 2, defaultModel: "custom/scripted" });
    expect((await fetch(`${url}/v1/runs`)).status).toBe(401);
    const socket = new WebSocket(`${url.replace("http", "ws")}/v1/computers/1/exec`, ["nylorun", "key.wrong"]);
    expect(await new Promise((done) => socket.addEventListener("error", () => done("refused")))).toBe("refused");
  });

  it("is driven by the nylorun command", async () => {
    const { url, home } = await open();
    writeFileSync(join(home, "runtime.json"), JSON.stringify({ url, key: KEY, pid: process.pid }));
    const before = { ...process.env };
    closing.push(() => (process.env = before));
    Object.assign(process.env, { NYLORUN_LOCAL_HOME: home, CLAUDECODE: "1" });
    const cwd = join(folderOf({ "shop/a.txt": "one\n" }), "shop");
    const nylorun = async (name: string, ...args: string[]) => {
      const lines: string[] = [];
      expect(await commands[name]!({ cwd, out: (line) => lines.push(line), err: () => undefined }, args)).toBe(0);
      return lines.join("\n");
    };
    expect(await nylorun("tasks", "create", "check-links", "--image", "base")).toContain(join(home, "tasks/check-links/AGENT.md"));
    const started = await nylorun("run", "check-links", "--add", ".");
    expect(started).toContain("Run 1 started");
    expect(started).toContain("Say here what to do");
    expect(await nylorun("finish", "1", "--result", "All links work")).toContain("completed");
    expect(await nylorun("runs")).toMatch(/1 +check-links +Claude Code +Completed +All links work/);
    expect(JSON.parse(await nylorun("runs", "1", "--json"))).toMatchObject({ id: 1, by: "Claude Code", resources: [{ folder: cwd }] });
    expect(await nylorun("computers")).toContain("check-links-1");
    expect(await nylorun("guide")).toContain("nylorun exec 12 -- npm test");
  });
});
