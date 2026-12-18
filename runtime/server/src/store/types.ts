/**
 * The Session Store seam.
 *
 * The Session Store records what happened. It is async, transactional and
 * tenant-scoped: one `SessionStore` per Tenant. Postgres is the
 * implementation (`store/postgres/store.ts`); tests run on it too.
 *
 * ## Invariants every implementation keeps
 *
 * 1. **One transaction per `tx` call, READ COMMITTED or stronger.** Nothing a
 *    transaction wrote is visible to others before it commits, and nothing is
 *    kept when `fn` throws: document writes, event sequences, record rows,
 *    and outbox requests are all discarded, and `tx` rejects with the error `fn`
 *    threw.
 * 2. **Session-scoped writes lock the session row first.** `lockSession` takes
 *    a row lock (`SELECT … FOR UPDATE`) held until the transaction ends. Effect
 *    intent and outcome, checkpoint settlement and event
 *    writes for one session are serialized through it. Idempotency comparisons
 *    (`canonical(...)`) run inside the same locked transaction. `event` and the
 *    ownership methods take the lock themselves.
 * 3. **Per-session event sequence.** `event` allocates the session's next
 *    sequence under the session lock, starting at 0, without gaps across
 *    committed transactions. The sequence is also the S2 sequence number of the
 *    event in the session's stream (`sessions/<id>` in the Tenant's basin
 *    generation, `streams/basin.ts`), and the cursor is
 *    `base64url("<sessionId>:<seq>")` (see `record/cursor.ts`).
 * 4. **No external I/O inside `fn`.** No model, tool, MCP, sandbox, Restate or
 *    S2 call, and no `fetch`, runs inside a transaction. What a transaction asks of
 *    Durable Session Execution (a wake, a pod sandbox's reconcile or timer) is written
 *    to the outbox in the transaction (`Tx.wake`, `Tx.signalSandbox`) and delivered
 *    after commit; what it tells the other processes goes on the control bus
 *    (`Tx.signal`); and events are delivered to commit listeners after commit (seam
 *    rule 1 and 2).
 * 5. **No nested transactions.** Calling `store.tx` from inside `fn` rejects.
 *    A `Tx` must not be used after its `tx` call settles.
 * 6. **Post-commit order.** After a commit, the store first calls every commit
 *    listener once with the transaction's events (in allocation order), then hands
 *    the transaction's outbox requests to the delivery (`deliverTo`), in the order
 *    they were written, without the caller waiting. Listener and delivery failures
 *    are reported to the store's error hook; they never reject `tx`, because the
 *    commit stands. A request whose delivery fails, or that a crash cuts off, stays
 *    in the outbox, which the Tenant sweep delivers again. Nothing else runs after
 *    commit: a step that is not written down is lost to a crash.
 * 7. **Documents are values.** `get` and queries return fresh copies; mutating
 *    them changes nothing until `put`.
 * 8. **Ownership columns are store-managed.** `owner`, `epoch` and
 *    `ownerExpiresAt` on a session are read with the session but written only
 *    through `takeOwnership`, `renewOwnership` and `releaseOwnership`; `put`
 *    ignores them. A session starts with no owner and epoch 0.
 *
 * ## Typed queries, no scans
 *
 * There is no generic table scan. Every read the Runtime needs is a typed
 * method on `Tx` (`sessionsWithStatus`, `effectsForTurn`, `linkedSessions`,
 * `counts`, …) that an implementation can back with an index, and principals,
 * vaults and Tenant settings
 * have their own methods rather than raw SQL outside the store. Session history
 * is not read from the store: every event is written to the record (Postgres
 * `nylorun_streams.session_events`) in its transaction, the stream relay
 * (`streams/relay/`) feeds Durable Streams from it, and history and SSE read
 * them there (`tenant/session-streams.ts`).
 */
import type { KeyRole } from "@nylorun/core/compatibility";
import type { RecordReader } from "../streams/relay/types.js";
import type { SandboxSignal, Wake } from "../execution/types.js";
import type {
  SandboxComputer,
  SessionSetupStep,
  EventPayload,
  EventType,
  EventWriter,
  LiveEvent,
  AgentEvent,
  AgentEventPayload,
  AgentEventType,
  AgentManifestV8,
  AgentManifestV9,
  TenantEvent,
  TenantEventPayload,
  TenantEventSource,
  TenantEventType,
  EnvironmentKind,
  EnvironmentRecipe,
  PodDesired,
  PodObserved,
  SessionEventOf,
} from "@nylorun/core/contracts";
import type { SandboxRecord, SandboxRecordPayload, SandboxRecordType } from "../record/index.js";
import type { HostEffect } from "@nylorun/harness/run";
import type {
  ArtifactRow,
  ArtifactVersionRow,
  DefinitionFileRow,
  DeletionRow,
  ModelBudgetRow,
  ModelUsageRow,
  ModelUsageWrite,
  PrincipalRow,
  ToolCrossingRow,
  QueuedMessageRow,
  TurnRow,
  A2aPushConfigRow,
  AgentTriggerRow,
  TriggerRunRow,
  MemoryRow,
  MemoryVersionRow,
  SigningKeyRow,
  VaultAuditRow,
  VaultCredentialRow,
  VaultIdempotencyRow,
  VaultRow,
} from "./postgres/schema.js";
import type { TurnListQuery } from "./postgres/turns.js";
export type { TurnListQuery };

// ---------------------------------------------------------------------------
// Documents

/** Tables holding JSON documents keyed by `id`. */
export type DocTable =
  | "sessions"
  | "commands"
  | "effects"
  | "sandboxes"
  | "links";

export const DOC_TABLES: readonly DocTable[] = [
  "sessions",
  "commands",
  "effects",
  "sandboxes",
  "links",
];

/** Session lifecycle. */
export type SessionStatus =
  | "idle"
  | "runnable"
  | "running"
  | "waiting"
  | "paused"
  | "uncertain"
  | "completed"
  | "failed"
  | "cancelled";

/** Effect states, plus the flow host's `queued` and `cancelled`. */
export type EffectStatus =
  | "pending"
  | "invoking"
  /** A tool call the Tool Gate held for a person's approval: nothing was sent. */
  | "held"
  | "completed"
  | "uncertain"
  | "queued"
  | "cancelled";

export type EffectKind = HostEffect["kind"];

/**
 * Ownership of a session by a Worker. Read with the session; written
 * only through the ownership methods on `Tx`.
 */
export interface SessionOwnership {
  /** Worker id holding the lease, or null. */
  owner: string | null;
  /** Incremented by every successful `takeOwnership`. Starts at 0. */
  epoch: number;
  /** ISO time the owner's lease ends, or null without an owner. */
  ownerExpiresAt: string | null;
}

/** A session's lease epoch, status and active turn: what a run token must still match. */
export interface SessionRunState {
  readonly epoch: number;
  readonly status: string;
  readonly activeTurnId: string | null;
}

/**
 * The fields of a session document that the store indexes. The
 * Runtime's own session type extends this; everything else in the body is
 * opaque to the store.
 */
export interface SessionDoc {
  id: string;
  agentId: string;
  /** The sandbox it runs in (its Agent's id in protocol 16–18). */
  workspaceId?: string;
  status: SessionStatus | (string & {});
  activeTurnId: string | null;
}

/** The fields of an effect document the store indexes (`request.sessionId`, `request.turnId`, `request.kind`, `status`). */
export interface EffectDoc {
  request: HostEffect;
  status: EffectStatus | (string & {});
}

/** A workflow → agent session link, keyed by the linked agent session id. Indexed: `workflowSessionId`. */
export interface LinkDoc {
  workflowSessionId: string;
  path: string;
  effectId: string;
  turnId: string;
}

/** A sandbox record, keyed by sandbox key. */
export interface SandboxDoc {
  key: string;
}

