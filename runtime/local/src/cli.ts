/** `nylorun run` and `nylorun serve`: an agent folder on this computer, with nothing else to install. */
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import { text as readAll } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { openComputer, useMachines } from "./computer.js";
import { openFiles } from "./files.js";
import { listen, newKey } from "./http.js";
import { referenceOf } from "./images.js";
import { lentComputer } from "./lent.js";
import { logProgram, startLog } from "./log-program.js";
import { answerOf, openStore, type LogEvent, type SessionLog } from "./log.js";
import { MACHINES_VERSION } from "./machines-version.js";
import { openLocal } from "./open.js";
import { startRuntime, type RuntimeOptions } from "./runtime.js";
import { SecretsSchema, handOver, homeOf, readKeys, readSettings, writeWhole } from "./settings.js";

export const RUN_USAGE = `Usage: nylorun run <agent folder> <instruction | -> [options]

Runs the agent once on this computer and prints its answer; exits 1 when the run fails. \`-\` reads
the instruction from standard input.

  --model <provider>/<model>   the model, in place of AGENT.md's
  --workspace <folder>         work in this folder (default: a new, empty one)
  --localhost <port>           let the agent open this port of this computer (repeatable)
  --env-file <file>            read keys from this file too (default: the agent's .env, then ./.env)
  --allow-destructive          run the tools that need a person's approval (default: refuse them)
  --json                       print every event as one JSON line
  --data <folder>              keep the run's record here
  --computer stdio             use the caller's computer: each call is a JSON line on standard output
                               and its answer one on standard input; --workspace is a path in it`;

export const SERVE_USAGE = `Usage: nylorun serve [options]

Runs Nylorun on this computer without the desktop app: its computers, tasks and runs, behind an
HTTP API on 127.0.0.1. The other commands find it by themselves. It goes on with the runs it had.
Prints one JSON line when ready, with the port and the key callers send (NYLORUN_SERVE_KEY, else a
new one).

  --port <n>                   the port (default: a free one)
  --env-file <file>            read keys and secrets from this file too (default: ./.env)
  --exit-with-stdin            stop when standard input closes. Each of its lines is the secrets as
                               JSON, {"NAME":{"value":"...","hosts":["..."]}}: the first before
                               anything runs, and another whenever they change`;

/** The release of the nylorun package this is bundled into. */
const VERSION = process.env.NYLORUN_VERSION ?? "0.0.0";

/** A command written wrong: printed as it is, and exits 2. */
class UsageError extends Error {}
/** `command`, with a usage error answered as its exit code. */
const guarded = (command: (args: string[]) => Promise<number>) => async (args: string[]) => {
  try {
    return await command(args);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(error.message);
    return 2;
  }
};

const parse = <T extends NonNullable<Parameters<typeof parseArgs>[0]>["options"]>(args: string[], options: T, usage: string) => {
  try {
    return parseArgs({ args, options, allowPositionals: true });
  } catch (error) {
    throw new UsageError(`${(error as Error).message}\n${usage}`);
  }
};

const portOf = (value: string): number => {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError(`${value} is not a port`);
  return port;
};

/** The package that starts virtual machines: beside this program, else installed once under `home`. */
const machinesFrom = (home: string, say: (line: string) => void) => async (): Promise<typeof import("microsandbox")> => {
  try {
    return await import("microsandbox");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
  }
  const folder = join(home, "lib", `microsandbox-${MACHINES_VERSION}`);
  const entry = join(folder, "entry.mjs");
  if (!existsSync(entry)) {
    say("Installing what starts the agent's computer (once, about 110 MB)");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "package.json"), JSON.stringify({ private: true, dependencies: { microsandbox: MACHINES_VERSION } }));
    const code = await new Promise<number | null>((done, reject) =>
      spawn("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: folder, stdio: ["ignore", "ignore", "inherit"] }).on("error", reject).on("close", done),
    );
    if (code !== 0) throw new Error(`npm could not install microsandbox ${MACHINES_VERSION} in ${folder}`);
    writeFileSync(entry, 'export * from "microsandbox";\n');
  }
  return import(pathToFileURL(entry).href);
};

