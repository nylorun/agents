/**
 * An agent's computer on this machine: one small virtual machine per session, started from the
 * image its environment.json names, with only the sites the file lists. The machine keeps its disk
 * between turns; `/workspace` is a folder of this computer.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import type { Sandbox } from "microsandbox";
import type { AgentEnvironment, GitRepository } from "@nylorun/core/folder";
import type { HarnessFiles, HarnessRun } from "@nylorun/harness/api";
import type { ExecRequest, ExecResult, SandboxHandle } from "../../shared/src/sandbox/types.js";
import { MACHINES_VERSION } from "./machines-version.js";
import { cloneCommand, mergeRepositories, repositoryHosts } from "./repositories.js";
import { LocalError, type Keys, type Settings } from "./settings.js";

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
  /** The folder of this computer that is `/workspace`. */
  readonly folder: string;
  /** The ports of this computer the agent may open, as its own localhost. */
  readonly ports: readonly number[];
  /** Whether the session had this machine before. */
  readonly known: boolean;
  readonly keys: Keys;
  readonly settings: Settings;
  readonly report: (event: { type: string; [field: string]: unknown }) => void;
}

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

type Machines = typeof import("microsandbox");
let machines: Promise<Machines> | undefined;
/** `load` answers the microsandbox package: bundled with the app, installed once by the CLI. */
export function useMachines(home: string, load: () => Promise<Machines>): () => Promise<Machines> {
  process.env.MSB_HOME ??= machineHome(home);
  return () => (machines ??= load().catch((error) => ((machines = undefined), Promise.reject(error))));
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
  mkdirSync(options.folder, { recursive: true });

  const policy = networkOf(environment.network, ports, repoHosts);
  // HTTPS hides the site's name, so a list of sites needs the machine's network to open the connection itself.
  const listed = environment.network?.access === "limited";
  if (policy.rules.length > 0) policy.rules.unshift(Rule.allowDns() as never);
  const { cpus, memory, disk } = environment.resources ?? {};
  let builder = Sandbox.builder(options.name)
    .image(image)
    .cpus(Math.max(1, Math.ceil(Number(cpus ?? settings.cpus))))
    .memory(megabytes(String(memory ?? settings.memory)))
    .volume(WORKSPACE, (volume) => volume.bind(options.folder))
    .workdir(WORKSPACE)
    .envs({ HOME: WORKSPACE, ...environment.env })
    .entrypoint([])
    .quietLogs()
    .network((network) => network.policy(policy as never));
  if (disk) builder = builder.rootDisk(megabytes(String(disk)));
  if (listed) builder = builder.interceptTls();
  const declared = new Set((environment.credentials ?? []).map(({ name }) => name));
  for (const { name, hosts } of environment.credentials ?? [])
    builder = builder.secret((secret) => hosts.reduce((all, host) => all.allow(host), secret.env(name).value(keys[name]!)));
  if (new Set(repoHosts).has("github.com") && keys.GITHUB_TOKEN && !declared.has("GITHUB_TOKEN"))
    builder = builder.secret((secret) => secret.env("GITHUB_TOKEN").value(keys.GITHUB_TOKEN!).allow("github.com"));

  if (options.known) return builder.connectOrCreate();
  report({ type: "computer.preparing", image });
  const creation = await builder.replace().createWithProgress();
  const layers = new Map<number, number>();
  let total = 0;
  let shown = 0;
  void (async () => {
    for await (const step of creation) {
      if (step.kind === "resolved") total = step.totalDownloadBytes ?? 0;
      if (step.kind !== "layerDownloadProgress" && step.kind !== "layerDownloadComplete") continue;
      layers.set(step.layerIndex, step.downloadedBytes);
      const downloaded = [...layers.values()].reduce((sum, bytes) => sum + bytes, 0);
      const tenths = total > 0 ? Math.floor((downloaded / total) * 10) : 0;
      if (tenths > shown) report({ type: "computer.downloading", downloadedBytes: downloaded, totalBytes: total });
      shown = Math.max(shown, tenths);
    }
  })().catch(() => undefined);
  const late = AbortSignal.timeout(settings.startTimeoutMs);
  late.addEventListener("abort", () => creation.cancel(), { once: true });
  return creation.awaitSandbox();
}

