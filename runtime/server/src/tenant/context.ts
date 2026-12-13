/**
 * The shared Tenant context: every Tenant module function takes a `TenantContext` instead of
 * calling methods on the composition root. It carries the stores and services and the
 * in-process work and live-stream state.
 *
 * Business code changes state only inside `ctx.store.tx(async (t) => …)` and follows the
 * seam rules: events through `t.event(...)` (the relay appends them to Durable Streams after
 * commit), and advances through `await t.wake(id, { reason, dedupeKey })`, which writes the
 * wake to the outbox in the transaction; the store delivers it after commit (`ctx.wake`,
 * wired with `SessionStore.deliverTo`). It never
 * publishes or notifies itself; `runtime.ts` wires the streams with `wireStreams()`. No
 * external I/O runs inside a tx.
 *
 * `wake` goes to `DurableExecution.wake`, which calls the Tenant's `advance` (`advance.ts`)
 * under ownership; `abortLocal` aborts an advance running on this process.
 */
import type { TenantComputers } from "../sandbox/computer.js";
import type { SessionHistory } from "./history.js";
import { DEFAULT_HARNESS, agentGranted, agentNameGranted } from "@nylorun/core/contracts";
import type {
  IssuerScope,
  SessionModelChoice,
  SessionModelRecord,
  SubjectScope,
  TenantEnvelope,
} from "@nylorun/core/contracts";
import type { DurableCheckpoint } from "@nylorun/harness/run";
import type { FlowCheckpoint } from "../flows/index.js";
import type { AgentManifest, JsonValue, SandboxManifest } from "@nylorun/core/define";
import type { OutboxRequest, SessionStore, StoredSession, Tx } from "../store/types.js";
import type { ModelGate } from "../gates/model-gate.js";
import type { ToolGate } from "../gates/tool-gate.js";
import type { Keys } from "../keys/keys.js";
import type { VaultService } from "../vault/service.js";
import type { McpPool } from "../mcp/pool.js";
import type { McpDiagnostic, McpSnapshot } from "../mcp/snapshot.js";
import type { HarnessApiServer } from "../harness-api/server.js";
import type { WorkspacePort } from "../harness-api/workspace.js";
import type { SandboxesClient } from "../sandbox/pods/client.js";
import type { CredentialProvider } from "../gates/credential-provider.js";
import type { SandboxSignal } from "../execution/types.js";
import type { TenantConfig } from "./types.js";
import type { SessionStreams } from "./session-streams.js";
import type { StuckInvocation, Wake } from "../execution/types.js";
import type { WorkState } from "./scheduler.js";
import type { SigningKeys } from "./signing-keys.js";
import type { BlobStore } from "../blob/index.js";
import type { RunGrants } from "./run-grants.js";
import { fail } from "./http.js";
import type { TraceOptions } from "../traces/options.js";
import type { TraceContext } from "../traces/ids.js";

