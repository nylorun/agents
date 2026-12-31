/**
 * One small virtual machine on this computer, started from the image its environment names, with
 * only the sites it lists. The machine keeps its disk when it stops. A run's `/workspace` is a
 * folder of this computer; a person's own computer keeps it on its disk.
 */
import { createHash } from "node:crypto";
import { accessSync, constants, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import type { ExecEvent, ExecHandle, Sandbox } from "microsandbox";
import type { AgentEnvironment, GitRepository } from "@nylorun/core/folder";
import type { HarnessFiles, HarnessRun } from "@nylorun/harness/api";
import type { ExecRequest, ExecResult, SandboxHandle } from "../../shared/src/sandbox/types.js";
import { cloneCommand, mergeRepositories, repositoryHosts } from "./repositories.js";
import { LocalError, hostsOf, type Keys, type Settings } from "./settings.js";

export const WORKSPACE = "/workspace";
/** This computer, as its virtual machines name it. */
const HOST = "host.microsandbox.internal";
/** Set on the machine's disk once setup has run. */
const READY = "/var/lib/nylorun-ready";

/** The computer can't be had: the turn stops, since an agent without it can't do its work. */
export class ComputerError extends Error {}

export type Computer = Required<Pick<SandboxHandle, "workspace" | "exec" | "readFile" | "readBytes" | "listFiles" | "writeFile" | "stop">>;

export interface ComputerOptions {
  readonly name: string;
  readonly environment: AgentEnvironment;
  /** The agent's name, used as the commit author for cloned repositories. */
  readonly agent?: string;
  /** The session id, added as a `Nylorun-Session` trailer on session repositories. */
  readonly session?: string;
  /** Repositories attached when the session was created (merged after `environment.repositories`). */
  readonly repositories?: readonly GitRepository[];
  /** The folder of this computer that is `/workspace`. Without one it is on the machine's own disk. */
  readonly folder?: string;
  /** The ports of this computer the agent may open, as its own localhost. */
  readonly ports: readonly number[];
  /** Whether the session had this machine before. */
  readonly known: boolean;
  readonly keys: Keys;
  readonly settings: Settings;
  readonly report: (event: { type: string; [field: string]: unknown }) => void;
  /** Asks for a place among the machines that may run at once. */
  readonly place?: () => Place;
  /** Hears that the machine is off. */
  readonly stopped?: () => void;
  /** How long nothing may use it before it stops; `settings.idleStopMs` when left out. */
  readonly idleMs?: number;
}

export interface Place {
  /** Resolves when it is this machine's turn. */
  readonly ready: Promise<void>;
  /** Gives the place back, or leaves the queue: then `ready` rejects. */
  leave(): void;
}

/** A computer of this machine: what the harness uses, and what the command and the terminal do. */
export type Machine = Computer & {
  /** Starts it, and answers whether it had stopped since it was last used. */
  start(): Promise<{ restarted: boolean }>;
  /** Runs a command as it goes, with input, and with a screen when it has a size. */
  spawn(command: readonly string[], options: { cwd?: string; screen?: { rows: number; cols: number } }): Promise<ExecHandle>;
  /** Keeps it on while a turn needs it, also between two commands. */
  hold(): void;
  /** Nothing needs it now: it stops after a while, or at once with 0. */
  idle(ms?: number): void;
};

const megabytes = (size: string): number => {
  const [, amount, unit] = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|K|M|G|T)?B?$/i.exec(size) ?? [];
  if (!amount) throw new LocalError(400, `environment.json: ${size} is not a size such as 4GiB`);
  return Math.ceil(Number(amount) * { k: 1 / 1024, m: 1, g: 1024, t: 1024 * 1024 }[(unit ?? "M")[0]!.toLowerCase()]!);
};

/** The machine's network policy: nothing in, and out only to what the file, repositories and session name. */
export function networkOf(network: AgentEnvironment["network"], ports: readonly number[], extraHosts: readonly string[] = []) {
  const access = network?.access ?? "off";
  const allow = (destination: object, to: readonly number[] = []) => ({
    direction: "egress", destination, protocols: to.length > 0 ? ["tcp"] : [], ports: to.map((port) => ({ start: port, end: port })), action: "allow",
  });
  const hosts = access === "limited" ? [...new Set([...(network?.allowedHosts ?? []), ...extraHosts])] : [];
  return {
    // `open` is every public site: never this computer or its network.
    defaultEgress: "deny",
    defaultIngress: "deny",
    rules: [
      ...(access === "open" ? [allow({ kind: "group", group: "public" })] : []),
      ...hosts.map((host) => allow(host.startsWith("*.") ? { kind: "domainSuffix", suffix: host.slice(2) } : { kind: "domain", domain: host })),
      ...(ports.length > 0 ? [allow({ kind: "group", group: "host" }, ports)] : []),
    ],
  };
}

