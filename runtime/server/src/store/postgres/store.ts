/**
 * The Postgres Session Store: the `SessionStore`
 * of the one Tenant a database holds, its state in the schema `nylorun` and its record in
 * `nylorun_streams`, queried through Drizzle (`schema.ts`). See `store/types.ts` for the
 * invariants it keeps.
 *
 * ## Queries
 *
 * Plain reads and writes use Drizzle's query builder: `.set(patch)` and `and(...)` skip
 * `undefined`, rows come back in the camelCase of `schema.ts`. Statements whose logic is SQL
 * stay `sql` fragments inside it: the log-head upsert,
 * `orphanedSessions`' ordering, `counts()`, advisory locks and array updates.
 *
 * ## Transactions
 *
 * Every `tx` is one READ COMMITTED transaction on a pooled connection (Drizzle's
 * `transaction` on postgres.js `begin`). Tables are addressed by schema-qualified names,
 * never through `search_path`. Commit listeners and outbox deliveries run after `COMMIT`
 * returns and never reject the committed `tx`. Nested `tx` calls are detected with
 * `AsyncLocalStorage` and rejected, and a `Tx` rejects every call once its callback settles.
 * A failed statement rejects `tx` with the driver's error (`driverError`), not Drizzle's
 * wrapper, so its SQLSTATE is `code`.
 *
 * ## Lock ordering
 *
 * `lockSession`, `event`, `takeOwnership` and `assertEpoch` take the session
 * row lock (`SELECT … FOR UPDATE` or `UPDATE`), held until the transaction
 * ends. To stay deadlock-free:
 *
 * 1. A session-scoped transaction locks its session row before writing any
 *    other row of that session (effects, its record rows and log
 *    head).
 * 2. A transaction that touches several sessions locks them in ascending id
 *    order, with `lockSessions` (`./locking.ts`), before writing any of them.
 * 3. An Environment's row (`environment(id, { lock: true })`, which orders its
 *    lifecycle stream) is locked after every session row the transaction locks, never
 *    before one.
 *
 * Serialization failures and deadlocks are not retried here: with the order
 * above, READ COMMITTED transactions do not raise them. A `40P01` means a
 * caller broke the order, and it surfaces as the rejection of `tx`.
 *
 * ## Values
 *
 * Document and event bodies are `json`, stored as the text `JSON.stringify`
 * wrote (`jsonText` in `schema.ts`), so every string round-trips, including U+0000 and
 * unpaired surrogates that `jsonb` rejects, and key order is kept. Ids and ISO timestamps
 * compared as text are `COLLATE "C"`. Delivery deadlines in action bodies are compared as
 * `timestamptz`.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  gte,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { KeyRole } from "@nylorun/core/compatibility";
import type { Sql } from "postgres";
import type {
  EventPayload,
  EventType,
  EventWriter,
  LiveEvent,
  AgentEvent,
  AgentEventPayload,
  AgentEventType,
  AgentManifestV9,
  SessionEventOf,
  TenantEvent,
  TenantEventPayload,
  TenantEventType,
} from "@nylorun/core/contracts";
import { TENANT_EVENT_SCHEMA } from "@nylorun/core/contracts";
import type { RecordReader } from "../../streams/relay/types.js";
import type { SandboxSignal, SandboxTimer, Wake, WakeReason } from "../../execution/types.js";
import { appendAgentEvent, appendEvent, appendSandboxRecord, appendTenantEvent, type SandboxRecord, type SandboxRecordPayload, type SandboxRecordType } from "../../record/index.js";
import { readRuntimeLimits } from "../../tenant/runtime-limits.js";
import { OwnershipLostError, PrincipalRoleConflict } from "../ownership.js";
import type {
  ArtifactRow,
  ArtifactVersionRow,
  DefinitionFileRow,
  AgentManifestRow,
  AgentManifestSourceRecord,
  CommitListener,
  ControlSignal,
  FollowSignalsOptions,
  SignalFollower,
  DocTable,
  EffectDoc,
  EffectKind,
  LinkDoc,
  LinkedSession,
  BasinGenerations,
  PrincipalRow,
  ResetScope,
  SandboxDoc,
  Environment,
  SandboxAgent,
  DeletionItem,
  DeletionRow,
  AgentEventsQuery,
  TenantEventActor,
  TenantEventsQuery,
  SandboxPodPatch,
  SessionDoc,
  SessionEffectFilter,
  SessionOwnership,
  SessionRunState,
  SessionStore,
  SessionStoreOptions,
  StoreCounts,
  StoreHealth,
  SigningKeyRow,
  ModelBudgetRow,
  ModelUsageQuery,
  ModelUsageRow,
  ModelUsageWrite,
  ModelUsageTotals,
  StoredSession,
  QueuedMessageRow,
  A2aPushConfigRow,
  OutboxPush,
  AgentWebhookRow,
  WebhookAttempt,
  WebhookDeliveryRow,
  AgentTriggerRow,
  TriggerRunRow,
  MemoryRow,
  MemoryVersionRow,
  ToolCrossingRow,
  TakeOwnership,
  Tx,
  VaultAuditRow,
  VaultCredentialPatch,
  VaultCredentialRow,
  VaultIdempotencyRow,
  VaultRow,
  OutboxDelivery,
  OutboxRef,
  OutboxRequest,
  OutboxWake,
  PendingRequest,
} from "../types.js";
import { followControlSignals, pruneSignals, writeSignal } from "./control.js";
import { database, driverError, inTenant, scopeTo, type Database, type Transaction } from "./db.js";
import { expectedSchemaVersion, readSchemaVersion } from "./migrate.js";
import { hostTuning } from "../../tuning.js";
import { createPostgresRecordReader } from "./record.js";
import { indexTurn, listTurns, turnOfQueuedMessage, turnRow, type TurnListQuery } from "./turns.js";
import * as webhookStore from "./webhooks.js";
import { postgresAgentRecordWriter, postgresRecordWriter, postgresTenantRecordWriter } from "./record-writer.js";
import {
  artifacts,
  artifactVersions,
  artifactContent,
  definitionFiles,
  definitionFileUses,
  commands,
  effects,
  links,
  modelBudgets,
  modelUsage,
  principals,
  sandboxes,
  workspaceEvents,
  workspaces,
  agentManifests,
  sessionEvents,
  sessionLogHeads,
  sessions,
  sessionQueue,
  deletions,
  a2aPushConfigs,
  a2aPushes,
  webhookDeliveries,
  agentTriggers,
  triggerRuns,
  memories,
  memoryVersions,
  toJson,
  toolCrossings,
  signingKeys,
  tenant,
  tenantEvents,
  tenantSettings,
  turns,
  type TurnRow,
  vaultAudit,
  vaultCredentials,
  vaultIdempotency,
  vaults,
  sandboxSignals,
  wakes,
  rowOf,
} from "./schema.js";

export interface PostgresSessionStoreOptions extends SessionStoreOptions {
  /** The pool on the Tenant's database. The store never ends it. */
  sql: Sql;
  /** The schema version `health()` expects. Defaults to the shipped migrations' count. */
  schemaVersion?: number;
}

export function createPostgresSessionStore(
  options: PostgresSessionStoreOptions,
): SessionStore {
  return new PostgresSessionStore(options);
}

const OPEN_SESSION = ["running", "runnable"];
/** Rows per statement when a folder version or a definition names many files (Host tuning). */
const contentBatch = () => hostTuning().postgres.contentBatchRows;

/** Every document table has `id` and `body`; `sessions` has more. */
type DocumentTable = typeof commands;
const DOCUMENTS: Record<DocTable, DocumentTable> = {
  sessions: sessions as unknown as DocumentTable,
  commands,
  effects: effects as unknown as DocumentTable,
  sandboxes,
  links: links as unknown as DocumentTable,
};

/** A session row as `StoredSession` reads it: the body and the ownership columns. */
const SESSION = {
  body: sessions.body,
  owner: sessions.owner,
  epoch: sessions.epoch,
  ownerExpiresAt: sessions.ownerExpiresAt,
};

class PostgresSessionStore implements SessionStore {
  readonly tenantId: string;
  private readonly sql: Sql;
  private readonly db: Database;
  private readonly schemaVersion: number;
  private readonly active = new AsyncLocalStorage<PostgresSessionStore>();
  private readonly listeners = new Set<CommitListener>();
  private readonly inflight = new Set<Promise<unknown>>();
  /** Deliveries of committed outbox requests still running (`deliverTo`). */
  private readonly deliveries = new Set<Promise<void>>();
  private deliver?: OutboxDelivery;
  private readonly now: () => Date;
  private readonly onError: (error: unknown) => void;
  private closed = false;

  constructor(options: PostgresSessionStoreOptions) {
    this.tenantId = options.tenantId;
    this.sql = options.sql;
    this.db = database(options.sql);
    this.schemaVersion = options.schemaVersion ?? expectedSchemaVersion();
    this.now = options.now ?? (() => new Date());
    this.onError =
      options.onError ??
      ((error) =>
        queueMicrotask(() => {
          throw error;
        }));
  }

  async tx<T>(fn: (t: Tx) => Promise<T>): Promise<T> {
    if (this.closed) throw new Error("SessionStore is closed");
    if (this.active.getStore() === this)
      throw new Error("Nested SessionStore.tx is not allowed");
    let t!: PostgresTx;
    // Wrapped so `begin` does not treat an array result as queries to await.
    const run = this.db.transaction(
      async (db) => {
        await scopeTo(this.db, db, this.tenantId);
        t = new PostgresTx(db, this.tenantId, this.now);
        try {
          return { value: await this.active.run(this, () => fn(t)) };
        } finally {
          t.closed = true;
        }
      },
      { isolationLevel: "read committed" },
    );
    this.inflight.add(run);
    let result: { value: T };
    try {
      result = await run;
    } catch (error) {
      throw driverError(error);
    } finally {
      this.inflight.delete(run);
    }
    if (t.events.length > 0) {
      const commit = {
        events: t.events,
        generations: t.generations,
      };
      for (const listener of [...this.listeners]) {
        try {
          listener(commit);
        } catch (error) {
          this.onError(error);
        }
      }
    }
    for (const listener of t.committed) {
      try {
        listener();
      } catch (error) {
        this.onError(error);
      }
    }
    if (t.outbox.length > 0) this.send(t.outbox);
    return result.value;
  }

  deliverTo(deliver: OutboxDelivery | undefined): void {
    this.deliver = deliver;
  }

  async delivered(): Promise<void> {
    while (this.deliveries.size > 0) await Promise.allSettled([...this.deliveries]);
  }

  /**
   * Hands a commit's outbox requests to the delivery, one after the other, without the caller
   * waiting: a delivered one's row is deleted, and one that was not is due at the sweep's next
   * pass.
   */
  private send(committed: readonly (OutboxRef & { request: OutboxRequest })[]): void {
    const deliver = this.deliver;
    if (!deliver) return;
    const run = (async () => {
      for (const { kind, id, request } of committed) {
        let sent: boolean | void = false;
        try {
          sent = await deliver(request);
        } catch (error) {
          this.onError(error);
        }
        const table = OUTBOX[kind];
        try {
          await inTenant(this.db, this.tenantId, async (db) => {
            if (sent === false)
              await db.update(table).set({ retryAt: sql`clock_timestamp()` }).where(eq(table.id, id));
            // A webhook delivery stays as the agent's delivery log; its sender marked it.
            else if (kind !== "webhook") await db.delete(table).where(eq(table.id, id));
          });
        } catch (error) {
          // The row stays as it was: the sweep sends it again, under the same key.
          this.onError(error);
        }
      }
    })();
    this.deliveries.add(run);
    void run.finally(() => this.deliveries.delete(run));
  }

  onCommit(listener: CommitListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  record(): RecordReader {
    return createPostgresRecordReader(this.sql, { tenantId: this.tenantId });
  }

  async health(): Promise<StoreHealth> {
    const expectedSchemaVersion = this.schemaVersion;
    if (this.closed)
      return { ok: false, schemaVersion: 0, expectedSchemaVersion };
    try {
      const schemaVersion = (await readSchemaVersion(this.db)) ?? 0;
      return {
        ok: schemaVersion === expectedSchemaVersion,
        schemaVersion,
        expectedSchemaVersion,
      };
    } catch {
      return { ok: false, schemaVersion: 0, expectedSchemaVersion };
    }
  }

  followSignals(
    onSignal: (signal: ControlSignal) => void,
    options?: FollowSignalsOptions,
  ): Promise<SignalFollower> {
    if (this.closed) throw new Error("SessionStore is closed");
    return followControlSignals(this.sql, this.db, this.tenantId, onSignal, options);
  }

  /**
   * Rejects new transactions and waits for running ones, and for the deliveries of committed
   * outbox requests. Does not end the pool.
   */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.inflight]);
    await this.delivered();
  }
}

