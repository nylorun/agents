/**
 * Backend contract for Runtime-owned sandboxes. Only files under `adapters/sandbox/` implement it
 * and import a substrate SDK; everything else in the Runtime talks to this interface.
 */
import type { ProgramToolCalls } from "@nylorun/harness/api";
import type { SandboxNetworkPreset } from "@nylorun/core/define";

/**
 * `local` (the pod sandbox the engine runs in); `computer` (an Agent Substrate computer, reached
 * through the sandbox gateway). Every sandbox is a pod.
 */
export type SandboxBackendName = "local" | "computer";
/** What separates a sandbox from its host: the Runtime process, or a container boundary. */
export type SandboxIsolation = "process" | "container";

export interface SandboxProbe {
  readonly name: SandboxBackendName;
  readonly available: boolean;
  readonly isolation: SandboxIsolation;
  /** Why the backend is unavailable, or a short description when it is. */
  readonly reason?: string;
  readonly version?: string;
}

/** Egress policy after presets are expanded. Always-blocked ranges are the backend's job. */
export interface ResolvedNetwork {
  readonly preset: SandboxNetworkPreset;
  /** Exact host names allowed over HTTPS/HTTP. */
  readonly hosts: readonly string[];
  /** Domain suffixes such as ".pythonhosted.org", from "*.pythonhosted.org". */
  readonly suffixes: readonly string[];
}

export interface SandboxSpec {
  /** Stable backend name for this sandbox; unique per Runtime scope and session. */
  readonly key: string;
  /** OCI image reference; undefined means the backend's default. */
  readonly image?: string;
  readonly cpus: number;
  readonly memoryMiB: number;
  readonly network: ResolvedNetwork;
}


export interface ExecRequest {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  /**
   * Variables this command gets on top of the backend's own: never a secret. The backend's
   * proxy and trust variables win over them.
   */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * The command may call the agent's tools from its code, each call answered here: a computer
   * backend serves them (programmatic tool calling); every other backend ignores it.
   */
  readonly toolCalls?: ProgramToolCalls;
}

export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /** The process was actually stopped (timeout or cancellation). */
  readonly killed: boolean;
  readonly timedOut: boolean;
}

/** A file's bytes: whole, or as chunks to write as they come. */
export type SandboxFileBytes = Uint8Array | AsyncIterable<Uint8Array>;

/** `content` whole, for a backend that writes a file at once. */
export async function wholeBytes(content: SandboxFileBytes): Promise<Uint8Array> {
  if (content instanceof Uint8Array) return content;
  const chunks: Uint8Array[] = [];
  for await (const chunk of content) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export interface SandboxHandle {
  /** The directory tools run in and resolve relative paths against. Default: `/workspace`. */
  readonly workspace?: string;
  /** The backend had to create the sandbox afresh, so files from an earlier run are gone. */
  readonly created?: boolean;
  exec(request: ExecRequest, signal: AbortSignal): Promise<ExecResult>;
  /** Returns undefined when the file does not exist. */
  readFile(path: string): Promise<string | undefined>;
  /**
   * The file's bytes, or undefined when it does not exist; refuses one larger than `maxBytes`
   * (`SandboxFileTooLargeError`). For `save_artifact` and the export, which keep binary files intact.
   */
  readBytes?(path: string, maxBytes: number): Promise<Uint8Array | undefined>;
  /**
   * The regular files under directory `dir`, recursively, with paths relative to it (`/`-
   * separated) in path order; symbolic links are skipped. Undefined when `dir` is not a
   * directory. Stops after `maxEntries + 1` files (`truncated`). For the turn-end export.
   */
  listFiles?(dir: string, maxEntries: number): Promise<SandboxListing | undefined>;
  /**
   * Text is written as UTF-8, bytes as they are, chunks as they come (a skill's file, which may
   * be too large to hold at once). Parent directories must already exist.
   */
  writeFile(path: string, content: string | SandboxFileBytes): Promise<void>;
  /** Release compute; files persist. */
  stop(): Promise<void>;
  /**
   * Where the disk's roots are, for disk versions (`sandbox/disk-fs.ts`): the
   * workspace, and in a pod the engine's `/harness`. Absent for a backend without a disk.
   */
  readonly diskRoots?: DiskRoots;
  /**
   * Runs one disk operation where the disk is, for a backend whose disk is not on this machine
   * (a computer: `POST /v1/disk`). When present, disk versions use it, not `diskRoots`.
   */
  diskOp?(op: DiskOp, signal: AbortSignal): Promise<DiskAnswer>;
}

/** A sandbox cannot run an operation its backend has, said so to the caller (`sandbox.unsupported`). */
export class SandboxUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxUnsupportedError";
  }
}

