/** `exec`: one socket for each command on a computer. A terminal, a script and a copy of files all use it. */
import type { Server } from "node:http";
import type { ExecHandle } from "microsandbox";
import { WebSocket, WebSocketServer } from "ws";
import { ExecControlSchema, ExecStartSchema, type ExecNote } from "@nylorun/core/runtime-api";
import type { Machine } from "./computer.js";

/** How much output may wait for a slow reader before the command does too. */
const WAITING_BYTES = 4 * 1024 * 1024;
const RECORDED_BYTES = 256 * 1024;

export interface ExecTarget {
  readonly machine: Machine;
  /** Where a command starts when it doesn't say. */
  readonly place?: string;
  /** Hears each command that isn't a terminal, and then how it ended. */
  readonly record?: (command: string) => Promise<(output: { exitCode: number; stdout: string; stderr: string }) => Promise<unknown>>;
}

const quoted = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`);
/** A command as a person would write it. */
export const wordsOf = (command: readonly string[]): string =>
  command.length === 3 && /^(ba|z|da)?sh$/.test(command[0]!.split("/").at(-1)!) && /^-l?c$/.test(command[1]!) ? command[2]! : command.map(quoted).join(" ");

/** The last bytes of a stream. */
function tail() {
  const chunks: Buffer[] = [];
  let size = 0;
  return {
    add(chunk: Buffer) {
      chunks.push(chunk);
      size += chunk.length;
      while (size - chunks[0]!.length > RECORDED_BYTES) size -= chunks.shift()!.length;
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
  };
}

export function serveExec(server: Server, allowed: (key: string) => boolean, open: (name: string) => Promise<ExecTarget>): void {
  const sockets = new WebSocketServer({ noServer: true, handleProtocols: () => "nylorun" });
  server.on("upgrade", (request, socket, head) => {
    const name = /^\/v1\/computers\/([^/?]+)\/exec$/.exec(request.url ?? "")?.[1];
    // A page can't set a header on a socket, so the key comes with the protocol.
    const key = (request.headers["sec-websocket-protocol"] ?? "").split(",").map((each) => each.trim()).find((each) => each.startsWith("key."));
    if (!name || !key || !allowed(key.slice(4))) return void socket.end(`HTTP/1.1 ${name ? "401 Unauthorized" : "404 Not Found"}\r\nconnection: close\r\n\r\n`);
    sockets.handleUpgrade(request, socket, head, (ws) => run(ws, () => open(decodeURIComponent(name))));
  });
}

function run(ws: WebSocket, open: () => Promise<ExecTarget>): void {
  const say = (note: ExecNote) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(note));
  let handle: ExecHandle | undefined;
  /** Input and controls, in the order they came, once the command runs. */
  let work: Promise<unknown> | undefined;

  const start = async (text: string) => {
    const { command, cwd, screen } = ExecStartSchema.parse(JSON.parse(text));
    const { machine, place, record } = await open();
    const { restarted } = await machine.start();
    const done = screen ? undefined : await record?.(wordsOf(command));
    const output = { stdout: tail(), stderr: tail() };
    let exitCode = -1;
    try {
      handle = await machine.spawn(command, { ...((cwd ?? place) ? { cwd: cwd ?? place! } : {}), ...(screen ? { screen } : {}) });
      if (ws.readyState !== WebSocket.OPEN) await handle.kill();
      say({ started: true, restarted });
      const stdin = await handle.takeStdin();
      void (async () => {
        for (let event = await handle!.recv(); event !== null; event = await handle!.recv()) {
          if (event.kind === "stdout" || event.kind === "stderr") {
            const bytes = Buffer.from(event.data);
            output[event.kind].add(bytes);
            ws.send(Buffer.concat([Buffer.of(event.kind === "stdout" ? 1 : 2), bytes]));
            while (ws.bufferedAmount > WAITING_BYTES && ws.readyState === WebSocket.OPEN) await new Promise((next) => setTimeout(next, 20));
          } else if (event.kind === "exited") {
            exitCode = event.code;
            break;
          }
        }
      })()
        .catch((error: Error) => say({ error: error.message }))
        .then(() => done?.({ exitCode, stdout: output.stdout.text(), stderr: output.stderr.text() }))
        .catch((error) => console.error(error))
        .finally(() => (say({ exit: exitCode }), ws.close()));
      return stdin;
    } catch (error) {
      await done?.({ exitCode, stdout: "", stderr: (error as Error).message });
      throw error;
    }
  };

  let stdin: Awaited<ReturnType<typeof start>>;
  const refuse = (error: Error) => (say({ error: error.message }), ws.close());
  ws.on("message", (data: Buffer, binary) => {
    if (!work) {
      work = start(data.toString("utf8")).then((opened) => void (stdin = opened));
      work.catch(refuse);
      return;
    }
    // The caller waits while the command doesn't read.
    ws.pause();
    work = work
      .then(async () => {
        if (binary) return stdin?.write(data);
        const control = ExecControlSchema.parse(JSON.parse(data.toString("utf8")));
        if ("end" in control) await stdin?.close();
        else if ("kill" in control) await handle?.kill();
        else await handle?.resize(control.screen.rows, control.screen.cols);
      })
      .catch(() => undefined)
      .finally(() => ws.resume());
  });
  ws.on("error", () => undefined);
  // Without its caller a command ends, as one does when its terminal closes.
  ws.on("close", () => void handle?.kill().catch(() => undefined));
}
