/** The local Runtime end to end: the real harness and event log, a scripted model. Needs `NYLORUN_LOG_PROGRAM`. */
import { mkdtempSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ComputerError } from "../src/computer.js";
import { openFiles } from "../src/files.js";
import { answerOf, api } from "../src/http.js";
import { startLog } from "../src/log-program.js";
import { openStore, type SessionLog } from "../src/log.js";
import { startRuntime, type RuntimeOptions } from "../src/runtime.js";
import { SettingsSchema } from "../src/settings.js";
import { folderComputer, folderOf, mcpServer, scriptedModel, type ModelRequest, type Reply } from "./fixtures.js";

const AGENT = "---\nname: helper\ndescription: Helps\nmodel: custom/scripted\n---\nHelp.\n";
const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

async function open(script: (request: ModelRequest) => Reply | Promise<Reply>, options: Partial<RuntimeOptions> & { data?: string; keys?: Record<string, string> } = {}) {
  const model = await scriptedModel(script);
  const data = options.data ?? mkdtempSync(join(tmpdir(), "nylorun-data-"));
  const log = await startLog(process.env.NYLORUN_LOG_PROGRAM!, join(data, "log"));
  const files = await openFiles(join(data, "files"), 1_000_000);
  const runtime = await startRuntime({
    files,
    store: await openStore(log.url, log.key, files),
    settings: SettingsSchema.parse({}),
    folder: join(data, "workspaces"),
    approvals: "ask",
    computer: ({ state }) => folderComputer(state.workspace),
    ...options,
    keys: { NYLORUN_MODEL_URL: model.url, ...options.keys },
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await runtime.stop();
    await log.stop();
    model.close();
  };
  closing.push(close);
  return { runtime, files, data, close };
}

const until = async (done: () => boolean) => {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 10));
};
const ended = async (log: SessionLog) => (await until(() => log.state.last !== undefined && !log.state.turn), log.state.last!);
/** How many tool results the request holds. */
const results = ({ messages }: ModelRequest) => messages.filter(({ role }) => role === "tool").length;