/**
 * A sandbox's row (`workspaces`): an Agent's in protocol 16–18, what `PUT /v1/agents/{id}`
 * created (an Environment's before protocol 16). The Runtime's own code calls the part it runs on
 * (its kind, recipe, pod, disk and vault) the environment, keyed by the sandbox's id.
 */
export interface Environment {
  id: string;
  kind: EnvironmentKind;
  /** The developer's key-value pairs (an Agent's `labels` in protocol 16–18). */
  metadata: Record<string, string>;
  /**
   * Whether it stays until it is deleted: `false` for one a session made for itself, which the
   * Tenant's retention deletes once it has gone unused.
   */
  keep: boolean;
  /** The agent version its sandbox was last pointed at: the manifest version an Agent runs. */
  sandboxAgent?: SandboxAgent;
  /**
   * Its session's own computer settings (`PUT /v1/sessions`, `PATCH /v1/sessions/{id}/sandbox`):
   * each one replaces the agent version's (`pointSandbox`). Absent when all follow the version.
   */
  computer?: SandboxComputer;
  /**
   * Its session's own setup steps (Host feature `session-setup-steps`), in order: given when the
   * session opened, or added since. One is never changed or removed. Absent when none.
   */
  steps?: SessionSetupStep[];
  /** What the app asked for, resolved against the Tenant's limits. */
  recipe: EnvironmentRecipe;
  /** The recipe the current pod or workspace runs (copied from `recipe` at the next wake). */
  applied: EnvironmentRecipe;
  version: number;
  appliedVersion: number;
  /** The owner guard of a protocol 19–20 workspace: only this owner's sessions may run on it. */
  ownerUserId?: string;
  /** The session that owns the sandbox (protocol 21); absent on one made before. */
  sessionId?: string;
  /** ISO time it was last used (`lifecycle.deleteAfter` counts from it). */
  lastUsedAt: string;
  createdAt: string;
  updatedAt: string;
  /** Kind `pod`: the pod's lifecycle. Absent otherwise. */
  pod?: SandboxPodState;
  /** The disk lease while a snapshot, restore or seed copies the disk. */
  diskOp?: DiskOperation;
  /**
   * The disk version the next volume starts from. `setup` (a fork onto other
   * setup): the setup runs once the version is written (`written`), and the seed stays until it is done.
   */
  diskSeed?: DiskSeed;
  /** `on`, or `off` once paused. */
  desiredState: "on" | "off";
}

/** An agent version a session's sandbox runs: its name, version and hash. */
export interface SandboxAgent {
  name: string;
  version: number;
  hash: string;
}

/** A pending seed of an Environment's disk (`disk_seed`). */
export interface DiskSeed {
  artifactId: string;
  version: number;
  /** Run the setup on the seeded disk (a fork onto other setup). */
  setup?: true;
  /** The version is written; with `setup`, the seed waits for the setup to be done. */
  written?: true;
}

/** One version of an agent manifest (`agent_manifests`, protocol 16). */
export interface AgentManifestRow {
  name: string;
  version: number;
  body: AgentManifestV8;
  hash: string;
  savedBy: { actor: string };
  createdAt: string;
  /** The agent folder the version was compiled from; none for a version saved as JSON. */
  source?: AgentManifestSourceRecord;
  /**
   * The manifest as saved, when that was agent manifest v9 (a document or an agent plugin
   * folder): `body` is what it lowered to, and `hash` is this document's.
   */
  document?: AgentManifestV9;
}

/** An agent folder as a version keeps it: its compiler, size and files, each a definition file. */
export interface AgentManifestSourceRecord {
  compiler: string;
  files: number;
  bytes: number;
  /** Sorted by path; `sha256` is lowercase hex, the file `sha256:<hex>` in the definition file store. */
  entries: { path: string; size: number; sha256: string }[];
}

/** A disk lease: what holds the disk, since when, and until when unless renewed. */
export interface DiskOperation {
  kind: "snapshot" | "restore" | "seed";
  version?: number;
  /** ISO times. */
  startedAt: string;
  until: string;
}

/**
 * A pod Environment's lifecycle columns (`environments`): what the Runtime wants
 * (`desired`), what it last saw (`observed`), and the fences of its incarnations.
 */
export interface SandboxPodState {
  /** The agent-sandbox Sandbox's name (`podName`), of generation `volumeGen`. */
  k8sName: string;
  volumeGen: number;
  desired: PodDesired;
  observed: PodObserved;
  /** The UID of the pod that last joined. */
  podUid?: string;
  /** Bumped by every join, relaunch, loss and reset; host and egress tokens carry it. */
  hostEpoch: number;
  /** sha256 hex of the incarnation's join token. */
  joinTokenHash?: string;
  /** Bumped by every change asked of the pod (the sandboxes service's `opId`). */
  rev: number;
  /** ISO times. */
  lastActiveAt?: string;
  startedAt?: string;
  reason?: string;
  /** An earlier incarnation's Sandbox still to delete (after a reset or a loss). */
  retiring?: string;
  /** The id the engine keeps on the volume, from the first join. */
  volumeId?: string;
  /**
   * The workload image by digest (`repo@sha256:…`), recorded the first time a pod of the
   * Environment is ready: every later pod, after a stop, a relaunch or a reset, runs it.
   */
  imageDigest?: string;
  /**
   * When the sandbox was last suspended because its Agent Substrate worker stopped (the sandboxes
   * service's `drainedAt`), so each drain is recorded once (`agent.suspended`, reason `drain`).
   */
  drainedAt?: string;
  /**
   * sha256 hex of the keyed hosts (`keys.ts`) its last apply sent, so a running sandbox whose
   * keyed hosts changed since gets them without a restart.
   */
  keysHash?: string;
}

/** A change to a pod's columns: `null` clears an optional one. */
export type SandboxPodPatch = {
  [K in keyof SandboxPodState]?: undefined extends SandboxPodState[K]
    ? SandboxPodState[K] | null
    : SandboxPodState[K];
};

/** A session as read from the store: its document plus the store-managed ownership fields. */
export type StoredSession<T extends SessionDoc = SessionDoc> = T &
  SessionOwnership;

/** A deletion outside Postgres (`Tx.queueDeletions`). */
export interface DeletionItem {
  kind: "blob" | "stream";
  key: string;
}

/** A link row together with the agent session it names. */
export interface LinkedSession<S extends SessionDoc = SessionDoc> {
  agentSessionId: string;
  link: LinkDoc;
  session: StoredSession<S>;
}

// ---------------------------------------------------------------------------
// Events

/** What one commit produced, delivered to commit listeners after commit. */
export interface Commit {
  /** Events written by the transaction, in allocation order. */
  readonly events: readonly LiveEvent[];
  /**
   * The basin generation of each event, aligned with `events`: the stream relay appends it to
   * `sessions/<id>` in that generation's basin.
   */
  readonly generations: readonly number[];
}

/** A Tenant's basin generations. */
export interface BasinGenerations {
  /** The basin session streams are written to and read from. */
  current: number;
  /** Earlier generations whose basins are still to be deleted. */
  retired: number[];
}

export type CommitListener = (commit: Commit) => void;

// ---------------------------------------------------------------------------
// Typed tables

/**
 * The rows of the typed tables, inferred from the tables Drizzle defines
 * (`store/postgres/schema.ts`): a principal, a vault and its credentials (secrets sealed in
 * `bytea` columns, never inside a JSON body), the vault's audit and idempotency records, the
 * Tenant's signing keys, a model call in the usage ledger and a model budget.
 */
export type {
  ArtifactRow,
  ArtifactVersionRow,
  DefinitionFileRow,
  DeletionRow,
  ModelBudgetRow,
  ModelUsageRow,
  ModelUsageWrite,
  ToolCrossingRow,
  QueuedMessageRow,
  TurnRow,
  A2aPushConfigRow,
  AgentTriggerRow,
  TriggerRunRow,
  MemoryRow,
  MemoryVersionRow,
  PrincipalRow,
  SigningKeyRow,
  VaultAuditRow,
  VaultCredentialRow,
  VaultIdempotencyRow,
  VaultRow,
};