export interface Session {
  id: string;
  /** The Agent the session runs on (protocol 16; a definition id before). */
  agentId: string;
  ownerUserId: string;
  /**
   * Session pin: the loop manifest the session runs, its Agent's manifest version's harness
   * section as the harness runs it (`loopManifestOf`), or a flow's leaf agent.
   */
  manifest: any;
  manifestHash: string;
  /**
   * The agent version the session runs: the one it pinned when it opened, which no turn changes.
   * Absent on a session opened before protocol 16.
   */
  definition?: { name: string; version: number };
  /** The pinned version's `harness.loop`: passed to the harness, never read by the Runtime. */
  loop?: Record<string, unknown>;
  /** Validated turn-manifest variants, keyed by hash. */
  variants?: Record<string, AgentManifest>;
  /**
   * What the active turn's first message asked of its manifest: a variant (`manifest`) and the
   * tools it may not use (`removeTools`, Host feature `remove-tools`), applied to the version the
   * session pinned. Absent when the message asked for neither.
   */
  turnRequest?: { turnId: string; manifest?: AgentManifest; removeTools?: string[] };
  info?: any;
  status: string;
  activeTurnId: string | null;
  checkpoint?: DurableCheckpoint | FlowCheckpoint;
  /** The engine state; its transcript is folded from the record (`history.ts`), not stored. */
  state?: any;
  turnStartState?: any;
  /** Where the transcript's fold starts in the session's record (`history.ts`). */
  history?: SessionHistory;
  waits?: unknown;
  error?: string;
  /** Last completed turn output (for linked agent → workflow settle). */
  lastOutput?: JsonValue;
  /**
   * The last turn that ended (completed, failed or cancelled): the turn `status`, `lastOutput`
   * and `error` describe while no turn is active. A linked `agent` effect settles only from the
   * turn it started (`linkedTurnEnd` in `core/flow-host.ts`).
   */
  lastTurnId?: string;
  /** When the active turn started (`turn-timing.ts`); absent on a turn started before. */
  turnStartedAt?: string;
  /** How long the active turn has waited paused for a person, in ms. */
  pausedMs?: number;
  /** Since when the active turn waits paused; absent while it runs. */
  pausedAt?: string;
  /** Its finished turns and the time they worked (`turn-timing.ts`); absent before the first. */
  usage?: { turns: number; activeMs: number };
  /**
   * The trace context the active turn's message arrived with: its trace is the caller's,
   * and the context core hands on (to the harness, tools and sandbox commands) is in it.
   */
  turnTrace?: TraceContext;
  /**
   * What started the active turn when not a client: the trigger's run, or the session's
   * own booked wake. A memory version written in the turn names its run.
   */
  turnCause?: { kind: "trigger" | "self"; triggerId: string; runId: string };
  /**
   * Set while the session's queued messages wait for an Agent that refused their turn's start
   * (Host feature `queue-recovery`, `startQueuedTurn`): since when, and the last refusal. The
   * Tenant sweep tries the start again, and fails them once `queuedStartMs` has passed since.
   * Cleared when a turn starts, or when the queue empties.
   */
  queueStalled?: { since: string; code: string; message: string };
  creation: unknown;
  mcpSnapshot?: McpSnapshot;
  mcpDiagnostics?: readonly McpDiagnostic[];
  /**
   * The Agent's environment the session runs on: since protocol 16 always its Agent's id. Its
   * sandbox is the session's (the id keys the workspace) and its vault holds the session's
   * credentials. It outlives the session.
   */
  environmentId?: string;
  /** The workspace the session runs in: its Agent's id, as `environmentId`, in protocol 16–18. */
  workspaceId?: string;
  /**
   * Protocol 19: the runtime of the agent version it pinned when it opened, resolved then (its
   * kind, recipe and version). Its workspace's sandbox follows it (`workspace-sandbox.ts`).
   */
  runtime?: import("./workspace-sandbox.js").SessionRuntime;
  /** Protocol 19: the developer's key-value pairs, which the Runtime filters on and never reads. */
  metadata?: Record<string, string>;
  /**
   * Protocol 19: the owner guard of its workspace when it opened, when it had one. A token caller
   * whose subject it names reaches the session without a grant on the workspace.
   */
  workspaceOwner?: string;
  /** The Agent's recipe version when the session last pinned (shown, never enforced). */
  environmentVersion?: number;
  /**
   * The harness that runs the session's turns, pinned when it opened: its manifest's
   * `harness.id`, else `nylorun`. Absent on a session an older Runtime opened: ours (`harnessOf`).
   */
  harness?: string;
  /**
   * A flow agent's linked session: the session whose turn opened the flow tree. Its sessions
   * share the tree's Environment, and their turns nest in the root's, so they do not hold the
   * Environment against each other (`checkAgentTurn`).
   */
  flowRootId?: string;
  /**
   * The Environment's sandbox spec when the session opened (kind `pod`).
   * Absent without an Environment, or for kind `none`.
   */
  sandbox?: SandboxManifest;
  /**
   * Why the session takes no new turn: `protocol_11` for a session opened before protocol 11
   * (migration 0020), `protocol_13` for one opened before protocol 13 (migration 0024),
   * `protocol_15` for an agent session that pinned a `runtime` block before protocol 15
   * (migrations 0029, 0030), `protocol_16` for one opened from a definition before protocol 16
   * (migration 0032). Its history stays readable.
   */
  closedReason?: string;
  /**
   * The artifacts the session's messages named (protocol 12): `read_artifact` reads these
   * Tenant-wide ones beside the session's own. Absent until a message names a file.
   */
  fileArtifacts?: string[];
  /**
   * The session's own model (Host feature `session-model`): its turns' model calls use it in
   * place of the Tenant's while its provider is connected. Absent: the Tenant's model.
   */
  model?: SessionModelChoice;
  /**
   * The Agent's memory as the session's last turn started: the newest memory version
   * then (`seen`), and whether that turn's first segment asked the harness to pin the index again
   * (`refresh`: someone else wrote the memory since the turn before). Absent before its first turn.
   */
  memoryIndex?: { turnId: string; seen?: string; refresh: boolean };
  /**
   * The turn whose first segment started on a Runtime that serves `update_plan`, `ask` and
   * `request_connection` itself (the `nylorun` server lists them): only then does it list them,
   * so a turn that started before keeps them in its harness. Absent before such a turn.
   */
  runtimeInteractions?: string;
  /**
   * Where `model` came from: `manifest` when its Agent's version named it (`harness.model`), `role`
   * when it is the model of the role the session was opened with (`harness.roles`). Absent: chosen.
   */
  modelSource?: "manifest" | "role";
  /** The model role the session was opened with (`PUT /v1/sessions/{id}` `role`, Host feature `model-roles`). */
  role?: string;
  /**
   * The version of its agent the session moves to at its next turn's start (`PUT
   * /v1/sessions/{id}/agent`, Host feature `session-agent`). Absent when none is asked.
   */
  nextAgent?: { name: string; version: number };
  /**
   * The turn that started on a version the session moved to (`session.agent_changed`): its first
   * segment asks the harness to summarize the history first (`turn.start.compact`).
   */
  agentChangedTurnId?: string;
  /**
   * The model the session's turns call and why (`SessionModelRecord`, `tenant/session-model.ts`):
   * as the session opened or chose it, and at each segment's start since. Absent while the
   * Tenant has no model, and on a session opened before it was kept.
   */
  modelRecord?: SessionModelRecord;
}