/** The files `listFiles` found: paths relative to the directory listed. */
export interface SandboxListing {
  readonly entries: readonly { readonly path: string; readonly size: number }[];
  /** More files than `maxEntries` were found; `entries` holds the first `maxEntries + 1`. */
  readonly truncated: boolean;
}

/** A sandbox file read with `readBytes` is larger than the caller allows. */
export class SandboxFileTooLargeError extends Error {
  constructor(
    readonly path: string,
    readonly size: number,
    readonly maxBytes: number,
  ) {
    super(`${path} is ${size} bytes, more than ${maxBytes}`);
    this.name = "SandboxFileTooLargeError";
  }
}

export interface SandboxBackend {
  readonly name: SandboxBackendName;
  readonly isolation: SandboxIsolation;
  probe(): Promise<SandboxProbe>;
  /** A reason this backend cannot meet the spec, or undefined when it can. */
  unmet(spec: SandboxSpec): string | undefined;
  /** Reattach to an existing sandbox (starting it if stopped) or create a new one. */
  open(spec: SandboxSpec): Promise<SandboxHandle>;
  /** Delete compute and files. Missing sandboxes are ignored. */
  remove(key: string): Promise<void>;
  /** Keys of sandboxes this backend holds whose key starts with the prefix. */
  list(prefix: string): Promise<readonly string[]>;
}

/** One entry of a disk listing, its path relative to the volume. */
export interface DiskEntry {
  readonly path: string;
  readonly type: "file" | "dir" | "link";
  readonly size: number;
  readonly mode: number;
  readonly mtimeMs: number;
  readonly target?: string;
}

export interface DiskListing {
  readonly entries: readonly DiskEntry[];
  /** More than `maxEntries` entries: `entries` holds `maxEntries + 1` of them. */
  readonly truncated: boolean;
}

/** One entry to write: a file's bytes (or a range to append), a directory or a link. */
export interface DiskPut {
  readonly path: string;
  readonly type: "file" | "dir" | "link";
  readonly mode?: number;
  readonly mtimeMs?: number;
  /** A file's bytes, or the next range of them with `append`. */
  readonly bytes?: Uint8Array;
  /** Appends `bytes` to what the file holds (a large file moves in ranges). */
  readonly append?: boolean;
  /** A link's target. */
  readonly target?: string;
}

/** The disk's roots: `workspace`, and in a pod `harness`, as absolute directories. */
export type DiskRoots = Readonly<Partial<Record<"workspace" | "harness", string>>>;

/** One disk operation, as core asks it of the sandbox that holds the disk. */
export type DiskOp =
  | { readonly list: { readonly maxEntries: number } }
  | { readonly read: { readonly path: string; readonly offset: number; readonly length: number } }
  | { readonly clear: true }
  | { readonly put: readonly DiskPut[] };

/** Its answer. */
export type DiskAnswer =
  | ({ readonly kind: "listed" } & DiskListing)
  | { readonly kind: "read"; readonly bytes: Uint8Array; readonly eof: boolean }
  | { readonly kind: "missing" }
  | { readonly kind: "done" };