/** Which rows of the usage ledger a total covers. */
export interface ModelUsageQuery {
  scope: "tenant" | "manifest" | "turn";
  /** The agent manifest's name or the turn id; ignored for `tenant`. */
  id?: string;
  /** Only rows created at or after this ISO time. */
  since?: string;
}

export interface ModelUsageTotals {
  calls: number;
  tokens: number;
  costUsd: number;
}

/** Fields `updateCredential` may change. */
export type VaultCredentialPatch = Partial<
  Omit<VaultCredentialRow, "id" | "vaultId" | "createdAt">
>;

// ---------------------------------------------------------------------------
// Queries

export interface SessionEffectFilter {
  /** Only this turn. Absent means every turn. */
  turnId?: string;
  statuses?: readonly (EffectStatus | (string & {}))[];
}

/** Counts used by Tenant status, `summary` and `drain`. */
export interface StoreCounts {
  sessions: number;
  /** Sessions `running` or `runnable`. */
  runningSessions: number;
  /** Effects `uncertain`. */
  uncertainEffects: number;
  sandboxes: number;
  agentManifests: number;
}

export type ResetScope = "sessions" | "all";

/** Result of `takeOwnership`. */
export type TakeOwnership =
  | {
      status: "owned";
      /** The new epoch every later transaction of this advance must present. */
      epoch: number;
      /** True when a previous owner's lease had expired without release: run takeover. */
      takeover: boolean;
      previous: SessionOwnership;
    }
  | { status: "busy"; owner: string; ownerExpiresAt: string }
  | { status: "missing" };

// ---------------------------------------------------------------------------
// The seam

/** One tenant's Session Store. */
export interface SessionStore {
  /** The Tenant this store serves; stamped on every event. */
  readonly tenantId: string;
  /**
   * Runs `fn` in one READ COMMITTED transaction and commits when it resolves.
   * Session-scoped writes call `lockSession` first. See the module invariants.
   */
  tx<T>(fn: (t: Tx) => Promise<T>): Promise<T>;
  /**
   * Registers a listener called once per committed transaction that wrote
   * events. Returns an unsubscribe function. A Tenant without the Host's stream
   * relay relays its own commits from here (`tenant/streams.ts`).
   */
  onCommit(listener: CommitListener): () => void;
  /** Reads the record back, for the stream relay's refills and reconciliation. */
  record(): RecordReader;
  /** Reachability and schema check for Tenant status and `/ready`. Never throws. */
  health(): Promise<StoreHealth>;
  /**
   * Follows the control bus: calls `onSignal` once for each signal committed after the
   * returned promise resolves, on every process that follows. Delivery is by notification,
   * backed by a poll of recent signals (every `pollMs`, and each time the listener connects
   * again) that catches the notifications a dropped connection missed. `onSignal` must not
   * throw; what it throws goes to `onError`, as do listener failures.
   */
  followSignals(
    onSignal: (signal: ControlSignal) => void,
    options?: FollowSignalsOptions,
  ): Promise<SignalFollower>;
  /**
   * Sets where committed outbox requests go (`Tx.wake`, `Tx.signalSandbox`): after each
   * commit the store hands them to `deliver` without waiting for it, so a slow execution
   * never holds up the caller. Without one, they wait in the outbox for the Tenant sweep.
   */
  deliverTo(deliver: OutboxDelivery | undefined): void;
  /** Resolves once every delivery started so far has settled (`close` waits for them too). */
  delivered(): Promise<void>;
  close(): Promise<void>;
}

/** A wake as the outbox delivers it: its `dedupeKey` is the request's idempotency key. */
export type OutboxWake = Wake & { dedupeKey: string };

/**
 * One A2A push as the outbox delivers it (`Tx.enqueuePush`): the config it goes to (by session,
 * task and config id) and the exact body. `id` is its Standard Webhooks `webhook-id`.
 */
export interface OutboxPush {
  id: string;
  sessionId: string;
  taskId: string;
  configId: string;
  body: string;
}

/**
 * What a committed transaction asked of Durable Session Execution, as the outbox delivers it:
 * a wake (`Tx.wake`), or a pod sandbox's reconcile or timer (`Tx.signalSandbox`; a reconcile
 * carries its idempotency key, `signal:<row id>`). Or an A2A push to a caller's URL (`push`,
 * `Tx.enqueuePush`), which the Tenant sends itself (`api/a2a/push.ts`).
 */
export type OutboxRequest =
  | { kind: "wake"; sessionId: string; wake: OutboxWake }
  | { kind: "sandbox"; sandboxId: string; signal: SandboxSignal }
  | { kind: "push"; push: OutboxPush }
  | { kind: "webhook"; webhook: OutboxWebhook };

/**
 * One agent webhook delivery as the outbox delivers it (`Tx.event` writes them for an agent's
 * webhooks): the webhook it goes to and the exact body. `id` is its Standard Webhooks
 * `webhook-id`. `sessionId` is null for a test event.
 */
export interface OutboxWebhook {
  id: string;
  webhookId: string;
  agentId: string;
  sessionId: string | null;
  event: string;
  body: string;
}

/** An agent's webhook (`agent_webhooks`): `events` empty means every lifecycle event. */
export interface AgentWebhookRow {
  id: string;
  agentId: string;
  url: string;
  events: string[];
  /** The signing secret, sealed by the keys service (`SealedWebhookSecret`). */
  secret: unknown;
  createdAt: Date;
}

/** One delivery of an agent's delivery log (`webhook_deliveries`). */
export interface WebhookDeliveryRow {
  id: string;
  webhookId: string;
  sessionId: string | null;
  event: string;
  createdAt: Date;
  attempts: number;
  deliveredAt: Date | null;
  parkedAt: Date | null;
  /** When the sweep sends it again, while it is pending. */
  retryAt: Date | null;
  lastStatus: number | null;
  lastError: string | null;
  lastErrorCode: string | null;
  lastAnswer: string | null;
  lastAttemptAt: Date | null;
}

/** What one delivery attempt got: an HTTP status or an error, by kind (`code`). */
export interface WebhookAttempt {
  status: number | null;
  error: string | null;
  code: string | null;
  /** The start of a failed attempt's answer. */
  answer: string | null;
  delivered: boolean;
}

/**
 * Hands an outbox request to Durable Session Execution (`SessionStore.deliverTo`). Resolving
 * means the execution accepted it; `false` means it was not delivered and stays in the
 * outbox, due at the sweep's next pass, as after a rejection, which also goes to the store's
 * error hook.
 */
export type OutboxDelivery = (
  request: OutboxRequest,
) => boolean | void | Promise<boolean | void>;

/** An outbox row: which table (`kind`) and its id. */
export type OutboxRef = { kind: OutboxRequest["kind"]; id: string };

/** An outbox request not yet delivered (`Tx.pendingOutbox`). */
export interface PendingRequest extends OutboxRef {
  request: OutboxRequest;
  /** ISO time it was written. */
  createdAt: string;
  /** The sweep's failed deliveries of it so far (`failOutbox`). */
  attempts: number;
}

/**
 * A signal on the control bus: one process tells the others with the Tenant open.
 * Signals are not events: they are never recorded in a session's log or streamed, and a
 * lost one costs latency, never correctness. They never go through S2.
 */