/** Its sockets need a short path, so a long home gets a folder of its own under the temporary one. */
function machineHome(home: string): string {
  const own = join(home, "vm");
  const path = own.length <= 60 ? own : join(tmpdir(), `nylorun-${createHash("sha256").update(home).digest("hex").slice(0, 8)}`);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

/** Why this computer can't start virtual machines, and what to change; nothing when it can. */
export function machineProblem(
  platform: string = process.platform,
  arch: string = process.arch,
  openKvm: () => void = () => accessSync("/dev/kvm", constants.R_OK | constants.W_OK),
): string | undefined {
  if (platform === "darwin" && arch === "arm64") return undefined;
  if (platform !== "linux") return "The agent's computer is a virtual machine, which needs a Mac with an Apple chip, or Linux with KVM";
  try {
    openKvm();
    return undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return "The agent's computer is a virtual machine, and this one has no /dev/kvm to run it. Turn on virtualization in the BIOS, or nested virtualization when this is a virtual machine itself";
    return "The agent's computer is a virtual machine, and your user may not open /dev/kvm. Run `sudo usermod -aG kvm $USER`, sign out and in again, and run the agent again";
  }
}

export type Machines = typeof import("microsandbox");
let machines: Promise<Machines> | undefined;
/** `load` answers the microsandbox package: bundled with the app, installed once by the CLI. */
export function useMachines(home: string, load: () => Promise<Machines>): () => Promise<Machines> {
  process.env.MSB_HOME ??= machineHome(home);
  return () => (machines ??= load().catch((error) => ((machines = undefined), Promise.reject(error))));
}

type Progress = AsyncIterable<{ kind: string; layerIndex?: number; downloadedBytes?: number; totalDownloadBytes?: number | null }>;
/** Says how much of an image has come down, as it does. */
export async function downloading(steps: Progress, say: (downloaded: number, total: number) => void): Promise<void> {
  const layers = new Map<number, number>();
  let total = 0;
  try {
    for await (const step of steps) {
      if (step.kind === "resolved") total = step.totalDownloadBytes ?? 0;
      if (step.kind !== "layerDownloadProgress" && step.kind !== "layerDownloadComplete") continue;
      layers.set(step.layerIndex!, step.downloadedBytes!);
      if (total > 0) say([...layers.values()].reduce((sum, bytes) => sum + bytes, 0), total);
    }
  } catch {
    // Whoever waits for the machine hears why it failed.
  }
}

/** Answers on the machine's localhost for each port of this computer the session may open. */
const FORWARD = `const n=require("net");for(const p of process.argv.slice(1).map(Number))n.createServer(a=>{const b=n.connect(p,"${HOST}");a.pipe(b).pipe(a);a.on("error",()=>b.destroy());b.on("error",()=>a.destroy())}).listen(p,"127.0.0.1")`;

async function startMachine(load: () => Promise<Machines>, options: ComputerOptions): Promise<Sandbox> {
  const { environment, settings, keys, report, ports } = options;
  const { Rule, Sandbox } = await load();
  const image = environment.image ?? settings.defaultImage;
  const missing = (environment.credentials ?? []).filter(({ name }) => !keys[name]).map(({ name }) => name);
  if (missing.length > 0) throw new ComputerError(`No key for ${missing.join(", ")}, which environment.json names: set ${missing.length > 1 ? "them" : "it"} in .env`);
  const repositories = mergeRepositories(environment.repositories, options.repositories);
  const repoHosts = repositoryHosts(repositories);
  if (repositories.length > 0 && (environment.network?.access ?? "off") === "off") {
    throw new ComputerError("Repositories need network access (open or limited).");
  }
  if (options.folder) mkdirSync(options.folder, { recursive: true });

  const credentials = (environment.credentials ?? []).map(({ name, hosts }) => ({ name, hosts: hostsOf(settings, name, hosts) }));
  // A limited network lets each secret reach its own sites.
  const policy = networkOf(environment.network, ports, [...repoHosts, ...credentials.flatMap(({ hosts }) => hosts)]);
  // HTTPS hides the site's name, so a list of sites needs the machine's network to open the connection itself.
  const listed = environment.network?.access === "limited";
  if (policy.rules.length > 0) policy.rules.unshift(Rule.allowDns() as never);
  const { cpus, memory, disk } = environment.resources ?? {};
  let builder = Sandbox.builder(options.name)
    .image(image)
    .cpus(Math.max(1, Math.ceil(Number(cpus ?? settings.cpus))))
    .memory(megabytes(String(memory ?? settings.memory)))
    .workdir(WORKSPACE)
    .envs({ HOME: WORKSPACE, ...environment.env })
    .entrypoint([])
    .quietLogs()
    .network((network) => network.policy(policy as never));
  const { folder } = options;
  // microsandbox refuses a path that goes through a link, as a home moved to another disk has.
  if (folder) builder = builder.volume(WORKSPACE, (volume) => volume.bind(realpathSync(folder)));
  if (disk) builder = builder.rootDisk(megabytes(String(disk)));
  if (listed) builder = builder.interceptTls();
  const declared = new Set(credentials.map(({ name }) => name));
  for (const { name, hosts } of credentials)
    builder = builder.secret((secret) => hosts.reduce((all, host) => all.allow(host), secret.env(name).value(keys[name]!)));
  if (new Set(repoHosts).has("github.com") && keys.GITHUB_TOKEN && !declared.has("GITHUB_TOKEN"))
    builder = builder.secret((secret) => secret.env("GITHUB_TOKEN").value(keys.GITHUB_TOKEN!).allow("github.com"));

  if (options.known) return builder.connectOrCreate();
  report({ type: "computer.preparing", image });
  const creation = await builder.replace().createWithProgress();
  let shown = 0;
  void downloading(creation, (downloaded, total) => {
    const tenths = Math.floor((downloaded / total) * 10);
    if (tenths > shown) report({ type: "computer.downloading", downloadedBytes: downloaded, totalBytes: total });
    shown = Math.max(shown, tenths);
  });
  const late = AbortSignal.timeout(settings.startTimeoutMs);
  late.addEventListener("abort", () => creation.cancel(), { once: true });
  return creation.awaitSandbox();
}

/** The machine starts at the first call that needs it, and stops when nothing uses it. */
export function openComputer(load: () => Promise<Machines>, options: ComputerOptions, problemOf: () => string | undefined = machineProblem): Machine {
  const { environment, settings, ports, report } = options;
  const repositories = mergeRepositories(environment.repositories, options.repositories);
  let machine: Promise<Sandbox> | undefined;
  let known = options.known;
  let timer: NodeJS.Timeout | undefined;
  /** Commands that run now, and whether a turn holds it between them. */
  let commands = 0;
  let held = false;
  let stopped = options.known;
  let place: Place | undefined;
  /** Whether the machine itself is on, and not only asked for. */
  let up = false;
  const idleMs = () => options.idleMs ?? settings.idleStopMs;

  const start = async (): Promise<Sandbox> => {
    const problem = problemOf();
    if (problem) throw new ComputerError(problem);
    const at = performance.now();
    let sandbox: Sandbox;
    try {
      sandbox = await startMachine(load, { ...options, known });
    } catch (error) {
      if (error instanceof ComputerError) throw error;
      throw new ComputerError(`The agent's computer did not start from ${environment.image ?? settings.defaultImage}: ${(error as Error).message}`);
    }
    const startedMs = Math.round(performance.now() - at);
    if (ports.length > 0) {
      const forward = await sandbox.execWith("sh", (x) => x.args(["-c", `command -v node >/dev/null || exit 3; setsid node -e "$0" ${ports.join(" ")} >/dev/null 2>&1 </dev/null &`, FORWARD]));
      if (forward.code !== 0) throw new ComputerError("The agent's image has no Node, which opening this computer's localhost needs");
    }
    if ((repositories.length > 0 || environment.setup) && (await sandbox.exec("test", ["-e", READY])).code !== 0) {
      if (repositories.length > 0) {
        const cloned: { url: string; ref: string | null; path: string; source: "agent" | "session" }[] = [];
        for (const repo of repositories) {
          const command = cloneCommand(repo, { agent: options.agent ?? "agent", ...(repo.source === "session" && options.session ? { session: options.session } : {}) });
          const res = await sandbox.execWith("bash", (x) => x.args(["-c", command]).cwd(WORKSPACE).timeoutMilliseconds(settings.setupTimeoutMs));
          if (res.code !== 0) throw new ComputerError(`Cloning ${repo.url} failed (${res.code}): ${(res.stderr() || res.stdout()).slice(-2000)}`);
          cloned.push({ url: repo.url, ref: repo.ref ?? null, path: repo.path!, source: repo.source });
        }
        report({ type: "computer.repositories", repositories: cloned });
      }
      if (environment.setup) {
        const setup = await sandbox.execWith("bash", (x) => x.args(["-c", environment.setup!]).cwd(WORKSPACE).timeoutMilliseconds(settings.setupTimeoutMs));
        if (setup.code !== 0) throw new ComputerError(`environment.json's setup failed (${setup.code}): ${(setup.stderr() || setup.stdout()).slice(-2000)}`);
      }
      await sandbox.exec("sh", ["-c", `mkdir -p ${dirname(READY)} && touch ${READY}`]);
    }
    known = true;
    report({ type: "computer.started", startedMs, setupMs: Math.round(performance.now() - at) - startedMs });
    return sandbox;
  };
  const running = () => {
    clearTimeout(timer);
    if (machine) return machine;
    const mine = (place = options.place?.());
    let started!: Promise<Sandbox>;
    started = (async () => {
      try {
        // Also lets `machine` be set first.
        await (mine?.ready ?? Promise.resolve());
        up = true;
        return await start();
      } catch (error) {
        if (machine === started) [machine, up] = [undefined, false];
        mine?.leave();
        throw error;
      }
    })();
    return (machine = started);
  };
  const rest = (ms = idleMs()) => {
    clearTimeout(timer);
    if (machine && commands === 0 && !held) timer = setTimeout(() => void stop().catch(() => undefined), ms).unref();
  };
  /** The machine for one command, which keeps it on until it ends. */
  const using = async <T>(work: (sandbox: Sandbox) => Promise<T>): Promise<T> => {
    commands += 1;
    try {
      return await work(await running());
    } finally {
      commands -= 1;
      rest();
    }
  };
  const at = (path: string) => posix.resolve(WORKSPACE, path);
  const stop = async () => {
    clearTimeout(timer);
    const last = machine;
    const mine = place;
    if (!last) return;
    machine = undefined;
    stopped = true;
    if (!up) mine?.leave();
    try {
      await (await last.catch(() => undefined))?.stop();
    } finally {
      up = false;
      mine?.leave();
      options.stopped?.();
    }
  };

  const readBytes = (path: string, maxBytes: number) =>
    using(async (sandbox) => {
      const files = sandbox.fs();
      if (!(await files.exists(at(path)))) return undefined;
      const bytes = await files.read(at(path));
      if (bytes.length > maxBytes) throw new Error(`${path} is larger than ${maxBytes} bytes`);
      return bytes;
    });
  return {
    workspace: WORKSPACE,
    readBytes,
    async start() {
      await running();
      rest();
      const restarted = stopped;
      stopped = false;
      return { restarted };
    },
    async spawn([program, ...args], { cwd = WORKSPACE, screen }) {
      commands += 1;
      const over = () => ((commands -= 1), rest());
      try {
        const sandbox = await running();
        const handle = await sandbox.execStreamWith(program!, (x) => (screen ? x.tty(true).envs({ TERM: "xterm-256color" }) : x).args(args).cwd(at(cwd)).stdinPipe());
        if (screen) await handle.resize(screen.rows, screen.cols);
        return ended(handle, over);
      } catch (error) {
        over();
        throw error;
      }
    },
    hold() {
      held = true;
      clearTimeout(timer);
    },
    idle(ms) {
      held = false;
      rest(ms);
    },
    async readFile(path) {
      const bytes = await readBytes(path, settings.fileBytes);
      return bytes && Buffer.from(bytes).toString("utf8");
    },
    async writeFile(path, content) {
      const bytes = typeof content === "string" || content instanceof Uint8Array ? content : Buffer.concat(await Array.fromAsync(content));
      await using((sandbox) => sandbox.fs().write(at(path), typeof bytes === "string" ? Buffer.from(bytes) : Buffer.from(bytes)));
    },
    async listFiles(dir, maxEntries) {
      const found = await using((sandbox) => sandbox.exec("find", [at(dir), "-type", "f", "-printf", "%P\\t%s\\n"]));
      return found.code === 0 ? listing(found.stdout(), maxEntries) : undefined;
    },
    exec: ({ command, cwd, timeoutMs, env }: ExecRequest, signal: AbortSignal): Promise<ExecResult> => using(async (sandbox) => {
      const since = performance.now();
      // `timeout` runs the command in a process group of its own, so a stop also ends what it started.
      const handle = await sandbox.execStreamWith("timeout", (x) =>
        x.args(["-s", "KILL", String(Math.max(1, Math.ceil(timeoutMs / 1000))), "bash", "-c", command]).cwd(cwd).envs({ ...env }).timeoutMilliseconds(timeoutMs + 5000),
      );
      const kill = () => void handle.kill().catch(() => undefined);
      signal.addEventListener("abort", kill, { once: true });
      const output = { stdout: [] as Uint8Array[], stderr: [] as Uint8Array[] };
      let exitCode = 137;
      try {
        for await (const event of handle) {
          if (event.kind === "stdout" || event.kind === "stderr") output[event.kind].push(event.data);
          if (event.kind === "exited") {
            exitCode = event.code;
            break;
          }
        }
      } finally {
        signal.removeEventListener("abort", kill);
      }
      const timedOut = !signal.aborted && (exitCode === 137 || exitCode === -1) && performance.now() - since >= timeoutMs - 50;
      const text = (chunks: Uint8Array[]) => Buffer.concat(chunks).toString("utf8");
      return { exitCode, stdout: text(output.stdout), stderr: text(output.stderr), timedOut, killed: timedOut || signal.aborted };
    }),
    stop,
  };
}

/** `handle`, which says when its command has ended. */
function ended(handle: ExecHandle, over: () => void): ExecHandle {
  const recv = handle.recv.bind(handle);
  let done = false;
  handle.recv = async (): Promise<ExecEvent | null> => {
    const event = await recv().catch((error) => ((done ||= (over(), true)), Promise.reject(error)));
    if (!done && (event === null || event.kind === "exited")) {
      done = true;
      over();
    }
    return event;
  };
  return handle;
}

/** The rows of `find -printf '%P\t%s\n'`. */
export function listing(text: string, maxEntries: number) {
  const rows = text.split("\n").filter(Boolean).sort();
  return {
    entries: rows.slice(0, maxEntries).map((row) => {
      const tab = row.lastIndexOf("\t");
      return { path: row.slice(0, tab), size: Number(row.slice(tab + 1)) };
    }),
    truncated: rows.length > maxEntries,
  };
}

/** The harness's file seam over the sessions' computers. */
export function filesOf(of: (run: HarnessRun) => Computer, readDefinition: (sha256: string) => Promise<Uint8Array>): HarnessFiles {
  const folders = new WeakMap<Computer, Set<string>>();
  const put = async (computer: Computer, path: string, bytes: Uint8Array) => {
    const made = await computer.exec({ command: `mkdir -p '${posix.dirname(path).replaceAll("'", `'\\''`)}'`, cwd: "/", timeoutMs: 30_000 }, new AbortController().signal);
    if (made.exitCode !== 0) throw new Error(`No folder for ${path}: ${made.stderr}`);
    await computer.writeFile(path, bytes);
  };
  const absolute = (computer: Computer, path: string) => posix.resolve(computer.workspace, path);
  return {
    async read(run, path, maxBytes) {
      const bytes = await of(run).readBytes(absolute(of(run), path), maxBytes).catch((error: Error) => error);
      if (bytes instanceof ComputerError) throw bytes;
      if (bytes instanceof Error) return { kind: "failed", code: "file.too_large", message: bytes.message };
      return bytes ? { kind: "read", path, bytes } : { kind: "missing", path };
    },
    async write(run, path, body) {
      const bytes = Buffer.concat(await Array.fromAsync(body));
      await put(of(run), absolute(of(run), path), bytes);
      return { kind: "written", path, size: bytes.length };
    },
    async list(run, dir, maxEntries) {
      const found = await of(run).listFiles(absolute(of(run), dir), maxEntries);
      return found ? { kind: "listed", ...found } : { kind: "missing" };
    },
    async mount(run, folder, files) {
      const computer = of(run);
      const mounted = folders.get(computer) ?? new Set();
      folders.set(computer, mounted);
      if (mounted.has(folder)) return { kind: "present" };
      for (const [name, sha256] of Object.entries(files)) await put(computer, posix.join(folder, name), await readDefinition(sha256));
      mounted.add(folder);
      return { kind: "mounted" };
    },
  };
}