/** One process per data folder: the log takes one writer. */
function hold(data: string): () => void {
  const path = join(data, "lock");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  for (let attempt = 0; ; attempt += 1)
    try {
      const file = openSync(path, "wx");
      writeSync(file, String(process.pid));
      closeSync(file);
      return () => rmSync(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 0) throw error;
      const pid = Number(readFileSync(path, "utf8"));
      let alive = pid !== process.pid && pid > 0;
      if (alive)
        try {
          process.kill(pid, 0);
        } catch (gone) {
          alive = (gone as NodeJS.ErrnoException).code === "EPERM";
        }
      if (alive) throw new Error(`Another nylorun (process ${pid}) uses ${data}. Quit the Nylorun app or stop that process first`);
      rmSync(path, { force: true });
    }
}

interface OpenOptions {
  readonly data: string;
  readonly envFiles: readonly string[];
  readonly approvals: RuntimeOptions["approvals"];
  readonly computer?: RuntimeOptions["computer"];
  readonly say: (line: string) => void;
}

async function open({ data, envFiles, approvals, computer, say }: OpenOptions) {
  const home = homeOf();
  const settings = readSettings(home);
  const keys = readKeys(envFiles);
  const machines = useMachines(home, machinesFrom(home, say));
  const release = hold(data);
  try {
    const log = await startLog(await logProgram(home, say), join(data, "log"));
    const files = await openFiles(join(data, "files"), settings.fileBytes);
    const made = new Set<string>();
    const runtime = await startRuntime({
      store: await openStore(log.url, log.key, files),
      files,
      keys,
      settings,
      folder: join(data, "workspaces"),
      approvals,
      computer:
        computer ??
        (({ id, state, report }) => {
          const name = `nylorun-${id}`;
          made.add(name);
          const { image, ...environment } = state.environment;
          return openComputer(machines, { name, agent: state.agent, session: id, repositories: state.repositories, environment: { image: referenceOf(image ?? settings.defaultImage), ...environment }, folder: state.workspace, ports: state.ports, known: state.computer, keys, settings, report });
        }),
    });
    return {
      runtime,
      async close() {
        await runtime.stop();
        // Its files are in the workspace; nothing starts this machine again.
        for (const name of made) await (await machines()).Sandbox.remove(name).catch(() => undefined);
        await log.stop();
        release();
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}

/** One line for a person about an event, or nothing. */
function lineOf(event: LogEvent): string | undefined {
  const brief = (value: unknown) => {
    const line = (typeof value === "string" ? value : JSON.stringify(value) ?? "").replaceAll(/\s+/g, " ");
    return line.length > 160 ? `${line.slice(0, 160)}…` : line;
  };
  switch (event.type) {
    case "computer.preparing":
      return `Preparing the computer from ${event.image}`;
    case "computer.downloading":
      return `Downloading the image: ${Math.round((event.downloadedBytes / event.totalBytes) * 100)}%`;
    case "computer.started":
      return `The computer started in ${event.startedMs} ms`;
    case "tool.started":
      return `${event.toolName} ${brief(event.input?.command ?? event.input)}`;
    default:
      return undefined;
  }
}

/** Prints a run as it goes and answers its last event. */
async function follow(log: SessionLog, json: boolean): Promise<LogEvent> {
  for await (const { seq, event } of log.follow(0)) {
    if (json) process.stdout.write(`${JSON.stringify({ seq, event })}\n`);
    else {
      const line = lineOf(event);
      if (line) console.error(line);
    }
    if (event.type === "turn.completed" || event.type === "turn.failed") return event;
  }
  throw new Error("The run's record ended before the run did");
}

async function run(args: string[]): Promise<number> {
  const { values, positionals } = parse(
    args,
    {
      model: { type: "string" },
      workspace: { type: "string" },
      localhost: { type: "string", multiple: true },
      "env-file": { type: "string", multiple: true },
      "allow-destructive": { type: "boolean" },
      json: { type: "boolean" },
      data: { type: "string" },
      computer: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    RUN_USAGE,
  );
  if (values.help) return console.log(RUN_USAGE), 0;
  const [folder, given, ...rest] = positionals;
  if (!folder || !given || rest.length > 0) throw new UsageError(RUN_USAGE);
  const lent = values.computer !== undefined;
  if (lent && values.computer !== "stdio") throw new UsageError("--computer takes stdio");
  if (lent && !values.workspace?.startsWith("/")) throw new UsageError("--computer needs --workspace, the absolute path to work in");
  if (lent && given === "-") throw new UsageError("--computer answers on standard input, so the instruction is an argument");
  const message = given === "-" ? await readAll(process.stdin) : given;
  const data = resolve(values.data ?? join(homeOf(), "once", randomUUID()));
  const opened = await open({
    data,
    envFiles: [...(values["env-file"] ?? []), join(folder, ".env"), ".env"],
    approvals: values["allow-destructive"] ? "allow" : "refuse",
    ...(lent ? { computer: ({ state }) => lentComputer(values.workspace!, state.environment.env ?? {}) } : {}),
    say: (line) => console.error(line),
  });
  const { runtime } = opened;
  const interrupt = () => void opened.close().finally(() => process.exit(130));
  process.once("SIGINT", interrupt).once("SIGTERM", interrupt);
  try {
    const log = await runtime.create({
      folder,
      message,
      ...(values.model ? { model: values.model } : {}),
      ...(!lent && values.workspace ? { workspace: values.workspace } : {}),
      ports: (values.localhost ?? []).map(portOf),
    });
    const last = await follow(log, values.json === true || lent);
    if (last.type !== "turn.completed") return console.error(`The run ${last.status ?? "failed"}: ${last.message ?? "no reason given"}`), 1;
    if (!values.json && !lent) {
      console.log(answerOf(log) ?? "");
      if (!values.workspace) console.error(`Files: ${log.state.workspace}`);
    }
    return 0;
  } finally {
    await opened.close();
  }
}

async function serve(args: string[]): Promise<number> {
  const { values, positionals } = parse(
    args,
    {
      port: { type: "string" },
      "env-file": { type: "string", multiple: true },
      "exit-with-stdin": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    SERVE_USAGE,
  );
  if (values.help) return console.log(SERVE_USAGE), 0;
  if (positionals.length > 0) throw new UsageError(SERVE_USAGE);
  const key = process.env.NYLORUN_SERVE_KEY ?? newKey();
  if (key.length < 24) throw new UsageError("NYLORUN_SERVE_KEY needs at least 24 characters");
  const say = (line: string) => console.error(line);
  const home = homeOf();
  const settings = readSettings(home);
  // The app holds the secrets: this process gets no others, and none stay in its environment.
  const keys = values["exit-with-stdin"] ? {} : readKeys([...(values["env-file"] ?? []), ".env"]);
  let over: Promise<unknown> = new Promise(() => undefined);
  if (values["exit-with-stdin"]) {
    const lines = createInterface({ input: process.stdin });
    over = new Promise((done) => lines.once("close", () => done(undefined)));
    const first = new Promise<void>((done) =>
      lines.on("line", (line) => {
        try {
          handOver(SecretsSchema.parse(JSON.parse(line)), keys, settings);
        } catch {
          // The line holds secrets, so it isn't repeated.
          say("A line of secrets on standard input could not be read");
        }
        done();
      }),
    );
    await Promise.race([first, over]);
  }
  const release = hold(home);
  const address = join(home, "runtime.json");
  try {
    const local = await openLocal({ home, version: VERSION, keys, settings, program: await logProgram(home, say), load: useMachines(home, machinesFrom(home, say)) });
    const server = await listen(local, key, portOf(values.port ?? "0"));
    writeWhole(address, JSON.stringify({ url: `http://127.0.0.1:${server.port}`, key, pid: process.pid, version: VERSION }));
    process.stdout.write(`${JSON.stringify({ ready: true, port: server.port, ...(process.env.NYLORUN_SERVE_KEY ? {} : { key }) })}\n`);
    let ending = false;
    const code = await new Promise<number>((end) => {
      const done = (code: number) => ((ending = true), end(code));
      process.once("SIGINT", () => done(0)).once("SIGTERM", () => done(0));
      void over.then(() => done(0));
      void local.lost.then(
        () => ending || (say("The event log stopped"), done(1)),
        () => done(1),
      );
    });
    rmSync(address, { force: true });
    server.close();
    await local.close();
    return code;
  } finally {
    rmSync(address, { force: true });
    release();
  }
}

export const runCommand = guarded(run);
export const serveCommand = guarded(serve);