export type ControlSignal =
  | {
      /** The process running the session's advance aborts it. */
      type: "session.cancel";
      sessionId: string;
      /** The cancelled turn: an advance of another turn keeps running. Absent: any advance. */
      turnId?: string;
    }
  | {
      /** The Tenant's sessions were reset and it moved to basin generation `generation`. */
      type: "sessions.reset";
      generation: number;
    }
  | {
      /**
       * Pod sandbox `sandboxId`'s host epoch moved to `epoch` (a join, a stop, a reset, a
       * deletion, a loss): every process closes its connections hosting it at an older epoch
       * (`HarnessApiServer.revokeHost`).
       */
      type: "host.revoked";
      sandboxId: string;
      epoch: number;
    };

export interface FollowSignalsOptions {
  /** How often recent signals are read back. Default `postgres.controlPollMs` (Host tuning, 5 s). */
  pollMs?: number;
  onError?: (error: unknown) => void;
}

export interface SignalFollower {
  /** Stops following and ends the listener's connection. */
  close(): Promise<void>;
}

export interface StoreHealth {
  ok: boolean;
  schemaVersion: number;
  expectedSchemaVersion: number;
}

/** Options every implementation accepts. */
export interface SessionStoreOptions {
  tenantId: string;
  /** Clock for event `time`. Defaults to `() => new Date()`. */
  now?: () => Date;
  /** Receives listener and outbox delivery failures, which never reject `tx`. */
  onError?: (error: unknown) => void;
}

/** The transaction handle. Valid only inside its `tx` callback. */
export interface Tx {
  // --- documents -----------------------------------------------------------

  get<T = any>(table: DocTable, id: string): Promise<T | undefined>;
  /** Insert or replace. For `sessions`, ownership fields in `body` are ignored. */
  put(table: DocTable, id: string, body: unknown): Promise<void>;
  /**
   * Deletes a document. Deleting a session keeps its record rows and log head
   * (per-session record deletion is deferred), so a session
   * created again with the same id continues its log and stream.
   */
  delete(table: DocTable, id: string): Promise<void>;

  // --- ordering ------------------------------------------------------------

  /**
   * Locks the session row for the rest of the transaction and returns the
   * session (with ownership fields), or undefined when it does not exist.
   * Locking twice in one transaction is a no-op.
   *
   * Lock order, so concurrent transactions cannot deadlock (Postgres takes row
   * locks in statement order):
   * - a linked agent (child) session is locked before its workflow (parent)
   *   session, never after it. `t.event` on a session takes its lock, so an
   *   event on a child after the parent is locked breaks the rule too. Work
   *   that starts from the parent and must touch children locks the children
   *   first, or splits into one transaction per session;
   * - unrelated sessions touched by one transaction are locked in ascending
   *   id order (`lockSessions` in `store/postgres/locking.ts`), or split.
   */
  lockSession<T extends SessionDoc = SessionDoc>(
    id: string,
  ): Promise<StoredSession<T> | undefined>;

  /**
   * Allocates the session's next sequence (from 0) under the session lock,
   * builds the event on the `nylorun.event/2` envelope, checks it against the
   * event catalog (`InvalidEventError` when it does not match), writes it to
   * the record in the Tenant's current basin generation and buffers it for
   * commit listeners. Rejects when the session does not exist. The returned
   * cursor is final.
   */
  event<T extends EventType>(
    sessionId: string,
    turnId: string | null,
    type: T,
    payload: EventPayload<T>,
    /** Who wrote it: absent, core, observed. */
    writer?: EventWriter,
  ): Promise<SessionEventOf<T>>;

  // --- turn index (Host feature `turns`) --------------------------------------

  /**
   * One turn's row of the turn index, or undefined when the session never had that turn. `event`
   * keeps the index: each event that changes a turn (`message.user`, `command.approve`,
   * `command.respond`, `turn.*`) writes its row in the same transaction.
   */
  turn(sessionId: string, turnId: string): Promise<TurnRow | undefined>;
  /** The turn that took queued message `queuedMessageId` of the session, if one did (protocol 17). */
  turnOfQueuedMessage(sessionId: string, queuedMessageId: string): Promise<TurnRow | undefined>;
  /**
   * One owner's A2A tasks with one Agent from the turn index (`ListTasks`), latest status change
   * first, with how many match before paging.
   */
  listTurns(query: TurnListQuery): Promise<{ turns: TurnRow[]; total: number }>;

  // --- outbox ------------------------------------------

  /**
   * Asks for an advance of `sessionId` once this transaction commits. The request is a row
   * of the wake outbox written in this transaction, so it commits, or rolls back, with what
   * caused it: a commit never loses its wake. After commit the store hands it to the
   * delivery (`SessionStore.deliverTo`, `DurableExecution.wake` through the Tenant) without
   * waiting, and deletes the row once that resolves to anything but `false`. A request the
   * delivery declines or rejects is due at the sweep's next pass; one a crash cut off, or
   * still being sent, is due once it is older than the sweep's grace (`pendingOutbox`). The
   * delivery gets the request's idempotency key as `dedupeKey`: the wake's own, or
   * `wake:<row id>` without one, so a request delivered twice still causes one advance.
   */
  wake(sessionId: string, wake: Wake): Promise<void>;
  /**
   * Asks for a pod sandbox's reconcile, or sets one of its timers, once this transaction
   * commits (`DurableExecution.sandbox`): a row of the sandbox signal outbox, delivered as a
   * wake's is. A reconcile is delivered with the key `signal:<row id>`, so one delivered
   * twice runs once.
   */
  signalSandbox(sandboxId: string, signal: SandboxSignal): Promise<void>;
  /**
   * Outbox requests that are due, by the database's clock: written more than `graceMs` ago,
   * or whose delivery failed and whose retry time has come (`failOutbox`), and not parked.
   * Oldest first, a retried one by its retry time, so a request that keeps failing never
   * holds the head of the queue.
   */
  pendingOutbox(graceMs: number, limit: number): Promise<PendingRequest[]>;
  /** Deletes delivered outbox requests. */
  deleteOutbox(rows: readonly OutboxRef[]): Promise<void>;
  /**
   * Records a failed delivery of outbox request `row`: one more attempt, due again `retryInMs`
   * from now (the database's clock). With `park` it is never due again: it stays in the
   * outbox, with when it was parked, for an operator to send again or delete.
   */
  failOutbox(row: OutboxRef, retry: { retryInMs: number; park: boolean }): Promise<void>;

  // --- deletion outbox ----------------------------------------------------

  /**
   * Queues deletions outside Postgres for after this transaction commits: Object store keys
   * (`blob`) and session streams (`stream`, `<generation>/<sessionId>`). A stream's row records
   * the WAL position now, so it is deleted only once the stream relay has confirmed past it.
   * Queuing one already queued changes nothing.
   */
  queueDeletions(items: readonly DeletionItem[]): Promise<void>;
  /**
   * Queued deletions whose time has come (`keys` limits them to those), oldest first, at most
   * `limit`. A stream's only once the stream relay's slot `relaySlot` on this database has
   * confirmed past its position (at once without that slot).
   */
  dueDeletions(options: { limit: number; relaySlot: string; keys?: readonly DeletionItem[] }): Promise<DeletionRow[]>;
  /** Removes a deletion that is done. */
  deletionDone(item: DeletionItem): Promise<void>;
  /** Counts a failed attempt and tries it again in `retryInMs`. */
  deletionFailed(item: DeletionItem, error: string, retryInMs: number): Promise<void>;
  /** Whether the deletion is still queued. */
  deletionQueued(item: DeletionItem): Promise<boolean>;

  // --- A2A push (Host feature `a2a-profile-v2`) --------------------------------

