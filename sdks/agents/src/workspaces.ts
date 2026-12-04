/**
 * Workspaces (protocol 19): `client.workspaces`. A workspace is where sessions run: an id,
 * `metadata`, one vault of secrets for its shell and MCP servers, a sandbox with its `/workspace`
 * disk, and `keep`. It names no agent: its sandbox follows the agent version of the sessions that
 * run in it, and sessions running at once in one workspace need the same sandbox settings
 * (`409 workspace_sandbox_mismatch`). A session opened without one gets a workspace of its own
 * (`keep: false`), deleted with its last session or by the Tenant's retention; one made here
 * stays until it is deleted (`keep: true`). Whether it serves one person or a project is the
 * app's choice, made by its id:
 *
 * - `workspaces.put("users/alice/triage", { owner: "alice" })`: get-or-create in one call. Write
 *   its secrets with `workspaces.secrets.put(id, name, { value })` and open sessions in it with
 *   `createSession({ agent: "triage", workspace: id, ... })`.
 * - `workspaces.create({ metadata })`: a new workspace with an id the Runtime makes (`ws_…`).
 *
 * Ids may hold `/`; they are sent percent-encoded as one path segment. Secret values are
 * write-only: no call reads one back.
 *
 * Disk versions (Host feature `environment-disk-versions`): `snapshot(id)` keeps a version of
 * the workspace's disk between turns, `restore(id, version)` puts one back, and
 * `put(id, { from: { workspace, version } })` creates a new workspace from another's version.
 */
import {
  WorkspacePageSchema,
  isWorkspaceId,
  type AgentDiskVersions,
  type AgentRestore,
  type AgentSecretView,
  type AgentSnapshot,
  type DeleteWorkspaceResponse,
  type PatchWorkspaceRequest,
  type PutAgentSecretRequest,
  type PutWorkspaceRequest,
  type WorkspaceEvent,
  type WorkspaceEventType,
  type WorkspaceView,
} from "@nylorun/core/contracts";
import { definitionFileHash } from "./files.js";
import { id, segment, type Transport } from "./http.js";

/** What a workspace is made with: its metadata, `keep`, owner guard and `from`. */
export type WorkspaceInput = Omit<PutWorkspaceRequest, "requestId">;
/** What `patch` changes: its metadata, `keep` or owner guard (`owner: null` clears it). */
export type WorkspacePatch = Omit<PatchWorkspaceRequest, "requestId">;
/**
 * This installation's routing of a `bearer` or `headers` slot's value (Host feature
 * `secret-routing`): `via`, where the credential's requests go (an `https` URL, `http` only to a
 * loopback host, with no userinfo, query or fragment), which wins over the slot's `via`; and the
 * gateway's `toolPrefix`, which needs a `via` (this one or the slot's) and gives way to the slot's.
 * The credential is still chosen by the slot's `url`.
 */
export interface WorkspaceSecretRouting {
  readonly via?: string;
  readonly toolPrefix?: string;
}
/**
 * One secret of a workspace's vault, as written: typed, or only its value (`{ value }`, or
 * `{ headers }` for a `headers` secret) for a slot the agents that run in it declare, with this
 * installation's routing for a `bearer` or `headers` slot (`WorkspaceSecretRouting`).
 */
export type WorkspaceSecretInput =
  | PutAgentSecretRequest
  | ({ readonly value: string } & WorkspaceSecretRouting)
  | ({ readonly headers: Readonly<Record<string, string>> } & WorkspaceSecretRouting);
/** Which workspaces a `list` or `page` answers: those with every metadata entry, `keep` and the state given. */
export interface WorkspaceFilter {
  readonly metadata?: Readonly<Record<string, string>>;
  /** `true`: only workspaces that stay until deleted; `false`: those sessions made for themselves. */
  readonly keep?: boolean;
  /** `working`, `sleeping`, `input_required`, `failing` or `paused`. */
  readonly state?: string;
}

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

function filterQuery(filter: WorkspaceFilter, query = new URLSearchParams()): URLSearchParams {
  for (const [key, value] of Object.entries(filter.metadata ?? {})) query.set(`metadata.${key}`, value);
  if (filter.keep !== undefined) query.set("keep", String(filter.keep));
  if (filter.state !== undefined) query.set("state", filter.state);
  return query;
}

/** A workspace's secrets: `client.workspaces.secrets`. */
export class WorkspaceSecretsClient {
  constructor(
    private readonly transport: Transport,
    private readonly path: (workspaceId: string) => string,
  ) {}