export type AuthScope =
  | { kind: "application"; principalId: string }
  /**
   * A management key (role `management`), or Studio's key on a Management API route: the
   * principal acting as itself, never for a subject. It reaches only the Management API
   * (`/v1/tenant/*`) and `/v1/me`.
   */
  | { kind: "management"; principalId: string }
  /**
   * A trusted issuer's token (Host feature `trusted-issuers`): one subject, with the
   * issuer's scopes and Agent grants, until `expiresAt` (ms). Only its expiry ends it.
   */
  | {
      kind: "token";
      /** The identity file's issuer that signed it. */
      issuer: string;
      subject: string;
      /** The issuer's scopes the token holds, which may add `studio`. */
      scopes: ReadonlySet<IssuerScope>;
      /** The agents it may open sessions on: `*`, else names; empty reaches none. */
      agents: readonly string[] | "*";
      /**
       * The workspaces it reaches (`*`, else ids and `p/*` prefixes), besides those whose owner
       * guard is its subject. Absent reaches none but those.
       */
      workspaces?: readonly string[] | "*";
      expiresAt: number;
      /** The token's `jti`, or a hash of it. */
      tokenId: string;
      /** The issuer key's `kid`, when it has one. */
      keyId?: string;
    }
  /** An application principal acting for `subject` (`Nylorun-Subject`), narrowed to `scopes`. */
  | {
      kind: "subject";
      principalId: string;
      subject: string;
      scopes: ReadonlySet<SubjectScope>;
    }
  /** No credential, on a route that serves public data (`RouteAccess.anonymous`). */
  | { kind: "anonymous" };

