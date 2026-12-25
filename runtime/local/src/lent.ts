/**
 * A computer the caller lends (`--computer stdio`), so an evaluation runs the agent in the
 * container it made for the task. Each call is one JSON line on stdout, `{"call":n,"op":...}`,
 * and its answer one on stdin, `{"call":n,...}` or `{"call":n,"error":"..."}`:
 *
 * - `exec` `command`, `cwd`, `timeoutMs`, `env`: `exitCode`, `stdout`, `stderr`, `timedOut`
 * - `read` `path`: `base64`, or `missing`
 * - `write` `path`, `base64`: nothing more
 */
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { listing, type Computer } from "./computer.js";

export function lentComputer(workspace: string, env: Readonly<Record<string, string>>, input: Readable = process.stdin, output: Writable = process.stdout): Computer {
  const waiting = new Map<number, { resolve: (answer: any) => void; reject: (error: Error) => void }>();
  let calls = 0;
  const lines = createInterface({ input });
  lines.on("line", (line) => {
    const { call, error, ...answer } = JSON.parse(line) as { call: number; error?: string };
    const held = waiting.get(call);
    waiting.delete(call);
    if (error === undefined) held?.resolve(answer);
    else held?.reject(new Error(error));
  });
  lines.on("close", () => waiting.forEach(({ reject }) => reject(new Error("The caller took its computer back"))));
  const ask = (op: string, fields: object): Promise<any> =>
    new Promise((resolve, reject) => {
      waiting.set(++calls, { resolve, reject });
      output.write(`${JSON.stringify({ call: calls, op, ...fields })}\n`);
    });
  const run = async (command: string, cwd: string, timeoutMs: number, more?: Readonly<Record<string, string>>) => {
    const { exitCode, stdout = "", stderr = "", timedOut = false } = await ask("exec", { command, cwd, timeoutMs, env: { ...env, ...more } });
    return { exitCode, stdout, stderr, timedOut, killed: timedOut };
  };
  const readBytes = async (path: string, maxBytes: number) => {
    const { base64, missing } = await ask("read", { path });
    if (missing) return undefined;
    const bytes = Buffer.from(base64, "base64");
    if (bytes.length > maxBytes) throw new Error(`${path} is larger than ${maxBytes} bytes`);
    return bytes;
  };
  return {
    workspace,
    readBytes,
    readFile: async (path) => (await readBytes(path, Number.MAX_SAFE_INTEGER))?.toString("utf8"),
    async writeFile(path, content) {
      const bytes = typeof content === "string" || content instanceof Uint8Array ? Buffer.from(content as string) : Buffer.concat(await Array.fromAsync(content));
      await ask("write", { path, base64: bytes.toString("base64") });
    },
    async listFiles(dir, maxEntries) {
      const found = await run(`find "$LIST" -type f -printf '%P\\t%s\\n'`, "/", 60_000, { LIST: dir });
      return found.exitCode === 0 ? listing(found.stdout, maxEntries) : undefined;
    },
    // A cancelled call is not taken back: the caller's own time limit ends it.
    exec: ({ command, cwd, timeoutMs, env: more }) => run(command, cwd, timeoutMs, more),
    stop: async () => lines.close(),
  };
}