/** A session's computer: its machine starts at the first call that needs it, and stops when idle. */
export function openComputer(load: () => Promise<Machines>, options: ComputerOptions, problemOf: () => string | undefined = machineProblem): Computer & { idle(): void } {
  const { environment, settings, ports, report } = options;
  const repositories = mergeRepositories(environment.repositories, options.repositories);
  let machine: Promise<Sandbox> | undefined;
  let known = options.known;
  let timer: NodeJS.Timeout | undefined;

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
    return (machine ??= start().catch((error) => ((machine = undefined), Promise.reject(error))));
  };
  const at = (path: string) => posix.resolve(WORKSPACE, path);
  const stop = async () => {
    clearTimeout(timer);
    const held = machine;
    machine = undefined;
    await (await held?.catch(() => undefined))?.stop();
  };

  const readBytes = async (path: string, maxBytes: number) => {
    const files = (await running()).fs();
    if (!(await files.exists(at(path)))) return undefined;
    const bytes = await files.read(at(path));
    if (bytes.length > maxBytes) throw new Error(`${path} is larger than ${maxBytes} bytes`);
    return bytes;
  };
  return {
    workspace: WORKSPACE,
    readBytes,
    async readFile(path) {
      const bytes = await readBytes(path, settings.fileBytes);
      return bytes && Buffer.from(bytes).toString("utf8");
    },
    async writeFile(path, content) {
      const files = (await running()).fs();
      const bytes = typeof content === "string" || content instanceof Uint8Array ? content : Buffer.concat(await Array.fromAsync(content));
      await files.write(at(path), typeof bytes === "string" ? Buffer.from(bytes) : Buffer.from(bytes));
    },
    async listFiles(dir, maxEntries) {
      const found = await (await running()).exec("find", [at(dir), "-type", "f", "-printf", "%P\\t%s\\n"]);
      return found.code === 0 ? listing(found.stdout(), maxEntries) : undefined;
    },
    async exec({ command, cwd, timeoutMs, env }: ExecRequest, signal: AbortSignal): Promise<ExecResult> {
      const sandbox = await running();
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
    },
    stop,
    idle() {
      clearTimeout(timer);
      if (machine) timer = setTimeout(() => void stop().catch(() => undefined), settings.idleStopMs).unref();
    },
  };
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

export interface ComputerImageInfo {
  readonly reference: string;
  readonly sizeBytes: number | null;
}

export interface ImagePrefetchStatus {
  readonly image: string;
  readonly status: "downloading" | "ready" | "failed";
  readonly error?: string;
}

export interface ComputerImages {
  list(): Promise<{ images: ComputerImageInfo[]; prefetches: ImagePrefetchStatus[] }>;
  prefetch(image: string): Promise<{ image: string; status: "downloading" | "ready"; cached: boolean }>;
  clear(): Promise<{ removed: number }>;
}

const IMAGE_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$/;

function checkImageReference(image: string): string {
  const trimmed = image.trim();
  if (!trimmed || !IMAGE_REF_PATTERN.test(trimmed)) {
    throw new LocalError(400, `Invalid image reference: ${image}`);
  }
  return trimmed;
}

function locateMsbCli(home: string): string {
  try {
    const entry = createRequire(import.meta.url).resolve("microsandbox");
    const candidate = join(dirname(entry), "..", "bin", "microsandbox.cjs");
    if (existsSync(candidate)) return candidate;
  } catch {
    // Fall back to the CLI-installed copy under `home`.
  }
  const installed = join(home, "lib", `microsandbox-${MACHINES_VERSION}`, "node_modules", "microsandbox", "bin", "microsandbox.cjs");
  if (existsSync(installed)) return installed;
  throw new Error("Could not locate the microsandbox CLI binary to pull the image.");
}

async function defaultPullImage(load: () => Promise<Machines>, home: string, image: string): Promise<void> {
  await load();
  const cli = locateMsbCli(home);
  await new Promise<void>((resolve, reject) => {
    let stderr = "";
    const child = spawn(process.execPath, [cli, "pull", "-q", image], {
      env: process.env,
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < 2048) stderr += chunk.slice(0, 2048 - stderr.length);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `Image pull exited with code ${code ?? "unknown"}`));
    });
  });
}

export function openComputerImages(
  load: () => Promise<Machines>,
  home: string,
  options: { problemOf?: () => string | undefined; pull?: (image: string) => Promise<void> } = {},
): ComputerImages {
  const problemOf = options.problemOf ?? machineProblem;
  const pull = options.pull ?? ((image: string) => defaultPullImage(load, home, image));
  const statuses = new Map<string, ImagePrefetchStatus>();

  return {
    async list() {
      if (problemOf()) return { images: [], prefetches: [] };
      const { Image } = await load();
      const found = await Image.list();
      return {
        images: found.map((item) => ({ reference: item.reference, sizeBytes: item.sizeBytes ?? null })),
        prefetches: [...statuses.values()],
      };
    },
    async prefetch(rawImage: string) {
      const image = checkImageReference(rawImage);
      const problem = problemOf();
      if (problem) throw new LocalError(400, problem);
      const { Image } = await load();
      const found = await Image.list();
      if (found.some((item) => item.reference === image)) {
        statuses.delete(image);
        return { image, status: "ready", cached: true };
      }
      if (statuses.get(image)?.status === "downloading") {
        return { image, status: "downloading", cached: false };
      }
      statuses.set(image, { image, status: "downloading" });
      void pull(image).then(
        () => statuses.set(image, { image, status: "ready" }),
        (error: unknown) => statuses.set(image, { image, status: "failed", error: error instanceof Error ? error.message : String(error) }),
      );
      return { image, status: "downloading", cached: false };
    },
    async clear() {
      if (problemOf()) return { removed: 0 };
      const { Image } = await load();
      const found = await Image.list();
      let removed = 0;
      for (const item of found) {
        try {
          await Image.remove(item.reference, { force: false });
          removed += 1;
        } catch {
          // Skip images currently held by a running session.
        }
      }
      await Image.prune().catch(() => undefined);
      for (const [key, entry] of statuses) {
        if (entry.status === "ready") statuses.delete(key);
      }
      return { removed };
    },
  };
}