  /** Adds or replaces a task's push config (its `createdAt` and `doneAt` start again). */
  putPushConfig(row: Omit<A2aPushConfigRow, "createdAt" | "doneAt"> & { doneAt?: Date | null }): Promise<void>;
  /** One push config of a task. */
  pushConfig(sessionId: string, taskId: string, configId: string): Promise<A2aPushConfigRow | undefined>;
  /** A task's push configs, by config id, after `after`, at most `limit`. */
  pushConfigs(sessionId: string, taskId: string, options?: { after?: string; limit?: number }): Promise<A2aPushConfigRow[]>;
  /** Deletes a task's push config; whether it was there. */
  deletePushConfig(sessionId: string, taskId: string, configId: string): Promise<boolean>;
  /** A session's push configs still following their task (no `doneAt`); with `lock`, locked. */
  activePushConfigs(sessionId: string, options?: { lock?: boolean }): Promise<A2aPushConfigRow[]>;
  /** Sessions with a push config still following its task, by id, after `after`, at most `limit`. */
  pushSessions(limit: number, after?: string): Promise<string[]>;
  /** Moves a push config on: the turn it follows, the next event it reads, and whether it is done. */
  advancePushConfig(
    key: { sessionId: string; taskId: string; configId: string },
    change: { turnId: string; nextSeq: number; traceId: string | null; done: boolean },
  ): Promise<void>;
  /** Deletes push configs done before `before`; how many. */
  prunePushConfigs(before: Date): Promise<number>;
  /**
   * Writes an A2A push to the outbox (kind `push`), delivered after commit as a wake is, and by
   * the sweep with backoff until it is delivered or too old.
   */
  enqueuePush(push: Omit<OutboxPush, "id">): Promise<void>;

  // --- agent webhooks ----------------------------------------------------

  /** An agent's webhooks, oldest first. */
  agentWebhooks(agentId: string): Promise<AgentWebhookRow[]>;
  /** One webhook of an agent. */
  agentWebhook(agentId: string, id: string): Promise<AgentWebhookRow | undefined>;
  /** One webhook by id, whatever its agent (its sender's lookup). */
  webhookById(id: string): Promise<AgentWebhookRow | undefined>;
  /** Saves a new webhook. */
  insertAgentWebhook(row: Omit<AgentWebhookRow, "createdAt">): Promise<AgentWebhookRow>;
  /** Deletes a webhook; whether it was there. Its deliveries stay in the log until pruned. */
  deleteAgentWebhook(agentId: string, id: string): Promise<boolean>;
  /** Writes a test delivery for `webhook` to the outbox; its id. */
  enqueueTestWebhook(webhook: { id: string; agentId: string }): Promise<string>;
  /** Records one delivery attempt's answer; `delivered` takes it out of the outbox. */
  recordWebhookAttempt(id: string, result: WebhookAttempt): Promise<void>;
  /** An agent's delivery log, newest first. */
  webhookDeliveries(agentId: string, options: { webhookId?: string; limit: number }): Promise<WebhookDeliveryRow[]>;
  /** One delivery of an agent's log, with its body. */
  webhookDelivery(agentId: string, id: string): Promise<(WebhookDeliveryRow & { body: string }) | undefined>;
  /** Deletes delivered or given-up deliveries written before `before`; how many. */
  pruneWebhookDeliveries(before: Date): Promise<number>;

  // --- ownership ---------------------------------------------------

  /**
   * Locks the session and takes ownership when it has no owner or the owner's
   * lease ended at or before `now`; then increments `epoch` and sets the lease
   * to `now + leaseMs`. A live lease (including this owner's own) is `busy`.
   */
  takeOwnership(
    sessionId: string,
    claim: { owner: string; now: Date; leaseMs: number },
  ): Promise<TakeOwnership>;

  /** Extends the lease when `owner` and `epoch` still match. Returns false when ownership was lost. */
  renewOwnership(
    sessionId: string,
    owner: string,
    epoch: number,
    until: Date,
  ): Promise<boolean>;

  /** Clears the owner (keeping the epoch) when `owner` and `epoch` still match. */
  releaseOwnership(
    sessionId: string,
    owner: string,
    epoch: number,
  ): Promise<boolean>;

  /**
   * Locks the session and throws `OwnershipLostError` (`ownership.lost`) when
   * its epoch is not `epoch` or the session is gone. Every transaction of an
   * advance calls this first; see `ownedTx` in `store/ownership.ts`.
   */
  assertEpoch<T extends SessionDoc = SessionDoc>(
    sessionId: string,
    epoch: number,
  ): Promise<StoredSession<T>>;

  /**
   * What a run token's live check reads of a session (gate trust): its lease epoch, status
   * and active turn, without the body. Undefined when the session is gone. Does not lock.
   */
  runState(sessionId: string): Promise<SessionRunState | undefined>;

  // --- typed queries (ordered by id unless stated) -------------------------

  sessionsWithStatus<T extends SessionDoc = SessionDoc>(
    statuses: readonly (SessionStatus | (string & {}))[],
  ): Promise<StoredSession<T>[]>;
  /**
   * Sessions `running` or `runnable` with no owner or an owner whose lease
   * ended at or before `now`, by id, the first `limit` after `after` (a page:
   * pass the last id of the previous one). The sweep re-wakes these.
   */
  orphanedSessions<T extends SessionDoc = SessionDoc>(
    now: Date,
    limit: number,
    after?: string,
  ): Promise<StoredSession<T>[]>;
  /** Sessions, optionally of one agent and one owner (`ownerUserId`), by id. */
  listSessions<T extends SessionDoc = SessionDoc>(filter?: {
    agentId?: string;
    ownerUserId?: string;
  }): Promise<StoredSession<T>[]>;
  listSandboxes<T extends SandboxDoc = SandboxDoc>(): Promise<T[]>;

  // --- Agents (protocol 16; Environments from protocol 11) ----------------------

  /** Agent `id`'s row; with `lock`, it is locked until the transaction ends. */
  environment(id: string, options?: { lock?: boolean }): Promise<Environment | undefined>;
  /**
   * Creates the Environment unless one with its id exists, while the Tenant holds fewer than
   * `limit`: `exists` and `limit` write nothing. Serialized with every other create.
   */
  createEnvironment(row: Environment, limit: number): Promise<"created" | "exists" | "limit">;
  /**
   * Changes an Environment's columns other than its pod's (the caller holds the row's lock):
   * its kind (an Agent that becomes a computer), metadata, `keep`, recipe and version, the applied
   * recipe and its version, the manifest version it runs (its `sandboxAgent` follows) and how it
   * names it, the owner guard (`null` clears it), and when it was last used.
   */
  updateEnvironment(
    id: string,
    patch: {
      /**
       * `virtual` → `pod`, when an Agent saved with the removed kind moves to a pod; `none` →
       * `pod`, when a protocol 19 session's sandbox is pointed at a version with a pod.
       */
      kind?: Environment["kind"];
      metadata?: Record<string, string>;
      keep?: boolean;
      /** The sandbox's own computer settings; `null` clears them. */
      computer?: SandboxComputer | null;
      /** The sandbox's setup steps, all of them (the caller adds to them). */
      steps?: SessionSetupStep[];
      recipe?: EnvironmentRecipe;
      version?: number;
      applied?: EnvironmentRecipe;
      appliedVersion?: number;
      /** The agent version its sandbox now runs. */
      sandboxAgent?: SandboxAgent;
      ownerUserId?: string | null;
      lastUsedAt?: string;
      diskOp?: DiskOperation | null;
      diskSeed?: DiskSeed | null;
    },
    updatedAt: string,
  ): Promise<void>;
  /** Changes a pod Environment's lifecycle columns (the caller holds the row's lock). */
  updateEnvironmentPod(id: string, patch: SandboxPodPatch, updatedAt: string): Promise<void>;
  /** Deletes the Environment; its vault and credentials go with it (foreign key). */
  deleteEnvironment(id: string): Promise<void>;
  /**
   * Workspaces by id: those with every pair of `metadata` when it is given, and those whose
   * `keep` is `keep` when it is given.
   */
  listEnvironments(filter?: { metadata?: Record<string, string>; keep?: boolean }): Promise<Environment[]>;
  /** Sessions on Agent `environmentId` (`Session.environmentId`), by id. */
  sessionsOnEnvironment<T extends SessionDoc = SessionDoc>(
    environmentId: string,
  ): Promise<StoredSession<T>[]>;
  /** Sessions in workspace `workspaceId` (`SessionDoc.workspaceId`), by id. */
  sessionsInWorkspace<T extends SessionDoc = SessionDoc>(
    workspaceId: string,
  ): Promise<StoredSession<T>[]>;
  /**
   * Appends an event to the Agent's lifecycle stream through the record module. The caller holds
   * the Agent row's lock (or created the row in this transaction).
   */
  agentEvent<T extends AgentEventType>(
    agentId: string,
    type: T,
    payload: AgentEventPayload<T>,
  ): Promise<AgentEvent>;
  /**
   * Appends an event only a sandbox has (`workspace.created`, `workspace.repointed`, their
   * stored names) to its stream, the Agent stream of its id (`record/sandbox.ts`). The caller
   * holds the sandbox row's lock (or created the row in this transaction).
   */
  sandboxRecord<T extends SandboxRecordType>(
    sandboxId: string,
    type: T,
    payload: SandboxRecordPayload<T>,
  ): Promise<SandboxRecord>;
  /**
   * The session that owns each sandbox of `sandboxIds`: its row's `sessionId`, else, for one made
   * before protocol 21 or already deleted, the first session its stream recorded as attached.
   * A sandbox with neither is left out.
   */
  sandboxSessions(sandboxIds: readonly string[]): Promise<Map<string, string>>;
  /**
   * The Agent's stream, from `fromSeq` on, at most `limit` events: only `types` when given, and
   * only events recorded at or after `since` and before `until` (ISO times) when given.
   */
  agentEvents(agentId: string, options?: AgentEventsQuery): Promise<AgentEvent[]>;

