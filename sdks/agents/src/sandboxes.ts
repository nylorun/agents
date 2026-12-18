/**
 * Each session's own sandbox (protocol 21): `client.sandboxes` and `client.secrets`, by session
 * id. A session gets a sandbox when it opens: a computer with its `/workspace` disk, its disk
 * versions and one vault of secrets for its shell and MCP servers. Its subagents and the flows it
 * opens run on it too, and it is deleted with the session. Group sessions by `metadata`.
 *
 * - `secrets.put(sessionId, name, { value })` writes a secret before the session's first turn
 *   needs it; secret values are write-only: no call reads one back.
 * - `sandboxes.get(sessionId)` reads its settings and state; `patch` changes its computer.
 * - `sandboxes.addSteps(sessionId, steps)` adds setup steps (Host feature `session-setup-steps`):
 *   each runs once on each disk, now on a running computer, else at its next start.
 *
 * Disk versions (Host feature `environment-disk-versions`): `snapshot(sessionId)` keeps a version
 * of the session's disk between turns, `restore(sessionId, version)` puts one back, and
 * `createSession({ from: { session, version } })` opens a new session on a copy of one.
 */
import {
  type AgentSecretView,
  type PatchSandboxRequest,
  type PutAgentSecretRequest,
  type SandboxDiskVersions,
  type SandboxEvent,
  type SandboxEventType,
  type SandboxRestore,
  type SandboxSnapshot,
  type SandboxView,
  type SessionSetupStep,
} from "@nylorun/core/contracts";
import { definitionFileHash } from "./definition-files.js";
import { id, segment, type Transport } from "./http.js";

/** What `sandboxes.patch` changes: the session's own computer settings (`null` clears them). */
export type SandboxPatch = Omit<PatchSandboxRequest, "requestId">;
/**
 * This installation's routing of a `bearer` or `headers` slot's value (Host feature
 * `secret-routing`): `via`, where the credential's requests go (an `https` URL, `http` only to a
 * loopback host, with no userinfo, query or fragment), which wins over the slot's `via`; and the
 * gateway's `toolPrefix`, which needs a `via` (this one or the slot's) and gives way to the slot's.
 * The credential is still chosen by the slot's `url`.
 */
export interface SecretRouting {
  readonly via?: string;
  readonly toolPrefix?: string;
}
/**
 * One secret of a session's vault, as written: typed, or only its value (`{ value }`, or
 * `{ headers }` for a `headers` secret) for a slot its agent version declares, with this
 * installation's routing for a `bearer` or `headers` slot (`SecretRouting`).
 */
export type SecretInput =
  | PutAgentSecretRequest
  | ({ readonly value: string } & SecretRouting)
  | ({ readonly headers: Readonly<Record<string, string>> } & SecretRouting);

/** The bytes of files by hash, by `sha256:<hex>` (`runtimeFiles(...).bytes`). */
export type RuntimeFileBytes = Readonly<Record<string, Uint8Array>>;

/**
 * A runtime section's `files` entry by content hash: `contents` (each file's path under
 * `path` and its bytes or text) hashed, as `entry` for the manifest's `runtime.files` and `bytes`
 * for `agents.publish`'s `files`, which uploads them. Each file holds at most 2 GiB.
 */
export async function runtimeFiles(
  path: string,
  contents: Readonly<Record<string, Uint8Array | string>>,
): Promise<{ entry: { path: string; files: Record<string, string> }; bytes: Record<string, Uint8Array> }> {
  const files: Record<string, string> = {};
  const bytes: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(contents).sort(([a], [b]) => a.localeCompare(b))) {
    const data = typeof content === "string" ? new TextEncoder().encode(content) : content;
    const sha256 = await definitionFileHash(data);
    files[name] = sha256;
    bytes[sha256] = data;
  }
  return { entry: { path, files }, bytes };
}

const sessionPath = (sessionId: string) => `/v1/sessions/${segment(sessionId)}`;

/** A session's secrets: `client.secrets`. */
export class SessionSecretsClient {
  constructor(private readonly transport: Transport) {}

  /**
   * Creates or replaces secret `name` (`PUT /v1/sessions/{id}/secrets/{name}`): for
   * `environment_secret` and `environment_variable` the name is the variable's. A second
   * credential for a host or a URL is a 409 `credential_conflict`. For a slot the session's agent
   * version declares, send only `{ value }` (or `{ headers }`), with `via` and `toolPrefix` for a
   * `bearer` or `headers` slot routed through a gateway (Host feature `secret-routing`). The
   * answer shows the `via` and `toolPrefix` in force, never a value.
   */
  async put(
    sessionId: string,
    name: string,
    secret: SecretInput,
    options: { signal?: AbortSignal } = {},
  ): Promise<AgentSecretView> {
    return this.transport.json(
      `${sessionPath(sessionId)}/secrets/${segment(name)}`,
      "PUT",
      { requestId: id(), ...secret },
      options.signal,
    );
  }

  /** The secrets' names, types and bindings; never a value. */
  async list(sessionId: string, options: { signal?: AbortSignal } = {}): Promise<AgentSecretView[]> {
    const reply = await this.transport.json<{ secrets: AgentSecretView[] }>(
      `${sessionPath(sessionId)}/secrets`,
      "GET",
      undefined,
      options.signal,
    );
    return reply.secrets;
  }

