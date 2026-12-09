/**
 * Workspaces' sandboxes and vaults (the store's `Environment`, keyed by the workspace's id), and
 * the checks every turn start makes on the workspace a session runs in. A workspace's own create,
 * read, list, change and delete are `workspaces.ts`; how its sandbox follows its sessions'
 * versions is `workspace-sandbox.ts`.
 *
 * - **One sandbox, one vault.** Kind `pod` (a pod on the Tenant's cluster, Host feature
 *   `sandbox-pods`) or `none` (no compute). Kind `virtual` was removed: a workspace saved with it
 *   still reads, runs nothing (`409 virtual_sandbox_removed`) until a session on a pod version
 *   repoints it. Each has one vault (`vault/service.ts`), created and deleted with it in one
 *   transaction.
 * - **State on read.** `state` is derived when it is read, the first rule that holds: `paused`
 *   (desired `off`), `failing` (its compute failed or was lost, or a session's last turn failed),
 *   `input_required` (a session waits on a person, or a required secret is unset), `working` (a
 *   turn runs), `sleeping`; `attention` names the sessions behind each that holds (`stateOf`).
 * - **Secret slots**: when the version its sandbox runs declares `secrets`, a secret write sends
 *   only the value, the binding comes from the slot, and a name it does not declare is
 *   `409 secret_not_in_manifest`; without slots, `{ value }` is a plain variable
 *   (`secretRequestFor`).
 * - **Parallel turns.** Sessions in one workspace run their turns at the same time and share its
 *   `/workspace`; one turn per session stays. Disk work (snapshot, restore, stop, reset) waits
 *   until no turn runs, and a turn waits while a seed copies a disk.
 * - **Lifecycle.** `POST .../stop` suspends a pod (the volume is kept; the next turn starts it),
 *   `POST .../reset` gives it a new pod on a new volume. A lost pod refuses turns until a reset.
 *   The Tenant's `lifecycle.deleteAfter` deletes a `keep: false` workspace unused for that long
 *   (the Tenant sweep, `sweepUnusedAgents`). Deleting a pod workspace keeps its row
 *   (`desired: deleted`, invisible here) until its Sandbox is gone; its vault goes at once.
 * - **Lifecycle events** go to the workspace's own stream in the record (`Tx.agentEvent`,
 *   `record/agent.ts`, read as `workspace.*`).
 */
import {
  agentGranted,
  PutAgentSecretRequestSchema,
  PutAgentSecretValueRequestSchema,
  type AgentAttention,
  type AgentState,
  type EnvironmentRecipe,
  type EnvironmentSecretSlot,
  type PutAgentSecretRequest,
  type WorkspaceEvent,
  type WorkspaceEventType,
  VIRTUAL_KIND_REMOVED,
} from "@nylorun/core/contracts";
import { isWorkflowManifest, parseSandboxDuration, removedBuiltinRefusal } from "@nylorun/core/define";
import { canonical } from "../store/canonical.js";
import { asWorkspaceEvent, storedTypesOf } from "../record/index.js";
import type { DeletionItem, Environment, AgentEventsQuery, SandboxPodState, Tx } from "../store/types.js";
import { effectiveSandboxConfig, readSandboxConfig } from "../sandbox/tenant-config.js";
import { podName } from "../sandbox/pods/name.js";
import { CRASHED, SETUP_FAILED } from "../sandbox/pods/lifecycle.js";
import { ENABLE_PODS, requirePods } from "../sandbox/placement.js";
import type { SandboxRouteDeps } from "../core/sandbox-routes.js";
import { deleteDiskArtifact, runPendingSeed } from "../artifacts/disk.js";
import { idleMsOf } from "./agent-versions.js";
import { secretRequestIssues, type StorageLimits } from "./limits.js";
import { readRuntimeLimits } from "./runtime-limits.js";
import { harnessOf, sessionOf, type AuthScope, type Session, type TenantContext } from "./context.js";
import { fail, failRetryLater, HttpError } from "./http.js";
import { deleteWorkspace } from "./session-delete.js";
import type { VaultActor } from "../vault/service.js";
import { principalOf } from "./audit.js";
import { hostTuning } from "../tuning.js";
import { queueBlobDeletions } from "./deletions.js";
import { pointWorkspace, type SessionRuntime } from "./workspace-sandbox.js";

/**
 * The workspace grants that limit `scope` (a token caller's `workspaces`), or undefined when it
 * reaches every workspace. Its `agents` name agents (`agentNameGrantsOf`).
 */
export function agentGrantsOf(scope: AuthScope): readonly string[] | undefined {
  if (scope.kind !== "token") return undefined;
  const grants = scope.workspaces ?? [];
  return grants === "*" ? undefined : [...grants];
}

/** The agents (names) a token caller may open sessions on; undefined for every one. */
export function agentNameGrantsOf(scope: AuthScope): readonly string[] | undefined {
  return scope.kind === "token" && scope.agents !== "*" ? [...scope.agents] : undefined;
}

/**
 * Whether `scope` reaches workspace `workspace`: its grants, or, for a token caller, the
 * workspace's owner guard names its subject (a workspace a session made for it).
 */
export function reachesWorkspace(scope: AuthScope, workspace: Pick<Environment, "id" | "ownerUserId">): boolean {
  const grants = agentGrantsOf(scope);
  if (grants === undefined || agentGranted(grants, workspace.id)) return true;
  return scope.kind === "token" && workspace.ownerUserId === scope.subject;
}

/**
 * Refuses (the 404 of a missing one) workspace `id` when the caller's grants miss it and, for a
 * token caller, its owner guard does not name the caller's subject.
 */