// ---------------------------------------------------------------------------

interface SessionOwnershipRow {
  owner: string | null;
  epoch: number;
  ownerExpiresAt: Date | null;
}

function storedSession<T extends SessionDoc>(
  row: SessionOwnershipRow & { body: unknown },
): StoredSession<T> {
  return { ...(row.body as T), ...ownership(row) };
}

function ownership(row: SessionOwnershipRow): SessionOwnership {
  return {
    owner: row.owner,
    epoch: row.epoch,
    ownerExpiresAt: row.ownerExpiresAt?.toISOString() ?? null,
  };
}

function environmentOf(row: Omit<typeof workspaces.$inferSelect, "tenantId">): Environment {
  return {
    id: row.id,
    kind: row.kind,
    metadata: row.metadata as Record<string, string>,
    keep: row.keep,
    ...(row.sandboxAgent ? { sandboxAgent: row.sandboxAgent as SandboxAgent } : {}),
    ...(row.computer ? { computer: row.computer as Environment["computer"] } : {}),
    ...(row.steps ? { steps: row.steps as NonNullable<Environment["steps"]> } : {}),
    recipe: row.recipe as Environment["recipe"],
    applied: row.applied as Environment["applied"],
    version: row.version,
    appliedVersion: row.appliedVersion,
    ...(row.ownerUserId !== null ? { ownerUserId: row.ownerUserId } : {}),
    ...(row.sessionId !== null ? { sessionId: row.sessionId } : {}),
    lastUsedAt: new Date(row.lastUsedAt).toISOString(),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.diskOp ? { diskOp: row.diskOp as Environment["diskOp"] } : {}),
    ...(row.diskSeed ? { diskSeed: row.diskSeed as Environment["diskSeed"] } : {}),
    desiredState: row.desiredState,
    ...(row.k8sName !== null && row.desired !== null && row.observed !== null
      ? {
          pod: {
            k8sName: row.k8sName,
            volumeGen: row.volumeGen,
            desired: row.desired,
            observed: row.observed,
            ...(row.podUid !== null ? { podUid: row.podUid } : {}),
            hostEpoch: row.hostEpoch,
            ...(row.joinTokenHash !== null ? { joinTokenHash: row.joinTokenHash } : {}),
            rev: row.rev,
            ...(row.lastActiveAt ? { lastActiveAt: row.lastActiveAt.toISOString() } : {}),
            ...(row.startedAt ? { startedAt: row.startedAt.toISOString() } : {}),
            ...(row.reason !== null ? { reason: row.reason } : {}),
            ...(row.retiring !== null ? { retiring: row.retiring } : {}),
            ...(row.volumeId !== null ? { volumeId: row.volumeId } : {}),
            ...(row.imageDigest !== null ? { imageDigest: row.imageDigest } : {}),
            ...(row.drainedAt !== null ? { drainedAt: row.drainedAt } : {}),
            ...(row.keysHash !== null ? { keysHash: row.keysHash } : {}),
          },
        }
      : {}),
  };
}

function agentManifestOf(row: Omit<typeof agentManifests.$inferSelect, "tenantId">): AgentManifestRow {
  return {
    name: row.name,
    version: row.version,
    body: row.body as AgentManifestRow["body"],
    hash: row.hash,
    savedBy: row.savedBy as AgentManifestRow["savedBy"],
    createdAt: row.createdAt,
    ...(row.source === null || row.source === undefined ? {} : { source: row.source as AgentManifestSourceRecord }),
    ...(row.document === null || row.document === undefined ? {} : { document: row.document as AgentManifestV9 }),
  };
}

/** A pod patch as column values: ISO times become dates, `null` clears. */
function podColumns(patch: SandboxPodPatch): Partial<typeof workspaces.$inferInsert> {
  const date = (value: string | null | undefined) =>
    value === undefined ? undefined : value === null ? null : new Date(value);
  const columns: Partial<typeof workspaces.$inferInsert> = {
    k8sName: patch.k8sName,
    volumeGen: patch.volumeGen,
    desired: patch.desired,
    observed: patch.observed,
    podUid: patch.podUid,
    hostEpoch: patch.hostEpoch,
    joinTokenHash: patch.joinTokenHash,
    rev: patch.rev,
    lastActiveAt: date(patch.lastActiveAt),
    startedAt: date(patch.startedAt),
    reason: patch.reason,
    retiring: patch.retiring,
    volumeId: patch.volumeId,
    imageDigest: patch.imageDigest,
    drainedAt: patch.drainedAt,
    keysHash: patch.keysHash,
  };
  return Object.fromEntries(Object.entries(columns).filter(([, value]) => value !== undefined));
}

/** The time column a signing key's new state stamps. */
const SIGNING_KEY_STAMP: Partial<
  Record<SigningKeyRow["state"], "activatedAt" | "retiredAt" | "revokedAt">
> = {
  current: "activatedAt",
  previous: "retiredAt",
  revoked: "revokedAt",
};

/** The audit columns a row has (`ord` only orders them). */
const { ord: _ord, tenantId: _tenantId, ...AUDIT } = getTableColumns(vaultAudit);

const SESSION_TABLES = [
  sessions,
  commands,
  effects,
  links,
  wakes,
  sessionQueue,
  turns,
  a2aPushConfigs,
  a2aPushes,
];

/**
 * The outbox's tables, by the kind of request each holds. Their delivery columns (`id`,
 * `created_at`, `attempts`, `retry_at`, `parked_at`) are the same.
 */
const OUTBOX = {
  wake: wakes,
  sandbox: sandboxSignals as unknown as typeof wakes,
  push: a2aPushes as unknown as typeof wakes,
  webhook: webhookDeliveries as unknown as typeof wakes,
} as const satisfies Record<OutboxRef["kind"], unknown>;

/** A push outbox row as it is delivered. */
function outboxPush(row: { id: string; sessionId: string; taskId: string; configId: string; body: string }): OutboxPush {
  return { id: row.id, sessionId: row.sessionId, taskId: row.taskId, configId: row.configId, body: row.body };
}

/** A wake outbox row as it is delivered: its own dedupe key, or one made from the row id. */
function outboxWake(id: string, reason: WakeReason, dedupeKey: string | null): OutboxWake {
  return { reason, dedupeKey: dedupeKey ?? `wake:${id}` };
}

/** A sandbox signal outbox row as it is delivered: a reconcile is keyed by the row. */
function outboxSignal(
  id: string,
  row: { kind: string; timer: string | null; at: number | null },
): SandboxSignal {
  return row.kind === "arm"
    ? { kind: "arm", timer: row.timer as SandboxTimer, at: row.at! }
    : { kind: "reconcile", key: `signal:${id}` };
}

/** When an outbox row of `table` is due, after a grace of `graceMs` (the database's clock). */
function dueAt(table: typeof wakes, graceMs: number): SQL<number> {
  const grace = sql`make_interval(secs => ${Math.max(0, graceMs) / 1000})`;
  return sql<number>`coalesce(${table.retryAt}, ${table.createdAt} + ${grace})`;
}

/** Due rows of `table`, soonest first: their epoch seconds, to merge two tables' rows. */
const DUE = (table: typeof wakes, graceMs: number) => ({
  due: dueAt(table, graceMs),
  dueSeconds: sql<number>`extract(epoch from ${dueAt(table, graceMs)})::float8`,
});

/** The inserted row's `column` (`ON CONFLICT … DO UPDATE`). */
const excluded = (column: string): SQL => sql.raw(`excluded.${column}`);

class PostgresTx implements Tx {
  closed = false;
  readonly events: LiveEvent[] = [];
  readonly generations: number[] = [];
  /** The outbox requests this transaction wrote, delivered after it commits. */
  readonly outbox: (OutboxRef & { request: OutboxRequest })[] = [];
  /** What runs once this transaction has committed (`afterCommit`). */
  readonly committed: (() => void)[] = [];

  constructor(
    private readonly db: Transaction,
    private readonly tenantId: string,
    private readonly now: () => Date,
  ) {}

  private check(): void {
    if (this.closed) throw new Error("Tx used after its transaction ended");
  }

  // --- documents -----------------------------------------------------------

  async get<T = any>(table: DocTable, id: string): Promise<T | undefined> {
    this.check();
    if (table === "sessions") {
      const [row] = await this.sessions().where(eq(sessions.id, id));
      return row && (storedSession(row) as T);
    }
    const t = DOCUMENTS[table];
    const [row] = await this.db.select({ body: t.body }).from(t).where(eq(t.id, id));
    return row?.body as T | undefined;
  }

  async put(table: DocTable, id: string, body: unknown): Promise<void> {
    this.check();
    let value = body;
    if (table === "sessions" && body && typeof body === "object") {
      // Ownership is store-managed: never in the body.
      const { owner: _owner, epoch: _epoch, ownerExpiresAt: _expires, ...rest } =
        body as Record<string, unknown>;
      value = rest;
    }
    const t = DOCUMENTS[table];
    await this.db
      .insert(t)
      .values({ id, body: value })
      .onConflictDoUpdate({ target: [t.id, t.tenantId], set: { body: excluded("body") } });
  }

  async delete(table: DocTable, id: string): Promise<void> {
    this.check();
    // A session's record rows and log head stay: a session created again with this id
    // continues its log (per-session record deletion is deferred).
    const t = DOCUMENTS[table];
    await this.db.delete(t).where(eq(t.id, id));
  }

  private sessions() {
    return this.db.select(SESSION).from(sessions).$dynamic();
  }

  // --- ordering ------------------------------------------------------------

  async lockSession<T extends SessionDoc = SessionDoc>(
    id: string,
  ): Promise<StoredSession<T> | undefined> {
    this.check();
    const [row] = await this.sessions().where(eq(sessions.id, id)).for("update");
    return row && storedSession<T>(row);
  }

  async event<T extends EventType>(
    sessionId: string,
    turnId: string | null,
    type: T,
    payload: EventPayload<T>,
    writer?: EventWriter,
  ): Promise<SessionEventOf<T>> {
    this.check();
    const db = this.db;
    // The session row lock orders the session's events; the log head allocates under it.
    const [session] = await db
      .select({ epoch: sessions.epoch })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("update");
    if (!session) throw new Error(`Session ${sessionId} not found`);
    const { event, generation } = await appendEvent(postgresRecordWriter(db), {
      tenantId: this.tenantId,
      sessionId,
      turnId,
      epoch: session.epoch,
      time: this.now(),
      type,
      payload,
      ...(writer ? { writer } : {}),
      maxEntryBytes: await this.maxEntryBytes(),
    });
    // The turn index changes with the log, in this transaction (Host feature `turns`).
    await indexTurn(db, event);
    // An agent's webhooks are owed the lifecycle events, written with the event.
    this.outbox.push(...(await webhookStore.queueWebhooks(db, event)));
    this.events.push(event);
    this.generations.push(generation);
    return structuredClone(event);
  }

  // --- turn index ----------------------------------------------------------

  async turn(sessionId: string, turnId: string): Promise<TurnRow | undefined> {
    this.check();
    return turnRow(this.db, sessionId, turnId);
  }

  async turnOfQueuedMessage(sessionId: string, queuedMessageId: string): Promise<TurnRow | undefined> {
    this.check();
    return turnOfQueuedMessage(this.db, sessionId, queuedMessageId);
  }

  async listTurns(query: TurnListQuery): Promise<{ turns: TurnRow[]; total: number }> {
    this.check();
    return listTurns(this.db, query);
  }

  // --- wake outbox ---------------------------------------------------------

  async wake(sessionId: string, wake: Wake): Promise<void> {
    this.check();
    const id = randomUUID();
    await this.db.insert(wakes).values({
      id,
      sessionId,
      reason: wake.reason,
      dedupeKey: wake.dedupeKey ?? null,
    });
    this.outbox.push({
      kind: "wake",
      id,
      request: { kind: "wake", sessionId, wake: outboxWake(id, wake.reason, wake.dedupeKey ?? null) },
    });
  }