  async get(sessionId: string, name: string, options: { signal?: AbortSignal } = {}): Promise<AgentSecretView> {
    return this.transport.json(`${sessionPath(sessionId)}/secrets/${segment(name)}`, "GET", undefined, options.signal);
  }

  async delete(sessionId: string, name: string, options: { signal?: AbortSignal } = {}): Promise<{ id: string }> {
    return this.transport.json(`${sessionPath(sessionId)}/secrets/${segment(name)}`, "DELETE", undefined, options.signal);
  }
}

/** Each session's sandbox: `client.sandboxes`, by session id. */
export class SandboxesClient {
  constructor(private readonly transport: Transport) {}

  private path(sessionId: string): string {
    return `${sessionPath(sessionId)}/sandbox`;
  }

  /** The sandbox the session runs on: its settings, state, sessions and disk versions. */
  async get(sessionId: string, options: { signal?: AbortSignal } = {}): Promise<SandboxView> {
    return this.transport.json(this.path(sessionId), "GET", undefined, options.signal);
  }

  /**
   * Changes the session's own computer settings (`PATCH /v1/sessions/{id}/sandbox`), from its
   * computer's next start; `computer: null` makes every setting the agent version's again.
   */
  async patch(sessionId: string, patch: SandboxPatch, options: { signal?: AbortSignal } = {}): Promise<SandboxView> {
    return this.transport.json(this.path(sessionId), "PATCH", { requestId: id(), ...patch }, options.signal);
  }

  /**
   * Adds setup steps after the sandbox's own (`POST /v1/sessions/{id}/sandbox/steps`; Host feature
   * `session-setup-steps`): a running computer runs the new ones now, a stopped one at its next
   * start. A step whose `id` is there already is left as it is, or refused (`409 step_conflict`)
   * when it differs. A failed step is a `sandbox.setup_completed` with its `id`.
   */
  async addSteps(sessionId: string, steps: SessionSetupStep[], options: { signal?: AbortSignal } = {}): Promise<SandboxView> {
    await this.transport.requireFeature("session-setup-steps", options.signal);
    return this.transport.json(`${this.path(sessionId)}/steps`, "POST", { steps }, options.signal);
  }

  /** Stops the sandbox: its volume is kept, and the next turn starts it again. */
  async stop(sessionId: string, options: { signal?: AbortSignal } = {}): Promise<SandboxView> {
    return this.transport.json(`${this.path(sessionId)}/stop`, "POST", {}, options.signal);
  }

  /** Resets the sandbox: a new pod on a new, empty volume. */
  async reset(sessionId: string, options: { signal?: AbortSignal } = {}): Promise<SandboxView> {
    return this.transport.json(`${this.path(sessionId)}/reset`, "POST", {}, options.signal);
  }

  /**
   * Keeps a version of the session's disk (`POST /v1/sessions/{id}/sandbox/snapshot`), between
   * turns; `unchanged` when the disk is as the latest version has it.
   */
  async snapshot(sessionId: string, options: { signal?: AbortSignal } = {}): Promise<SandboxSnapshot> {
    await this.transport.requireFeature("environment-disk-versions", options.signal);
    return this.transport.json(`${this.path(sessionId)}/snapshot`, "POST", {}, options.signal);
  }

  /** Puts disk version `version` back: on a new volume seeded before the next turn (`pending`). */
  async restore(
    sessionId: string,
    version: number | "latest",
    options: { signal?: AbortSignal } = {},
  ): Promise<SandboxRestore> {
    await this.transport.requireFeature("environment-disk-versions", options.signal);
    return this.transport.json(`${this.path(sessionId)}/restore`, "POST", { requestId: id(), version }, options.signal);
  }

  /** The session's disk versions, newest first. */
  async versions(sessionId: string, options: { signal?: AbortSignal } = {}): Promise<SandboxDiskVersions> {
    await this.transport.requireFeature("environment-disk-versions", options.signal);
    return this.transport.json(`${this.path(sessionId)}/versions`, "GET", undefined, options.signal);
  }

  /** Deletes disk version `version`; `deleted` is false when there was none. */
  async deleteVersion(
    sessionId: string,
    version: number,
    options: { signal?: AbortSignal } = {},
  ): Promise<{ sessionId: string; version: number; deleted: boolean }> {
    return this.transport.json(`${this.path(sessionId)}/versions/${version}`, "DELETE", undefined, options.signal);
  }

  /**
   * The sandbox's events, from `from` on: its lifecycle, and `sandbox.egress` for every
   * connection it opens (with the turns that were running). `types` keeps only those types;
   * `since` and `until` keep events recorded in that window (ISO times or `Date`s).
   */
  async events(
    sessionId: string,
    options: {
      from?: number;
      types?: readonly SandboxEventType[];
      since?: string | Date;
      until?: string | Date;
      signal?: AbortSignal;
    } = {},
  ): Promise<SandboxEvent[]> {
    const query = new URLSearchParams();
    if (options.from !== undefined) query.set("from", String(options.from));
    if (options.types !== undefined && options.types.length > 0) query.set("types", options.types.join(","));
    const iso = (at: string | Date) => (at instanceof Date ? at.toISOString() : at);
    if (options.since !== undefined) query.set("since", iso(options.since));
    if (options.until !== undefined) query.set("until", iso(options.until));
    const search = query.toString();
    const reply = await this.transport.json<{ events: SandboxEvent[] }>(
      `${this.path(sessionId)}/events${search === "" ? "" : `?${search}`}`,
      "GET",
      undefined,
      options.signal,
    );
    return reply.events;
  }
}