  // --- the Tenant's stream ------------------------------------------------

  /**
   * Appends an event to the Tenant's stream through the record module, in this transaction: it
   * commits with the change it records. Holds the stream's append lock until the transaction ends.
   */
  tenantEvent<T extends TenantEventType>(
    type: T,
    payload: TenantEventPayload<T>,
    by: TenantEventActor,
  ): Promise<TenantEvent>;
  /**
   * The Tenant's stream, newest first: at most `limit` events, before seq `beforeSeq` when given,
   * only `types` when given, and only events at or after `since` and before `until` (ISO times).
   */
  tenantEvents(options: TenantEventsQuery): Promise<TenantEvent[]>;

  // --- Agent manifests (protocol 16) -------------------------------------------

  /** Holds manifest `name`'s save lock until the transaction ends, so saves of one name are serial. */
  lockAgentManifest(name: string): Promise<void>;
  /** Version `version` of manifest `name`, or its latest when `version` is omitted. */
  agentManifest(name: string, version?: number): Promise<AgentManifestRow | undefined>;
  /** Writes a new version (the caller holds the name's lock and chose the next number). */
  insertAgentManifest(row: AgentManifestRow): Promise<void>;
  /** Each manifest's latest version, by name. */
  listAgentManifests(): Promise<AgentManifestRow[]>;
  /** Every version of manifest `name`, newest first. */
  agentManifestVersions(name: string): Promise<AgentManifestRow[]>;
  /** Deletes every version of manifest `name`; how many there were. */
  deleteAgentManifest(name: string): Promise<number>;
  /** How many sessions pinned each version of agent `name` (`SessionDoc.definition`, protocol 19). */
  sessionsOfAgent(name: string): Promise<Map<number, number>>;

  /** `invoking` effects of one session; takeover turns them `uncertain`. */
  invokingEffects<T extends EffectDoc = EffectDoc>(
    sessionId: string,
  ): Promise<T[]>;
  effectsForSession<T extends EffectDoc = EffectDoc>(
    sessionId: string,
    filter?: SessionEffectFilter,
  ): Promise<T[]>;
  effectsForTurn<T extends EffectDoc = EffectDoc>(
    sessionId: string,
    turnId: string,
    statuses?: readonly (EffectStatus | (string & {}))[],
  ): Promise<T[]>;
  effectsWithStatus<T extends EffectDoc = EffectDoc>(
    statuses: readonly (EffectStatus | (string & {}))[],
    filter?: { kinds?: readonly EffectKind[] },
  ): Promise<T[]>;

  // Session queues (protocol 17); the caller holds the session's lock.
  /** Adds a message at the end of its session's queue; returns its position in the queue's order. */
  enqueueMessage(row: Omit<QueuedMessageRow, "seq">): Promise<number>;
  /** A session's queued messages, first to go first. */
  queuedMessages(sessionId: string): Promise<QueuedMessageRow[]>;
  countQueuedMessages(sessionId: string): Promise<number>;
  /** Removes queued messages: a turn took them, or they failed or were cancelled. */
  deleteQueuedMessages(ids: readonly string[]): Promise<void>;
  /**
   * The ids of sessions with queued messages whose status is one of `statuses` (no turn holds
   * them), by id after `after`, optionally on one Environment: queues a refused start left waiting.
   */
  queuedSessions(options: {
    statuses: readonly string[];
    limit: number;
    after?: string;
    environmentId?: string;
  }): Promise<string[]>;
  // Triggers; runs are ordered by id, which `newRunId` makes strictly increase within a process.
  agentTriggers(agentId: string): Promise<AgentTriggerRow[]>;
  /** One trigger's state; with `lock`, its row is locked until the transaction ends. */
  agentTrigger(agentId: string, triggerId: string, options?: { lock?: boolean }): Promise<AgentTriggerRow | undefined>;
  /** Inserts or replaces a trigger's state (its `createdAt` is kept). */
  putAgentTrigger(row: AgentTriggerRow): Promise<void>;
  deleteAgentTrigger(agentId: string, triggerId: string): Promise<void>;
  /** Deletes an Agent's triggers and runs. */
  deleteAgentTriggers(agentId: string): Promise<void>;
  /**
   * Active triggers with a next fire time (due by `dueBefore`, changed since `changedSince`, when
   * given), by Agent and trigger id.
   */
  activeTriggers(options: {
    dueBefore?: string;
    changedSince?: string;
    after?: { agentId: string; triggerId: string };
    limit: number;
  }): Promise<AgentTriggerRow[]>;
  /** The webhook trigger whose endpoint id is `endpointId`. */
  agentTriggerByEndpoint(endpointId: string): Promise<AgentTriggerRow | undefined>;
  /** The earliest next fire time of an Agent's active triggers, or `null`. */
  nextWakeAt(agentId: string): Promise<string | null>;
  /** Records a run; false when one with the same `runKey` exists for the Agent. */
  insertTriggerRun(row: TriggerRunRow): Promise<boolean>;
  triggerRunByKey(agentId: string, runKey: string): Promise<TriggerRunRow | undefined>;
  updateTriggerRun(id: string, patch: Partial<Omit<TriggerRunRow, "id">>): Promise<void>;
  /** An Agent's runs fired at or after `since` with one of `statuses`. */
  countTriggerRuns(agentId: string, since: string, statuses: readonly TriggerRunRow["status"][]): Promise<number>;
  /** An Agent's runs, newest first, before run id `before`. */
  listTriggerRuns(agentId: string, options: { triggerId?: string; before?: string; limit: number }): Promise<TriggerRunRow[]>;
  /** Deletes runs fired before `before`; returns how many. */
  pruneTriggerRuns(before: string): Promise<number>;
  /**
   * Runs of every Agent not yet on the Tenant's runs stream, fired before `firedBefore`,
   * oldest first.
   */
  unstreamedTriggerRuns(options: { firedBefore: string; limit: number }): Promise<TriggerRunRow[]>;
  /** Marks runs as on the runs stream, at `at`; one already marked keeps its time. */
  markTriggerRunsStreamed(ids: readonly string[], at: string): Promise<void>;
  // Memory: paths are normalised `/memories/...` paths; versions page by id.
  /** One memory; with `lock`, its path is locked until the transaction ends, whether or not a row has it. */
  memory(agentId: string, path: string, options?: { lock?: boolean }): Promise<MemoryRow | undefined>;
  /**
   * An Agent's memories by path: those inside `folder` (a normalised folder path, `/memories` for
   * all), after path `after`; with `lock`, their rows are locked until the transaction ends.
   */
  memories(
    agentId: string,
    options: { folder?: string; after?: string; limit?: number; lock?: boolean },
  ): Promise<MemoryRow[]>;
  countMemories(agentId: string): Promise<number>;
  /** An Agent's newest memories first (by `updatedAt`, then path): what the pinned index lists. */
  recentMemories(agentId: string, limit: number): Promise<Pick<MemoryRow, "path" | "description" | "bytes">[]>;
  /** Inserts or replaces a memory. */
  putMemory(row: MemoryRow): Promise<void>;
  deleteMemory(agentId: string, path: string): Promise<void>;
  insertMemoryVersion(row: MemoryVersionRow): Promise<void>;
  /** An Agent's memory versions, newest first, before version id `before`; `path` keeps one path's. */
  memoryVersions(agentId: string, options: { path?: string; before?: string; limit: number }): Promise<MemoryVersionRow[]>;
  /**
   * Of Agent `agentId`'s memory versions after version id `after` (every one without it): the
   * newest's id, and whether any was written other than by session `sessionId` (another session,
   * or the API).
   */
  memoryWritesSince(agentId: string, after: string | undefined, sessionId: string): Promise<{ newest?: string; others: boolean }>;
  memoryVersion(agentId: string, id: string): Promise<MemoryVersionRow | undefined>;
  /** Copies Agent `from`'s memories to new Agent `to`, each at version 1, with no history (a fork). */
  copyMemories(from: string, to: string, now: string): Promise<number>;
  /** Deletes an Agent's memories and their versions. */
  deleteAgentMemories(agentId: string): Promise<void>;
  /**
   * Deletes session `id` (the caller holds its lock) and what is its alone: its commands, effects,
   * link, booked wake and wake rows, queued messages, turn index, A2A push configs and pushes,
   * and its record rows and log head. Its artifacts are the caller's to delete; the model usage
   * ledger keeps its rows, and the record keeps its turn ends for the turn-end export until
   * `pruneTurnEnds`. True when the session existed.
   */
  deleteSessionRows(id: string): Promise<boolean>;
  /**
   * Deletes at most `limit` turn ends of sessions that no longer exist, written before `before`
   * (`deleteSessionRows` kept them for the turn-end export). Returns how many it deleted.
   */
  pruneTurnEnds(before: Date, limit: number): Promise<number>;
  /** Why the Host refused the Tenant new turns (`PATCH /v1/tenants/{id}`), or null while it may start them. */
  turnsRefused(): Promise<string | null>;
  /** Links of one workflow session joined to their existing agent sessions, ordered by agent session id. */
  linkedSessions<S extends SessionDoc = SessionDoc>(
    workflowSessionId: string,
  ): Promise<LinkedSession<S>[]>;