export async function assertReachesIn(ctx: TenantContext, scope: AuthScope, id: string): Promise<void> {
  const grants = agentGrantsOf(scope);
  if (grants === undefined || agentGranted(grants, id)) return;
  if (scope.kind === "token") {
    const row = await ctx.store.tx((t) => liveEnvironment(t, id));
    if (row && reachesWorkspace(scope, row)) return;
  }
  notFound();
}

/** The subject a request acts for, when it acts for one. */
export function subjectOf(scope: AuthScope): string | undefined {
  return scope.kind === "token" || scope.kind === "subject" ? scope.subject : undefined;
}

/** Who the vault's audit rows name for a request: the subject, else the application. */
export function actorOf(scope: AuthScope): string {
  return subjectOf(scope) ?? "application";
}

/** A request's vault actor: its audit rows' name, and the principal the Tenant's stream names. */
export function vaultActorOf(scope: AuthScope): VaultActor {
  return { actor: actorOf(scope), principal: principalOf(scope) };
}

const notFound = (): never => fail(404, "Agent not found");

/** The Agent, when `grants` reach it; otherwise the 404 of a missing one. */
function reachable(grants: readonly string[] | undefined, id: string): void {
  if (grants !== undefined && !agentGranted(grants, id)) notFound();
}

/** Refuses (the 404 of a missing one) Agent `id` when the caller's grants miss it. */
export function assertReaches(scope: AuthScope, id: string): void {
  reachable(agentGrantsOf(scope), id);
}

/** A pod Agent being deleted is no longer an Agent, here. */
function live(row: Environment | undefined): Environment | undefined {
  return row?.pod?.desired === "deleted" ? undefined : row;
}

/** An Agent's row, unless it is gone or being deleted. */
export async function liveEnvironment(
  t: Tx,
  id: string,
  options: { lock?: boolean } = {},
): Promise<Environment | undefined> {
  return live(await t.environment(id, options));
}

/** The compute state a pod's view reports. */
export function podState(pod: SandboxPodState): string {
  if (pod.observed === "running") return "running";
  if (pod.observed === "creating") return "creating";
  return "stopped";
}

/** The order the states rank in: the first that holds is the Agent's. */
const STATE_RANK: readonly AgentState[] = ["paused", "failing", "input_required", "working", "sleeping"];

/**
 * A workspace's state, from its desired state, its compute and its sessions, and every state that
 * holds with the session behind it (`attention`), highest first. A session waits on a person while
 * it is paused (an approval or an interaction) or uncertain, and the workspace while a required
 * secret of the version its sandbox runs has no value (`unsetSecrets`: a tool would fail when it
 * is called); a session's last turn failed while it is `failed`; a turn runs while it is
 * `running`, `runnable` or `waiting`.
 */
export function stateOf(
  agent: Pick<Environment, "desiredState" | "pod">,
  sessions: readonly Pick<Session, "id" | "status">[],
  unsetSecrets: readonly string[] = [],
): { state: AgentState; attention: AgentAttention[] } {
  const attention: AgentAttention[] = [];
  if (agent.desiredState === "off") attention.push({ state: "paused", reason: "desired off" });
  // A required secret of the version it runs, unset.
  for (const name of unsetSecrets)
    attention.push({ state: "input_required", reason: `secret_unset: required secret ${name} unset` });
  const pod = agent.pod;
  if (pod && (pod.observed === "failed" || pod.observed === "lost") && pod.desired !== "deleted")
    attention.push({ state: "failing", reason: `compute ${pod.observed}${pod.reason ? `: ${pod.reason}` : ""}` });
  // A crash an idle suspend found leaves the pod suspended, not failed: what the Agent wrote since
  // its last suspend is gone all the same, so it is named until a turn starts the pod again.
  else if (pod && pod.reason?.startsWith(CRASHED) && pod.desired !== "deleted")
    attention.push({ state: "failing", reason: `compute crashed: ${pod.reason}` });
  for (const session of sessions) {
    const status = String(session.status);
    const state: AgentState | undefined =
      status === "failed"
        ? "failing"
        : status === "paused" || status === "uncertain"
          ? "input_required"
          : status === "running" || status === "runnable" || status === "waiting"
            ? "working"
            : undefined;
    if (state) attention.push({ state, sessionId: session.id, reason: status });
  }
  attention.sort((a, b) => STATE_RANK.indexOf(a.state) - STATE_RANK.indexOf(b.state));
  return { state: attention[0]?.state ?? "sleeping", attention };
}

/**
 * The sessions whose latest turn ran on this Agent. A deleted Agent's sessions keep its id
 * (`deleteAgent`), so an Agent created again under that id would otherwise read `failing` or
 * `input_required` from turns it never ran. A session whose latest turn started before this Agent
 * was created is left out of its state until it takes a turn here; one with no turn in the turn
 * index (Host feature `turns`) is kept.
 */
export async function ranOnThisAgent<T extends Pick<Session, "id" | "activeTurnId" | "lastTurnId">>(
  t: Tx,
  environment: Pick<Environment, "createdAt">,
  sessions: readonly T[],
): Promise<T[]> {
  const kept: T[] = [];
  for (const session of sessions) {
    const turnId = session.activeTurnId ?? session.lastTurnId;
    const turn = turnId ? await t.turn(session.id, turnId) : undefined;
    if (turn !== undefined && Date.parse(turn.startedAt) < Date.parse(environment.createdAt)) continue;
    kept.push(session);
  }
  return kept;
}

/**
 * Why input files cannot be used: each that is not a version of a Tenant-wide artifact (a
 * session's artifacts go with the session). Pins nothing else: the version is the one named.
 */
