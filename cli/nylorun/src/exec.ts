/** `nylorun exec` and `nylorun copy`: commands on a computer, through the Runtime's one socket for them. */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { basename, dirname, posix, resolve } from "node:path";
import { PassThrough, type Readable, type Writable } from "node:stream";
import type { ExecNote, ExecStart, RuntimeClient } from "@nylorun/core/runtime-api";
import { CliError } from "./errors.js";
import type { Terminal } from "./flags.js";

/** How much input may wait to be sent before the reader waits too. */
const WAITING_BYTES = 4 * 1024 * 1024;

export interface Streams {
  readonly input?: Readable;
  readonly output: Writable;
  readonly error: Writable;
}

/** Runs one command and answers its exit code. */
export async function execute(client: RuntimeClient, name: string, start: ExecStart, { input, output, error }: Streams, err: (line: string) => void): Promise<number> {
  // The first call finds the Runtime, or says in words why not.
  await (/^\d+$/.test(name) ? client.run(Number(name)) : client.computers());
  const socket = await client.exec(name, start);
  let write: Promise<unknown> = Promise.resolve();
  let begun = false;
  const send = (data: string | Uint8Array<ArrayBuffer>) => socket.readyState === WebSocket.OPEN && socket.send(data);

  const feed = async () => {
    if (!input) return send(JSON.stringify({ end: true }));
    for await (const chunk of input) {
      send(new Uint8Array(chunk as Buffer));
      while (socket.bufferedAmount > WAITING_BYTES) await new Promise((next) => setTimeout(next, 10));
    }
    send(JSON.stringify({ end: true }));
  };
  return new Promise<number>((done, fail) => {
    let code: number | undefined;
    socket.addEventListener("message", ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (typeof data !== "string") {
        const bytes = Buffer.from(data);
        const to = bytes[0] === 2 ? error : output;
        write = write.then(() => new Promise<void>((next) => to.write(bytes.subarray(1), () => next())));
        return;
      }
      const note = JSON.parse(data) as ExecNote;
      if ("started" in note) {
        begun = true;
        if (note.restarted) err("Note: this computer had stopped and started again. Its files are there; programs left running are not.");
        void feed().catch(fail);
      } else if ("exit" in note) code = note.exit;
      else fail(new CliError(note.error));
    });
    socket.addEventListener("close", () => void write.then(() => (code === undefined ? fail(new CliError(begun ? "The computer stopped during the command." : `There is no computer ${name}`)) : done(code))));
  });
}

/** A terminal: the keys go as they are typed, and the screen's size with them. */
export async function terminal(client: RuntimeClient, name: string, command: string[], err: (line: string) => void): Promise<number> {
  const { stdin, stdout, stderr } = process;
  const size = () => ({ rows: stdout.rows || 24, cols: stdout.columns || 80 });
  stdin.setRawMode?.(true);
  try {
    return await execute(client, name, { command, screen: size() }, { input: stdin, output: stdout, error: stderr }, err);
  } finally {
    stdin.setRawMode?.(false);
  }
}

/** `12:shop/a.txt` as a computer and a path on it; undefined for a path of this computer. */
export const remote = (text: string): { name: string; path: string } | undefined => {
  const [, name, path] = /^([a-z0-9][a-z0-9._-]*):(.*)$/.exec(text) ?? [];
  return name === undefined ? undefined : { name, path: posix.resolve("/workspace", path!) };
};

/** Never copied: packages are for this computer's system, and keys stay here. */
const LEFT_OUT = ["--exclude=node_modules", "--exclude=.venv", "--exclude=.env", "--exclude=.env.local", "--exclude=.DS_Store"];

const local = (args: string[], stdio: ["ignore" | "pipe", "ignore" | "pipe", "inherit"]) => {
  // macOS adds a file of its own beside each one without this.
  const child = spawn("tar", args, { stdio, env: { ...process.env, COPYFILE_DISABLE: "1" } });
  const ended = new Promise<void>((done, fail) => child.on("error", fail).on("close", (code) => (code === 0 ? done() : fail(new CliError("tar could not copy the files")))));
  return { child, ended };
};

export async function copy(client: RuntimeClient, from: string, to: string, { cwd, err }: Terminal): Promise<void> {
  const [there, here] = [remote(to), remote(from)];
  if (Boolean(there) === Boolean(here)) throw new CliError("One side of a copy is on a computer, as in: nylorun copy . my-computer:", 2);
  if (there) {
    const source = resolve(cwd, from);
    if (!existsSync(source)) throw new CliError(`There is no ${from}`);
    const whole = statSync(source).isDirectory();
    const { child, ended } = local(whole ? ["-cf", "-", ...LEFT_OUT, "-C", source, "."] : ["-cf", "-", "-C", dirname(source), basename(source)], ["ignore", "pipe", "inherit"]);
    // Node drops the output of a program that ends before anybody reads it.
    const archive = child.stdout!.pipe(new PassThrough());
    // A file goes into a folder that is there, or gets the name given.
    const script = whole
      ? 'mkdir -p "$1" && tar -xf - --no-same-owner -C "$1"'
      : 'if [ -d "$1" ]; then tar -xf - --no-same-owner -C "$1"; else mkdir -p "$(dirname "$1")" && tar -xOf - > "$1"; fi';
    const code = await execute(client, there.name, { command: ["sh", "-c", script, "copy", there.path] }, { input: archive, output: process.stdout, error: process.stderr }, err);
    if (code !== 0) throw new CliError(`The files could not be written to ${to}`);
    return ended;
  }
  const target = resolve(cwd, to);
  mkdirSync(target, { recursive: true });
  const { child, ended } = local(["-xf", "-", "-C", target], ["pipe", "ignore", "inherit"]);
  child.stdin!.on("error", () => undefined);
  const script = 'if [ -d "$1" ]; then tar -cf - -C "$1" .; else tar -cf - -C "$(dirname "$1")" "$(basename "$1")"; fi';
  const code = await execute(client, here!.name, { command: ["sh", "-c", script, "copy", here!.path] }, { output: child.stdin!, error: process.stderr }, err);
  child.stdin!.end();
  if (code !== 0) throw new CliError(`${from} could not be read`);
  return ended;
}