  async signalSandbox(sandboxId: string, signal: SandboxSignal): Promise<void> {
    this.check();
    const id = randomUUID();
    const row = {
      kind: signal.kind,
      timer: signal.kind === "arm" ? signal.timer : null,
      at: signal.kind === "arm" ? signal.at : null,
    };
    await this.db.insert(sandboxSignals).values({ id, sandboxId, ...row });
    this.outbox.push({
      kind: "sandbox",
      id,
      request: { kind: "sandbox", sandboxId, signal: outboxSignal(id, row) },
    });
  }

  async pendingOutbox(graceMs: number, limit: number): Promise<PendingRequest[]> {
    this.check();
    // Compared on the database's clock, which wrote `created_at` and `retry_at`.
    const now = sql`clock_timestamp()`;
    const wake = DUE(wakes, graceMs);
    const signal = DUE(OUTBOX.sandbox, graceMs);
    const wakeRows = await this.db
      .select({ ...rowOf(wakes), dueSeconds: wake.dueSeconds })
      .from(wakes)
      .where(and(isNull(wakes.parkedAt), lte(wake.due, now)))
      .orderBy(wake.due, wakes.id)
      .limit(limit);
    const signalRows = await this.db
      .select({ ...rowOf(sandboxSignals), dueSeconds: signal.dueSeconds })
      .from(sandboxSignals)
      .where(and(isNull(sandboxSignals.parkedAt), lte(signal.due, now)))
      .orderBy(signal.due, sandboxSignals.id)
      .limit(limit);
    const rows: (PendingRequest & { due: number })[] = [
      ...wakeRows.map((row) => ({
        kind: "wake" as const,
        id: row.id,
        request: {
          kind: "wake" as const,
          sessionId: row.sessionId,
          wake: outboxWake(row.id, row.reason as WakeReason, row.dedupeKey),
        },
        createdAt: row.createdAt.toISOString(),
        attempts: row.attempts,
        due: row.dueSeconds,
      })),
      ...signalRows.map((row) => ({
        kind: "sandbox" as const,
        id: row.id,
        request: { kind: "sandbox" as const, sandboxId: row.sandboxId, signal: outboxSignal(row.id, row) },
        createdAt: row.createdAt.toISOString(),
        attempts: row.attempts,
        due: row.dueSeconds,
      })),
    ];
    const push = DUE(OUTBOX.push, graceMs);
    const pushRows = await this.db
      .select({ ...rowOf(a2aPushes), dueSeconds: push.dueSeconds })
      .from(a2aPushes)
      .where(and(isNull(a2aPushes.parkedAt), lte(push.due, now)))
      .orderBy(push.due, a2aPushes.id)
      .limit(limit);
    rows.push(
      ...pushRows.map((row) => ({
        kind: "push" as const,
        id: row.id,
        request: { kind: "push" as const, push: outboxPush(row) },
        createdAt: row.createdAt.toISOString(),
        attempts: row.attempts,
        due: row.dueSeconds,
      })),
    );
    const hook = DUE(OUTBOX.webhook, graceMs);
    const hookRows = await this.db
      .select({ ...rowOf(webhookDeliveries), dueSeconds: hook.dueSeconds })
      .from(webhookDeliveries)
      .where(and(isNull(webhookDeliveries.parkedAt), isNull(webhookDeliveries.deliveredAt), lte(hook.due, now)))
      .orderBy(hook.due, webhookDeliveries.id)
      .limit(limit);
    rows.push(
      ...hookRows.map((row) => ({
        kind: "webhook" as const,
        id: row.id,
        request: {
          kind: "webhook" as const,
          webhook: {
            id: row.id,
            webhookId: row.webhookId,
            agentId: row.agentId,
            sessionId: row.sessionId,
            event: row.event,
            body: row.body,
          },
        },
        createdAt: row.createdAt.toISOString(),
        attempts: row.attempts,
        due: row.dueSeconds,
      })),
    );
    rows.sort((a, b) => a.due - b.due || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return rows.slice(0, limit).map(({ due: _due, ...row }) => row);
  }

  async deleteOutbox(rows: readonly OutboxRef[]): Promise<void> {
    this.check();
    for (const kind of ["wake", "sandbox", "push"] as const) {
      const ids = rows.filter((row) => row.kind === kind).map((row) => row.id);
      if (ids.length > 0) await this.db.delete(OUTBOX[kind]).where(inArray(OUTBOX[kind].id, ids));
    }
  }

  async failOutbox(row: OutboxRef, retry: { retryInMs: number; park: boolean }): Promise<void> {
    this.check();
    const table = OUTBOX[row.kind];
    const secs = Math.max(0, retry.retryInMs) / 1000;
    await this.db
      .update(table)
      .set({
        attempts: sql`${table.attempts} + 1`,
        retryAt: sql`clock_timestamp() + make_interval(secs => ${secs})`,
        ...(retry.park ? { parkedAt: sql`clock_timestamp()` } : {}),
      })
      .where(eq(table.id, row.id));
  }

  // --- deletion outbox ----------------------------------------------------

  async queueDeletions(items: readonly DeletionItem[]): Promise<void> {
    this.check();
    if (items.length === 0) return;
    await this.db
      .insert(deletions)
      .values(
        items.map((item) => ({
          kind: item.kind,
          key: item.key,
          afterLsn: item.kind === "stream" ? sql`pg_current_wal_insert_lsn()::text` : null,
        })),
      )
      .onConflictDoNothing();
  }

  async dueDeletions(options: {
    limit: number;
    relaySlot: string;
    keys?: readonly DeletionItem[];
  }): Promise<DeletionRow[]> {
    this.check();
    const keys = options.keys;
    if (keys !== undefined && keys.length === 0) return [];
    // The relay's slot on this database: another database's slot of the same name is not ours.
    const confirmed = sql`(SELECT confirmed_flush_lsn FROM pg_replication_slots
      WHERE slot_name = ${options.relaySlot} AND database = current_database())`;
    const rows = await this.db
      .select(rowOf(deletions))
      .from(deletions)
      .where(
        and(
          lte(deletions.dueAt, sql`now()`),
          or(
            isNull(deletions.afterLsn),
            sql`NOT EXISTS ${confirmed}`,
            sql`${confirmed} >= ${deletions.afterLsn}::pg_lsn`,
          ),
          keys === undefined
            ? undefined
            : or(...keys.map((item) => and(eq(deletions.kind, item.kind), eq(deletions.key, item.key)))),
        ),
      )
      .orderBy(deletions.dueAt, deletions.kind, deletions.key)
      .limit(options.limit);
    return rows;
  }

  async deletionDone(item: DeletionItem): Promise<void> {
    this.check();
    await this.db.delete(deletions).where(and(eq(deletions.kind, item.kind), eq(deletions.key, item.key)));
  }

  async deletionFailed(item: DeletionItem, error: string, retryInMs: number): Promise<void> {
    this.check();
    const secs = Math.max(0, retryInMs) / 1000;
    await this.db
      .update(deletions)
      .set({
        attempts: sql`${deletions.attempts} + 1`,
        lastError: error,
        dueAt: sql`clock_timestamp() + make_interval(secs => ${secs})`,
      })
      .where(and(eq(deletions.kind, item.kind), eq(deletions.key, item.key)));
  }

  async deletionQueued(item: DeletionItem): Promise<boolean> {
    this.check();
    const [row] = await this.db
      .select({ key: deletions.key })
      .from(deletions)
      .where(and(eq(deletions.kind, item.kind), eq(deletions.key, item.key)));
    return row !== undefined;
  }

  // --- A2A push (Host feature `a2a-profile-v2`) ---------------------------------

  async putPushConfig(
    row: Omit<A2aPushConfigRow, "createdAt" | "doneAt"> & { doneAt?: Date | null },
  ): Promise<void> {
    this.check();
    const { sessionId: _s, taskId: _t, configId: _c, ...set } = row;
    await this.db
      .insert(a2aPushConfigs)
      .values({ ...row, doneAt: row.doneAt ?? null })
      .onConflictDoUpdate({
        target: [a2aPushConfigs.sessionId, a2aPushConfigs.taskId, a2aPushConfigs.configId, a2aPushConfigs.tenantId],
        set: { ...set, doneAt: row.doneAt ?? null, createdAt: sql`clock_timestamp()` },
      });
  }

  async pushConfig(sessionId: string, taskId: string, configId: string): Promise<A2aPushConfigRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(a2aPushConfigs))
      .from(a2aPushConfigs)
      .where(
        and(
          eq(a2aPushConfigs.sessionId, sessionId),
          eq(a2aPushConfigs.taskId, taskId),
          eq(a2aPushConfigs.configId, configId),
        ),
      );
    return row;
  }

  async pushConfigs(
    sessionId: string,
    taskId: string,
    options: { after?: string; limit?: number } = {},
  ): Promise<A2aPushConfigRow[]> {
    this.check();
    const query = this.db
      .select(rowOf(a2aPushConfigs))
      .from(a2aPushConfigs)
      .where(
        and(
          eq(a2aPushConfigs.sessionId, sessionId),
          eq(a2aPushConfigs.taskId, taskId),
          options.after === undefined ? undefined : gt(a2aPushConfigs.configId, options.after),
        ),
      )
      .orderBy(a2aPushConfigs.configId)
      .$dynamic();
    return options.limit === undefined ? query : query.limit(options.limit);
  }

  async deletePushConfig(sessionId: string, taskId: string, configId: string): Promise<boolean> {
    this.check();
    const deleted = await this.db
      .delete(a2aPushConfigs)
      .where(
        and(
          eq(a2aPushConfigs.sessionId, sessionId),
          eq(a2aPushConfigs.taskId, taskId),
          eq(a2aPushConfigs.configId, configId),
        ),
      )
      .returning({ id: a2aPushConfigs.configId });
    return deleted.length > 0;
  }

  async activePushConfigs(sessionId: string, options: { lock?: boolean } = {}): Promise<A2aPushConfigRow[]> {
    this.check();
    const query = this.db
      .select(rowOf(a2aPushConfigs))
      .from(a2aPushConfigs)
      .where(and(eq(a2aPushConfigs.sessionId, sessionId), isNull(a2aPushConfigs.doneAt)))
      .orderBy(a2aPushConfigs.taskId, a2aPushConfigs.configId)
      .$dynamic();
    return options.lock ? query.for("update") : query;
  }

  async pushSessions(limit: number, after?: string): Promise<string[]> {
    this.check();
    const rows = await this.db
      .selectDistinct({ sessionId: a2aPushConfigs.sessionId })
      .from(a2aPushConfigs)
      .where(
        and(
          isNull(a2aPushConfigs.doneAt),
          after === undefined ? undefined : gt(a2aPushConfigs.sessionId, after),
        ),
      )
      .orderBy(a2aPushConfigs.sessionId)
      .limit(limit);
    return rows.map((row) => row.sessionId);
  }

  async advancePushConfig(
    key: { sessionId: string; taskId: string; configId: string },
    change: { turnId: string; nextSeq: number; traceId: string | null; done: boolean },
  ): Promise<void> {
    this.check();
    await this.db
      .update(a2aPushConfigs)
      .set({
        turnId: change.turnId,
        nextSeq: change.nextSeq,
        traceId: change.traceId,
        ...(change.done ? { doneAt: sql`clock_timestamp()` } : {}),
      })
      .where(
        and(
          eq(a2aPushConfigs.sessionId, key.sessionId),
          eq(a2aPushConfigs.taskId, key.taskId),
          eq(a2aPushConfigs.configId, key.configId),
        ),
      );
  }

  async prunePushConfigs(before: Date): Promise<number> {
    this.check();
    const deleted = await this.db
      .delete(a2aPushConfigs)
      .where(lt(a2aPushConfigs.doneAt, before))
      .returning({ id: a2aPushConfigs.configId });
    return deleted.length;
  }

  async enqueuePush(push: Omit<OutboxPush, "id">): Promise<void> {
    this.check();
    const id = `push_${randomUUID()}`;
    await this.db.insert(a2aPushes).values({ id, ...push });
    this.outbox.push({ kind: "push", id, request: { kind: "push", push: { id, ...push } } });
  }

  // --- agent webhooks --------------------------------------------------------

  async agentWebhooks(agentId: string): Promise<AgentWebhookRow[]> {
    this.check();
    return webhookStore.listAgentWebhooks(this.db, agentId);
  }

  async agentWebhook(agentId: string, id: string): Promise<AgentWebhookRow | undefined> {
    this.check();
    return webhookStore.getAgentWebhook(this.db, agentId, id);
  }

  async webhookById(id: string): Promise<AgentWebhookRow | undefined> {
    this.check();
    return webhookStore.webhookById(this.db, id);
  }

  async insertAgentWebhook(row: Omit<AgentWebhookRow, "createdAt">): Promise<AgentWebhookRow> {
    this.check();
    return webhookStore.insertAgentWebhook(this.db, row);
  }

  async deleteAgentWebhook(agentId: string, id: string): Promise<boolean> {
    this.check();
    return webhookStore.deleteAgentWebhook(this.db, agentId, id);
  }

  async enqueueTestWebhook(webhook: { id: string; agentId: string }): Promise<string> {
    this.check();
    const queued = await webhookStore.queueTestWebhook(this.db, webhook, this.now());
    this.outbox.push(queued);
    return queued.id;
  }

  async recordWebhookAttempt(id: string, result: WebhookAttempt): Promise<void> {
    this.check();
    await webhookStore.recordWebhookAttempt(this.db, id, result);
  }

  async webhookDelivery(agentId: string, id: string): Promise<(WebhookDeliveryRow & { body: string }) | undefined> {
    this.check();
    return webhookStore.getWebhookDelivery(this.db, agentId, id);
  }

  async webhookDeliveries(agentId: string, options: { webhookId?: string; limit: number }): Promise<WebhookDeliveryRow[]> {
    this.check();
    return webhookStore.listWebhookDeliveries(this.db, agentId, options);
  }

  async pruneWebhookDeliveries(before: Date): Promise<number> {
    this.check();
    return webhookStore.pruneWebhookDeliveries(this.db, before);
  }

  // --- ownership -----------------------------------------------------------

  async takeOwnership(
    sessionId: string,
    claim: { owner: string; now: Date; leaseMs: number },
  ): Promise<TakeOwnership> {
    this.check();
    const [row] = await this.sessions().where(eq(sessions.id, sessionId)).for("update");
    if (!row) return { status: "missing" };
    const previous = ownership(row);
    if (
      previous.owner !== null &&
      previous.ownerExpiresAt !== null &&
      Date.parse(previous.ownerExpiresAt) > claim.now.getTime()
    )
      return {
        status: "busy",
        owner: previous.owner,
        ownerExpiresAt: previous.ownerExpiresAt,
      };
    const [updated] = await this.db
      .update(sessions)
      .set({
        owner: claim.owner,
        epoch: sql`${sessions.epoch} + 1`,
        ownerExpiresAt: new Date(claim.now.getTime() + claim.leaseMs),
      })
      .where(eq(sessions.id, sessionId))
      .returning({ epoch: sessions.epoch });
    return {
      status: "owned",
      epoch: updated!.epoch,
      takeover: previous.owner !== null,
      previous,
    };
  }

  async renewOwnership(
    sessionId: string,
    owner: string,
    epoch: number,
    until: Date,
  ): Promise<boolean> {
    this.check();
    const result = await this.db
      .update(sessions)
      .set({ ownerExpiresAt: until })
      .where(and(eq(sessions.id, sessionId), eq(sessions.owner, owner), eq(sessions.epoch, epoch)));
    return result.count > 0;
  }

  async releaseOwnership(
    sessionId: string,
    owner: string,
    epoch: number,
  ): Promise<boolean> {
    this.check();
    const result = await this.db
      .update(sessions)
      .set({ owner: null, ownerExpiresAt: null })
      .where(and(eq(sessions.id, sessionId), eq(sessions.owner, owner), eq(sessions.epoch, epoch)));
    return result.count > 0;
  }

  async assertEpoch<T extends SessionDoc = SessionDoc>(
    sessionId: string,
    epoch: number,
  ): Promise<StoredSession<T>> {
    const session = await this.lockSession<T>(sessionId);
    if (!session) throw new OwnershipLostError(sessionId, epoch, undefined);
    if (session.epoch !== epoch)
      throw new OwnershipLostError(sessionId, epoch, session.epoch);
    return session;
  }

  async runState(sessionId: string): Promise<SessionRunState | undefined> {
    this.check();
    const [row] = await this.db
      .select({
        epoch: sessions.epoch,
        status: sessions.status,
        activeTurnId: sql<string | null>`nylorun.doc(${sessions.body})->>'activeTurnId'`,
      })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return row && { epoch: row.epoch, status: row.status ?? "", activeTurnId: row.activeTurnId ?? null };
  }

  // --- typed queries -------------------------------------------------------

  async sessionsWithStatus<T extends SessionDoc = SessionDoc>(
    statuses: readonly string[],
  ): Promise<StoredSession<T>[]> {
    this.check();
    const rows = await this.sessions()
      .where(inArray(sessions.status, statuses))
      .orderBy(sessions.id);
    return rows.map((row) => storedSession<T>(row));
  }

  async orphanedSessions<T extends SessionDoc = SessionDoc>(
    now: Date,
    limit: number,
    after?: string,
  ): Promise<StoredSession<T>[]> {
    this.check();
    const rows = await this.sessions()
      .where(
        and(
          inArray(sessions.status, OPEN_SESSION),
          or(
            isNull(sessions.owner),
            isNull(sessions.ownerExpiresAt),
            lte(sessions.ownerExpiresAt, now),
          ),
          after === undefined ? undefined : gt(sessions.id, after),
        ),
      )
      .orderBy(sessions.id)
      .limit(limit);
    return rows.map((row) => storedSession<T>(row));
  }

  async listSessions<T extends SessionDoc = SessionDoc>(
    filter: { agentId?: string; ownerUserId?: string } = {},
  ): Promise<StoredSession<T>[]> {
    this.check();
    const rows = await this.sessions()
      .where(
        and(
          filter.agentId === undefined ? undefined : eq(sessions.agentId, filter.agentId),
          filter.ownerUserId === undefined
            ? undefined
            : eq(sessions.ownerUserId, filter.ownerUserId),
        ),
      )
      .orderBy(sessions.id);
    return rows.map((row) => storedSession<T>(row));
  }

  private async bodies<T>(table: DocumentTable): Promise<T[]> {
    const rows = await this.db.select({ body: table.body }).from(table).orderBy(table.id);
    return rows.map((row) => row.body as T);
  }

  async listSandboxes<T extends SandboxDoc = SandboxDoc>(): Promise<T[]> {
    this.check();
    return this.bodies<T>(sandboxes);
  }

  // --- Agents ----------------------------------------------------------------

  async environment(
    id: string,
    options: { lock?: boolean } = {},
  ): Promise<Environment | undefined> {
    this.check();
    const query = this.db.select(rowOf(workspaces)).from(workspaces).where(eq(workspaces.id, id));
    const [row] = options.lock ? await query.for("update") : await query;
    return row && environmentOf(row);
  }

  async createEnvironment(
    row: Environment,
    limit: number,
  ): Promise<"created" | "exists" | "limit"> {
    this.check();
    // Every create takes this lock, so two never both see room for one more.
    await this.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('nylorun.workspaces'))`);
    const [found] = await this.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, row.id));
    if (found) return "exists";
    const [counted] = await this.db.select({ n: count() }).from(workspaces);
    if ((counted?.n ?? 0) >= limit) return "limit";
    const { pod, ownerUserId, sessionId, diskOp, diskSeed, sandboxAgent, computer, steps, ...environment } = row;
    await this.db.insert(workspaces).values({
      ...environment,
      sandboxAgent: sandboxAgent ?? null,
      computer: computer ?? null,
      steps: steps && steps.length > 0 ? steps : null,
      ownerUserId: ownerUserId ?? null,
      sessionId: sessionId ?? null,
      diskOp: diskOp ?? null,
      diskSeed: diskSeed ?? null,
      ...(pod ? podColumns(pod) : {}),
    });
    return "created";
  }

  async updateEnvironment(
    id: string,
    patch: {
      kind?: Environment["kind"];
      metadata?: Record<string, string>;
      keep?: boolean;
      computer?: Environment["computer"] | null;
      steps?: Environment["steps"];
      recipe?: Environment["recipe"];
      version?: number;
      applied?: Environment["applied"];
      appliedVersion?: number;
      sandboxAgent?: Environment["sandboxAgent"];
      ownerUserId?: string | null;
      lastUsedAt?: string;
      diskOp?: Environment["diskOp"] | null;
      diskSeed?: Environment["diskSeed"] | null;
    },
    updatedAt: string,
  ): Promise<void> {
    this.check();
    const columns = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    await this.db
      .update(workspaces)
      .set({ ...columns, updatedAt })
      .where(eq(workspaces.id, id));
  }

  async updateEnvironmentPod(id: string, patch: SandboxPodPatch, updatedAt: string): Promise<void> {
    this.check();
    await this.db
      .update(workspaces)
      .set({ ...podColumns(patch), updatedAt })
      .where(eq(workspaces.id, id));
  }

  async deleteEnvironment(id: string): Promise<void> {
    this.check();
    // Its vault and credentials go with it (ON DELETE CASCADE).
    await this.db.delete(workspaces).where(eq(workspaces.id, id));
  }

  async listEnvironments(
    filter: { metadata?: Record<string, string>; keep?: boolean } = {},
  ): Promise<Environment[]> {
    this.check();
    const metadata = filter.metadata;
    const rows = await this.db
      .select(rowOf(workspaces))
      .from(workspaces)
      .where(
        and(
          metadata === undefined || Object.keys(metadata).length === 0
            ? undefined
            : sql`nylorun.doc(${workspaces.metadata}) @> ${toJson(metadata)}::jsonb`,
          filter.keep === undefined ? undefined : eq(workspaces.keep, filter.keep),
        ),
      )
      .orderBy(workspaces.id);
    return rows.map(environmentOf);
  }

  // --- Agent manifests (protocol 16) ---------------------------------------------

  async lockAgentManifest(name: string): Promise<void> {
    this.check();
    await this.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`nylorun.agent_manifests:${name}`}))`);
  }

  async agentManifest(name: string, version?: number): Promise<AgentManifestRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(agentManifests))
      .from(agentManifests)
      .where(
        version === undefined
          ? eq(agentManifests.name, name)
          : and(eq(agentManifests.name, name), eq(agentManifests.version, version)),
      )
      .orderBy(desc(agentManifests.version))
      .limit(1);
    return row && agentManifestOf(row);
  }

  async insertAgentManifest(row: AgentManifestRow): Promise<void> {
    this.check();
    await this.db.insert(agentManifests).values(row);
  }

  async listAgentManifests(): Promise<AgentManifestRow[]> {
    this.check();
    const rows = await this.db
      .selectDistinctOn([agentManifests.name])
      .from(agentManifests)
      .orderBy(agentManifests.name, desc(agentManifests.version));
    return rows.map(agentManifestOf);
  }

  async agentManifestVersions(name: string): Promise<AgentManifestRow[]> {
    this.check();
    const rows = await this.db
      .select(rowOf(agentManifests))
      .from(agentManifests)
      .where(eq(agentManifests.name, name))
      .orderBy(desc(agentManifests.version));
    return rows.map(agentManifestOf);
  }

  async deleteAgentManifest(name: string): Promise<number> {
    this.check();
    const deleted = await this.db
      .delete(agentManifests)
      .where(eq(agentManifests.name, name))
      .returning({ version: agentManifests.version });
    return deleted.length;
  }

  async sessionsOfAgent(name: string): Promise<Map<number, number>> {
    this.check();
    const version = sql<string>`nylorun.doc(${sessions.body})->'definition'->>'version'`;
    const rows = await this.db
      .select({ version, n: count() })
      .from(sessions)
      .where(eq(sessions.manifestName, name))
      .groupBy(version);
    return new Map(rows.filter((row) => row.version !== null).map((row) => [Number(row.version), row.n]));
  }

  async sessionsOnEnvironment<T extends SessionDoc = SessionDoc>(
    environmentId: string,
  ): Promise<StoredSession<T>[]> {
    this.check();
    const rows = await this.sessions()
      .where(eq(sessions.environmentId, environmentId))
      .orderBy(sessions.id);
    return rows.map((row) => storedSession<T>(row));
  }

  async sessionsInWorkspace<T extends SessionDoc = SessionDoc>(
    workspaceId: string,
  ): Promise<StoredSession<T>[]> {
    this.check();
    const rows = await this.sessions()
      .where(eq(sessions.workspaceId, workspaceId))
      .orderBy(sessions.id);
    return rows.map((row) => storedSession<T>(row));
  }

  async agentEvent<T extends AgentEventType>(
    agentId: string,
    type: T,
    payload: AgentEventPayload<T>,
  ): Promise<AgentEvent> {
    this.check();
    return appendAgentEvent(postgresAgentRecordWriter(this.db), {
      tenantId: this.tenantId,
      agentId,
      time: this.now(),
      type,
      payload,
      maxEntryBytes: await this.maxEntryBytes(),
    });
  }

  async sandboxRecord<T extends SandboxRecordType>(
    sandboxId: string,
    type: T,
    payload: SandboxRecordPayload<T>,
  ): Promise<SandboxRecord> {
    this.check();
    return appendSandboxRecord(postgresAgentRecordWriter(this.db), {
      tenantId: this.tenantId,
      sandboxId,
      time: this.now(),
      type,
      payload,
      maxEntryBytes: await this.maxEntryBytes(),
    });
  }

  async sandboxSessions(sandboxIds: readonly string[]): Promise<Map<string, string>> {
    this.check();
    const owners = new Map<string, string>();
    if (sandboxIds.length === 0) return owners;
    const rows = await this.db
      .select({ id: workspaces.id, sessionId: workspaces.sessionId })
      .from(workspaces)
      .where(inArray(workspaces.id, [...sandboxIds]));
    for (const row of rows) if (row.sessionId !== null) owners.set(row.id, row.sessionId);
    const rest = sandboxIds.filter((id) => !owners.has(id));
    if (rest.length === 0) return owners;
    // The first session attached to it: the one that made it for itself.
    const attached = await this.db
      .selectDistinctOn([workspaceEvents.workspaceId], { id: workspaceEvents.workspaceId, body: workspaceEvents.body })
      .from(workspaceEvents)
      .where(and(inArray(workspaceEvents.workspaceId, rest), eq(workspaceEvents.type, "agent.attached")))
      .orderBy(workspaceEvents.workspaceId, workspaceEvents.seq);
    for (const row of attached) {
      const sessionId = (row.body as { payload?: { sessionId?: unknown } }).payload?.sessionId;
      if (typeof sessionId === "string") owners.set(row.id, sessionId);
    }
    return owners;
  }

  /** The Tenant's Runtime limit `recordEntryBytes`, read in this transaction for each write. */
  private async maxEntryBytes(): Promise<number> {
    return (await readRuntimeLimits(this)).recordEntryBytes;
  }

  async agentEvents(agentId: string, options: AgentEventsQuery = {}): Promise<AgentEvent[]> {
    this.check();
    const query = this.db
      .select({ body: workspaceEvents.body })
      .from(workspaceEvents)
      .where(
        and(
          eq(workspaceEvents.workspaceId, agentId),
          options.fromSeq === undefined ? undefined : gte(workspaceEvents.seq, options.fromSeq),
          options.types === undefined ? undefined : inArray(workspaceEvents.type, [...options.types]),
          options.since === undefined ? undefined : gte(workspaceEvents.committedAt, options.since),
          options.until === undefined ? undefined : lt(workspaceEvents.committedAt, options.until),
        ),
      )
      .orderBy(workspaceEvents.seq)
      .$dynamic();
    const rows = await (options.limit === undefined ? query : query.limit(options.limit));
    return rows.map((row) => row.body as AgentEvent);
  }

  async tenantEvent<T extends TenantEventType>(
    type: T,
    payload: TenantEventPayload<T>,
    by: TenantEventActor,
  ): Promise<TenantEvent> {
    this.check();
    return appendTenantEvent(postgresTenantRecordWriter(this.db), {
      time: this.now(),
      type,
      payload,
      source: by.source,
      principal: by.principal,
    });
  }

  async tenantEvents(options: TenantEventsQuery): Promise<TenantEvent[]> {
    this.check();
    const rows = await this.db
      .select(rowOf(tenantEvents))
      .from(tenantEvents)
      .where(
        and(
          options.beforeSeq === undefined ? undefined : lt(tenantEvents.seq, options.beforeSeq),
          options.types === undefined ? undefined : inArray(tenantEvents.type, [...options.types]),
          options.since === undefined ? undefined : gte(tenantEvents.at, options.since),
          options.until === undefined ? undefined : lt(tenantEvents.at, options.until),
        ),
      )
      .orderBy(desc(tenantEvents.seq))
      .limit(options.limit);
    return rows.map(
      (row): TenantEvent => ({
        schema: TENANT_EVENT_SCHEMA,
        seq: row.seq,
        time: new Date(row.at).toISOString(),
        type: row.type as TenantEventType,
        source: row.source as TenantEvent["source"],
        principal: row.principal,
        payload: row.payload as Record<string, unknown>,
      }),
    );
  }

  private async effectBodies<T>(where: SQL | undefined): Promise<T[]> {
    const rows = await this.db
      .select({ body: effects.body })
      .from(effects)
      .where(where)
      .orderBy(effects.id);
    return rows.map((row) => row.body as T);
  }

  async invokingEffects<T extends EffectDoc = EffectDoc>(
    sessionId: string,
  ): Promise<T[]> {
    return this.effectsForSession<T>(sessionId, { statuses: ["invoking"] });
  }

  async effectsForSession<T extends EffectDoc = EffectDoc>(
    sessionId: string,
    filter: SessionEffectFilter = {},
  ): Promise<T[]> {
    this.check();
    return this.effectBodies<T>(
      and(
        eq(effects.sessionId, sessionId),
        filter.turnId === undefined ? undefined : eq(effects.turnId, filter.turnId),
        filter.statuses === undefined ? undefined : inArray(effects.status, filter.statuses),
      ),
    );
  }

  async effectsForTurn<T extends EffectDoc = EffectDoc>(
    sessionId: string,
    turnId: string,
    statuses?: readonly string[],
  ): Promise<T[]> {
    return this.effectsForSession<T>(sessionId, { turnId, statuses });
  }

  async effectsWithStatus<T extends EffectDoc = EffectDoc>(
    statuses: readonly string[],
    filter: { kinds?: readonly EffectKind[] } = {},
  ): Promise<T[]> {
    this.check();
    return this.effectBodies<T>(
      and(
        inArray(effects.status, statuses),
        filter.kinds === undefined ? undefined : inArray(effects.kind, filter.kinds),
      ),
    );
  }

  async deleteSessionRows(id: string): Promise<boolean> {
    this.check();
    const db = this.db;
    const deleted = await db.delete(sessions).where(eq(sessions.id, id)).returning({ id: sessions.id });
    // A command's key is the JSON array `[sessionId, idempotencyKey]` (`commandKey`).
    await db.delete(commands).where(sql`starts_with(${commands.id}, ${`${JSON.stringify([id]).slice(0, -1)},`})`);
    await db.delete(effects).where(eq(effects.sessionId, id));
    await db.delete(links).where(eq(links.id, id));
    await db.delete(wakes).where(eq(wakes.sessionId, id));
    await db.delete(agentTriggers).where(and(eq(agentTriggers.kind, "wake"), eq(agentTriggers.triggerId, `wake:${id}`)));
    await db.delete(sessionQueue).where(eq(sessionQueue.sessionId, id));
    await db.delete(turns).where(eq(turns.sessionId, id));
    await db.delete(a2aPushes).where(eq(a2aPushes.sessionId, id));
    await db.delete(a2aPushConfigs).where(eq(a2aPushConfigs.sessionId, id));
    // Its turn ends stay for the turn-end export, so a meter that reads after the delete still
    // has them; the sweep prunes them after `sweep.turnEndRetentionMs` (`pruneTurnEnds`).
    await db
      .delete(sessionEvents)
      .where(
        and(
          eq(sessionEvents.sessionId, id),
          or(isNull(sessionEvents.txid), sql`${sessionEvents.type} NOT IN ('turn.completed', 'turn.failed', 'turn.cancelled')`),
        ),
      );
    await db.delete(sessionLogHeads).where(eq(sessionLogHeads.sessionId, id));
    return deleted.length > 0;
  }

  async turnsRefused(): Promise<string | null> {
    this.check();
    const [row] = await this.db.select({ reason: tenant.turnsRefused }).from(tenant);
    return row?.reason ?? null;
  }

  async pruneTurnEnds(before: Date, limit: number): Promise<number> {
    this.check();
    const rows = await this.db.execute<{ session_id: string }>(sql`
      DELETE FROM ${sessionEvents} WHERE ctid IN (
        SELECT e.ctid FROM ${sessionEvents} e
        WHERE e.txid IS NOT NULL AND e.type IN ('turn.completed', 'turn.failed', 'turn.cancelled')
          AND e.committed_at < ${before.toISOString()}
          AND NOT EXISTS (SELECT 1 FROM ${sessions} s WHERE s.id = e.session_id)
        LIMIT ${limit})
      RETURNING session_id`);
    return rows.length;
  }

  async linkedSessions<S extends SessionDoc = SessionDoc>(
    workflowSessionId: string,
  ): Promise<LinkedSession<S>[]> {
    this.check();
    const rows = await this.db
      .select({ id: links.id, link: links.body, ...SESSION })
      .from(links)
      .innerJoin(sessions, eq(sessions.id, links.id))
      .where(eq(links.workflowSessionId, workflowSessionId))
      .orderBy(links.id);
    return rows.map((row) => ({
      agentSessionId: row.id,
      link: row.link as LinkDoc,
      session: storedSession<S>(row),
    }));
  }

  async counts(): Promise<StoreCounts> {
    this.check();
    const [row] = await this.db.execute<{
      sessions: number;
      running: number;
      uncertain: number;
      sandboxes: number;
      manifests: number;
    }>(sql`
      SELECT
        (SELECT count(*) FROM ${sessions})::int AS sessions,
        (SELECT count(*) FROM ${sessions}
          WHERE ${sessions.status} IN ('running', 'runnable'))::int AS running,
        (SELECT count(*) FROM ${effects} WHERE ${effects.status} = 'uncertain')::int AS uncertain,
        (SELECT count(*) FROM ${sandboxes})::int AS sandboxes,
        (SELECT count(*) FROM ${agentManifests})::int AS manifests`);
    return {
      sessions: row!.sessions,
      runningSessions: row!.running,
      uncertainEffects: row!.uncertain,
      sandboxes: row!.sandboxes,
      agentManifests: row!.manifests,
    };
  }

  // --- control bus ---------------------------------------------------

  async signal(signal: ControlSignal): Promise<void> {
    this.check();
    await writeSignal(this.db, signal);
  }

  afterCommit(listener: () => void): void {
    this.check();
    this.committed.push(listener);
  }

  async pruneSignals(before: Date): Promise<number> {
    this.check();
    return pruneSignals(this.db, before);
  }

  // --- basin generations --------------------------------------------------

  async basinGenerations(): Promise<BasinGenerations> {
    this.check();
    const [row] = await this.db
      .select({ current: tenant.basinGeneration, retired: tenant.retiredGenerations })
      .from(tenant);
    // A database whose Tenant row is not written yet is at generation 0.
    return row ?? { current: 0, retired: [] };
  }

  async forgetRetiredGeneration(generation: number): Promise<void> {
    this.check();
    await this.db.update(tenant).set({
      retiredGenerations: sql`array_remove(${tenant.retiredGenerations}, ${generation}::int)`,
    });
  }

  // --- principals ----------------------------------------------------------

  async insertPrincipal(row: PrincipalRow): Promise<void> {
    this.check();
    await this.db.insert(principals).values(row);
  }

  async principalByTokenHash(
    tokenHash: string,
  ): Promise<PrincipalRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(principals))
      .from(principals)
      .where(eq(principals.tokenHash, tokenHash));
    return row;
  }

  async principalById(id: string): Promise<PrincipalRow | undefined> {
    this.check();
    const [row] = await this.db.select(rowOf(principals)).from(principals).where(eq(principals.id, id));
    return row;
  }

  async listPrincipals(): Promise<PrincipalRow[]> {
    this.check();
    return await this.db.select(rowOf(principals)).from(principals).orderBy(principals.id);
  }

  async putPrincipal(
    id: string,
    tokenHash: string,
    createdAt: string,
    role: KeyRole = "application",
  ): Promise<PrincipalRow> {
    this.check();
    const [row] = await this.db
      .insert(principals)
      .values({ id, role, tokenHash, idempotencyKey: null, createdAt })
      .onConflictDoUpdate({
        target: [principals.id, principals.tenantId],
        set: { tokenHash, createdAt, idempotencyKey: null },
        // A key keeps its role: rotating never turns one kind of key into another.
        setWhere: eq(principals.role, role),
      })
      .returning(rowOf(principals));
    if (!row) throw new PrincipalRoleConflict(id);
    return row;
  }

  async deletePrincipal(id: string): Promise<boolean> {
    this.check();
    const rows = await this.db
      .delete(principals)
      .where(eq(principals.id, id))
      .returning({ id: principals.id });
    return rows.length > 0;
  }

  // --- vault ---------------------------------------------------------------

  async insertVault(row: VaultRow): Promise<void> {
    this.check();
    await this.db.insert(vaults).values(row);
  }

  async getVault(id: string): Promise<VaultRow | undefined> {
    this.check();
    const [row] = await this.db.select(rowOf(vaults)).from(vaults).where(eq(vaults.id, id));
    return row;
  }

  async vaultOfEnvironment(environmentId: string): Promise<VaultRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(vaults))
      .from(vaults)
      .where(eq(vaults.environmentId, environmentId));
    return row;
  }

  async updateVaultMetadata(
    id: string,
    metadataJson: string | null,
  ): Promise<void> {
    this.check();
    await this.db.update(vaults).set({ metadataJson }).where(eq(vaults.id, id));
  }

  async deleteVault(id: string): Promise<void> {
    this.check();
    // Credentials go with it (ON DELETE CASCADE).
    await this.db.delete(vaults).where(eq(vaults.id, id));
  }

  async insertCredential(row: VaultCredentialRow): Promise<void> {
    this.check();
    await this.db.insert(vaultCredentials).values(row);
  }

  async getCredential(id: string): Promise<VaultCredentialRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(vaultCredentials))
      .from(vaultCredentials)
      .where(eq(vaultCredentials.id, id));
    return row;
  }

  async credentialByName(vaultId: string, name: string): Promise<VaultCredentialRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(vaultCredentials))
      .from(vaultCredentials)
      .where(and(eq(vaultCredentials.vaultId, vaultId), eq(vaultCredentials.name, name)));
    return row;
  }

  async credentialsForVault(
    vaultId: string,
    filter: { type?: VaultCredentialRow["type"] } = {},
  ): Promise<VaultCredentialRow[]> {
    this.check();
    return this.db
      .select(rowOf(vaultCredentials))
      .from(vaultCredentials)
      .where(
        and(
          eq(vaultCredentials.vaultId, vaultId),
          filter.type === undefined ? undefined : eq(vaultCredentials.type, filter.type),
        ),
      )
      .orderBy(vaultCredentials.createdAt, vaultCredentials.id);
  }

  async updateCredential(
    vaultId: string,
    id: string,
    patch: VaultCredentialPatch,
  ): Promise<boolean> {
    this.check();
    const where = and(eq(vaultCredentials.vaultId, vaultId), eq(vaultCredentials.id, id));
    if (Object.values(patch).every((value) => value === undefined)) {
      const rows = await this.db
        .select({ id: vaultCredentials.id })
        .from(vaultCredentials)
        .where(where);
      return rows.length > 0;
    }
    const result = await this.db.update(vaultCredentials).set(patch).where(where);
    return result.count > 0;
  }

  async deleteCredential(vaultId: string, id: string): Promise<boolean> {
    this.check();
    const result = await this.db
      .delete(vaultCredentials)
      .where(and(eq(vaultCredentials.vaultId, vaultId), eq(vaultCredentials.id, id)));
    return result.count > 0;
  }

  async countCredentials(): Promise<number> {
    this.check();
    const [row] = await this.db.select({ n: count() }).from(vaultCredentials);
    return row!.n;
  }

  async insertVaultAudit(row: VaultAuditRow): Promise<void> {
    this.check();
    await this.db.insert(vaultAudit).values(row);
  }

  async vaultAudit(
    filter: { vaultId?: string; limit?: number } = {},
  ): Promise<VaultAuditRow[]> {
    this.check();
    const query = this.db
      .select(AUDIT)
      .from(vaultAudit)
      .where(filter.vaultId === undefined ? undefined : eq(vaultAudit.vaultId, filter.vaultId))
      .orderBy(vaultAudit.ord)
      .$dynamic();
    return filter.limit === undefined ? query : query.limit(filter.limit);
  }

  async getVaultIdempotency(
    id: string,
  ): Promise<VaultIdempotencyRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(vaultIdempotency))
      .from(vaultIdempotency)
      .where(eq(vaultIdempotency.id, id));
    return row;
  }

  async insertVaultIdempotency(row: VaultIdempotencyRow): Promise<void> {
    this.check();
    await this.db.insert(vaultIdempotency).values(row);
  }

  // --- signing keys --------------------------------------------------------

  async lockSigningKeys(): Promise<void> {
    this.check();
    await this.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('nylorun.signing_keys'))`);
  }

  async insertSigningKey(row: SigningKeyRow): Promise<void> {
    this.check();
    await this.db.insert(signingKeys).values(row);
  }

  async signingKey(id: string): Promise<SigningKeyRow | undefined> {
    this.check();
    const [row] = await this.db.select(rowOf(signingKeys)).from(signingKeys).where(eq(signingKeys.id, id));
    return row;
  }

  async signingKeys(
    states?: readonly SigningKeyRow["state"][],
  ): Promise<SigningKeyRow[]> {
    this.check();
    return this.db
      .select(rowOf(signingKeys))
      .from(signingKeys)
      .where(states === undefined ? undefined : inArray(signingKeys.state, states))
      .orderBy(signingKeys.createdAt, signingKeys.id);
  }

  async setSigningKeyState(
    id: string,
    from: SigningKeyRow["state"],
    to: SigningKeyRow["state"],
    at: string,
  ): Promise<boolean> {
    this.check();
    const stamp = SIGNING_KEY_STAMP[to];
    const rows = await this.db
      .update(signingKeys)
      .set({ state: to, ...(stamp ? { [stamp]: at } : {}) })
      .where(and(eq(signingKeys.id, id), eq(signingKeys.state, from)))
      .returning({ id: signingKeys.id });
    return rows.length === 1;
  }

  async countSigningKeys(): Promise<number> {
    this.check();
    const [row] = await this.db.select({ n: count() }).from(signingKeys);
    return row!.n;
  }

  // --- model usage ---------------------------------------------------------

  async recordModelUsage(row: ModelUsageWrite): Promise<ModelUsageRow> {
    this.check();
    const [inserted] = await this.db
      .insert(modelUsage)
      .values({
        ...row,
        duplicate: sql`EXISTS (SELECT 1 FROM ${modelUsage} WHERE ${modelUsage.effectKey} = ${row.effectKey})`,
      })
      .returning(rowOf(modelUsage));
    return inserted!;
  }

  async modelUsageOf(effectKey: string): Promise<ModelUsageRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(modelUsage))
      .from(modelUsage)
      .where(and(eq(modelUsage.effectKey, effectKey), eq(modelUsage.duplicate, false)))
      .orderBy(modelUsage.createdAt, modelUsage.id)
      .limit(1);
    return row;
  }

  async modelUsageTotals(query: ModelUsageQuery): Promise<ModelUsageTotals> {
    this.check();
    const [row] = await this.db
      .select({
        calls: count(),
        tokens: sql<number>`coalesce(sum(${modelUsage.totalTokens}), 0)::bigint`.mapWith(Number),
        costUsd: sql<number>`coalesce(sum(${modelUsage.costUsd}), 0)::double precision`.mapWith(
          Number,
        ),
      })
      .from(modelUsage)
      .where(
        and(
          query.scope === "manifest" ? eq(modelUsage.manifestName, query.id ?? "") : undefined,
          query.scope === "turn" ? eq(modelUsage.turnId, query.id ?? "") : undefined,
          query.since !== undefined ? gte(modelUsage.createdAt, query.since) : undefined,
        ),
      );
    return row!;
  }

  async listModelBudgets(): Promise<ModelBudgetRow[]> {
    this.check();
    return this.db
      .select(rowOf(modelBudgets))
      .from(modelBudgets)
      .orderBy(sql`${modelBudgets.scope} COLLATE "C"`, modelBudgets.scopeId);
  }

  async putModelBudgets(rows: readonly ModelBudgetRow[]): Promise<void> {
    this.check();
    await this.db.delete(modelBudgets);
    if (rows.length > 0) await this.db.insert(modelBudgets).values([...rows]);
  }

  // --- session queues (protocol 17) -------------------------------------------

  async enqueueMessage(row: Omit<QueuedMessageRow, "seq">): Promise<number> {
    this.check();
    const [last] = await this.db
      .select({ seq: sql<number>`max(${sessionQueue.seq})` })
      .from(sessionQueue)
      .where(eq(sessionQueue.sessionId, row.sessionId));
    const seq = Number(last?.seq ?? 0) + 1;
    await this.db.insert(sessionQueue).values({ ...row, seq });
    return seq;
  }

  async queuedMessages(sessionId: string): Promise<QueuedMessageRow[]> {
    this.check();
    return this.db
      .select(rowOf(sessionQueue))
      .from(sessionQueue)
      .where(eq(sessionQueue.sessionId, sessionId))
      .orderBy(sessionQueue.seq);
  }

  async countQueuedMessages(sessionId: string): Promise<number> {
    this.check();
    const [row] = await this.db
      .select({ n: count() })
      .from(sessionQueue)
      .where(eq(sessionQueue.sessionId, sessionId));
    return Number(row?.n ?? 0);
  }

  async deleteQueuedMessages(ids: readonly string[]): Promise<void> {
    this.check();
    if (ids.length > 0) await this.db.delete(sessionQueue).where(inArray(sessionQueue.id, [...ids]));
  }

  async queuedSessions(options: {
    statuses: readonly string[];
    limit: number;
    after?: string;
    environmentId?: string;
  }): Promise<string[]> {
    this.check();
    const rows = await this.db
      .selectDistinct({ id: sessionQueue.sessionId })
      .from(sessionQueue)
      .innerJoin(sessions, eq(sessions.id, sessionQueue.sessionId))
      .where(
        and(
          inArray(sessions.status, [...options.statuses]),
          options.after === undefined ? undefined : gt(sessionQueue.sessionId, options.after),
          options.environmentId === undefined ? undefined : eq(sessions.environmentId, options.environmentId),
        ),
      )
      .orderBy(sessionQueue.sessionId)
      .limit(options.limit);
    return rows.map((row) => row.id);
  }

  // --- triggers ----------------------------------------------------

  async agentTriggers(agentId: string): Promise<AgentTriggerRow[]> {
    this.check();
    return this.db
      .select(rowOf(agentTriggers))
      .from(agentTriggers)
      .where(eq(agentTriggers.agentId, agentId))
      .orderBy(agentTriggers.triggerId);
  }

  async agentTrigger(agentId: string, triggerId: string, options: { lock?: boolean } = {}): Promise<AgentTriggerRow | undefined> {
    this.check();
    const query = this.db
      .select(rowOf(agentTriggers))
      .from(agentTriggers)
      .where(and(eq(agentTriggers.agentId, agentId), eq(agentTriggers.triggerId, triggerId)));
    const [row] = options.lock ? await query.for("update") : await query;
    return row;
  }

  async putAgentTrigger(row: AgentTriggerRow): Promise<void> {
    this.check();
    const { agentId: _a, triggerId: _t, createdAt: _c, ...set } = row;
    await this.db
      .insert(agentTriggers)
      .values(row)
      .onConflictDoUpdate({ target: [agentTriggers.agentId, agentTriggers.triggerId, agentTriggers.tenantId], set });
  }

  async deleteAgentTrigger(agentId: string, triggerId: string): Promise<void> {
    this.check();
    await this.db
      .delete(agentTriggers)
      .where(and(eq(agentTriggers.agentId, agentId), eq(agentTriggers.triggerId, triggerId)));
  }

  async deleteAgentTriggers(agentId: string): Promise<void> {
    this.check();
    await this.db.delete(agentTriggers).where(eq(agentTriggers.agentId, agentId));
    await this.db.delete(triggerRuns).where(eq(triggerRuns.agentId, agentId));
  }

  async activeTriggers(options: {
    dueBefore?: string;
    changedSince?: string;
    after?: { agentId: string; triggerId: string };
    limit: number;
  }): Promise<AgentTriggerRow[]> {
    this.check();
    const conditions = [eq(agentTriggers.status, "active"), isNotNull(agentTriggers.nextFireAt)];
    if (options.dueBefore !== undefined) conditions.push(lte(agentTriggers.nextFireAt, options.dueBefore));
    if (options.changedSince !== undefined) conditions.push(gte(agentTriggers.updatedAt, options.changedSince));
    if (options.after)
      conditions.push(
        or(
          gt(agentTriggers.agentId, options.after.agentId),
          and(eq(agentTriggers.agentId, options.after.agentId), gt(agentTriggers.triggerId, options.after.triggerId)),
        )!,
      );
    return this.db
      .select(rowOf(agentTriggers))
      .from(agentTriggers)
      .where(and(...conditions))
      .orderBy(agentTriggers.agentId, agentTriggers.triggerId)
      .limit(options.limit);
  }

  async agentTriggerByEndpoint(endpointId: string): Promise<AgentTriggerRow | undefined> {
    this.check();
    const [row] = await this.db.select(rowOf(agentTriggers)).from(agentTriggers).where(eq(agentTriggers.endpointId, endpointId));
    return row;
  }

  async nextWakeAt(agentId: string): Promise<string | null> {
    this.check();
    const [row] = await this.db
      .select({ at: sql<string | null>`min(${agentTriggers.nextFireAt})` })
      .from(agentTriggers)
      .where(and(eq(agentTriggers.agentId, agentId), eq(agentTriggers.status, "active")));
    return row?.at ?? null;
  }

  async insertTriggerRun(row: TriggerRunRow): Promise<boolean> {
    this.check();
    const inserted = await this.db
      .insert(triggerRuns)
      .values(row)
      .onConflictDoNothing()
      .returning({ id: triggerRuns.id });
    return inserted.length === 1;
  }

  async unstreamedTriggerRuns(options: { firedBefore: string; limit: number }): Promise<TriggerRunRow[]> {
    this.check();
    return this.db
      .select(rowOf(triggerRuns))
      .from(triggerRuns)
      .where(and(isNull(triggerRuns.streamedAt), lt(triggerRuns.firedAt, options.firedBefore)))
      .orderBy(triggerRuns.firedAt, triggerRuns.id)
      .limit(options.limit);
  }

  async markTriggerRunsStreamed(ids: readonly string[], at: string): Promise<void> {
    this.check();
    if (ids.length === 0) return;
    await this.db
      .update(triggerRuns)
      .set({ streamedAt: at })
      .where(and(inArray(triggerRuns.id, [...ids]), isNull(triggerRuns.streamedAt)));
  }

  async triggerRunByKey(agentId: string, runKey: string): Promise<TriggerRunRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(triggerRuns))
      .from(triggerRuns)
      .where(and(eq(triggerRuns.agentId, agentId), eq(triggerRuns.runKey, runKey)));
    return row;
  }

  async updateTriggerRun(id: string, patch: Partial<Omit<TriggerRunRow, "id">>): Promise<void> {
    this.check();
    await this.db.update(triggerRuns).set(patch).where(eq(triggerRuns.id, id));
  }

  async countTriggerRuns(agentId: string, since: string, statuses: readonly TriggerRunRow["status"][]): Promise<number> {
    this.check();
    const [row] = await this.db
      .select({ n: count() })
      .from(triggerRuns)
      .where(
        and(
          eq(triggerRuns.agentId, agentId),
          gte(triggerRuns.firedAt, since),
          inArray(triggerRuns.status, [...statuses]),
        ),
      );
    return Number(row?.n ?? 0);
  }

  async listTriggerRuns(agentId: string, options: { triggerId?: string; before?: string; limit: number }): Promise<TriggerRunRow[]> {
    this.check();
    const conditions = [eq(triggerRuns.agentId, agentId)];
    if (options.triggerId !== undefined) conditions.push(eq(triggerRuns.triggerId, options.triggerId));
    if (options.before !== undefined) conditions.push(lt(triggerRuns.id, options.before));
    return this.db
      .select(rowOf(triggerRuns))
      .from(triggerRuns)
      .where(and(...conditions))
      .orderBy(desc(triggerRuns.id))
      .limit(options.limit);
  }

  async pruneTriggerRuns(before: string): Promise<number> {
    this.check();
    const deleted = await this.db
      .delete(triggerRuns)
      .where(lt(triggerRuns.firedAt, before))
      .returning({ id: triggerRuns.id });
    return deleted.length;
  }
  // --- memory ------------------------------------------------------

  async memory(agentId: string, path: string, options: { lock?: boolean } = {}): Promise<MemoryRow | undefined> {
    this.check();
    // The path's own lock, held whether or not a row has it, so two writes creating it queue.
    if (options.lock)
      await this.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`nylorun.memories:${agentId}:${path}`}))`);
    const query = this.db
      .select(rowOf(memories))
      .from(memories)
      .where(and(eq(memories.agentId, agentId), eq(memories.path, path)));
    const [row] = options.lock ? await query.for("update") : await query;
    return row;
  }

  async memories(
    agentId: string,
    options: { folder?: string; after?: string; limit?: number; lock?: boolean },
  ): Promise<MemoryRow[]> {
    this.check();
    const conditions: SQL[] = [eq(memories.agentId, agentId)];
    // `starts_with`, not LIKE: a path may hold `%` or `_`.
    if (options.folder !== undefined) conditions.push(sql`starts_with(${memories.path}, ${`${options.folder}/`})`);
    if (options.after !== undefined) conditions.push(gt(memories.path, options.after));
    const ordered = this.db
      .select(rowOf(memories))
      .from(memories)
      .where(and(...conditions))
      .orderBy(memories.path);
    const limited = options.limit === undefined ? ordered : ordered.limit(options.limit);
    return options.lock ? limited.for("update") : limited;
  }

  async countMemories(agentId: string): Promise<number> {
    this.check();
    const [row] = await this.db.select({ n: count() }).from(memories).where(eq(memories.agentId, agentId));
    return Number(row?.n ?? 0);
  }

  async recentMemories(agentId: string, limit: number): Promise<Pick<MemoryRow, "path" | "description" | "bytes">[]> {
    this.check();
    return this.db
      .select({ path: memories.path, description: memories.description, bytes: memories.bytes })
      .from(memories)
      .where(eq(memories.agentId, agentId))
      .orderBy(desc(memories.updatedAt), memories.path)
      .limit(limit);
  }

  async putMemory(row: MemoryRow): Promise<void> {
    this.check();
    const { agentId: _a, path: _p, ...set } = row;
    await this.db
      .insert(memories)
      .values(row)
      .onConflictDoUpdate({ target: [memories.agentId, memories.path, memories.tenantId], set });
  }

  async deleteMemory(agentId: string, path: string): Promise<void> {
    this.check();
    await this.db.delete(memories).where(and(eq(memories.agentId, agentId), eq(memories.path, path)));
  }

  async insertMemoryVersion(row: MemoryVersionRow): Promise<void> {
    this.check();
    await this.db.insert(memoryVersions).values(row);
  }

  async memoryVersions(
    agentId: string,
    options: { path?: string; before?: string; limit: number },
  ): Promise<MemoryVersionRow[]> {
    this.check();
    const conditions = [eq(memoryVersions.agentId, agentId)];
    if (options.path !== undefined) conditions.push(eq(memoryVersions.path, options.path));
    if (options.before !== undefined) conditions.push(lt(memoryVersions.id, options.before));
    return this.db
      .select(rowOf(memoryVersions))
      .from(memoryVersions)
      .where(and(...conditions))
      .orderBy(desc(memoryVersions.id))
      .limit(options.limit);
  }

  async memoryWritesSince(
    agentId: string,
    after: string | undefined,
    sessionId: string,
  ): Promise<{ newest?: string; others: boolean }> {
    this.check();
    const conditions = [eq(memoryVersions.agentId, agentId)];
    if (after !== undefined) conditions.push(gt(memoryVersions.id, after));
    const [row] = await this.db
      .select({
        newest: sql<string | null>`max(${memoryVersions.id})`,
        others: sql<boolean>`coalesce(bool_or(${memoryVersions.sessionId} is distinct from ${sessionId}), false)`,
      })
      .from(memoryVersions)
      .where(and(...conditions));
    return { ...(row?.newest ? { newest: row.newest } : {}), others: row?.others === true };
  }

  async memoryVersion(agentId: string, id: string): Promise<MemoryVersionRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(memoryVersions))
      .from(memoryVersions)
      .where(and(eq(memoryVersions.agentId, agentId), eq(memoryVersions.id, id)));
    return row;
  }

  async copyMemories(from: string, to: string, now: string): Promise<number> {
    this.check();
    const copied = await this.db.execute(sql`
      INSERT INTO ${memories} (agent_id, path, content, content_sha256, bytes, description, version, updated_at)
      SELECT ${to}, path, content, content_sha256, bytes, description, 1, ${now}
      FROM ${memories} WHERE agent_id = ${from}`);
    return Number((copied as unknown as { count?: number }).count ?? 0);
  }

  async deleteAgentMemories(agentId: string): Promise<void> {
    this.check();
    await this.db.delete(memories).where(eq(memories.agentId, agentId));
    await this.db.delete(memoryVersions).where(eq(memoryVersions.agentId, agentId));
  }


  // --- tool crossings --------------------------------------------------------

  async toolCrossing(key: string): Promise<ToolCrossingRow | undefined> {
    this.check();
    const [row] = await this.db.select(rowOf(toolCrossings)).from(toolCrossings).where(eq(toolCrossings.key, key));
    return row;
  }

  async startToolCrossing(row: Pick<ToolCrossingRow, "key" | "hash" | "startedAt">): Promise<boolean> {
    this.check();
    const inserted = await this.db
      .insert(toolCrossings)
      .values({ ...row, settledAt: null, answer: null })
      .onConflictDoNothing()
      .returning({ key: toolCrossings.key });
    return inserted.length === 1;
  }

  async restartToolCrossing(row: Pick<ToolCrossingRow, "key" | "hash" | "startedAt">): Promise<boolean> {
    this.check();
    const restarted = await this.db
      .update(toolCrossings)
      .set({ startedAt: row.startedAt })
      .where(
        and(
          eq(toolCrossings.key, row.key),
          eq(toolCrossings.hash, row.hash),
          isNull(toolCrossings.settledAt),
        ),
      )
      .returning({ key: toolCrossings.key });
    return restarted.length === 1;
  }

  async settleToolCrossing(key: string, answer: unknown, settledAt: string): Promise<void> {
    this.check();
    await this.db
      .update(toolCrossings)
      .set({ answer, settledAt })
      .where(eq(toolCrossings.key, key));
  }

  async pruneToolCrossings(before: string): Promise<number> {
    this.check();
    const deleted = await this.db
      .delete(toolCrossings)
      .where(lt(toolCrossings.settledAt, before))
      .returning({ key: toolCrossings.key });
    return deleted.length;
  }

  // --- file artifacts --------------------------------------------------------

  async artifact(id: string, options: { lock?: boolean } = {}): Promise<ArtifactRow | undefined> {
    this.check();
    const query = this.db.select(rowOf(artifacts)).from(artifacts).where(eq(artifacts.id, id));
    const [row] = options.lock ? await query.for("update") : await query;
    return row;
  }

  async diskArtifact(
    environmentId: string,
    options: { lock?: boolean } = {},
  ): Promise<ArtifactRow | undefined> {
    this.check();
    const query = this.db.select(rowOf(artifacts)).from(artifacts).where(eq(artifacts.environmentId, environmentId));
    const [row] = options.lock ? await query.for("update") : await query;
    return row;
  }

  async listArtifacts(
    filter: { sessionId?: string; workspaceId?: string; role?: "input" | "output" } = {},
  ): Promise<ArtifactRow[]> {
    this.check();
    return this.db
      .select(rowOf(artifacts))
      .from(artifacts)
      // A file stored only for the model is never listed, nor a sandbox's disk versions.
      .where(
        and(
          isNull(artifacts.audience),
          isNotNull(artifacts.role),
          filter.role === undefined ? undefined : eq(artifacts.role, filter.role),
          filter.sessionId === undefined ? undefined : eq(artifacts.sessionId, filter.sessionId),
          filter.workspaceId === undefined ? undefined : eq(artifacts.workspaceId, filter.workspaceId),
        ),
      )
      .orderBy(desc(artifacts.updatedAt), desc(artifacts.id));
  }

  async sharedArtifact(
    sessionId: string,
    at: { readonly path: string } | { readonly name: string },
  ): Promise<ArtifactRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(artifacts))
      .from(artifacts)
      .innerJoin(
        artifactVersions,
        and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.latestVersion)),
      )
      .where(
        and(
          eq(artifacts.sessionId, sessionId),
          eq(artifacts.role, "output"),
          eq(artifacts.kind, "file"),
          "path" in at
            ? eq(artifactVersions.path, at.path)
            : and(eq(artifacts.name, at.name), isNull(artifactVersions.path)),
        ),
      )
      .orderBy(desc(artifacts.updatedAt), desc(artifacts.id))
      .limit(1);
    return row;
  }

  async insertArtifact(row: ArtifactRow, version: ArtifactVersionRow): Promise<void> {
    this.check();
    await this.db.insert(artifacts).values(row);
    await this.db.insert(artifactVersions).values(version);
  }

  async insertArtifactVersion(version: ArtifactVersionRow, title?: string): Promise<void> {
    this.check();
    await this.db.insert(artifactVersions).values(version);
    await this.db
      .update(artifacts)
      .set({
        latestVersion: version.version,
        contentType: version.contentType,
        updatedAt: version.createdAt,
        ...(title === undefined ? {} : { title }),
      })
      .where(eq(artifacts.id, version.artifactId));
  }

  async artifactVersion(
    artifactId: string,
    version: number,
  ): Promise<ArtifactVersionRow | undefined> {
    this.check();
    const [row] = await this.db
      .select(rowOf(artifactVersions))
      .from(artifactVersions)
      .where(and(eq(artifactVersions.artifactId, artifactId), eq(artifactVersions.version, version)));
    return row;
  }

  async artifactVersionByWriteKey(writeKey: string): Promise<ArtifactVersionRow | undefined> {
    this.check();
    const [row] = await this.db.select(rowOf(artifactVersions)).from(artifactVersions).where(eq(artifactVersions.writeKey, writeKey));
    return row;
  }

  async artifactVersions(artifactId: string): Promise<ArtifactVersionRow[]> {
    this.check();
    return this.db
      .select(rowOf(artifactVersions))
      .from(artifactVersions)
      .where(eq(artifactVersions.artifactId, artifactId))
      .orderBy(artifactVersions.version);
  }

  async deleteArtifact(id: string): Promise<string[]> {
    this.check();
    const deleted = await this.db
      .delete(artifactVersions)
      .where(eq(artifactVersions.artifactId, id))
      .returning({ blobKey: artifactVersions.blobKey });
    await this.db.delete(artifacts).where(eq(artifacts.id, id));
    return deleted.map((row) => row.blobKey);
  }

  async deleteArtifactVersion(artifactId: string, version: number): Promise<string | undefined> {
    this.check();
    const [deleted] = await this.db
      .delete(artifactVersions)
      .where(and(eq(artifactVersions.artifactId, artifactId), eq(artifactVersions.version, version)))
      .returning({ blobKey: artifactVersions.blobKey });
    if (!deleted) return undefined;
    const [left] = await this.db
      .select({ latest: sql<number | null>`max(${artifactVersions.version})` })
      .from(artifactVersions)
      .where(eq(artifactVersions.artifactId, artifactId));
    await this.db
      .update(artifacts)
      .set({ latestVersion: Number(left?.latest ?? 0), updatedAt: new Date().toISOString() })
      .where(eq(artifacts.id, artifactId));
    return deleted.blobKey;
  }

  async lockArtifactQuota(): Promise<void> {
    this.check();
    await this.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('nylorun.artifacts'))`);
  }

  /** The artifacts of Environment `environmentId`: its disk versions, and its sessions'. */
  private artifactsOfEnvironment(environmentId: string): SQL {
    return or(
      eq(artifacts.environmentId, environmentId),
      inArray(
        artifacts.sessionId,
        this.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.environmentId, environmentId)),
      ),
    )!;
  }

  async artifactBytes(scope?: { environmentId: string }): Promise<number> {
    this.check();
    const within = scope === undefined ? undefined : this.artifactsOfEnvironment(scope.environmentId);
    const [files] = await this.db
      .select({
        bytes: sql<number>`coalesce(sum(${artifactVersions.size}), 0)::bigint`.mapWith(Number),
      })
      .from(artifactVersions)
      .innerJoin(artifacts, eq(artifacts.id, artifactVersions.artifactId))
      .where(within === undefined ? eq(artifacts.kind, "file") : and(eq(artifacts.kind, "file"), within));
    // A folder's files are stored once per distinct hash, however many versions name them.
    const distinct = (
      within === undefined
        ? this.db
            .select({ size: sql<number>`max(${artifactContent.size})`.as("size") })
            .from(artifactContent)
            .groupBy(artifactContent.sha256)
        : this.db
            .select({ size: sql<number>`max(${artifactContent.size})`.as("size") })
            .from(artifactContent)
            .innerJoin(artifacts, eq(artifacts.id, artifactContent.artifactId))
            .where(within)
            .groupBy(artifactContent.sha256)
    ).as("distinct_content");
    const [content] = await this.db
      .select({ bytes: sql<number>`coalesce(sum(${distinct.size}), 0)::bigint`.mapWith(Number) })
      .from(distinct);
    return files!.bytes + content!.bytes;
  }

  async insertArtifactContent(
    artifactId: string,
    version: number,
    files: readonly { sha256: string; size: number }[],
  ): Promise<void> {
    this.check();
    for (let at = 0; at < files.length; at += contentBatch())
      await this.db
        .insert(artifactContent)
        .values(
          files
            .slice(at, at + contentBatch())
            .map((file) => ({ artifactId, version, sha256: file.sha256, size: file.size })),
        )
        .onConflictDoNothing();
  }

  async referencedArtifactContent(
    shas: readonly string[],
    scope?: { environmentId: string },
  ): Promise<Set<string>> {
    this.check();
    const found = new Set<string>();
    for (let at = 0; at < shas.length; at += contentBatch()) {
      const batch = inArray(artifactContent.sha256, shas.slice(at, at + contentBatch()));
      const rows =
        scope === undefined
          ? await this.db.selectDistinct({ sha256: artifactContent.sha256 }).from(artifactContent).where(batch)
          : await this.db
              .selectDistinct({ sha256: artifactContent.sha256 })
              .from(artifactContent)
              .innerJoin(artifacts, eq(artifacts.id, artifactContent.artifactId))
              .where(and(batch, this.artifactsOfEnvironment(scope.environmentId)));
      for (const row of rows) found.add(row.sha256);
    }
    return found;
  }

  async artifactContentShas(scope: "sessions" | "all" | { artifactId: string }): Promise<string[]> {
    this.check();
    const rows = await this.db
      .selectDistinct({ sha256: artifactContent.sha256 })
      .from(artifactContent)
      .innerJoin(artifacts, eq(artifacts.id, artifactContent.artifactId))
      .where(
        scope === "all"
          ? undefined
          : scope === "sessions"
            ? or(isNotNull(artifacts.sessionId), isNotNull(artifacts.environmentId))
            : eq(artifacts.id, scope.artifactId),
      );
    return rows.map((row) => row.sha256);
  }

  async artifactBlobKeys(scope: "sessions" | "all"): Promise<string[]> {
    this.check();
    const rows = await this.db
      .select({ blobKey: artifactVersions.blobKey })
      .from(artifactVersions)
      .innerJoin(artifacts, eq(artifacts.id, artifactVersions.artifactId))
      .where(scope === "sessions" ? or(isNotNull(artifacts.sessionId), isNotNull(artifacts.environmentId)) : undefined);
    return rows.map((row) => row.blobKey);
  }

  // --- definition files -----------------------------------------------------

  async definitionFile(sha256: string): Promise<DefinitionFileRow | undefined> {
    this.check();
    const [row] = await this.db.select(rowOf(definitionFiles)).from(definitionFiles).where(eq(definitionFiles.sha256, sha256));
    return row;
  }

  async insertDefinitionFile(row: DefinitionFileRow): Promise<boolean> {
    this.check();
    const inserted = await this.db
      .insert(definitionFiles)
      .values(row)
      .onConflictDoNothing()
      .returning({ sha256: definitionFiles.sha256 });
    return inserted.length === 1;
  }

  async heldDefinitionFiles(shas: readonly string[]): Promise<Map<string, number>> {
    this.check();
    const found = new Map<string, number>();
    for (let at = 0; at < shas.length; at += contentBatch()) {
      const rows = await this.db
        .select({ sha256: definitionFiles.sha256, size: definitionFiles.size })
        .from(definitionFiles)
        .where(inArray(definitionFiles.sha256, shas.slice(at, at + contentBatch())));
      for (const row of rows) found.set(row.sha256, row.size);
    }
    return found;
  }

  async insertDefinitionFileUses(
    agentId: string,
    manifestHash: string,
    shas: readonly string[],
  ): Promise<void> {
    this.check();
    for (let at = 0; at < shas.length; at += contentBatch())
      await this.db
        .insert(definitionFileUses)
        .values(shas.slice(at, at + contentBatch()).map((sha256) => ({ agentId, manifestHash, sha256 })))
        .onConflictDoNothing();
  }

  // --- settings ------------------------------------------------------------

  async getSetting(key: string): Promise<string | undefined> {
    this.check();
    const [row] = await this.db
      .select({ value: tenantSettings.value })
      .from(tenantSettings)
      .where(eq(tenantSettings.key, key));
    return row?.value;
  }

  async putSetting(key: string, value: string): Promise<void> {
    this.check();
    await this.db
      .insert(tenantSettings)
      .values({ key, value })
      .onConflictDoUpdate({ target: [tenantSettings.key, tenantSettings.tenantId], set: { value: excluded("value") } });
  }

  // --- reset ---------------------------------------------------------------

  async reset(scope: ResetScope): Promise<void> {
    this.check();
    const db = this.db;
    {
      for (const table of SESSION_TABLES) await db.delete(table);
      // A session's booked wake goes with it, and the triggers its agents made.
      await db.delete(agentTriggers).where(or(eq(agentTriggers.kind, "wake"), inArray(agentTriggers.origin, ["wake", "agent"])));
      await db.delete(toolCrossings);
      // A session's artifacts go with it, and its sandbox's disk versions (their versions by cascade).
      await db.delete(artifacts).where(or(isNotNull(artifacts.sessionId), isNotNull(artifacts.environmentId)));
      // The record goes with the sessions, and the Tenant moves to a new basin: the ids it
      // frees start again in an empty one, and the retired basin goes with every stream in it.
      await db.delete(deletions).where(eq(deletions.kind, "stream"));
      await db.delete(sessionEvents);
      await db.delete(sessionLogHeads);
      await db.update(tenant).set({
        retiredGenerations: sql`array_append(${tenant.retiredGenerations}, ${tenant.basinGeneration})`,
        basinGeneration: sql`${tenant.basinGeneration} + 1`,
      });
    }
    // Each session owns its sandbox (protocol 21): its rows go with the sessions.
    {
      await db.delete(sandboxes);
      // Their vaults and credentials go with them (ON DELETE CASCADE).
      await db.delete(workspaces);
      await db.delete(workspaceEvents);
      await db.delete(agentTriggers);
      await db.delete(triggerRuns);
      // Memories belong to the Agents.
      await db.delete(memories);
      await db.delete(memoryVersions);
      await db.delete(sandboxSignals);
    }
    if (scope === "all") {
      await db.delete(agentManifests);
      // The files stay, as their bytes do; only what used them goes.
      await db.delete(definitionFileUses);
      await db.delete(modelUsage);
      await db.delete(modelBudgets);
      await db.delete(artifacts);
    }
  }
}