  /**
   * Creates or replaces secret `name` (`PUT /v1/workspaces/{id}/secrets/{name}`): for
   * `environment_secret` and `environment_variable` the name is the variable's. A second
   * credential for a host or a URL is a 409 `credential_conflict`. For a slot the agents that run
   * in it declare, send only `{ value }` (or `{ headers }`), with `via` and `toolPrefix` for a
   * `bearer` or `headers` slot routed through a gateway (Host feature `secret-routing`). The
   * answer shows the `via` and `toolPrefix` in force, never a value.
   */
  async put(
    workspaceId: string,
    name: string,
    secret: WorkspaceSecretInput,
    options: { signal?: AbortSignal } = {},
  ): Promise<AgentSecretView> {
    return this.transport.json(
      `${this.path(workspaceId)}/secrets/${segment(name)}`,
      "PUT",
      { requestId: id(), ...secret },
      options.signal,
    );
  }

  /** The secrets' names, types and bindings; never a value. */
  async list(workspaceId: string, options: { signal?: AbortSignal } = {}): Promise<AgentSecretView[]> {
    const reply = await this.transport.json<{ secrets: AgentSecretView[] }>(
      `${this.path(workspaceId)}/secrets`,
      "GET",
      undefined,
      options.signal,
    );
    return reply.secrets;
  }

  async get(workspaceId: string, name: string, options: { signal?: AbortSignal } = {}): Promise<AgentSecretView> {
    return this.transport.json(`${this.path(workspaceId)}/secrets/${segment(name)}`, "GET", undefined, options.signal);
  }

  async delete(workspaceId: string, name: string, options: { signal?: AbortSignal } = {}): Promise<{ id: string }> {
    return this.transport.json(`${this.path(workspaceId)}/secrets/${segment(name)}`, "DELETE", undefined, options.signal);
  }
}

/** The Tenant's workspaces: `client.workspaces`. */
export class WorkspacesClient {
  constructor(private readonly transport: Transport) {}

  private path(workspaceId: string): string {
    if (!isWorkspaceId(workspaceId))
      throw new TypeError(
        `${workspaceId} is not a workspace id: up to 200 characters, /-separated segments of letters, digits, '.', '_' and '-'`,
      );
    return `/v1/workspaces/${segment(workspaceId)}`;
  }

  /** The workspace's secrets. */
  get secrets(): WorkspaceSecretsClient {
    return new WorkspaceSecretsClient(this.transport, (workspaceId) => this.path(workspaceId));
  }

  /**
   * Creates a workspace with an id the Runtime makes (`POST /v1/workspaces`, `ws_…`). The same
   * `idempotencyKey` answers the same workspace.
   */
  async create(input: WorkspaceInput = {}, options: { signal?: AbortSignal } = {}): Promise<WorkspaceView> {
    return this.transport.json("/v1/workspaces", "POST", { requestId: id(), ...input }, options.signal);
  }

  /**
   * Creates the workspace and its vault, or finds the one with this id
   * (`PUT /v1/workspaces/{id}`): get-or-create in one call. On an existing workspace, `metadata`
   * replaces its metadata, `keep` and `owner` set theirs, and `from` is refused.
   */
  async put(workspaceId: string, input: WorkspaceInput = {}, options: { signal?: AbortSignal } = {}): Promise<WorkspaceView> {
    return this.transport.json(this.path(workspaceId), "PUT", { requestId: id(), ...input }, options.signal);
  }

  /** Changes its metadata, `keep` or owner guard (`PATCH /v1/workspaces/{id}`). */
  async patch(workspaceId: string, patch: WorkspacePatch, options: { signal?: AbortSignal } = {}): Promise<WorkspaceView> {
    return this.transport.json(this.path(workspaceId), "PATCH", { requestId: id(), ...patch }, options.signal);
  }

  async get(workspaceId: string, options: { signal?: AbortSignal } = {}): Promise<WorkspaceView> {
    return this.transport.json(this.path(workspaceId), "GET", undefined, options.signal);
  }

  /** The workspaces this client reaches with every metadata entry in `metadata`, and the `keep` or `state` given. */
  async list(options: WorkspaceFilter & { signal?: AbortSignal } = {}): Promise<WorkspaceView[]> {
    const search = filterQuery(options).toString();
    const reply = await this.transport.json<{ workspaces: WorkspaceView[] }>(
      `/v1/workspaces${search ? `?${search}` : ""}`,
      "GET",
      undefined,
      options.signal,
    );
    return reply.workspaces;
  }