export async function fileErrors(t: Tx, files: EnvironmentRecipe["files"]): Promise<string[]> {
  const errors: string[] = [];
  for (const file of files ?? []) {
    if ("files" in file) {
      // Files by hash: each a definition file the Tenant holds.
      const wanted = [...new Set(Object.values(file.files))];
      const held = await t.heldDefinitionFiles(wanted);
      for (const [path, sha256] of Object.entries(file.files))
        if (!held.has(sha256))
          errors.push(`files: ${file.path}/${path} names ${sha256}, which the Tenant does not hold: upload it first (PUT /v1/files/${sha256}).`);
      continue;
    }
    const artifact = await t.artifact(file.artifactId);
    if (!artifact || artifact.sessionId !== null)
      errors.push(`files: ${file.artifactId} is not an artifact of the Tenant (an artifact of a session cannot be one).`);
    else if (!(await t.artifactVersion(file.artifactId, file.version)))
      errors.push(`files: ${file.artifactId} has no version ${file.version}.`);
  }
  return errors;
}

/** Refuses an owner guard a caller acting for a person may not set. */
export function checkGuard(scope: AuthScope, asked: string | null | undefined, current?: string): void {
  const subject = subjectOf(scope);
  if (subject === undefined || asked === undefined) return;
  if (asked === null ? (current !== undefined && current !== subject) : asked !== subject)
    fail(403, "A request acting for a person may set owner only to that person.");
}

/** Asks for a pod's reconcile once the transaction commits (the sandbox signal outbox). */
export function reconcileAfter(t: Tx, id: string): Promise<void> {
  return t.signalSandbox(id, { kind: "reconcile" });
}

/** Tells every process that pod Environment `id`'s host epoch moved to `epoch`, at commit. */
export function revokeHost(t: Tx, id: string, epoch: number): Promise<void> {
  return t.signal({ type: "host.revoked", sandboxId: id, epoch });
}

type PodEnvironment = Environment & { pod: SandboxPodState };

/** Whether applying `environment`'s recipe changes the image its pods run. */
function imageChanges(environment: Environment): boolean {
  return environment.appliedVersion !== environment.version && environment.applied.image !== environment.recipe.image;
}

/**
 * Asks the pod to run (again), with the recipe applied: a new `rev`, so the service applies it.
 * Only a stopped or failed pod is asked, so image and resources never change mid-turn.
 *
 * A pod that runs but whose disk setup failed with its recipe unchanged keeps its pod:
 * the failure is cleared and nothing applied, so its engine, which polls `GET host/setup` with its
 * host token, is told to run the setup again (a new apply would end that token).
 */
async function wantRunning(t: Tx, environment: PodEnvironment, now: string): Promise<void> {
  const pod = environment.pod;
  if (
    pod.desired === "running" &&
    pod.observed === "failed" &&
    pod.reason?.startsWith(SETUP_FAILED) &&
    environment.appliedVersion === environment.version
  ) {
    await t.updateEnvironmentPod(
      environment.id,
      { observed: "creating", startedAt: now, lastActiveAt: now, reason: null },
      now,
    );
    return;
  }
  // A recipe that waits for this start applies now.
  if (environment.appliedVersion !== environment.version)
    await t.updateEnvironment(
      environment.id,
      { applied: environment.recipe, appliedVersion: environment.version },
      now,
    );
  await t.updateEnvironmentPod(
    environment.id,
    {
      // Another image: the digest pinned for the old one goes.
      ...(imageChanges(environment) ? { imageDigest: null } : {}),
      desired: "running",
      rev: environment.pod.rev + 1,
      observed: "creating",
      startedAt: now,
      lastActiveAt: now,
      reason: null,
    },
    now,
  );
}

/**
 * Asks pod Environment `id` to run when it is stopped or failed (a disk copy needs its engine),
 * with its recipe applied, as a turn start would. Answers whether it was not running: not wanted
 * running, or not running yet.
 */
export async function wakePod(ctx: TenantContext, id: string): Promise<boolean> {
  if (!ctx.pods) fail(409, `Workspace ${id} runs on a pod, and this Runtime has no sandbox pods.`, { code: "workspace_unavailable" });
  return ctx.store.tx(async (t) => {
    const environment = await liveEnvironment(t, id, { lock: true });
    const pod = environment?.pod;
    if (!environment || !pod) return false;
    if (pod.observed === "lost")
      fail(409, `Workspace ${id}'s pod was lost (${pod.reason ?? "its volume is gone"}). Reset or restore it.`, {
        code: "workspace_lost",
      });
    const now = new Date().toISOString();
    if (pod.desired !== "running" || pod.observed === "failed") {
      await wantRunning(t, environment as PodEnvironment, now);
      await reconcileAfter(t, id);
    } else await t.updateEnvironmentPod(id, { lastActiveAt: now }, now);
    return pod.desired !== "running" || pod.observed !== "running";
  });
}

/** Whether a disk lease holds `environment` now. */
export function diskHeld(environment: Environment, now = Date.now()): boolean {
  return environment.diskOp !== undefined && Date.parse(environment.diskOp.until) > now;
}

/** Refused while a snapshot or restore copies the disk (a pending seed does not count). */
export function refuseDiskCopy(environment: Environment): void {
  if (diskHeld(environment) && environment.diskOp!.kind !== "seed")
    failRetryLater(`Workspace ${environment.id}'s disk is being copied (${environment.diskOp!.kind}). Try again shortly.`, "workspace_busy");
}

/** Refused while a session that names Environment `id` has a turn running. */
async function refuseBusy(t: Tx, id: string): Promise<void> {
  const busy = (await t.sessionsOnEnvironment<Session>(id)).some(
    (session) => session.activeTurnId !== null,
  );
  if (busy)
    failRetryLater(`Workspace ${id} has a turn running. Cancel it, or wait for it to end.`, "workspace_busy");
}

/**
 * Deletes `environment` (locked, live) in `t`: its vault and credentials at once, its workspace
 * after the commit (the caller's), and the row, or for a pod, the row once its Sandbox is gone.
 * Its disk versions' bytes are queued for deletion after the commit: the caller drains them
 * (`drainDeletions` with the items returned).
 */
