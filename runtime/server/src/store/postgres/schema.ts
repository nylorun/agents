/**
 * The tables of a Tenant database: the source drizzle-kit generates
 * the migrations from (`drizzle/`, `CONTRIBUTING.md` "Adding a migration") and the query
 * builder's view of them. Column names are the camelCase keys in snake_case (`casing:
 * "snake_case"`, here, in `db.ts` and in `drizzle.config.ts`).
 *
 * - `nylorun` holds the Tenant's state: the one `tenant` row, the document tables,
 *   principals, vaults and credentials, signing keys, settings, the model usage
 *   ledger, the model budgets, the Tool Gate's crossings, file artifacts with their versions,
 *   the workspaces and agent manifests, the definition files those manifests name, the control
 *   bus's signals, the wake and deletion outboxes, A2A push configs with their outbox, and agent
 *   webhooks with theirs.
 * - `nylorun_streams` holds the record: `session_events`,
 *   `session_log_heads`, the workspaces' `workspace_events`, the Tenant's `tenant_events` and the relay's
 *   `relay_slots`. The relay's publication is custom SQL
 *   (`drizzle/0002_stream_relay.sql`).
 *
 * What the columns keep:
 *
 * - **Bodies are `json`, not `jsonb`** (`jsonText`), written as the text `JSON.stringify`
 *   wrote, so every string round-trips exactly, key order included. `jsonb` rejects the
 *   escapes `\u0000` (`22P05`) and unpaired surrogates (`\ud800`), which tool output can
 *   contain; `json` stores the text verbatim and checks only its syntax.
 * - **Indexed fields of a body are stored generated columns** read through
 *   `nylorun.doc(body)` (custom SQL, `drizzle/0000_foundation.sql`), which casts to `jsonb`
 *   after replacing those two escapes with `\ufffd`: the body is untouched, and only an indexed
 *   field that itself contained one (never an id, status or timestamp) would see U+FFFD.
 *   Queries never apply `->`/`->>` to a `json` body (Postgres de-escapes the whole text and
 *   fails on the same escapes); they read the generated columns.
 * - **Ids and timestamps compared as text are `COLLATE "C"`** (`textC`), so they order by code
 *   point whatever the database's collation.
 * - **Timestamps are ISO text**, except the session lease `owner_expires_at` and the record's
 *   `committed_at` (`timestamptz`).
 * - **Sealed secrets are `bytea` columns** (`bytes`), never inside a JSON body.
 * - Sessions carry the store-managed ownership columns (`owner`, `epoch`,
 *   `owner_expires_at`), which are never in `body`.
 *
 * Columns are listed in the order the tables have them, so a database created by these
 * migrations and one created by the hand-written migrations they replaced dump the same.
 */
import type { KeyRole } from "@nylorun/core/compatibility";
import { getTableColumns, sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  foreignKey,
  index,
  integer,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const TENANT_SCHEMA = "nylorun";
export const STREAMS_SCHEMA = "nylorun_streams";
/** The publication the stream relay subscribes to (`drizzle/0002_stream_relay.sql`). */
export const STREAMS_PUBLICATION = "nylorun_stream_relay";

export const nylorun = pgSchema(TENANT_SCHEMA);
export const nylorunStreams = pgSchema(STREAMS_SCHEMA);

// ---------------------------------------------------------------------------
// Column types

/** JSON text of `value`. Throws when `value` is not JSON (`undefined`, a function). */
export function toJson(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("Document body must be JSON");
  return json;
}

/**
 * A `json` column written as the text `JSON.stringify` makes (`$1::text::json`), so the
 * database keeps exactly that text. postgres.js parses `json` results, so a read gives the
 * parsed value as is.
 */
export const jsonText = customType<{ data: unknown; driverData: unknown }>({
  dataType: () => "json",
  toDriver: (value) => sql`${toJson(value)}::text::json`,
});

/** `bytea` to and from `Uint8Array` (postgres.js reads a `Buffer`; the row gets a copy). */
export const bytes = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
  fromDriver: (value) => new Uint8Array(value),
});

/** `text COLLATE "C"`: ids and ISO timestamps that order by code point. */
export const textC = customType<{ data: string; driverData: string }>({
  dataType: () => 'text COLLATE "C"',
});

/** A generated column reading `path` of the body through `nylorun.doc(body)`. */
const field = (path: string) => text().generatedAlwaysAs(sql.raw(`nylorun.doc(body)${path}`));

/**
 * The Tenant a row is of: every table but `tenant` and `relay_slots` has it, last in its primary
 * key and its unique indexes, so ids are a Tenant's own. An insert takes it from the transaction's
 * Tenant (`nylorun.tenant_id`, set by `scopeTo` in `db.ts`); row-level security keeps every
 * statement to that Tenant's rows (`drizzle/0052_tenant_rows.sql`).
 */
const tenantIdColumn = () => textC().notNull().default(sql`current_setting('nylorun.tenant_id')`);

/** A table of JSON documents keyed by `id`. */
const documents = (name: string) =>
  nylorun.table(
    name,
    {
      id: textC().notNull(),
      body: jsonText().notNull(),
      /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
      tenantId: tenantIdColumn(),
    },
    (t) => [primaryKey({ name: `${name}_pkey`, columns: [t.id, t.tenantId] })],
  );

// ---------------------------------------------------------------------------
// nylorun: the Tenant's state

/**
 * The Tenants of the database, one row each: its envelope. The first is the Host's own Tenant
 * (`primary`), created on the first start; others are hosted Tenants, created through the
 * Management API when the Host allows it (`NYLORUN_TENANT_CREATION`).
 */
export const tenant = nylorun.table(
  "tenant",
  {
    id: textC().primaryKey(),
    name: text().notNull(),
    createdAt: text().notNull(),
    updatedAt: text().notNull(),
    /** The number of migrations applied when the row was last migrated (`migrate.ts`). */
    schemaVersion: integer().notNull(),
    /** The basin generation session streams go to. */
    basinGeneration: integer().notNull().default(0),
    /** Earlier generations whose basins are still to be deleted. */
    retiredGenerations: integer().array().notNull().default(sql`'{}'`),
    /** The Host's own Tenant: exactly one row. */
    primary: boolean().notNull().default(false),
    /**
     * Why the Tenant starts no new turn, when the Host refused them (`PUT /v1/tenants/{id}`), such
     * as an operator's billing; null while it may. A turn that runs ends as it would.
     */
    turnsRefused: text(),
  },
  (t) => [
    uniqueIndex("tenant_one_primary").on(t.primary).where(sql`"primary"`),
    check("tenant_id_check", sql`${t.id} NOT IN ('', '*')`),
  ],
);

const xid8 = customType<{ data: string }>({ dataType: () => "xid8" });

export const sessions = nylorun.table(
  "sessions",
  {
    id: textC().notNull(),
    body: jsonText().notNull(),
    status: field("->>'status'"),
    agentId: field("->>'agentId'"),
    /** Unknown for legacy sessions; assigned only on insert. */
    createdAt: timestamp({ withTimezone: true, mode: "string" }).defaultNow(),
    /** The lease holder; store-managed, never in `body`. */
    owner: text(),
    epoch: bigint({ mode: "number" }).notNull().default(0),
    ownerExpiresAt: timestamp({ withTimezone: true, mode: "date" }),
    /** The session owner (`ownerUserId`), not the lease column `owner`. */
    ownerUserId: field("->>'ownerUserId'"),
    /** The Agent's environment the session runs on: its Agent's id (protocol 16). */
    environmentId: field("->>'environmentId'"),
    /** The sandbox the session runs in (its Agent's id in protocol 16–18). */
    workspaceId: field("->>'workspaceId'"),
    /** The agent manifest the session pinned a version of (protocol 16). */
    manifestName: field("->'definition'->>'name'"),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    index("sessions_created").on(t.createdAt.desc().nullsLast(), t.id.desc().nullsFirst()),
    index("sessions_status").on(t.status, t.ownerExpiresAt),
    index("sessions_agent").on(t.agentId),
    index("sessions_owner_user").on(t.ownerUserId),
    index("sessions_environment").on(t.environmentId),
    index("sessions_manifest").on(t.manifestName),
    index("sessions_workspace").on(t.workspaceId),
    /** `metadata.<key>=<value>` filters: containment on the body's `metadata`. */
    index("sessions_metadata").using("gin", sql`(nylorun.doc(body) -> 'metadata') jsonb_path_ops`),
    primaryKey({ name: "sessions_pkey", columns: [t.id, t.tenantId] }),
  ],
);