  counts(): Promise<StoreCounts>;

  // --- control bus ---------------------------------------------------

  /**
   * Puts `signal` on the control bus: a row, and a notification Postgres sends every
   * following process when this transaction commits (and never on rollback).
   */
  signal(signal: ControlSignal): Promise<void>;
  /**
   * Calls `listener` once this transaction has committed, in this process, and never on
   * rollback: for what only a committed change may cause, such as a metric point. A
   * listener that throws is reported to the store's `onError` and never fails the transaction.
   */
  afterCommit(listener: () => void): void;
  /** Deletes signals written before `before`. Returns how many. */
  pruneSignals(before: Date): Promise<number>;

  // --- basin generations ----------------------------

  basinGenerations(): Promise<BasinGenerations>;
  /** Forgets a retired generation once its basin is deleted. */
  forgetRetiredGeneration(generation: number): Promise<void>;

  // --- principals ----------------------------------------------------------

  /** Rejects when the id or token hash already exists. */
  insertPrincipal(row: PrincipalRow): Promise<void>;
  principalByTokenHash(tokenHash: string): Promise<PrincipalRow | undefined>;
  principalById(id: string): Promise<PrincipalRow | undefined>;
  /** Every principal, ordered by id. */
  listPrincipals(): Promise<PrincipalRow[]>;
  /**
   * Creates principal `id` with `tokenHash` and `role` (default `application`), or gives an
   * existing one this hash (and `createdAt`): its previous key stops authenticating. Rejects
   * when another principal holds the hash, and with `PrincipalRoleConflict` when `id` holds
   * another role.
   */
  putPrincipal(
    id: string,
    tokenHash: string,
    createdAt: string,
    role?: KeyRole,
  ): Promise<PrincipalRow>;
  /** Deletes principal `id`; false when there was none. */
  deletePrincipal(id: string): Promise<boolean>;

  // --- vault ---------------------------------------------------------------

  /** Rejects on a duplicate id, or a second vault for one Environment. */
  insertVault(row: VaultRow): Promise<void>;
  getVault(id: string): Promise<VaultRow | undefined>;
  /** The vault of Environment `environmentId`. */
  vaultOfEnvironment(environmentId: string): Promise<VaultRow | undefined>;
  updateVaultMetadata(id: string, metadataJson: string | null): Promise<void>;
  /** Deletes the vault and its credentials. */
  deleteVault(id: string): Promise<void>;

  /** Rejects on a duplicate id or an unknown vault. */
  insertCredential(row: VaultCredentialRow): Promise<void>;
  /** Looks a credential up by id alone; callers compare `vaultId`. */
  getCredential(id: string): Promise<VaultCredentialRow | undefined>;
  /** The credential named `name` in vault `vaultId` (names are unique per vault). */
  credentialByName(vaultId: string, name: string): Promise<VaultCredentialRow | undefined>;
  /** Credentials of one vault, ordered by `createdAt`, then id. */
  credentialsForVault(
    vaultId: string,
    filter?: { type?: VaultCredentialRow["type"] },
  ): Promise<VaultCredentialRow[]>;
  /** Updates a credential of `vaultId`. Returns false when it does not exist. */
  updateCredential(
    vaultId: string,
    id: string,
    patch: VaultCredentialPatch,
  ): Promise<boolean>;
  /** Returns false when it does not exist. */
  deleteCredential(vaultId: string, id: string): Promise<boolean>;
  countCredentials(): Promise<number>;

  insertVaultAudit(row: VaultAuditRow): Promise<void>;
  /** Audit rows, oldest first. */
  vaultAudit(filter?: {
    vaultId?: string;
    limit?: number;
  }): Promise<VaultAuditRow[]>;

  getVaultIdempotency(id: string): Promise<VaultIdempotencyRow | undefined>;
  /** Rejects when the id exists. */
  insertVaultIdempotency(row: VaultIdempotencyRow): Promise<void>;

  // --- signing keys --------------------------------------------------------

  /**
   * Serializes signing key changes: held until the transaction ends. Take it before reading
   * the keys a change depends on, so concurrent first uses or rotations do not collide.
   */
  lockSigningKeys(): Promise<void>;
  /** Rejects on a duplicate id, or a second key in `standby`, `current` or `previous`. */
  insertSigningKey(row: SigningKeyRow): Promise<void>;
  signingKey(id: string): Promise<SigningKeyRow | undefined>;
  /** Keys in the given states (all when omitted), ordered by `createdAt`, then id. */
  signingKeys(
    states?: readonly SigningKeyRow["state"][],
  ): Promise<SigningKeyRow[]>;
  /**
   * Moves a key from `from` to `to` and stamps the matching time (`activatedAt` for
   * `current`, `retiredAt` for `previous`, `revokedAt` for `revoked`). Returns false when the
   * key is not in `from`.
   */
  setSigningKeyState(
    id: string,
    from: SigningKeyRow["state"],
    to: SigningKeyRow["state"],
    at: string,
  ): Promise<boolean>;
  countSigningKeys(): Promise<number>;
  // --- model usage ---------------------------------------------------------