export async function deleteIn(
  ctx: TenantContext,
  t: Tx,
  environment: Environment,
  actor: VaultActor,
  reason: "delete" | "deleteAfter",
): Promise<DeletionItem[]> {
  const id = environment.id;
  await t.agentEvent(id, "agent.deleted", { reason });
  // Its triggers and their runs go with it; a timer still armed finds no row.
  await t.deleteAgentTriggers(id);
  // So do its memories and their versions.
  await t.deleteAgentMemories(id);
  await ctx.vault.deleteEnvironmentVault(t, id, actor);
  // Its disk versions go with it; their manifests' bytes after the commit.
  const keys = await queueBlobDeletions(t, await deleteDiskArtifact(ctx, t, id));
  if (environment.pod) {
    const epoch = environment.pod.hostEpoch + 1;
    await t.updateEnvironmentPod(
      id,
      { desired: "deleted", observed: "deleting", rev: environment.pod.rev + 1, hostEpoch: epoch },
      new Date().toISOString(),
    );
    await reconcileAfter(t, id);
    await revokeHost(t, id, epoch);
  } else await t.deleteEnvironment(id);
  return keys;
}

/**
 * Deletes workspaces that have gone unused too long: no turn, recipe change, secret write, stop
 * or reset since. Run by the Tenant sweep; one with a turn running, or its disk being copied,
 * waits for the next sweep. Only the Tenant's retention deletes one (its `lifecycle.deleteAfter`,
 * `PUT /v1/tenant/sandbox`): a workspace with `keep: false` is deleted with every session in it
 * and their history (`deleteWorkspace`). An agent version's own `lifecycle.deleteAfter` is ignored.
 */