describe.skipIf(!process.env.NYLORUN_LOG_PROGRAM)("the local Runtime", () => {
  it("runs a tool on the agent's computer and answers", async () => {
    const { runtime, data } = await open((request) => [{ tool: "write", input: { path: "note.txt", content: "hi" } }, { tool: "bash", input: { command: "cat note.txt" } }, "It says hi."][results(request)]!);
    const log = await runtime.create({ folder: folderOf({ "AGENT.md": AGENT }), message: "Write a note" });
    expect(await ended(log)).toMatchObject({ status: "completed" });
    expect(answerOf(log)).toBe("It says hi.");
    expect(readFileSync(join(data, "workspaces", log.id, "note.txt"), "utf8")).toBe("hi");
  });

  it("works in a folder reached through a link, by its real path", async () => {
    const { runtime, data } = await open(() => "Done.");
    const link = join(data, "link");
    symlinkSync(mkdtempSync(join(tmpdir(), "nylorun-work-")), link);
    const log = await runtime.create({ folder: folderOf({ "AGENT.md": AGENT }), message: "Work", workspace: join(link, "deep") });
    expect(log.state.workspace).toBe(join(realpathSync(link), "deep"));
  });

  it("goes on with an open turn after it stopped, without running a finished tool again", async () => {
    let hold = true;
    const script = async (request: ModelRequest): Promise<Reply> => {
      if (results(request) === 0) return { tool: "bash", input: { command: "echo once >> count.txt" } };
      while (hold) await new Promise((resolve) => setTimeout(resolve, 10));
      return "Done.";
    };
    const first = await open(script);
    const log = await first.runtime.create({ folder: folderOf({ "AGENT.md": AGENT }), message: "Count" });
    await until(() => [...log.state.effects.values()].filter(({ outcome }) => outcome !== undefined).length >= 3);
    await first.close();
    hold = false;
    const second = await open(script, { data: first.data });
    const again = second.runtime.find(log.id);
    expect(await ended(again)).toMatchObject({ status: "completed" });
    expect(readFileSync(join(first.data, "workspaces", log.id, "count.txt"), "utf8")).toBe("once\n");
  });

  it("holds a destructive MCP tool for an answer, and sends its key", async () => {
    const mcp = await mcpServer("secret");
    closing.push(mcp.close);
    const folder = folderOf({
      "AGENT.md": AGENT.replace("model:", "mcpServers: [records]\nmodel:"),
      "mcp.json": JSON.stringify({ mcpServers: { records: { type: "streamable-http", url: mcp.url, headers: { Authorization: "Bearer ${RECORDS_KEY}" } } } }),
    });
    const { runtime } = await open((request) => (results(request) === 0 ? { tool: "delete_record", input: { id: "7" } } : "Deleted it."), { keys: { RECORDS_KEY: "secret" } });
    const log = await runtime.create({ folder, message: "Delete record 7" });
    await until(() => log.state.asks.length > 0);
    expect(mcp.calls).toEqual([]);
    await runtime.answer(log, log.state.asks[0]!.effectId, true);
    expect(await ended(log)).toMatchObject({ status: "completed" });
    expect(mcp.calls).toEqual([{ id: "7" }]);
    expect(JSON.stringify([...log.state.transcript, log.state.headers])).not.toContain("secret");
  });

  /** An agent with the records server, whose one tool says it is destructive, and `rules` for it. */
  const recorder = (url: string, rules?: unknown) =>
    folderOf({
      "AGENT.md": AGENT.replace("model:", "mcpServers: [records]\nmodel:"),
      "mcp.json": JSON.stringify({ mcpServers: { records: { type: "streamable-http", url, headers: { Authorization: "Bearer k" } } } }),
      ...(rules ? { "tool-policy.json": JSON.stringify({ rules }) } : {}),
    });
  const deleting = (request: ModelRequest): Reply => (results(request) === 0 ? { tool: "delete_record", input: { id: "7" } } : "Done.");

  it("runs a tool a person always allows, in that session and every later one", async () => {
    const mcp = await mcpServer("k");
    closing.push(mcp.close);
    const folder = recorder(mcp.url);
    const { runtime } = await open((request) => (request.messages.at(-1)!.role === "user" ? { tool: "delete_record", input: { id: "7" } } : "Done."));
    const log = await runtime.create({ folder, message: "Delete record 7" });
    await until(() => log.state.asks.length > 0);
    await runtime.answer(log, log.state.asks[0]!.effectId, true, true);
    await ended(log);
    await runtime.message(log, "Again");
    await until(() => mcp.calls.length === 2);
    expect(JSON.parse(readFileSync(join(folder, "tool-policy.json"), "utf8"))).toEqual({ rules: [{ effect: "allow", server: "records", tool: "delete_record" }] });
    expect(await ended(await runtime.create({ folder, message: "Delete it" }))).toMatchObject({ status: "completed" });
    expect(mcp.calls).toHaveLength(3);
  });

  it("asks by an agent's rule, with its reason, and a person can't switch that rule off from the call", async () => {
    const mcp = await mcpServer("k");
    closing.push(mcp.close);
    const { runtime } = await open(deleting);
    const log = await runtime.create({ folder: recorder(mcp.url, [{ effect: "allow" }, { effect: "ask", tool: "delete_*", reason: "Deletes need a person" }]), message: "Delete record 7" });
    await until(() => log.state.asks.length > 0);
    expect(log.state.asks[0]).toMatchObject({ server: "records", tool: "delete_record", reason: "Deletes need a person" });
    await expect(runtime.answer(log, log.state.asks[0]!.effectId, true, true)).rejects.toThrow("tool-policy.json");
    await runtime.answer(log, log.state.asks[0]!.effectId, true);
    await ended(log);
    expect(mcp.calls).toHaveLength(1);
  });

  it("never sends a call the agent's rules deny, even in a run that allows every approval", async () => {
    const mcp = await mcpServer("k");
    closing.push(mcp.close);
    const { runtime } = await open(deleting, { approvals: "allow" });
    const log = await runtime.create({ folder: recorder(mcp.url, [{ effect: "deny", server: "records" }]), message: "Delete record 7" });
    expect(await ended(log)).toMatchObject({ status: "completed" });
    expect(mcp.calls).toEqual([]);
  });

  it("stops the turn with the reason when the computer does not start", async () => {
    const gone = () => Promise.reject(new ComputerError("The agent's computer did not start"));
    const { runtime } = await open(() => ({ tool: "bash", input: { command: "true" } }), {
      computer: () => ({ workspace: "/workspace", exec: gone, readFile: gone, readBytes: gone, writeFile: gone, listFiles: gone, stop: async () => undefined }),
    });
    const log = await runtime.create({ folder: folderOf({ "AGENT.md": AGENT }), message: "Go" });
    expect(await ended(log)).toMatchObject({ status: "failed", error: "The agent's computer did not start" });
  });

  it("goes on after a turn that failed part way, and opens again after a restart", async () => {
    // The first turn runs a tool, then its model stops answering until the person cancels it.
    let stuck = false;
    const { runtime, data, close } = await open((request) => {
      if (JSON.stringify(request.messages).includes("Again")) return "Here again.";
      if (results(request) === 0) return { tool: "bash", input: { command: "true" } };
      stuck = true;
      return new Promise<Reply>(() => undefined);
    });
    const log = await runtime.create({ folder: folderOf({ "AGENT.md": AGENT }), message: "Go" });
    await until(() => stuck);
    await runtime.cancel(log);
    expect(await ended(log)).toMatchObject({ status: "cancelled" });
    await runtime.message(log, "Again");
    await until(() => log.state.last?.status === "completed");
    expect(answerOf(log)).toBe("Here again.");
    await close();
    const second = await open(() => "Done.", { data });
    expect(answerOf(second.runtime.find(log.id))).toBe("Here again.");
  });

  it("keeps a result too large for one record", async () => {
    const { runtime, data, close } = await open((request) => (results(request) === 0 ? "x".repeat(900_000) : "Done."));
    const log = await runtime.create({ folder: folderOf({ "AGENT.md": AGENT }), message: "Be long" });
    await ended(log);
    await close();
    const second = await open(() => "Done.", { data });
    expect(answerOf(second.runtime.find(log.id))).toHaveLength(900_000);
  });

  it("serves sessions over HTTP to a caller with the key", async () => {
    const { runtime, files } = await open(() => "Hello.");
    const project = folderOf({ "agents/helper/AGENT.md": AGENT });
    const app = api(runtime, files, project, "k".repeat(32));
    const call = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { authorization: `Bearer ${"k".repeat(32)}`, "content-type": "application/json" } });
    expect((await app.request("/v1/sessions")).status).toBe(401);
    expect(await (await call("/v1/agents")).json()).toMatchObject({ agents: [{ name: "helper", model: "custom/scripted" }] });
    const created = (await (await call("/v1/sessions", { method: "POST", body: JSON.stringify({ agent: "helper", message: "Hi" }) })).json()) as { id: string };
    await ended(runtime.find(created.id));
    expect(await (await call(`/v1/sessions/${created.id}`)).json()).toMatchObject({ status: "idle", answer: "Hello.", title: "Hi" });
    const events = (await call(`/v1/sessions/${created.id}/events`)).body!.getReader();
    expect(new TextDecoder().decode((await events.read()).value)).toContain("session.created");
    await events.cancel();
    expect((await call(`/v1/sessions/${created.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await call(`/v1/sessions/${created.id}`)).status).toBe(404);
  });
});