  /** Appends a row, setting `duplicate` when one with the same `effectKey` exists; returns it. */
  recordModelUsage(row: ModelUsageWrite): Promise<ModelUsageRow>;
  /**
   * The first row the gate recorded for the model call `effectKey`, never a `duplicate`;
   * undefined when no gate metered it.
   */
  modelUsageOf(effectKey: string): Promise<ModelUsageRow | undefined>;
  modelUsageTotals(query: ModelUsageQuery): Promise<ModelUsageTotals>;
  /** Every budget, ordered by scope, then scope id. */
  listModelBudgets(): Promise<ModelBudgetRow[]>;
  /** Replaces every budget with `rows`. */
  putModelBudgets(rows: readonly ModelBudgetRow[]): Promise<void>;

  // --- tool crossings ------------------------------------------------

  toolCrossing(key: string): Promise<ToolCrossingRow | undefined>;
  /** Inserts the running call's row; false when a row with `key` already exists. */
  startToolCrossing(row: Pick<ToolCrossingRow, "key" | "hash" | "startedAt">): Promise<boolean>;
  /**
   * Starts a lost call's row again: `startedAt` moves on, on a row with no answer and
   * `hash`. False when the row is gone, settled, or another request's.
   */
  restartToolCrossing(row: Pick<ToolCrossingRow, "key" | "hash" | "startedAt">): Promise<boolean>;
  /** Records the call's answer. */
  settleToolCrossing(key: string, answer: unknown, settledAt: string): Promise<void>;
  /** Deletes rows that settled before `before`; returns how many. */
  pruneToolCrossings(before: string): Promise<number>;

  // --- file artifacts ----------------------------------

  /** The artifact `id`; with `lock`, its row is locked until the transaction ends. */
  artifact(id: string, options?: { lock?: boolean }): Promise<ArtifactRow | undefined>;
  /** The folder artifact that holds Environment `environmentId`'s disk versions. */
  diskArtifact(environmentId: string, options?: { lock?: boolean }): Promise<ArtifactRow | undefined>;
  /**
   * A session's files and the Tenant's (inputs and outputs, never records or disk versions),
   * newest first by their last version (protocol 22): those of one session when `sessionId` is
   * given.
   */
  listArtifacts(filter?: { sessionId?: string; workspaceId?: string; role?: "input" | "output" }): Promise<ArtifactRow[]>;
  /**
   * The session's output a share versions (protocol 22): the one whose latest version came from
   * `path`, or, for `name`, the one of that name whose latest version came from no path.
   */
  sharedArtifact(sessionId: string, at: { readonly path: string } | { readonly name: string }): Promise<ArtifactRow | undefined>;
  /** Writes a new artifact with its first version. Rejects on a duplicate id. */
  insertArtifact(row: ArtifactRow, version: ArtifactVersionRow): Promise<void>;
  /**
   * Adds the next version of a locked artifact and makes it the latest (its content type and
   * `updatedAt` follow the version, and its title when one is given).
   */
  insertArtifactVersion(version: ArtifactVersionRow, title?: string): Promise<void>;
  /** One version, or every version oldest first. */
  artifactVersion(artifactId: string, version: number): Promise<ArtifactVersionRow | undefined>;
  artifactVersions(artifactId: string): Promise<ArtifactVersionRow[]>;
  /** The version a harness write with this key stored (`artifact_versions.write_key`), if any. */
  artifactVersionByWriteKey(writeKey: string): Promise<ArtifactVersionRow | undefined>;
  /** Deletes the artifact and its versions; returns the versions' blob keys (empty when none). */
  deleteArtifact(id: string): Promise<string[]>;
  /**
   * Deletes one version of a locked artifact (its content rows go with it) and returns its blob
   * key; the latest version becomes the newest one left. The artifact itself stays, even empty.
   */
  deleteArtifactVersion(artifactId: string, version: number): Promise<string | undefined>;
  /**
   * Serializes the Tenant's artifact writes: held until the transaction ends. Take it before
   * reading the total a new version must fit under.
   */
  lockArtifactQuota(): Promise<void>;
  /**
   * The bytes the artifacts store: every file version, plus each distinct content-addressed file
   * of the folders once. With `environmentId`, only that Environment's artifacts: its disk
   * versions and its sessions' artifacts.
   */
  artifactBytes(scope?: { environmentId: string }): Promise<number>;
  /**
   * The blob keys of every artifact version (a folder's: its manifests): of session artifacts
   * only, or of all of them.
   */
  artifactBlobKeys(scope: "sessions" | "all"): Promise<string[]>;
  /** Records the distinct content-addressed files a folder version references. */
  insertArtifactContent(
    artifactId: string,
    version: number,
    files: readonly { sha256: string; size: number }[],
  ): Promise<void>;
  /**
   * Those of `shas` some committed folder version references; with `environmentId`, a version
   * of one of that Environment's artifacts.
   */
  referencedArtifactContent(shas: readonly string[], scope?: { environmentId: string }): Promise<Set<string>>;
  /**
   * The distinct content-addressed files folder versions reference: of one artifact, of session
   * artifacts only, or of all of them.
   */
  artifactContentShas(scope: "sessions" | "all" | { artifactId: string }): Promise<string[]>;

  // --- definition files ---------------------------------------

  /** The definition file `sha256` (`sha256:<hex>`) names, once its bytes are stored. */
  definitionFile(sha256: string): Promise<DefinitionFileRow | undefined>;
  /** Records a stored definition file; false when the Tenant held it already. */
  insertDefinitionFile(row: DefinitionFileRow): Promise<boolean>;
  /** Those of `shas` the Tenant holds, with each one's size in bytes. */
  heldDefinitionFiles(shas: readonly string[]): Promise<Map<string, number>>;
  /** Records that version `manifestHash` of definition `agentId` names each of `shas`. */
  insertDefinitionFileUses(agentId: string, manifestHash: string, shas: readonly string[]): Promise<void>;

  // --- tenant settings (non-secret) -----------------------------------------

  getSetting(key: string): Promise<string | undefined>;
  putSetting(key: string, value: string): Promise<void>;

  // --- reset ---------------------------------------------------------------

  /**
   * Deletes Tenant state by scope, in this transaction:
   * - `sessions`: sessions, commands, effects, links, the artifacts of sessions (their blobs are the caller's to delete) and the
   *   Tenant's record rows and log heads. The Tenant moves to the next basin
   *   generation and the current one is retired, so session ids it frees start again in an
   *   empty basin;
   * - `agents`: sandbox records, Agents with their vaults, and their lifecycle streams;
   * - `all`: both, plus agent manifests (and which definition files they use),
   *   the model usage ledger, the model budgets and Tenant-wide artifacts. The host vault, principals, signing keys,
   *   settings, audit and vault idempotency rows stay.
   */
  reset(scope: ResetScope): Promise<void>;
}

/** Who a Tenant event names (`Tx.tenantEvent`): the principal, from the request's credential, and what wrote it. */
export interface TenantEventActor {
  readonly principal: string;
  readonly source: TenantEventSource;
}

/** Which of the Tenant's events to read (`Tx.tenantEvents`), newest first. */
export interface TenantEventsQuery {
  readonly limit: number;
  readonly beforeSeq?: number;
  readonly types?: readonly string[];
  readonly since?: string;
  readonly until?: string;
}

/** Which of an Agent's events to read (`Tx.agentEvents`). */
export interface AgentEventsQuery {
  readonly fromSeq?: number;
  readonly limit?: number;
  readonly types?: readonly string[];
  readonly since?: string;
  readonly until?: string;
}
