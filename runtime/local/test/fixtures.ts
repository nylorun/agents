/** A scripted model, an MCP server and a computer that is a folder of this machine. */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ComputerError, listing, type Computer, type ComputerOptions, type Machine } from "../src/computer.js";

export type Reply = string | { tool: string; input: unknown };
export interface ModelRequest {
  readonly messages: { role: string; content: unknown }[];
  readonly tools?: { function: { name: string } }[];
}

const listen = (server: Server) => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));

/** An OpenAI-compatible server that answers what `script` says for each request. */
export async function scriptedModel(script: (request: ModelRequest) => Reply | Promise<Reply>) {
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const parsed = JSON.parse(body) as ModelRequest;
    const reply = await script(parsed);
    const send = (delta: object, finish_reason: string | null = null) =>
      response.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "scripted", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (typeof reply === "string") {
      send({ role: "assistant", content: reply });
      send({}, "stop");
    } else {
      const name = parsed.tools?.map((tool) => tool.function.name).find((tool) => tool.endsWith(reply.tool)) ?? reply.tool;
      send({ role: "assistant", tool_calls: [{ index: 0, id: `call_${parsed.messages.length}`, type: "function", function: { name, arguments: JSON.stringify(reply.input) } }] });
      send({}, "tool_calls");
    }
    response.end("data: [DONE]\n\n");
  });
  const url = await listen(server);
  return { url: `${url}/v1`, close: () => server.close() };
}

/** An MCP server with one tool that deletes, which counts its calls and wants a key. */
export async function mcpServer(key: string) {
  const calls: unknown[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.headers.authorization !== `Bearer ${key}`) return void response.writeHead(401).end();
    if (request.method !== "POST") return void response.writeHead(405).end();
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) return void response.writeHead(202).end();
    const result =
      method === "initialize"
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "records", version: "1" } }
        : method === "tools/list"
          ? { tools: [{ name: "delete_record", description: "Deletes a record", inputSchema: { type: "object", properties: { id: { type: "string" } } }, annotations: { destructiveHint: true } }] }
          : (calls.push(params.arguments), { content: [{ type: "text", text: "Deleted" }] });
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  return { url: `${await listen(server)}/mcp`, calls, close: () => server.close() };
}

export function folderOf(files: Record<string, string>): string {
  const folder = mkdtempSync(join(tmpdir(), "nylorun-agent-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return folder;
}

/** Runs an agent's commands in a folder of this machine, in place of a virtual machine. */
export function folderComputer(workspace: string): Computer {
  const readBytes = (path: string) => readFile(path).catch(() => undefined);
  const exec: Computer["exec"] = ({ command, cwd, timeoutMs, env }, signal) =>
    new Promise((resolve, reject) => {
      const child = spawn("bash", ["-c", command], { cwd, env: { ...process.env, ...env }, signal, timeout: timeoutMs });
      const out = { stdout: "", stderr: "" };
      child.stdout.on("data", (chunk) => (out.stdout += chunk));
      child.stderr.on("data", (chunk) => (out.stderr += chunk));
      child.on("error", reject).on("close", (code) => resolve({ exitCode: code ?? 137, ...out, killed: false, timedOut: false }));
    });
  return {
    workspace,
    exec,
    readBytes,
    readFile: async (path) => (await readBytes(path))?.toString("utf8"),
    writeFile: (path, content) => writeFile(path, content as string),
    async listFiles(dir, max) {
      const found = await exec({ command: `find '${dir}' -type f -printf '%P\\t%s\\n'`, cwd: "/", timeoutMs: 5000 }, new AbortController().signal);
      return found.exitCode === 0 ? listing(found.stdout, max) : undefined;
    },
    stop: async () => undefined,
  };
}

/** A computer whose `/workspace` is a folder of this machine: started, stopped and queued as a virtual one is. */
export function folderMachine({ folder = mkdtempSync(join(tmpdir(), "nylorun-own-")), place, report, stopped, idleMs = 60_000, known }: ComputerOptions): Machine {
  const own = folderComputer("/workspace");
  const here = (text: string) => text.replaceAll("/workspace", folder);
  const running = new Set<ReturnType<typeof spawn>>();
  let on: Promise<void> | undefined;
  let mine: ReturnType<NonNullable<typeof place>> | undefined;
  let was = known;
  let timer: NodeJS.Timeout | undefined;
  const stop = async () => {
    clearTimeout(timer);
    if (!on) return;
    [on, was] = [undefined, true];
    for (const child of running) child.kill("SIGKILL");
    mine?.leave();
    stopped?.();
  };
  const start = () => {
    clearTimeout(timer);
    return (on ??= (async () => {
      mine = place?.();
      await mine?.ready;
      if (!on) throw new ComputerError("It was stopped before its turn came");
      report({ type: "computer.started", startedMs: 1, setupMs: 0 });
    })().catch((error) => ((on = undefined), Promise.reject(error))));
  };
  return {
    ...own,
    exec: async (request, signal) => (await start(), own.exec({ ...request, command: here(request.command), cwd: here(request.cwd) }, signal)),
    readBytes: async (path, max) => (await start(), own.readBytes(join(folder, here(path).replace(folder, "")), max)),
    writeFile: async (path, content) => (await start(), own.writeFile(join(folder, here(path).replace(folder, "")), content)),
    async start() {
      await start();
      const restarted = was;
      was = false;
      return { restarted };
    },
    async spawn([program, ...args], { cwd = "/workspace" }) {
      await start();
      const child = spawn(program!, args.map(here), { cwd: here(cwd) });
      running.add(child);
      const events: unknown[] = [];
      let wake: () => void = () => undefined;
      const add = (event: unknown) => (events.push(event), wake());
      child.stdout.on("data", (data) => add({ kind: "stdout", data }));
      child.stderr.on("data", (data) => add({ kind: "stderr", data }));
      child.on("error", (error) => (add({ kind: "stderr", data: Buffer.from(error.message) }), add({ kind: "exited", code: 127 })));
      child.on("close", (code) => (running.delete(child), add({ kind: "exited", code: code ?? 137 })));
      return {
        async recv() {
          while (events.length === 0) await new Promise<void>((next) => (wake = next));
          return events.shift() ?? null;
        },
        takeStdin: async () => ({ write: (data: Buffer) => new Promise<void>((next) => child.stdin.write(data, () => next())), close: async () => void child.stdin.end() }),
        kill: async () => void child.kill("SIGKILL"),
        resize: async () => undefined,
      } as never;
    },
    hold: () => clearTimeout(timer),
    idle(ms = idleMs) {
      clearTimeout(timer);
      if (on) timer = setTimeout(() => void stop(), ms).unref();
    },
    stop,
  };
}