export async function sweepUnusedAgents(ctx: TenantContext, now = Date.now()): Promise<void> {
  const { rows, retention } = await ctx.store.tx(async (t) => ({
    rows: await t.listEnvironments(),
    retention: effectiveSandboxConfig(await readSandboxConfig(t)).lifecycle.deleteAfter,
  }));
  if (retention === undefined) return;
  const retentionMs = parseSandboxDuration(retention);
  const retained = (environment: Environment) =>
    retentionMs !== undefined && !environment.keep && Date.parse(environment.lastUsedAt) + retentionMs <= now;
  for (const candidate of rows.filter((environment) => live(environment) !== undefined && retained(environment))) {
    try {
      const deleted = await deleteWorkspace(ctx, candidate.id, "sweep", { reason: "deleteAfter", due: retained });
      if (deleted.deleted)
        ctx.config.logger.info("workspace deleted after the Tenant's lifecycle.deleteAfter", {
          workspaceId: candidate.id,
          sessions: deleted.sessions,
        });
    } catch (error) {
      // Busy (a turn runs, or its disk is being copied): the next sweep tries again.
      if (error instanceof HttpError && error.status === 409) continue;
      ctx.config.logger.warn("workspace deleteAfter failed", {
        workspaceId: candidate.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/** The pod Environment `id` under the row lock, or a 404 or 400. */
async function podEnvironment(t: Tx, id: string): Promise<PodEnvironment> {
  const environment = (await liveEnvironment(t, id, { lock: true })) ?? notFound();
  if (!environment.pod)
    return fail(400, `Workspace ${id} is of kind ${environment.kind}: only a pod workspace stops and resets`);
  return environment as PodEnvironment;
}

/**
 * Gives pod Environment `environment` (locked) a new pod on a new, empty volume, the next volume
 * generation, with its recipe applied: the old Sandbox and volume are retired. With `seed`, the
 * new volume starts from that disk version before any turn: a restore, or the
 * recovery of a lost volume.
 */
export async function newVolume(
  ctx: TenantContext,
  t: Tx,
  environment: Environment,
  options: {
    seed?: { artifactId: string; version: number };
    reason?: "restore" | "lost" | "template";
  } = {},
): Promise<number> {
  const id = environment.id;
  const pod = environment.pod!;
  const now = new Date().toISOString();
  const volumeGen = pod.volumeGen + 1;
  const epoch = pod.hostEpoch + 1;
  await t.updateEnvironment(
    id,
    {
      applied: environment.recipe,
      appliedVersion: environment.version,
      lastUsedAt: now,
      ...(!options.seed
        ? { diskSeed: null, diskOp: null }
        : {
            diskSeed: options.seed,
            diskOp: {
              kind: "seed",
              version: options.seed.version,
              startedAt: now,
              until: new Date(Date.now() + hostTuning().tenant.seedLeaseMs).toISOString(),
            },
          }),
    },
    now,
  );
  await t.updateEnvironmentPod(
    id,
    {
      k8sName: podName(ctx.config.tenantId, id, volumeGen),
      volumeGen,
      retiring: pod.k8sName,
      ...(imageChanges(environment) ? { imageDigest: null } : {}),
      desired: "running",
      observed: "creating",
      rev: pod.rev + 1,
      hostEpoch: epoch,
      joinTokenHash: null,
      podUid: null,
      volumeId: null,
      startedAt: now,
      lastActiveAt: now,
      reason: null,
    },
    now,
  );
  await t.agentEvent(id, "agent.reset", {
    volumeGeneration: volumeGen,
    ...(options.reason ? { reason: options.reason } : {}),
    ...(options.seed ? { from: { version: options.seed.version } } : {}),
  });
  await reconcileAfter(t, id);
  await revokeHost(t, id, epoch);
  return volumeGen;
}

/**
 * A secret write as the vault takes it (`Keys.putEnvironmentSecret`): the typed request, and
 * whether its `via` is the slot's (`viaFromSlot`), so a session follows the slot of the version
 * it runs, rather than this installation's own `via` (Host feature `secret-routing`).
 */
export interface SecretWrite {
  readonly request: PutAgentSecretRequest;
  readonly viaFromSlot: boolean;
}

/**
 * The secret write `raw` asks of workspace `id`. When the version its sandbox runs declares
 * secret slots, the name must be one (`409 secret_not_in_manifest`), and the body is `{ value }`
 * (or `{ headers }` for a `headers` slot) with the binding from the slot; a full typed body is
 * accepted only when its binding is the slot's. Without slots (a workspace no session has run in
 * yet, or a version that declares none), a typed body, or `{ value }`, which is an
 * `environment_variable` (a plain variable in the sandbox) until a session binds the workspace to
 * a version that declares the name with another type: then it moves into that slot
 * (`VaultService.fillEnvironmentSecretSlots`, from `putSession`). Either way a
 * `bearer` or `headers` slot's write may add this installation's routing (Host feature
 * `secret-routing`): `via`, which wins over the slot's, and the gateway's `toolPrefix`, which
 * gives way to the slot's (a different one is accepted, with a warning in the log).
 */
export async function secretRequestFor(
  ctx: TenantContext,
  id: string,
  name: string,
  raw: unknown,
): Promise<SecretWrite> {
  const write = await parseSecretRequest(ctx, id, name, raw);
  // Within the Tenant's Runtime limits `secretValueChars` and `secretHosts`, read for the write.
  const issues = secretRequestIssues(write.request, await ctx.store.tx((t) => readRuntimeLimits(t)));
  if (issues.length > 0) fail(400, issues.join(" "));
  return write;
}

/**
 * A secret write with no slot to fill: a typed body, or `{ value }`, which is an
 * `environment_variable` (`name` is the variable). `{ headers }` and routing need a type that
 * takes them, so they are refused with what to send.
 */
function unslottedRequest(name: string, raw: unknown): PutAgentSecretRequest {
  if (raw !== null && typeof raw === "object" && "type" in raw) return PutAgentSecretRequestSchema.parse(raw);
  const { requestId, value, headers, via, toolPrefix } = PutAgentSecretValueRequestSchema.parse(raw);
  if (headers !== undefined || via !== undefined || toolPrefix !== undefined || value === undefined)
    fail(
      400,
      `Secret ${name} has no slot to take its type from: send { "value": "…" } for a plain variable, or a typed body ({ "type": "bearer", "url": "…", "value": "…" }, { "type": "headers", … }).`,
    );
  return PutAgentSecretRequestSchema.parse({
    ...(requestId === undefined ? {} : { requestId }),
    type: "environment_variable",
    value,
  });
}

async function parseSecretRequest(
  ctx: TenantContext,
  id: string,
  name: string,
  raw: unknown,
): Promise<SecretWrite> {
  // A workspace has the slots of the version its sandbox runs.
  const environment = await ctx.store.tx((t) => liveEnvironment(t, id));
  const slots = environment?.applied.secrets;
  if (!environment || slots === undefined) return { request: unslottedRequest(name, raw), viaFromSlot: false };
  const named = `${environment.sandboxAgent?.name}@${environment.sandboxAgent?.version}`;
  const slot =
    slots[name] ??
    fail(
      409,
      `Workspace ${id}'s agent version (${named}) declares no secret ${name}: add the slot to the version's runtime section and publish it, then open a session on the new version in this workspace.`,
      { code: "secret_not_in_manifest", details: { declared: Object.keys(slots).sort() } },
    );
  const full = slotRequest(slot);
  const slotVia = typeof full.via === "string" ? full.via : undefined;
  const routed = slot.type === "bearer" || slot.type === "headers";
  /** The write's prefix gives way to the slot's: said in the log when they differ. */
  const prefixed = (toolPrefix: string | undefined) => {
    if (routed && toolPrefix !== undefined && slot.toolPrefix !== undefined && toolPrefix !== slot.toolPrefix)
      ctx.config.logger.warn("secret tool prefix gives way to the manifest's", {
        environmentId: id,
        secret: name,
        manifest: named,
      });
  };
  if (raw !== null && typeof raw === "object" && "type" in raw) {
    const body = PutAgentSecretRequestSchema.parse(raw);
    // This installation's routing (`gateway-credentials`, `secret-routing`): its via and the
    // gateway's tool prefix are its own to add.
    const { requestId: _, value: _v, headers: _h, toolPrefix, via, ...binding } = body as PutAgentSecretRequest & {
      value?: string;
      headers?: unknown;
      toolPrefix?: string;
      via?: string;
    };
    const { via: _s, ...slotBinding } = full;
    if (canonical(binding) !== canonical(slotBinding))
      fail(409, `Secret ${name}'s type and binding come from workspace ${id}'s agent version: send only its value ({ "value": "…" }).`, {
        code: "secret_not_in_manifest",
      });
    prefixed(toolPrefix);
    if (!routed || (via !== undefined && via !== slotVia)) return { request: body, viaFromSlot: false };
    // No via of its own: the slot's, which a session reads from the version it runs.
    return {
      request: PutAgentSecretRequestSchema.parse({ ...body, ...(slotVia === undefined ? {} : { via: slotVia }) }),
      viaFromSlot: slotVia !== undefined,
    };
  }
  const { requestId, value, headers, via, toolPrefix } = PutAgentSecretValueRequestSchema.parse(raw);
  if (!routed && (via !== undefined || toolPrefix !== undefined))
    fail(400, `Secret ${name} is an ${slot.type}: via and toolPrefix are for a bearer or headers secret.`);
  if (toolPrefix !== undefined && via === undefined && slotVia === undefined)
    fail(400, `toolPrefix needs via: Secret ${name}'s slot names none, so send one with the value.`);
  prefixed(toolPrefix);
  const withId = {
    ...(requestId === undefined ? {} : { requestId }),
    ...(toolPrefix === undefined ? {} : { toolPrefix }),
  };
  // The write's via wins over the slot's (`secret-routing`); the URL still picks the credential.
  const routing = via === undefined ? {} : { via };
  const viaFromSlot = via === undefined && slotVia !== undefined;
  if (slot.type === "headers") {
    if (headers === undefined) fail(400, `Secret ${name} is a headers credential: send { "headers": { … } }.`);
    return { request: PutAgentSecretRequestSchema.parse({ ...withId, ...full, ...routing, headers }), viaFromSlot };
  }
  if (value === undefined) fail(400, `Secret ${name} takes a value: send { "value": "…" }.`);
  return { request: PutAgentSecretRequestSchema.parse({ ...withId, ...full, ...routing, value }), viaFromSlot };
}

/**
 * A slot's type and binding, as a secret write's fields (without the value). A slot's
 * `toolPrefix` stays the slot's: a session reads it from the version it runs.
 */
function slotRequest(slot: EnvironmentSecretSlot): Record<string, unknown> {
  const { required: _r, description: _d, ...binding } = slot;
  if ("toolPrefix" in binding) {
    const { toolPrefix: _p, ...rest } = binding;
    return rest;
  }
  return binding;
}

/**
 * `POST /v1/workspaces/{id}/stop`: suspends a workspace's pod. Its volume is kept, and the next
 * turn of a session in it starts it again. Refused during a turn.
 */
export async function stopAgent(ctx: TenantContext, id: string, scope: AuthScope): Promise<void> {
  await assertReachesIn(ctx, scope, id);
  return ctx.store.tx(async (t) => {
    const environment = await podEnvironment(t, id);
    await refuseBusy(t, id);
    const pod = environment.pod;
    const now = new Date().toISOString();
    if (pod.desired === "running" && pod.observed !== "lost") {
      const epoch = pod.hostEpoch + 1;
      await t.updateEnvironmentPod(id, { desired: "suspended", rev: pod.rev + 1, hostEpoch: epoch }, now);
      await t.agentEvent(id, "agent.suspended", { reason: "stop" });
      await reconcileAfter(t, id);
      await revokeHost(t, id, epoch);
    }
    await t.updateEnvironment(id, { lastUsedAt: now }, now);
  });
}

/**
 * `POST /v1/workspaces/{id}/reset`: a new pod on a new, empty volume (the next volume
 * generation), with a new join token and the recipe applied; the old Sandbox and volume are
 * deleted. Leaves `lost` and `failed`. Refused during a turn, and while an earlier reset's
 * Sandbox is still being deleted.
 */
export async function resetAgent(ctx: TenantContext, id: string, scope: AuthScope): Promise<void> {
  await assertReachesIn(ctx, scope, id);
  // A missing Environment is a 404, and one of another kind a 400, with or without sandbox pods.
  await ctx.store.tx((t) => podEnvironment(t, id));
  await requirePods(ctx.pods, "Resetting a pod Agent");
  return ctx.store.tx(async (t) => {
    const environment = await podEnvironment(t, id);
    await refuseBusy(t, id);
    refuseDiskCopy(environment);
    const pod = environment.pod;
    if (pod.retiring !== undefined)
      failRetryLater(`Workspace ${id} is still deleting its previous volume. Try again shortly.`, "workspace_busy");
    await newVolume(ctx, t, environment);
  });
}

/**
 * `GET /v1/workspaces/{id}/events`: the workspace's lifecycle stream. The store keeps it under
 * the Agent event names; it is read as the workspace's (`asWorkspaceEvent`), and `types` are
 * workspace event types.
 */
export async function agentEventsOf(
  ctx: TenantContext,
  id: string,
  scope: AuthScope,
  query: AgentEventsQuery = {},
): Promise<{ events: WorkspaceEvent[] }> {
  await assertReachesIn(ctx, scope, id);
  const types = query.types ? storedTypesOf(query.types as WorkspaceEventType[]) : undefined;
  // One read returns at most the Tenant's Runtime limit `environmentEventItems`; `from` reads on.
  const stored = await ctx.store.tx(async (t) =>
    t.agentEvents(id, {
      ...query,
      ...(types === undefined ? {} : { types }),
      limit: (await readRuntimeLimits(t)).environmentEventItems,
    }),
  );
  return { events: stored.flatMap((event) => asWorkspaceEvent(event) ?? []) };
}

/**
 * Refuses workspace `agent` when its kind is `virtual`, which was removed: it runs nothing until
 * a session on a `pod` version repoints it (`409 virtual_sandbox_removed`). `pods`: whether this
 * Runtime has sandbox pods, so the message names the next step.
 */
export function refuseVirtualAgent(agent: Pick<Environment, "id" | "kind">, pods: boolean): void {
  if (agent.kind !== "virtual") return;
  fail(
    409,
    `Workspace ${agent.id} has kind "virtual", which was removed: every sandbox runs as a pod on Kubernetes. Open a new session in it on an agent version with runtime.kind "pod": its sandbox moves to a pod, keeping its id and vault${pods ? "" : `. This Runtime has no sandbox pods yet: ${ENABLE_PODS}`}.`,
    { code: VIRTUAL_KIND_REMOVED, details: { agentId: agent.id, workspace: agent.id } },
  );
}

/** Records the attachment on the session's log and on the Environment's stream. */
export async function recordAttachment(t: Tx, sessionId: string, agentId: string) {
  await t.event(sessionId, null, "workspace.attached", { workspaceId: agentId, agentId });
  await t.agentEvent(agentId, "agent.attached", { sessionId });
}

/**
 * Checks a turn start on a session that names an Environment, in the command's transaction
 * after the session row lock: the Environment still exists, a token caller's grants reach it,
 * its owner guard admits the session's owner, and no disk copy holds it. Other sessions' turns
 * do not stop it. Holds the Environment row's lock until the transaction ends, so a turn
 * start and disk work on one Environment are decided one after the other.
 *
 * A pod Environment must also be usable: not lost (`workspace_lost`), on a Runtime with
 * sandbox pods (`workspace_unavailable`). A stopped or failed pod is asked to run again, with
 * its recipe applied, after the commit. A computer is not: it wakes on the run's
 * first command; only a failed one is asked to run, and a running one's turn counts as use.
 *
 * A workflow session starts a turn only as the linked session of a flow an agent called: one
 * opened on a flow Agent before is `409 agent_is_flow`, and so are the messages queued on it.
 */
export async function checkAgentTurn(
  t: Tx,
  session: Session,
  scope: AuthScope,
  ctx?: TenantContext,
): Promise<void> {
  // A flow runs only as a tool an agent calls (Host feature `flows-as-tools`): a workflow session
  // the Runtime did not open for a call (`flowRootId`) was opened on a flow Agent before, and
  // starts no turn. One already running runs to its end.
  if (isWorkflowManifest(session.manifest) && session.flowRootId === undefined)
    fail(
      409,
      `Session ${session.id} runs a flow as its Agent's own manifest, and a flow runs only as a tool an agent calls: it starts no new turn. Call the flow from an agent (a subagent whose body is the flow) and send the message to that agent's session.`,
      { code: "agent_is_flow", details: { sessionId: session.id } },
    );
  // A version this Runtime no longer serves (memory, triggers, selfWake) starts no turn: a session
  // opened on it before keeps its history.
  if (!isWorkflowManifest(session.manifest) && session.definition !== undefined) {
    const version = await t.agentManifest(session.definition.name, session.definition.version);
    const removed = version === undefined ? undefined : removedBuiltinRefusal(version.body);
    if (removed)
      fail(409, `Session ${session.id} runs ${session.definition.name}@${session.definition.version}. ${removed.message}`, {
        code: "builtin_unavailable",
        fix: `Publish a version without them, then open a new session on it.`,
        details: { sessionId: session.id, fields: removed.fields },
      });
  }
  // The session runs in a workspace, whose sandbox follows its version.
  if (session.runtime !== undefined && ctx !== undefined)
    return checkWorkspaceTurn(t, session, session.runtime, scope, ctx);
  const id = session.environmentId;
  if (id === undefined) return;
  const grants = agentGrantsOf(scope);
  if (grants !== undefined && !agentGranted(grants, id))
    fail(403, `This token does not reach workspace ${id}.`, { code: "workspace_not_granted" });
  const environment = await liveEnvironment(t, id, { lock: true });
  if (!environment)
    return fail(409, `Workspace ${id} was deleted. Create it again to continue this session.`, {
      code: "workspace_unavailable",
    });
  if (environment.ownerUserId !== undefined && environment.ownerUserId !== session.ownerUserId)
    fail(403, `Workspace ${id} is for another owner's sessions (its owner guard).`, {
      code: "workspace_owner_mismatch",
    });
  // The harness the turn would run on: a pod about to wake runs its recipe's. A
  // session never moves to another harness: its state is that harness's. An Environment's
  // harness never changes since protocol 14, so this refuses a session whose Environment id was
  // deleted and made again with another harness, and an Environment changed in place before
  // protocol 14 whose recipe (a pod's, at its wake) names another harness than it applied.
  const waking = environment.pod !== undefined && (environment.pod.desired !== "running" || environment.pod.observed === "failed");
  const runs = waking ? environment.recipe.harness : environment.applied.harness;
  if (!isWorkflowManifest(session.manifest) && runs !== harnessOf(session))
    fail(409, `Workspace ${id} runs the ${runs} harness, and this session runs ${harnessOf(session)}: open a new session to run on it.`, {
      code: "harness_mismatch",
      details: { harness: harnessOf(session), agentHarness: runs },
    });
  if (environment.kind === "none") return;
  refuseVirtualAgent(environment, ctx?.pods !== undefined);
  await wakeForTurn(t, environment, ctx);
}

/**
 * A turn start's checks on a protocol 19 session, in the command's transaction after the session
 * row lock: its workspace still exists, a token caller's grants reach it, its owner guard admits
 * the session's owner, and its sandbox runs the session's version's settings, or is repointed to
 * them when no other session in it has a turn (`pointWorkspace`). A session on a version with no
 * sandbox wakes nothing.
 */
async function checkWorkspaceTurn(
  t: Tx,
  session: Session,
  runtime: SessionRuntime,
  scope: AuthScope,
  ctx: TenantContext,
): Promise<void> {
  const id = session.workspaceId ?? session.environmentId ?? session.agentId;
  let workspace = await liveEnvironment(t, id, { lock: true });
  if (!workspace)
    return fail(409, `Workspace ${id} was deleted: this session has nowhere to run.`, {
      code: "workspace_unavailable",
      fix: "Open a new session.",
    });
  if (!reachesWorkspace(scope, workspace))
    fail(403, `This token does not reach workspace ${id}.`, { code: "workspace_not_granted" });
  if (workspace.ownerUserId !== undefined && workspace.ownerUserId !== session.ownerUserId)
    fail(403, `Workspace ${id} is for another owner's sessions (its owner guard).`, {
      code: "workspace_owner_mismatch",
    });
  workspace = await pointWorkspace(ctx, t, workspace, session, runtime);
  if (runtime.kind === "none") return;
  await wakeForTurn(t, workspace, ctx);
}

/**
 * The part of a turn start's checks on a pod Environment (locked, live): no disk copy holds it,
 * the Runtime has sandbox pods, its pod is not lost; a stopped or failed pod is asked to run
 * again, with its recipe applied, after the commit, and a running one counts the turn as use.
 */
export async function wakeForTurn(t: Tx, environment: Environment, ctx?: TenantContext): Promise<void> {
  const id = environment.id;
  // A snapshot or restore copies the disk between turns; a seed's turn waits.
  refuseDiskCopy(environment);
  const pod = environment.pod;
  if (!pod) return;
  if (!ctx?.pods)
    fail(409, `Workspace ${id} runs on a pod, and this Runtime has no sandbox pods: ${ENABLE_PODS}.`, {
      code: "workspace_unavailable",
    });
  if (pod.observed === "lost")
    fail(409, `Workspace ${id}'s pod was lost (${pod.reason ?? "its volume is gone"}). Reset it to continue.`, {
      code: "workspace_lost",
    });
  const now = new Date().toISOString();
  // A computer wakes on its first command: its run goes to the harness container,
  // and the run's first sandbox call opens it (`computer.open` → `computerAccess` → `wakePod`).
  // A failed one is still asked to run, so a turn revives it; a running one counts the turn as use.
  if (ctx?.pods?.computer !== undefined) {
    if (pod.observed === "failed") {
      await wantRunning(t, environment as PodEnvironment, now);
      await reconcileAfter(t, id);
    } else if (pod.desired === "running") await t.updateEnvironmentPod(id, { lastActiveAt: now }, now);
    return;
  }
  if (pod.desired !== "running" || pod.observed === "failed") {
    await wantRunning(t, environment as PodEnvironment, now);
    await reconcileAfter(t, id);
  } else await t.updateEnvironmentPod(id, { lastActiveAt: now }, now);
}

/** A sessions reset detaches every session from its Environment: each one's stream says so. */
export async function detachAllSessions(t: Tx): Promise<void> {
  for (const environment of await t.listEnvironments()) {
    const sessions = await t.sessionsOnEnvironment(environment.id);
    if (sessions.length === 0) continue;
    await t.environment(environment.id, { lock: true });
    for (const session of sessions)
      await t.agentEvent(environment.id, "agent.detached", {
        sessionId: session.id,
        reason: "reset",
      });
  }
}

/**
 * Marks the end of a turn's segment on Environment `id`: it was used now (`deleteAfter` counts
 * from here), and for a running pod idle counts from now and the idle timer is armed.
 * Best effort.
 */
export async function touchAgent(ctx: TenantContext, id: string): Promise<void> {
  try {
    await ctx.store.tx(async (t) => {
      const environment = await liveEnvironment(t, id, { lock: true });
      if (!environment) return;
      const now = new Date();
      const iso = now.toISOString();
      await t.updateEnvironment(id, { lastUsedAt: iso }, iso);
      if (!environment.pod || environment.pod.desired !== "running") return;
      await t.updateEnvironmentPod(id, { lastActiveAt: iso }, iso);
      const idleMs = idleMsOf(await readSandboxConfig(t), environment);
      await t.signalSandbox(id, { kind: "arm", timer: "idle", at: now.getTime() + idleMs });
    });
  } catch (error) {
    ctx.config.logger.warn("environment use not recorded", {
      environmentId: id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Re-arms the idle timer of every running pod after the Tenant's settings change, so a shorter
 * `limits.idle` applies to pods already idle (the settings are read whenever a timer is
 * set). Best effort.
 */
export async function rearmPodTimers(ctx: TenantContext): Promise<void> {
  if (!ctx.pods) return;
  try {
    const { rows, config } = await ctx.store.tx(async (t) => ({
      rows: await t.listEnvironments(),
      config: await readSandboxConfig(t),
    }));
    for (const row of rows)
      if (row.pod?.desired === "running")
        await ctx.sandboxSignal(row.id, {
          kind: "arm",
          timer: "idle",
          at: Date.parse(row.pod.lastActiveAt ?? row.createdAt) + idleMsOf(config, row),
        });
  } catch (error) {
    ctx.config.logger.warn("pod idle timers not re-armed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Session lookups for the sandbox route handlers (`core/sandbox-routes.ts`). */
export function sandboxRouteDeps(ctx: TenantContext): SandboxRouteDeps {
  return {
    sandbox: {
      run: async (ref, spec, tool, input, signal) => {
        if (ref.environmentId !== undefined) await awaitComputerSeed(ctx, ref.environmentId, signal);
        return ctx.sandbox.run(ref, spec, tool, input, signal);
      },
    },
    session: (id) => ctx.store.tx((t) => sessionOf(t, id)),
  };
}

/**
 * Waits until computer `id`'s pending disk seed (a restore's, a fork's, `from`'s) is written,
 * starting it, as `computer.open` does before a turn's first call: an app's tool before it would
 * find a new, empty volume, and what it wrote would be cleared by the seed's copy. A pod with an
 * engine waits for its seed itself (the join says it is `seeding`).
 */
async function awaitComputerSeed(ctx: TenantContext, id: string, signal: AbortSignal): Promise<void> {
  if (!ctx.pods?.computer) return;
  const deadline = Date.now() + hostTuning().pods.readyDeadlineMs;
  for (;;) {
    const environment = await ctx.store.tx((t) => t.environment(id));
    if (!environment?.diskSeed || environment.diskSeed.written || environment.kind !== "pod") return;
    void runPendingSeed(ctx, id);
    if (Date.now() > deadline) failRetryLater(`Workspace ${id}'s disk is still being copied.`, "workspace_busy");
    if (signal.aborted) throw signal.reason;
    await new Promise((resolve) => setTimeout(resolve, hostTuning().pods.enginePollMs));
  }
}

/** The limits an Agent's view shows: its storage's, without its triggers'. */
export function storageView({ triggers: _, ...storage }: StorageLimits): Omit<StorageLimits, "triggers"> {
  return storage;
}