  /** One page of `list`. */
  async page(options: WorkspaceFilter & { limit?: number; cursor?: string; signal?: AbortSignal } = {}) {
    const query = new URLSearchParams({ limit: String(options.limit ?? 50) });
    if (options.cursor !== undefined) query.set("cursor", options.cursor);
    filterQuery(options, query);
    return WorkspacePageSchema.parse(await this.transport.json(`/v1/workspaces?${query}`, "GET", undefined, options.signal));
  }

  /** Stops a workspace's sandbox: its volume is kept, and the next turn starts it again. */
  async stop(workspaceId: string, options: { signal?: AbortSignal } = {}): Promise<WorkspaceView> {
    return this.transport.json(`${this.path(workspaceId)}/stop`, "POST", {}, options.signal);
  }

  /** Resets a workspace's sandbox: a new pod on a new, empty volume. */
  async reset(workspaceId: string, options: { signal?: AbortSignal } = {}): Promise<WorkspaceView> {
    return this.transport.json(`${this.path(workspaceId)}/reset`, "POST", {}, options.signal);
  }

  /**
   * Keeps a version of the workspace's disk (`POST /v1/workspaces/{id}/snapshot`), between
   * turns; `unchanged` when the disk is as the latest version has it.
   */
  async snapshot(workspaceId: string, options: { signal?: AbortSignal } = {}): Promise<AgentSnapshot> {
    await this.transport.requireFeature("environment-disk-versions", options.signal);
    return this.transport.json(`${this.path(workspaceId)}/snapshot`, "POST", {}, options.signal);
  }

  /** Puts disk version `version` back: on a new volume seeded before the next turn (`pending`). */
  async restore(
    workspaceId: string,
    version: number | "latest",
    options: { signal?: AbortSignal } = {},
  ): Promise<AgentRestore> {
    await this.transport.requireFeature("environment-disk-versions", options.signal);
    return this.transport.json(`${this.path(workspaceId)}/restore`, "POST", { requestId: id(), version }, options.signal);
  }

  /** The workspace's disk versions, newest first. */
  async versions(workspaceId: string, options: { signal?: AbortSignal } = {}): Promise<AgentDiskVersions> {
    await this.transport.requireFeature("environment-disk-versions", options.signal);
    return this.transport.json(`${this.path(workspaceId)}/versions`, "GET", undefined, options.signal);
  }

  /** Deletes disk version `version`; `deleted` is false when there was none. */
  async deleteVersion(
    workspaceId: string,
    version: number,
    options: { signal?: AbortSignal } = {},
  ): Promise<{ agentId: string; version: number; deleted: boolean }> {
    return this.transport.json(`${this.path(workspaceId)}/versions/${version}`, "DELETE", undefined, options.signal);
  }

  /**
   * Deletes the workspace, its vault, its disk and its files, and every session in it with its
   * history (`sessions`, how many); `deleted` is false when there was none. Refused while a turn
   * runs in it (`409 workspace_busy`).
   */
  async delete(workspaceId: string, options: { signal?: AbortSignal } = {}): Promise<DeleteWorkspaceResponse> {
    return this.transport.json(this.path(workspaceId), "DELETE", undefined, options.signal);
  }

  /**
   * The workspace's events, from `from` on: its lifecycle, and `workspace.egress` for every
   * connection its sandbox opens (with the turns that were running). `types` keeps only those
   * types; `since` and `until` keep events recorded in that window (ISO times or `Date`s).
   */
  async events(
    workspaceId: string,
    options: {
      from?: number;
      types?: readonly WorkspaceEventType[];
      since?: string | Date;
      until?: string | Date;
      signal?: AbortSignal;
    } = {},
  ): Promise<WorkspaceEvent[]> {
    const query = new URLSearchParams();
    if (options.from !== undefined) query.set("from", String(options.from));
    if (options.types !== undefined && options.types.length > 0) query.set("types", options.types.join(","));
    const iso = (at: string | Date) => (at instanceof Date ? at.toISOString() : at);
    if (options.since !== undefined) query.set("since", iso(options.since));
    if (options.until !== undefined) query.set("until", iso(options.until));
    const search = query.toString();
    const reply = await this.transport.json<{ events: WorkspaceEvent[] }>(
      `${this.path(workspaceId)}/events${search === "" ? "" : `?${search}`}`,
      "GET",
      undefined,
      options.signal,
    );
    return reply.events;
  }
}