export const commands = documents("commands");

export const effects = nylorun.table(
  "effects",
  {
    id: textC().notNull(),
    body: jsonText().notNull(),
    sessionId: field("->'request'->>'sessionId'"),
    turnId: field("->'request'->>'turnId'"),
    kind: field("->'request'->>'kind'"),
    status: field("->>'status'"),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    index("effects_session").on(t.sessionId, t.turnId, t.status),
    index("effects_status").on(t.status, t.kind),
    primaryKey({ name: "effects_pkey", columns: [t.id, t.tenantId] }),
  ],
);

export const sandboxes = documents("sandboxes");

export const links = nylorun.table(
  "links",
  {
    id: textC().notNull(),
    body: jsonText().notNull(),
    workflowSessionId: field("->>'workflowSessionId'"),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [index("links_workflow").on(t.workflowSessionId),
    primaryKey({ name: "links_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/**
 * A principal: who holds a key, by its SHA-256, and what the key reaches (`role`, protocol 8):
 * `application` the Runtime API, `management` the Management API, `studio` both.
 */
export const principals = nylorun.table("principals", {
  id: textC().notNull(),
  role: text().$type<KeyRole>().notNull(),
  tokenHash: text().notNull().unique("principals_token_hash_key"),
  idempotencyKey: text(),
  createdAt: text().notNull(),
  /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
  tenantId: tenantIdColumn(),
},
  (t) => [
    primaryKey({ name: "principals_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/**
 * A sandbox (protocol 19; an Agent in protocol 16–18, an Environment from protocol 11): where
 * sessions run, with its id, kind, metadata, `keep`, the recipe its sandbox runs (`recipe`, and
 * what the current compute runs, `applied`), the owner guard, and when it was last used. Kind
 * `pod` adds the pod's lifecycle columns. Sessions name it by id (the session body's
 * `workspaceId`; in protocol 16–18 also `agentId` and `environmentId`). An Agent of protocol
 * 16–18 is a sandbox made from an agent manifest: the `manifest_*` columns name it, and are null
 * for a sandbox made with none. Not the `sandboxes` document table, which holds workspace
 * compute records, keyed by workspace key. Kind `virtual` stays a value of the column: Agents
 * saved before it was removed keep it until they move to a pod.
 */
export const workspaces = nylorun.table(
  "workspaces",
  {
    id: textC().notNull(),
    kind: text({ enum: ["virtual", "pod", "none"] }).notNull(),
    /**
     * The developer's `{ key: value }` pairs (an Agent's labels in protocol 16–18), filtered
     * through `nylorun.doc(metadata)`.
     */
    metadata: jsonText().notNull(),
    /** Its session's own computer settings (`SandboxComputer`); null when all follow the version. */
    computer: jsonText(),
    /** Its session's own setup steps (`SessionSetupStep[]`), in order; null when none. Never changed, only added to. */
    steps: jsonText(),
    /** What the app asked for (`EnvironmentRecipe`), resolved against the Tenant's limits. */
    recipe: jsonText().notNull(),
    /** The recipe the current pod or workspace runs. */
    applied: jsonText().notNull(),
    version: integer().notNull().default(1),
    appliedVersion: integer().notNull().default(1),
    /** The person whose sandbox it is (a session opened acting for them; the credential provider's owner). */
    ownerUserId: text(),
    /** The session that owns the sandbox (protocol 21); null for one made before. */
    sessionId: textC(),
    /** A turn's end, a recipe change, a secret write, a stop or a reset (`lifecycle.deleteAfter`). */
    lastUsedAt: timestamp({ withTimezone: true, mode: "string" }).notNull().defaultNow(),
    createdAt: textC().notNull(),
    updatedAt: textC().notNull(),
    // Kind `pod`: null otherwise. `tenant/environments.ts` and the `Sandbox`
    // object's reconcile (`sandbox/pods/reconcile.ts`) are the only writers.
    /** The agent-sandbox Sandbox's name, `sbx-<16 base32>-g<volume_gen>` (`podName`). */
    k8sName: textC(),
    /** Bumped by every reset: a new Sandbox on a new volume. */
    volumeGen: integer().notNull().default(0),
    /** `running`, `suspended` or `deleted`. */
    desired: text({ enum: ["running", "suspended", "deleted"] }),
    /** `creating`, `running`, `suspended`, `lost`, `failed` or `deleting`. */
    observed: text({ enum: ["creating", "running", "suspended", "lost", "failed", "deleting"] }),
    /** The UID of the pod that last joined. */
    podUid: text(),
    /**
     * Bumped by every join (`host.join`), relaunch, loss and reset: host and egress tokens carry
     * it (`epc`), and one of an older epoch is refused (egress-gate reads it too).
     */
    hostEpoch: integer().notNull().default(0),
    /** sha256 (hex) of the incarnation's join token; the token itself is never stored. */
    joinTokenHash: text(),
    /** Bumped by every change the Runtime asks of the pod: the sandboxes service's `opId`. */
    rev: integer().notNull().default(0),
    /** When a turn last ended on it, for the idle timer. */
    lastActiveAt: timestamp({ withTimezone: true }),
    /** When the current incarnation was asked to run, for the ready deadline. */
    startedAt: timestamp({ withTimezone: true }),
    /** Why it failed or was lost. */
    reason: text(),
    /** An earlier incarnation's Sandbox still to delete (after a reset or a loss). */
    retiring: textC(),
    /**
     * The id the engine keeps on the volume (`/harness/volume-id`), recorded at the first join:
     * a join with another one means the volume was replaced (its files are gone), so `lost`.
     */
    volumeId: text(),
    /** The workload image by digest, from the first ready pod on: later pods run it. */
    imageDigest: textC(),
    /** Unused (no image carries the engine); was the engine image's `{ version, digest? }`. */
    engineImage: jsonText(),
    /** When its Agent Substrate worker last stopped under it (the sandboxes service's `drainedAt`). */
    drainedAt: text(),
    /**
     * sha256 (hex) of the keyed hosts its last apply sent: a running sandbox whose keyed hosts
     * differ (a vault given to a session, a credential added or moved) gets them in place.
     */
    keysHash: text(),
    /**
     * The disk lease: `{ kind, version?, startedAt, until }` while a snapshot, a
     * restore or a seed copies the disk; turns are refused until it ends or `until` passes.
     */
    diskOp: jsonText(),
    /**
     * The disk version the next volume starts from: `{ artifactId, version }`. A
     * fork onto other setup adds `setup: true`: once the version is written (`written`),
     * the seed stays until the engine reports the setup done, and turns wait for both.
     */
    diskSeed: jsonText(),
    /**
     * Whether it stays until it is deleted. `false` for a sandbox a session made for itself:
     * the Tenant's retention deletes it once it has gone unused that long.
     */
    keep: boolean().notNull().default(true),
    /**
     * The agent version its sandbox was last pointed at, `{ name, version, hash }`. Null before
     * any session with a sandbox ran in it.
     */
    sandboxAgent: jsonText(),
    /** `on`, or `off` once paused; nothing sets `off` yet. */
    desiredState: text({ enum: ["on", "off"] }).notNull().default("on"),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    check("workspaces_kind_check", sql`${t.kind} IN ('virtual', 'pod', 'none')`),
    primaryKey({ name: "workspaces_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/**
 * An Agent's triggers: what its manifest's `runtime.triggers` declares is the
 * manifest's; whether each one is on and when it fires next is the Agent's, here. A booked wake
 * is a row of kind `wake` with id `wake:<sessionId>`. A trigger an agent made with the
 * `triggers` tool is a row of origin `agent`, its definition (a `Trigger`, as a manifest
 * entry holds it) and title on the row, with the session and turn that made it. Postgres holds
 * the truth: one durable timer per active trigger is armed from `nextFireAt`, and the sweep
 * re-arms an overdue one, so the execution's timers can be rebuilt from these rows.
 */
export const agentTriggers = nylorun.table(
  "agent_triggers",
  {
    agentId: textC().notNull(),
    triggerId: textC().notNull(),
    kind: text({ enum: ["schedule", "at", "webhook", "wake"] }).notNull(),
    status: text({ enum: ["active", "paused", "completed"] }).notNull(),
    /** `manual`, or `new` for a trigger an upgrade added. */
    pausedReason: text(),
    /** Bumped when its timing changes, so a timer armed for an older time does nothing. */
    generation: integer().notNull().default(0),
    /** When it fires next (ISO), while active; a schedule's includes its jitter. */
    nextFireAt: textC(),
    lastFireAt: textC(),
    /** A webhook trigger's endpoint id (`wh_…`), kept across upgrades. */
    endpointId: textC(),
    /**
     * A webhook trigger's signing secret, sealed with the Tenant's vault key: only the keys service
     * opens it, to verify a delivery.
     */
    sealedSecret: jsonText(),
    /** A booked wake's session, its note and the effect that booked it. */
    sessionId: textC(),
    note: text(),
    effectId: text(),
    /**
     * Where its definition comes from: `manifest` (the version's `runtime.triggers`),
     * `agent` (`definition`, made with the `triggers` tool), `api` (`definition`, put by a client
     * over the API) or `wake` (a booked wake).
     */
    origin: text({ enum: ["manifest", "agent", "api", "wake"] }).notNull().default("manifest"),
    /** Who put an `api` trigger: the caller's principal. */
    principal: text(),
    /** An agent-made or put trigger's title, its definition, and the session and turn that made it. */
    title: text(),
    definition: jsonText(),
    createdSessionId: textC(),
    createdTurnId: textC(),
    createdAt: textC().notNull(),
    updatedAt: textC().notNull(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    check("agent_triggers_origin_check", sql`${t.origin} IN ('manifest', 'agent', 'api', 'wake')`),
    primaryKey({ name: "agent_triggers_pkey", columns: [t.agentId, t.triggerId, t.tenantId] }),
    index("agent_triggers_created_session").on(t.agentId, t.createdSessionId).where(sql`created_session_id IS NOT NULL`),
    index("agent_triggers_due").on(t.status, t.nextFireAt),
    uniqueIndex("agent_triggers_endpoint").on(t.endpointId, t.tenantId).where(sql`endpoint_id IS NOT NULL`),
  ],
);

/**
 * An Agent's memories: one row per Markdown file under `/memories`, its content
 * inline (the Runtime limit `memoryBytes`, 100 KiB by default, bounds it). `version` counts the
 * changes to this path; `description` is its frontmatter's, for the pinned index. A write locks the
 * one row it changes, so writes to different memories never wait on each other.
 */
export const memories = nylorun.table(
  "memories",
  {
    agentId: textC().notNull(),
    path: textC().notNull(),
    content: text().notNull(),
    contentSha256: text().notNull(),
    bytes: integer().notNull(),
    description: text(),
    version: integer().notNull(),
    updatedAt: textC().notNull(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [primaryKey({ name: "memories_pkey", columns: [t.agentId, t.path, t.tenantId] })],
);

/**
 * One row per change to an Agent's memories: what changed it, the content it left (`null`
 * for a delete), and who made it, with the session, turn and trigger run of a turn's write.
 * Versions belong to the Agent, so they outlive a deleted memory; they go with the Agent. Ids
 * increase with time (`newMemoryVersionId`), so they page newest first.
 */
export const memoryVersions = nylorun.table(
  "memory_versions",
  {
    id: textC().notNull(),
    agentId: textC().notNull(),
    path: textC().notNull(),
    /** A rename's old path. */
    fromPath: textC(),
    operation: text({ enum: ["create", "str_replace", "insert", "delete", "rename"] }).notNull(),
    content: text(),
    contentSha256: text(),
    bytes: integer(),
    actor: text().notNull(),
    sessionId: textC(),
    turnId: textC(),
    triggerRunId: textC(),
    createdAt: textC().notNull(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [index("memory_versions_agent").on(t.agentId, t.id), index("memory_versions_path").on(t.agentId, t.path, t.id),
    primaryKey({ name: "memory_versions_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/**
 * Each run of an Agent's triggers: one per fire, delivery or run by hand, keyed by what
 * caused it (`runKey`: `fire:<trigger>:<due ms>`, `webhook:<trigger>:<delivery id>`,
 * `manual:<trigger>:<idempotency key>`), so a repeated cause makes no second run. Kept for the
 * Runtime limit `triggerRunRetentionMs`. `streamedAt` is the Tenant runs stream's outbox:
 * set once the run is in the `runs` stream; the sweep appends a run still unset.
 */
export const triggerRuns = nylorun.table(
  "trigger_runs",
  {
    id: textC().notNull(),
    agentId: textC().notNull(),
    triggerId: textC().notNull(),
    kind: text({ enum: ["schedule", "at", "webhook", "wake"] }).notNull(),
    runKey: textC().notNull(),
    dueAt: textC().notNull(),
    firedAt: textC().notNull(),
    late: boolean().notNull().default(false),
    status: text({ enum: ["started", "queued", "skipped", "failed"] }).notNull(),
    reason: text(),
    sessionId: textC(),
    turnId: textC(),
    queuedMessageId: textC(),
    /** Its trigger's origin and title when it ran, for the runs stream after the trigger is gone. */
    origin: text({ enum: ["manifest", "agent", "api", "wake"] }).notNull().default("manifest"),
    title: text(),
    /** When it was appended to the Tenant's `runs` stream (ISO), or null until then. */
    streamedAt: textC(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    uniqueIndex("trigger_runs_key").on(t.agentId, t.runKey, t.tenantId),
    index("trigger_runs_agent").on(t.agentId, t.id),
    index("trigger_runs_fired").on(t.firedAt),
    index("trigger_runs_unstreamed").on(t.firedAt).where(sql`streamed_at IS NULL`),
    primaryKey({ name: "trigger_runs_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/**
 * An agent manifest's versions (protocol 16): a named, versioned document with a harness and a
 * runtime section. A version is written once and never changed; a save whose body hashes the
 * same as the latest writes nothing.
 */
export const agentManifests = nylorun.table(
  "agent_manifests",
  {
    name: textC().notNull(),
    version: integer().notNull(),
    /** The manifest (`AgentManifestV8`) as saved. */
    body: jsonText().notNull(),
    hash: textC().notNull(),
    /** `{ actor }`: the subject the save acted for, else `application`. */
    savedBy: jsonText().notNull(),
    createdAt: textC().notNull(),
    /**
     * The agent folder the version was compiled from: `{ compiler, files, bytes,
     * entries }`, each entry `{ path, size, sha256 }` of a definition file. Null for a version
     * saved as JSON.
     */
    source: jsonText(),
    /**
     * The manifest as it was saved, when that was agent manifest v9 (`AgentManifestV9`): `body` is
     * then the agent manifest v8 it lowered to, which the Runtime runs, and `hash` is this
     * document's. Null for a version saved as v8.
     */
    document: jsonText(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [primaryKey({ name: "agent_manifests_pkey", columns: [t.name, t.version, t.tenantId] })],
);

/**
 * A vault: the host model's (`id = 'host'`), or one Environment's, created and deleted with
 * it (`environment_id`, unique, deleted with the Environment's row). No other vault exists.
 */
export const vaults = nylorun.table(
  "vaults",
  {
    id: textC().notNull(),
    name: text().notNull(),
    /** JSON text, or null. */
    metadataJson: text(),
    createdAt: textC().notNull(),
    /** The Agent the vault belongs to; null only for the host vault. */
    environmentId: textC(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    uniqueIndex("vaults_environment").on(t.environmentId, t.tenantId),
    foreignKey({
      name: "vaults_environment_id_fkey",
      columns: [t.environmentId, t.tenantId],
      foreignColumns: [workspaces.id, workspaces.tenantId],
    }).onDelete("cascade"),
    check("vaults_owner_check", sql`(${t.id} = 'host') = (${t.environmentId} IS NULL)`),
    primaryKey({ name: "vaults_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/** A credential of a vault: its binding in the clear, its secret sealed. */
export const vaultCredentials = nylorun.table(
  "vault_credentials",
  {
    id: textC().notNull(),
    vaultId: text().notNull(),
    name: text().notNull(),
    type: text({ enum: ["bearer", "headers", "workload", "environment_secret", "environment_variable", "model"] }).notNull(),
    /** JSON text of the non-secret binding: url (and via, identity, header names), or provider and model. */
    bindingJson: text().notNull(),
    expiresAt: text(),
    createdAt: textC().notNull(),
    rotatedAt: text(),
    kekId: text().notNull(),
    nonce: bytes().notNull(),
    ciphertext: bytes().notNull(),
    wrappedDek: bytes().notNull(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    foreignKey({
      name: "vault_credentials_vault_id_fkey",
      columns: [t.vaultId, t.tenantId],
      foreignColumns: [vaults.id, vaults.tenantId],
    }).onDelete("cascade"),
    index("vault_credentials_vault").on(t.vaultId, t.createdAt, t.id),
    uniqueIndex("vault_credentials_name").on(t.vaultId, t.name, t.tenantId),
    primaryKey({ name: "vault_credentials_pkey", columns: [t.id, t.tenantId] }),
  ],
);

export const vaultAudit = nylorun.table(
  "vault_audit",
  {
    ord: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    id: text().notNull(),
    at: text().notNull(),
    actor: text().notNull(),
    action: text().notNull(),
    vaultId: text(),
    credentialId: text(),
    sessionId: text(),
    target: text(),
    outcome: text().notNull(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [index("vault_audit_vault").on(t.vaultId, t.ord),
    uniqueIndex("vault_audit_id_key").on(t.id, t.tenantId),
  ],
);

export const vaultIdempotency = nylorun.table("vault_idempotency", {
  id: text().notNull(),
  bodyHash: text().notNull(),
  /** JSON text of the original response. */
  response: text().notNull(),
  /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
  tenantId: tenantIdColumn(),
},
  (t) => [
    primaryKey({ name: "vault_idempotency_pkey", columns: [t.id, t.tenantId] }),
  ],
);

export const tenantSettings = nylorun.table("tenant_settings", {
  key: text().notNull(),
  value: text().notNull(),
  /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
  tenantId: tenantIdColumn(),
},
  (t) => [
    primaryKey({ name: "tenant_settings_pkey", columns: [t.key, t.tenantId] }),
  ],
);

/**
 * The Tenant's signing keys (capability links, run and host tokens): the
 * private half sealed, the public JWK not.
 */
export const signingKeys = nylorun.table(
  "signing_keys",
  {
    id: textC().notNull(),
    state: text({ enum: ["standby", "current", "previous", "revoked"] }).notNull(),
    /** ES384; ES256 for keys made before ES384. */
    alg: text({ enum: ["ES384", "ES256"] }).notNull(),
    /** JSON text of the public JWK. */
    publicJwk: text().notNull(),
    kekId: text().notNull(),
    nonce: bytes().notNull(),
    ciphertext: bytes().notNull(),
    wrappedDek: bytes().notNull(),
    createdAt: text().notNull(),
    activatedAt: text(),
    retiredAt: text(),
    revokedAt: text(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    check(
      "signing_keys_state_check",
      sql`state IN ('standby', 'current', 'previous', 'revoked')`,
    ),
    check("signing_keys_alg_check", sql`alg IN ('ES384', 'ES256')`),
    uniqueIndex("signing_keys_one_standby").on(t.state, t.tenantId).where(sql`state = 'standby'`),
    uniqueIndex("signing_keys_one_current").on(t.state, t.tenantId).where(sql`state = 'current'`),
    uniqueIndex("signing_keys_one_previous").on(t.state, t.tenantId).where(sql`state = 'previous'`),
    primaryKey({ name: "signing_keys_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/**
 * The model usage ledger: one row per model call a gate served, written after the call.
 * A second row for the same effect (a call the gate ran again after a gateway restart) is
 * flagged `duplicate`; both were billed. Budgets read their spend from it. Token counts are 0
 * when the provider sent none. `startedAt`, `endedAt` and `firstTokenMs` are the gate's own
 * timing of the call (migration 0022); null on rows written before, and `firstTokenMs`
 * when the provider streamed nothing. The `cost*Usd` columns split `costUsd` by token kind, at the
 * prices the adapter applied (migration 0037); null on rows written before. `attempts` and
 * `retries` say how many times the gate called the provider for the answer, and why again
 * (migration 0047).
 */
export const modelUsage = nylorun.table(
  "model_usage",
  {
    id: textC().notNull(),
    /** The model effect's id; unique per Tenant, since it carries the turn id. */
    effectKey: textC().notNull(),
    tokensReported: boolean(),
    costKnown: boolean(),
    txid: xid8().notNull().default(sql`pg_current_xact_id()`),
    sessionId: textC().notNull(),
    turnId: textC().notNull(),
    /**
     * The agent manifest the call's agent came from: the loop manifest's id, a version's name
     * (protocol 16; the definition id before, under `agent_id`).
     */
    manifestName: textC().notNull(),
    provider: text(),
    model: text(),
    inputTokens: integer().notNull(),
    outputTokens: integer().notNull(),
    totalTokens: integer().notNull(),
    cachedTokens: integer().notNull(),
    cacheWriteTokens: integer().notNull(),
    reasoningTokens: integer().notNull(),
    costUsd: doublePrecision().notNull(),
    /** True when an earlier row has the same `effectKey`: the provider billed the call twice. */
    duplicate: boolean().notNull(),
    createdAt: text().notNull(),
    /** When the gate sent the call to the provider. */
    startedAt: text(),
    /** When the provider's answer was complete. */
    endedAt: text(),
    /** From `startedAt` to the provider's first stream event. */
    firstTokenMs: integer(),
    /** What the uncached input cost. */
    costInputUsd: doublePrecision(),
    /** What the input read from the provider's cache cost. */
    costCacheReadUsd: doublePrecision(),
    /** What the input written to the provider's cache cost. */
    costCacheWriteUsd: doublePrecision(),
    /** What the output cost. */
    costOutputUsd: doublePrecision(),
    /**
     * The provider calls the gate made for this answer, the first included (migration 0047);
     * null on rows written before.
     */
    attempts: integer(),
    /** Each retry before the answer: `{ attempt, delayMs, error }` (migration 0047); null when none. */
    retries: jsonText(),
    /**
     * What the call's input was made of, estimated by the gate (`PromptParts`, migration 0062);
     * null on rows written before, and when the provider reported no input.
     */
    promptParts: jsonText(),
    /**
     * The reasoning effort the call was sent at (Host feature `model-effort`, migration 0066);
     * null for a model that doesn't reason, and on rows written before.
     */
    effort: text(),
    /**
     * The subagent that made the call, by its path (`<agent>/<subagent>`, migration 0067); null for
     * the session's own agent, and on rows written before. `manifestName` stays the session's
     * agent, which budgets and usage by agent count.
     */
    agentPath: text(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    index("model_usage_session").on(t.sessionId, t.createdAt, t.id),
    index("model_usage_export").on(t.txid, t.id),
    index("model_usage_effect").on(t.effectKey),
    index("model_usage_manifest").on(t.manifestName, t.createdAt),
    index("model_usage_turn").on(t.turnId),
    index("model_usage_created").on(t.createdAt),
    primaryKey({ name: "model_usage_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/**
 * Model budgets: hard caps the model gate checks before each call, at least one limit
 * set. One row per scope: `turn` and `tenant` use `*`, `manifest` the agent manifest's name. `period` is the
 * UTC `day` or `month` the spend is counted over, or null for `turn`.
 */
export const modelBudgets = nylorun.table(
  "model_budgets",
  {
    scope: text({ enum: ["tenant", "manifest", "turn"] }).notNull(),
    scopeId: textC().notNull(),
    period: text({ enum: ["day", "month"] }),
    limitUsd: doublePrecision(),
    limitTokens: bigint({ mode: "number" }),
    updatedAt: text().notNull(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [primaryKey({ name: "model_budgets_pkey", columns: [t.scope, t.scopeId, t.tenantId] })],
);

/**
 * The turn index (Host feature `turns`): one row per turn, written by `Tx.event`
 * in the transaction of each event that changes the turn (`store/postgres/turns.ts`), so it
 * agrees with the session's log. The session's Agent, owner and A2A context are copied in when
 * the turn starts. `txid` is the transaction that last changed the row: the change feed reads
 * rows in its order, only below every transaction still running (`pg_snapshot_xmin`), as the
 * model call export does. `firstSeq` and `lastSeq` bound the turn's lifecycle events in the log.
 */
export const turns = nylorun.table(
  "turns",
  {
    sessionId: textC().notNull(),
    turnId: textC().notNull(),
    /** The agent its session runs: its name (protocol 21; the session's sandbox id before). */
    agentId: textC().notNull(),
    /** The session owner (`ownerUserId`); null for an application's own session. */
    ownerUserId: textC(),
    /** `info.a2a.contextId` of an A2A context's session. */
    a2aContextId: textC(),
    status: text({ enum: ["running", "paused", "completed", "failed", "cancelled"] }).notNull(),
    /** ISO times: of the turn's first event, its end, and its last status change. */
    startedAt: textC().notNull(),
    endedAt: textC(),
    changedAt: textC().notNull(),
    /** The end facts' `totals` (`{steps, tokens, costUsd}`), once it ended with them. */
    totals: jsonText(),
    /**
     * While `paused`: what its first open interaction asks for, as profile v2 names it
     * (`question`, `approval` or `connection`); null otherwise.
     */
    waitingFor: text({ enum: ["question", "approval", "connection"] }),
    /** The queued messages it took (protocol 17): their A2A task ids name it too. */
    queuedMessageIds: text().array().notNull().default(sql`'{}'`),
    firstSeq: bigint({ mode: "number" }).notNull(),
    lastSeq: bigint({ mode: "number" }).notNull(),
    txid: xid8().notNull().default(sql`pg_current_xact_id()`),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    primaryKey({ name: "turns_pkey", columns: [t.sessionId, t.turnId, t.tenantId] }),
    index("turns_turn").on(t.turnId),
    index("turns_changes").on(t.txid, t.sessionId, t.turnId),
    index("turns_owner_changes").on(t.ownerUserId, t.txid),
    index("turns_owner_agent").on(t.ownerUserId, t.agentId, t.changedAt),
  ],
);

/**
 * Each session's queue (protocol 17): messages that arrived while its turn ran or waited, in
 * order (`seq`), until a turn takes them: the next turn, or the running one before a step for a
 * steered message. A row holds the command as sent, the turn input its
 * message gives the engine (file parts pinned when it was queued), and who sent it.
 */
export const sessionQueue = nylorun.table(
  "session_queue",
  {
    id: textC().notNull(),
    sessionId: textC().notNull(),
    seq: bigint({ mode: "number" }).notNull(),
    /** The `message` command as sent (`message.user`'s payload when a turn takes it). */
    command: jsonText().notNull(),
    /** The engine's input for it: an agent's message input, or a workflow's input value. */
    input: jsonText().notNull(),
    /** The artifacts its file parts named, which the session may read again. */
    fileArtifacts: jsonText().notNull(),
    /** Who sent it (`EventWriter`). */
    writer: jsonText().notNull(),
    /** The W3C trace context it was sent with. */
    trace: jsonText(),
    /** What sent it when not a client: a trigger's run, or the session's own wake. */
    cause: jsonText(),
    createdAt: textC().notNull(),
    /**
     * `steer`: the running turn may take it before a step (the `inputs` effect); `queue`:
     * it waits for the turn to end. Either starts the next turn if the running one didn't take it.
     */
    delivery: text({ enum: ["queue", "steer"] }).notNull().default("queue"),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    uniqueIndex("session_queue_order").on(t.sessionId, t.seq, t.tenantId),
    check("session_queue_delivery_check", sql`${t.delivery} IN ('queue', 'steer')`),
    primaryKey({ name: "session_queue_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/**
 * The Tool Gate's keyed MCP calls: one row per call, written by the gates service
 * before it calls the server and given the answer after. A re-send whose row has an answer
 * gets it; one whose row has none, and that the gateway no longer runs, was lost with an
 * earlier gateway and answers `uncertain`, so a call is never run twice. Rows are deleted a
 * day after they settle.
 */
export const toolCrossings = nylorun.table(
  "tool_crossings",
  {
    /** The call's effect id (`Idempotency-Key`). */
    key: textC().notNull(),
    /** SHA-256 of the canonical request: a re-send with another request is refused. */
    hash: text().notNull(),
    startedAt: textC().notNull(),
    settledAt: textC(),
    /** The gate's answer (`McpAnswer`), once the call ended; null while it runs or once lost. */
    answer: jsonText(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [index("tool_crossings_settled").on(t.settledAt),
    primaryKey({ name: "tool_crossings_pkey", columns: [t.key, t.tenantId] }),
  ],
);

/**
 * Artifacts: an id, a name and numbered versions. The bytes are in
 * the Object store under each version's `blobKey` (a folder's: its manifest); a blob counts only
 * once its version row commits. `sessionId` is the session the artifact belongs to, or null for
 * a Tenant-wide one an application made. `latestVersion` is the newest version's number.
 */
export const artifacts = nylorun.table(
  "artifacts",
  {
    id: textC().notNull(),
    kind: text({ enum: ["file", "folder"] }).notNull(),
    name: text().notNull(),
    contentType: text().notNull(),
    sessionId: textC(),
    latestVersion: integer().notNull(),
    /** Labels as JSON text, or null. */
    labelsJson: text(),
    createdAt: textC().notNull(),
    updatedAt: text().notNull(),
    /** The Agent whose disk versions this folder holds; one per Agent. */
    environmentId: textC(),
    /** The sandbox an upload or a session's output is in; null for a disk folder. */
    workspaceId: textC(),
    /**
     * `model`: our engine stored it only for its model to see; null for an output.
     * Such an artifact is readable by id and never listed.
     */
    audience: text({ enum: ["model"] }),
    /** A short title the user sees beside the name (`share_file`'s `title`); null for none. */
    title: text(),
    /**
     * What the file is to the session (protocol 22): `input`, what the user gave it (an upload);
     * `output`, what the agent shared; `record`, what the engine kept for the model
     * (`audience: model`). Null for a sandbox's disk versions.
     */
    role: text({ enum: ["input", "output", "record"] }),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    index("artifacts_session").on(t.sessionId, t.createdAt, t.id),
    // Protocol 22: a session's files newest first by their last version.
    index("artifacts_session_updated").on(t.sessionId, t.updatedAt, t.id),
    uniqueIndex("artifacts_environment_disk").on(t.environmentId, t.tenantId).where(sql`environment_id IS NOT NULL`),
    index("artifacts_creation_order").on(t.createdAt, t.id),
    index("artifacts_workspace").on(t.workspaceId, t.createdAt, t.id),
    check("artifacts_kind_check", sql`kind IN ('file', 'folder')`),
    primaryKey({ name: "artifacts_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/** The versions of an artifact, immutable once written. */
export const artifactVersions = nylorun.table(
  "artifact_versions",
  {
    artifactId: textC().notNull(),
    version: integer().notNull(),
    /** Where the bytes are in the Object store (`BlobStore`). */
    blobKey: text().notNull(),
    size: bigint({ mode: "number" }).notNull(),
    sha256: text().notNull(),
    contentType: text().notNull(),
    source: text({ enum: ["upload", "engine", "export", "snapshot"] }).notNull(),
    createdAt: textC().notNull(),
    /**
     * The idempotency key of the harness write that stored the version (the artifact seam,
     * protocol 15): the SHA-256 of its session and the harness's key, so a repeated write answers
     * this version. Null for every other write.
     */
    writeKey: textC(),
    /**
     * The sandbox path a version was shared from (`share_file`, protocol 22): a later share of
     * the same path in the session is a new version of the same file. Null for every other write.
     */
    path: text(),
    /** The turn that wrote the version, for a write a turn made; null for an upload. */
    turnId: textC(),
    /** The tool call that wrote the version (its call id), for a tool's write. */
    callId: textC(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    primaryKey({ name: "artifact_versions_pkey", columns: [t.artifactId, t.version, t.tenantId] }),
    uniqueIndex("artifact_versions_write_key").on(t.writeKey, t.tenantId).where(sql`write_key IS NOT NULL`),
    foreignKey({
      name: "artifact_versions_artifact_id_fkey",
      columns: [t.artifactId, t.tenantId],
      foreignColumns: [artifacts.id, artifacts.tenantId],
    }).onDelete("cascade"),
  ],
);

/**
 * The content-addressed files each folder version references, one row per distinct
 * SHA-256: the index that says which `blobs/sha256/<hex>` objects are still in use, so deleting
 * a folder removes only the files no other version names, and the Tenant total counts each file
 * once. The manifest itself stays the source of truth for paths.
 */
export const artifactContent = nylorun.table(
  "artifact_content",
  {
    artifactId: textC().notNull(),
    version: integer().notNull(),
    sha256: textC().notNull(),
    size: bigint({ mode: "number" }).notNull(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    primaryKey({ name: "artifact_content_pkey", columns: [t.artifactId, t.version, t.sha256, t.tenantId] }),
    foreignKey({
      name: "artifact_content_version_fkey",
      columns: [t.artifactId, t.version, t.tenantId],
      foreignColumns: [artifactVersions.artifactId, artifactVersions.version, artifactVersions.tenantId],
    }).onDelete("cascade"),
    index("artifact_content_sha256").on(t.sha256),
  ],
);

/**
 * The definition files the Tenant holds: files a definition names by the SHA-256
 * of their bytes (a skill's folder), uploaded with `PUT /v1/definition-files/sha256:<hex>`. The bytes are
 * in the Object store at `definitions/sha256/<hex>`; a row counts them only once they are
 * stored. `sha256` is `sha256:<hex>`.
 */
export const definitionFiles = nylorun.table("definition_files", {
  sha256: textC().notNull(),
  /** What the file is part of: `skill` for now. */
  kind: text().notNull(),
  size: bigint({ mode: "number" }).notNull(),
  contentType: text(),
  createdAt: textC().notNull(),
  /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
  tenantId: tenantIdColumn(),
},
  (t) => [
    primaryKey({ name: "definition_files_pkey", columns: [t.sha256, t.tenantId] }),
  ],
);

/**
 * Which agent manifest version names which definition file: one row per owner
 * (`agent-manifest:<name>`), manifest hash and file, written when the version is saved. A later
 * sweep deletes the files no version uses.
 */
export const definitionFileUses = nylorun.table(
  "definition_file_uses",
  {
    agentId: textC().notNull(),
    manifestHash: textC().notNull(),
    sha256: textC().notNull(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    primaryKey({ name: "definition_file_uses_pkey", columns: [t.agentId, t.manifestHash, t.sha256, t.tenantId] }),
    index("definition_file_uses_sha256").on(t.sha256),
  ],
);

/**
 * The control bus: signals between the processes that have the Tenant open,
 * written in the transaction that commits what they announce and notified on
 * `nylorun_control` at commit (`control.ts`). A row outlives its notification so a process
 * whose listener was down catches up; the Tenant sweep deletes old ones. `created_at` is the
 * insert's own clock (`clock_timestamp()`), not its transaction's start. `sandbox_id` and
 * `epoch` are a `host.revoked` signal's.
 */
export const controlSignals = nylorun.table(
  "control_signals",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    kind: text().notNull(),
    sessionId: textC(),
    turnId: textC(),
    generation: integer(),
    createdAt: timestamp({ withTimezone: true, mode: "string" })
      .notNull()
      .default(sql`clock_timestamp()`),
    sandboxId: textC(),
    epoch: integer(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    index("control_signals_created_at").on(t.createdAt),
    check(
      "control_signals_kind_check",
      sql`${t.kind} IN ('session.cancel', 'sessions.reset', 'host.revoked')`,
    ),
  ],
);

/**
 * The wake outbox: one row per wake a committed transaction asked for
 * (`Tx.wake`), written in that transaction, so a commit never loses its wake. The row is
 * deleted once Durable Session Execution has accepted the wake; until then the Tenant sweep
 * delivers it again, with the same idempotency key (`dedupe_key`, or `wake:<id>` without
 * one). `created_at` is the insert's own clock (`clock_timestamp()`). `attempts` counts the
 * sweep's failed deliveries, `retry_at` is when it tries the row again, and a row
 * `parked_at` is never tried again: it stays for an operator (`Tx.failOutbox`).
 */
export const wakes = nylorun.table(
  "wakes",
  {
    id: textC().notNull(),
    sessionId: textC().notNull(),
    reason: text().notNull(),
    dedupeKey: text(),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`clock_timestamp()`),
    attempts: integer().notNull().default(0),
    retryAt: timestamp({ withTimezone: true, mode: "date" }),
    parkedAt: timestamp({ withTimezone: true, mode: "date" }),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [index("wakes_created_at").on(t.createdAt),
    primaryKey({ name: "wakes_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/**
 * The deletion outbox: what a committed transaction deleted outside Postgres, to delete after
 * it commits (`Tx.queueDeletions`). Kind `blob` is an Object store key; kind `stream` is a
 * session's stream in a basin generation (`<generation>/<sessionId>`), deleted once the stream
 * relay has confirmed past `after_lsn`, the WAL position when it was queued, so no record row
 * committed before reaches the stream after it. A row goes once its delete succeeds; a failed one
 * is tried again at `due_at`, with `attempts` and `last_error`.
 */
export const deletions = nylorun.table(
  "deletions",
  {
    kind: text({ enum: ["blob", "stream"] }).notNull(),
    key: textC().notNull(),
    /** A `pg_lsn` as text; null for a blob. */
    afterLsn: text(),
    dueAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
    attempts: integer().notNull().default(0),
    lastError: text(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    index("deletions_due").on(t.dueAt),
    check("deletions_kind_check", sql`${t.kind} IN ('blob', 'stream')`),
    primaryKey({ name: "deletions_pkey", columns: [t.kind, t.key, t.tenantId] }),
  ],
);

/**
 * The sandbox signal outbox: one row per pod sandbox reconcile or timer a committed
 * transaction asked for (`Tx.signalSandbox`), kept and delivered as the wake outbox's rows are
 * (`attempts`, `retry_at`, `parked_at`). A reconcile is sent with the idempotency key
 * `signal:<id>`; a timer (`kind` `arm`) is its `timer` at `at` (ms since the epoch). Not in
 * `wakes`, so a Runtime that delivers only wakes never reads one.
 */
export const sandboxSignals = nylorun.table(
  "sandbox_signals",
  {
    id: textC().notNull(),
    sandboxId: textC().notNull(),
    kind: text().notNull(),
    timer: text(),
    at: bigint({ mode: "number" }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`clock_timestamp()`),
    attempts: integer().notNull().default(0),
    retryAt: timestamp({ withTimezone: true, mode: "date" }),
    parkedAt: timestamp({ withTimezone: true, mode: "date" }),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    index("sandbox_signals_created_at").on(t.createdAt),
    check("sandbox_signals_kind_check", sql`${t.kind} IN ('reconcile', 'arm')`),
    primaryKey({ name: "sandbox_signals_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/**
 * A2A push notification configs (Host feature `a2a-profile-v2`): where a task's updates go, one
 * row per task and config id (`taskId`: the A2A id its caller knows, a queued message's own until
 * a turn takes it; `turnId`: the turn it follows). The push translator (`api/a2a/push.ts`) reads
 * the session's events from `nextSeq` on and writes each update as an `a2a_pushes` row in one
 * transaction; `doneAt` is set once the task's turn ended, and the row is deleted after the
 * Host tuning's `a2a.pushConfigRetentionMs`. `extensions` are the profile extensions the caller
 * activated when it gave the config; `baseUrl` is the Runtime's URL as that caller reached it,
 * for file URLs; `traceId` is `telemetry/v1`'s.
 */
export const a2aPushConfigs = nylorun.table(
  "a2a_push_configs",
  {
    sessionId: textC().notNull(),
    taskId: textC().notNull(),
    configId: textC().notNull(),
    contextId: text().notNull(),
    turnId: textC().notNull(),
    url: text().notNull(),
    token: text(),
    authentication: jsonText(),
    baseUrl: text().notNull(),
    extensions: jsonText().notNull(),
    traceId: text(),
    nextSeq: bigint({ mode: "number" }).notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`clock_timestamp()`),
    doneAt: timestamp({ withTimezone: true, mode: "date" }),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    primaryKey({ name: "a2a_push_configs_pkey", columns: [t.sessionId, t.taskId, t.configId, t.tenantId] }),
    index("a2a_push_configs_done_at").on(t.doneAt),
  ],
);

/**
 * The push outbox (outbox kind `push`): one row per A2A update a push config is owed, its body
 * the exact JSON sent (a `StreamResponse`), delivered after commit and by the Tenant sweep as the
 * other outbox rows are (`attempts`, `retry_at`, `parked_at`). The row id is the Standard
 * Webhooks `webhook-id`, the same on every attempt. A row whose config is gone, or that kept
 * failing for the Host tuning's `a2a.pushMaxAgeMs` (24 hours), is deleted: the change feed
 * covers what it would have said.
 */
export const a2aPushes = nylorun.table(
  "a2a_pushes",
  {
    id: textC().notNull(),
    sessionId: textC().notNull(),
    taskId: textC().notNull(),
    configId: textC().notNull(),
    body: text().notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`clock_timestamp()`),
    attempts: integer().notNull().default(0),
    retryAt: timestamp({ withTimezone: true, mode: "date" }),
    parkedAt: timestamp({ withTimezone: true, mode: "date" }),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [index("a2a_pushes_created_at").on(t.createdAt),
    primaryKey({ name: "a2a_pushes_pkey", columns: [t.id, t.tenantId] }),
  ],
);

/**
 * An agent's webhooks: where the Runtime POSTs its sessions' lifecycle events (`turn.started`,
 * `turn.paused`, `turn.completed`, `turn.failed`, `turn.cancelled`), signed with Standard
 * Webhooks. Not part of the agent's versions: a URL changes no behaviour, so a change applies to
 * the next event of every session of the agent. `events` empty means every lifecycle event. The
 * signing secret is sealed by the keys service with the vault key for this row
 * (`keys/webhooks.ts`), and only the keys service opens it.
 */
export const agentWebhooks = nylorun.table(
  "agent_webhooks",
  {
    id: textC().notNull(),
    agentId: textC().notNull(),
    url: text().notNull(),
    events: jsonText().notNull(),
    secret: jsonText().notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`clock_timestamp()`),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    primaryKey({ name: "agent_webhooks_pkey", columns: [t.id, t.tenantId] }),
    index("agent_webhooks_agent").on(t.agentId),
  ],
);

/**
 * The webhook outbox (outbox kind `webhook`), which is also the webhooks' delivery log: one row
 * per event a webhook is owed, written in the event's transaction (`Tx.event`), its body the
 * exact JSON sent. It is delivered after commit and by the Tenant sweep as the other outbox rows
 * are (`attempts`, `retry_at`, `parked_at`); the row id is the Standard Webhooks `webhook-id`,
 * the same on every attempt. A delivered row is kept (`delivered_at`), and one that kept failing
 * for the Host tuning's `webhooks.maxAgeMs` is parked, not deleted: both stay for the agent's
 * delivery log until `webhooks.logRetentionMs`, when the sweep deletes them.
 */
export const webhookDeliveries = nylorun.table(
  "webhook_deliveries",
  {
    id: textC().notNull(),
    webhookId: textC().notNull(),
    agentId: textC().notNull(),
    sessionId: textC(),
    event: text().notNull(),
    body: text().notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`clock_timestamp()`),
    attempts: integer().notNull().default(0),
    retryAt: timestamp({ withTimezone: true, mode: "date" }),
    parkedAt: timestamp({ withTimezone: true, mode: "date" }),
    deliveredAt: timestamp({ withTimezone: true, mode: "date" }),
    /** The last attempt's HTTP status, or null when it got no answer. */
    lastStatus: integer(),
    lastError: text(),
    /** Why the last attempt failed, by kind (`WebhookErrorCode`); null once delivered. */
    lastErrorCode: text(),
    /** The start of the receiver's answer to a failed attempt (at most 1 KiB), for its delivery log. */
    lastAnswer: text(),
    lastAttemptAt: timestamp({ withTimezone: true, mode: "date" }),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    primaryKey({ name: "webhook_deliveries_pkey", columns: [t.id, t.tenantId] }),
    index("webhook_deliveries_created_at").on(t.createdAt),
    index("webhook_deliveries_agent").on(t.agentId, t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// nylorun_streams: the record

/**
 * Each workspace's lifecycle stream (an Agent's `nylorun.agent-event/1` in protocol 16–18),
 * numbered from 0 per workspace id. Written only by the record module; not published to the
 * stream relay. `txid` orders every workspace's events for `GET /v1/tenant/agent-events`
 * (migration 0051): rows written before share the migration's.
 */
export const workspaceEvents = nylorunStreams.table(
  "workspace_events",
  {
    workspaceId: textC().notNull(),
    seq: bigint({ mode: "number" }).notNull(),
    type: text().notNull(),
    body: jsonText().notNull(),
    committedAt: timestamp({ withTimezone: true, mode: "string" }).notNull().defaultNow(),
    txid: xid8().notNull().default(sql`pg_current_xact_id()`),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    primaryKey({ name: "workspace_events_pkey", columns: [t.workspaceId, t.seq, t.tenantId] }),
    index("workspace_events_export").on(t.txid, t.workspaceId, t.seq),
  ],
);

/**
 * The Tenant's stream (`nylorun.tenant-event/1`): keys, signing keys, tool policy,
 * settings, vault credentials written and used, and Studio sign-ins, numbered from 0. Written only
 * by the record module, under the stream's append lock; not published to the stream relay. `at`
 * is the event's time; `payload` never holds a secret value (`TENANT_EVENT_PAYLOADS`). A reset
 * keeps it, as it keeps `vault_audit`.
 */
export const tenantEvents = nylorunStreams.table(
  "tenant_events",
  {
    seq: bigint({ mode: "number" }).notNull(),
    type: text().notNull(),
    at: timestamp({ withTimezone: true, mode: "string" }).notNull(),
    source: text().notNull(),
    principal: text().notNull(),
    payload: jsonText().notNull(),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [index("tenant_events_at").on(t.at),
    primaryKey({ name: "tenant_events_pkey", columns: [t.seq, t.tenantId] }),
  ],
);

/** Each session's log head: the next seq and the basin generation its events go to. */
export const sessionLogHeads = nylorunStreams.table("session_log_heads", {
  sessionId: textC().notNull(),
  generation: integer().notNull(),
  head: bigint({ mode: "number" }).notNull().default(0),
  /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
  tenantId: tenantIdColumn(),
},
  (t) => [
    primaryKey({ name: "session_log_heads_pkey", columns: [t.sessionId, t.tenantId] }),
  ],
);

/**
 * The types of the events that end a turn, which carry its `activeMs` (`tenant/turn-timing.ts`):
 * the turn-end export (`GET /v1/tenant/turn-ends`) reads them, through the partial index
 * `session_events_turn_ends`, and a session's delete keeps them (`TURN_END_RETENTION_MS`).
 */
export const TURN_END_TYPES = ["turn.completed", "turn.failed", "turn.cancelled"] as const;

/**
 * The record of every session event, the `nylorun.event/2` envelope as written. `txid` is the
 * transaction that wrote the row (migration 0060): the turn-end export reads turn ends in its
 * order, only below every transaction still running (`pg_snapshot_xmin`), as the model call
 * export does. Rows written before that migration have none, and the export never reads them.
 */
export const sessionEvents = nylorunStreams.table(
  "session_events",
  {
    sessionId: textC().notNull(),
    seq: bigint({ mode: "number" }).notNull(),
    generation: integer().notNull(),
    type: text().notNull(),
    body: jsonText().notNull(),
    committedAt: timestamp({ withTimezone: true, mode: "string" }).notNull().defaultNow(),
    txid: xid8().default(sql`pg_current_xact_id()`),
    /** The Tenant the row is of; filled from the transaction's Tenant (`nylorun.tenant_id`). */
    tenantId: tenantIdColumn(),
  },
  (t) => [
    primaryKey({ name: "session_events_pkey", columns: [t.sessionId, t.seq, t.tenantId] }),
    index("session_events_turn_ends")
      .on(t.txid, t.tenantId, t.sessionId, t.seq)
      .where(sql`${t.txid} IS NOT NULL AND ${t.type} IN ('turn.completed', 'turn.failed', 'turn.cancelled')`),
  ],
);

/**
 * One row per replication slot: whether the record still has to be reconciled with S2 after
 * the slot was created (a crash during reconciliation leaves it pending). The stream relay's
 * replication adapter reads and writes it (`adapters/replication/pgoutput.ts`).
 */
export const relaySlots = nylorunStreams.table("relay_slots", {
  slotName: text().primaryKey(),
  reconcilePending: boolean().notNull(),
});

// ---------------------------------------------------------------------------
// Rows the Session Store hands out (`store/types.ts` re-exports them). None carries `tenant_id`:
// a store is one Tenant's, and its transactions fill and filter the column themselves.

/** A table's row without its `tenant_id`. */
type TenantRow<T> = Omit<T, "tenantId">;

export type PrincipalRow = TenantRow<typeof principals.$inferSelect>;
export type VaultRow = TenantRow<typeof vaults.$inferSelect>;
export type VaultCredentialRow = TenantRow<typeof vaultCredentials.$inferSelect>;
export type VaultAuditRow = Omit<typeof vaultAudit.$inferSelect, "ord" | "tenantId">;
export type VaultIdempotencyRow = TenantRow<typeof vaultIdempotency.$inferSelect>;
export type SigningKeyRow = TenantRow<typeof signingKeys.$inferSelect>;
export type ModelUsageRow = TenantRow<typeof modelUsage.$inferSelect>;
export type ModelBudgetRow = TenantRow<typeof modelBudgets.$inferSelect>;
export type ToolCrossingRow = TenantRow<typeof toolCrossings.$inferSelect>;
export type QueuedMessageRow = TenantRow<typeof sessionQueue.$inferSelect>;
export type TurnRow = TenantRow<typeof turns.$inferSelect>;
export type A2aPushConfigRow = TenantRow<typeof a2aPushConfigs.$inferSelect>;
export type A2aPushRow = TenantRow<typeof a2aPushes.$inferSelect>;
export type AgentTriggerRow = TenantRow<typeof agentTriggers.$inferSelect>;
export type TriggerRunRow = TenantRow<typeof triggerRuns.$inferSelect>;
export type MemoryRow = TenantRow<typeof memories.$inferSelect>;
export type MemoryVersionRow = TenantRow<typeof memoryVersions.$inferSelect>;
export type EnvironmentRowColumns = TenantRow<typeof workspaces.$inferSelect>;
export type ArtifactRow = TenantRow<typeof artifacts.$inferSelect>;
export type ArtifactVersionRow = TenantRow<typeof artifactVersions.$inferSelect>;
export type DefinitionFileRow = TenantRow<typeof definitionFiles.$inferSelect>;
export type DeletionRow = TenantRow<typeof deletions.$inferSelect>;

export type ModelUsageWrite = Omit<
  ModelUsageRow,
  | "duplicate"
  | "txid"
  | "tokensReported"
  | "costKnown"
  | "startedAt"
  | "endedAt"
  | "firstTokenMs"
  | "costInputUsd"
  | "costCacheReadUsd"
  | "costCacheWriteUsd"
  | "costOutputUsd"
  | "attempts"
  | "retries"
  | "promptParts"
  | "effort"
  | "agentPath"
> & {
  tokensReported?: boolean | null;
  costKnown?: boolean | null;
  startedAt?: string | null;
  endedAt?: string | null;
  firstTokenMs?: number | null;
  costInputUsd?: number | null;
  costCacheReadUsd?: number | null;
  costCacheWriteUsd?: number | null;
  costOutputUsd?: number | null;
  attempts?: number | null;
  retries?: unknown;
  promptParts?: unknown;
  effort?: string | null;
  agentPath?: string | null;
};

/**
 * Every table that holds a Tenant's rows (`tenant_id`), children before the tables their foreign
 * keys name: deleting a Tenant empties them in this order.
 */
export const TENANT_TABLES = [
  deletions,
  sessionEvents,
  sessionLogHeads,
  tenantEvents,
  workspaceEvents,
  a2aPushes,
  a2aPushConfigs,
  webhookDeliveries,
  agentWebhooks,
  sandboxSignals,
  wakes,
  controlSignals,
  definitionFileUses,
  definitionFiles,
  artifactContent,
  artifactVersions,
  artifacts,
  toolCrossings,
  sessionQueue,
  turns,
  modelBudgets,
  modelUsage,
  signingKeys,
  tenantSettings,
  vaultIdempotency,
  vaultAudit,
  vaultCredentials,
  vaults,
  agentManifests,
  triggerRuns,
  memoryVersions,
  memories,
  agentTriggers,
  workspaces,
  principals,
  links,
  sandboxes,
  effects,
  commands,
  sessions,
] as const;

/**
 * A table's columns but `tenant_id`, to select or return whole rows: a store is one Tenant's, and
 * the rows it hands out do not carry the column (`TenantRow`).
 */
export function rowOf<T extends { tenantId: unknown } & Parameters<typeof getTableColumns>[0]>(
  table: T,
): Omit<ReturnType<typeof getTableColumns<T>>, "tenantId"> {
  const { tenantId: _tenantId, ...columns } = getTableColumns(table);
  return columns;
}