export interface TenantContext {
  readonly reads?: import("../reads/types.js").ReadStore;
  readonly config: TenantConfig;
  readonly envelope: TenantEnvelope;
  readonly store: SessionStore;
  readonly vault: VaultService;
  /**
   * The MCP pool of the Tenant's in-process harness. Absent when harnesses run elsewhere
   * (`NYLORUN_HARNESS=remote`): each keeps its own.
   */
  readonly mcp?: McpPool;
  /**
   * The workspace feature: the Tenant's SandboxManager with an in-process harness,
   * else the harness that serves workspaces (`harness-api/workspace.ts`).
   */
  readonly sandbox: WorkspacePort;
  /**
   * True when the Runtime's model is not the vault's (scripted, the fixture model, an embedder's
   * provider): `modelGate` serves it, and no vault model need be configured.
   */
  readonly scriptedModel: boolean;
  /**
   * Serves every model call (protocol 15): the vault's model in this process or
   * the gates service, or a scripted model (`providerModelGate`).
   */
  readonly modelGate: ModelGate;
  /**
   * Serves remote MCP servers: in this process, or the
   * gates service.
   */
  readonly toolGate: ToolGate;
  /**
   * Vault writes that touch a secret, and all token signing: in this
   * process, or the gateway's keys service. Call it instead of `vault`'s sealing methods and
   * `signingKeys`' private key.
   */
  readonly keys: Keys;
  /**
   * The Object store's `BlobStore` seam: the Host's `s3` store (RustFS in the local
   * stack), or the `fs` store under `paths.blobs` without one. Bytes only; Postgres holds what
   * they mean, and a blob counts once a committed row names its key.
   */
  readonly blobs: BlobStore;
  /**
   * How the trace route makes spans: the resource and the content the installation exports
   *. Absent: `service.name` `nylorun`, no content.
   */
  readonly traces?: TraceOptions;
  /**
   * The run token of each session an advance of this process owns: the credential the
   * HTTP gate clients present for that session's model and MCP calls (`run-grants.ts`).
   * Absent when the gates run in this process, which needs no token.
   */
  readonly runGrants?: RunGrants;
  /**
   * The Harness API server: advances offer their segments here, and the Tenant's
   * harnesses (the in-process one, or attached ones) run them.
   */
  readonly harness: HarnessApiServer;
  /** Set by drain/close; reset clears it again. Stops new advances. */
  closing: boolean;
  /** Set once close has finished releasing resources. */
  closed: boolean;
  /** Advances running on this process, for `abortLocal`, drain and close. */
  readonly work: WorkState;
  /** Live delivery over Durable Streams: one `SessionStream` per observed session, and the streams wiring. */
  readonly sessionStreams: SessionStreams;
  /** This process's follower of the control bus (`control.ts`), once wired. */
  control?: { close(): Promise<void> };
  /** The Tenant's signing keys: capability links, run and host tokens. */
  readonly signingKeys: SigningKeys;
  /** The Worker id this process writes as session `owner`. */
  readonly workerId: string;
  /** How long an advance's ownership lease lasts; the heartbeat renews it. */
  readonly ownerLeaseMs: number;
  /**
   * Seam: hand a wake to `DurableExecution.wake`, outside any tx: the sweep's orphan scan,
   * and `send`. Resolves `true` once the execution accepted the wake, `false` while the
   * Tenant is closing: the wake is not sent.
   */
  wake(sessionId: string, wake: Wake): Promise<boolean>;
  /**
   * Seam: hand an outbox request to Durable Session Execution (`wake` or `sandboxSignal`),
   * outside any tx. The store calls it after commit for what business code wrote with
   * `t.wake` and `t.signalSandbox` (`SessionStore.deliverTo`); the sweep calls it for rows
   * left undelivered. `false` (the Tenant is closing) leaves the row for the next sweep.
   */
  send(request: OutboxRequest): Promise<boolean>;
  /**
   * Seam: abort the advance of a session running in this process, if any. With `turnId`, only
   * an advance of that turn (a cancel signal names the turn it cancelled).
   */
  abortLocal(sessionId: string, turnId?: string): void;
  /**
   * Sandbox pods: the sandboxes service and the Runtime image pods copy the engine from.
   * Absent without a cluster (`nylorun local sandbox enable`): kind `pod` is `workspace_unavailable`.
   */
  readonly pods?: TenantPods;
  /**
   * The outside credential provider (`gates/credential-provider.ts`): the variables a pod Agent's
   * segments set to the stand-in for its owner. Absent: none.
   */
  readonly credentialProvider?: CredentialProvider;
  /**
   * Seam: reconcile a pod sandbox, or arm one of its timers (`DurableExecution.sandbox`),
   * outside any tx. What a transaction causes goes through `t.signalSandbox` instead, which
   * writes it down; a direct call is best effort. `false` while the Tenant is closing (not
   * sent); `true` without sandbox pods, where there is nothing to send.
   */
  sandboxSignal(sandboxId: string, signal: SandboxSignal): Promise<boolean>;
  /**
   * Seam: arm a durable timer (`DurableExecution.timer`; triggers), outside any tx. The
   * latest time for a key wins. `false` while the Tenant is closing (not armed): what it was for
   * is in Postgres, and the sweep arms it again.
   */
  timer(key: string, at: Date): Promise<boolean>;
  /** This Tenant's execution invocations that need an operator, for Tenant status. */
  readonly stuckInvocations?: () => Promise<StuckInvocation[]>;
  /** Callbacks the Tenant sweep runs after its own steps (`sweep.ts`). */
  readonly sweepHooks: ReadonlySet<() => Promise<void>>;
  /** Adds a sweep callback. Returns a function that removes it. */
  onSweep(hook: () => Promise<void>): () => void;
  /** Clock function (ms since epoch) stamped on new turn checkpoints; defaults to `Date.now`. */
  readonly turnClock?: () => number;
}

/**
 * What a request acting for a person may reach: that person's sessions, and, for a token
 * caller, only sessions on the Agents its grants reach (ids and `p/*` prefixes). Undefined means
 * the whole Tenant.
 */
export interface SessionAccess {
  readonly owner: string;
  /** The workspaces whose sessions it reaches (ids and `p/*` prefixes); undefined: every one. */
  readonly agents?: readonly string[];
  /**
   * A token caller: the agents whose sessions it reaches, by name (undefined: every one); and it
   * reaches a session in a workspace whose owner guard was its subject.
   */
  readonly token?: { readonly names?: readonly string[] };
}

/** Whether `access` reaches sessions on Agent `agentId`. */
export function reachesAgent(access: SessionAccess | undefined, agentId: string): boolean {
  return access?.agents === undefined || agentGranted(access.agents, agentId);
}

/**
 * Whether `access` reaches session `session` (its owner checked apart): its Agent's grants, or in
 * protocol 19 its agent's name and its workspace's grants or owner guard.
 */
export function reachesSession(
  access: SessionAccess | undefined,
  session: Pick<Session, "agentId" | "definition" | "workspaceOwner">,
): boolean {
  if (access?.token === undefined) return reachesAgent(access, session.agentId);
  const names = access.token.names;
  if (names !== undefined && !agentNameGranted(names, session.definition?.name ?? "")) return false;
  return reachesAgent(access, session.agentId) || session.workspaceOwner === access.owner;
}

/**
 * `access`, when set, limits the request to the owner's sessions of the allowed agents:
 * anything else is the same 404 as a missing session, so a subject cannot learn which session
 * ids exist.
 */
function owned<T extends Session>(
  session: T | undefined,
  access?: SessionAccess
): T {
  if (
    !session ||
    (access !== undefined &&
      (session.ownerUserId !== access.owner ||
        !reachesSession(access, session)))
  )
    return fail(404, "Session not found");
  return session;
}

/** The session, or a 404. Reads without locking. */
export async function sessionOf(
  t: Tx,
  id: string,
  access?: SessionAccess
): Promise<Session> {
  return owned(await t.get<StoredSession<Session>>("sessions", id), access);
}

/** Locks the session for the rest of the transaction and returns it, or a 404. */
export async function lockedSession(
  t: Tx,
  id: string,
  access?: SessionAccess
): Promise<Session> {
  return owned(await t.lockSession<Session>(id), access);
}

/** An advance's hold on its session: every write the advance makes presents `epoch`. */
export interface Lease {
  readonly sessionId: string;
  readonly owner: string;
  readonly epoch: number;
}

/**
 * Locks `id` for the advance holding `lease`. The advance's own session is epoch-checked: a
 * mismatch (or a deleted session) throws `ownership.lost` before anything is written. Any
 * other session is only locked (or a 404).
 */
export async function ownedSession(
  t: Tx,
  lease: Lease,
  id: string
): Promise<Session> {
  if (id === lease.sessionId)
    return t.assertEpoch<Session>(id, lease.epoch);
  return lockedSession(t, id);
}

/** The session read in its own transaction, or a 404. */
export function loadSession(
  ctx: TenantContext,
  id: string,
  access?: SessionAccess
): Promise<Session> {
  return ctx.store.tx((t) => sessionOf(t, id, access));
}

/** The sandboxes service a Tenant drives its pod sandboxes with (`TenantContext.pods`). */
export interface TenantPods {
  readonly client: SandboxesClient;
  /** The Runtime image the pods copy the engine from (`NYLORUN_SANDBOX_HARNESS_IMAGE`). */
  readonly harnessImage: string;
  /** The image map (`NYLORUN_COMPUTER_IMAGES`): names a recipe's `image` may use, and `default`. */
  readonly images?: Readonly<Record<string, string>>;
  /** Computers: every pod Agent is one, reached through the sandbox gateway. */
  readonly computer?: TenantComputers;
}

/** The harness a session runs: the one it pinned, else ours. */
export function harnessOf(session: Pick<Session, "harness">): string {
  return session.harness ?? DEFAULT_HARNESS;
}
