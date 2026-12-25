/**
 * A session's sandbox (protocol 21, `/v1/sessions/{id}/sandbox`): the computer with its
 * `/workspace` disk and disk versions, and the vault that holds the session's secrets. A session
 * gets one when it opens (`createSandboxIn`), and the subagents and flows it opens run on it. Its
 * kind follows the agent version (`session-sandbox.ts`): a new sandbox has no pod
 * (`kind: none`) until a turn of a version with a pod. In the store a sandbox is an Environment,
 * keyed by an id of its own (`sbx_…`) and naming its session (`sessionId`).
 *
 * - **keep.** A session with `keep: false` (the default) is deleted with its sandbox by the
 *   Tenant's retention once the sandbox has gone unused (`deleteAt`, `sweepUnusedAgents`).
 * - **Access** is the session's: a caller acting for a person reaches only its sessions'
 *   sandboxes; any other is the 404 of a missing session.
 */
import {
  DEFAULT_HARNESS,
  type EnvironmentRecipe,
  type AddSandboxStepsRequest,
  type PatchSandboxRequest,
  type SessionSetupStep,
  type PatchSessionRequest,
  type SandboxComputer,
  type SandboxView,
  type SessionView,
} from "@nylorun/core/contracts";
import { parseSandboxDuration } from "@nylorun/core/define";
import { canonical } from "../shared/canonical.js";
import { checkComputer, setSandboxComputer } from "./session-sandbox.js";
import { withSteps } from "../sandbox/steps.js";
import { runAddedSteps } from "../sandbox/computer.js";
import type { Environment, Tx } from "../store/types.js";
import { effectiveSandboxConfig, readSandboxConfig } from "../sandbox/tenant-config.js";
import { diskHeld, liveEnvironment, podState, ranOnThisAgent, stateOf, storageView } from "./agents.js";
import { accessOf } from "./auth.js";
import { lockedSession, sessionOf, type AuthScope, type Session, type TenantContext } from "./context.js";
import { fail } from "./http.js";
import { labelIssues, limitsInForce, readTenantLimits } from "./limits.js";
import { readRuntimeLimits } from "./runtime-limits.js";
import type { VaultActor } from "../vault/service.js";

/** What a sandbox with no pod yet runs: nothing, on our harness. */
export function emptyRecipe(): EnvironmentRecipe {
  return { harness: DEFAULT_HARNESS, lifecycle: {} };
}

/** The id of the sandbox session `session` runs on. */
export function sandboxIdOf(session: Pick<Session, "workspaceId" | "environmentId" | "agentId">): string {
  return session.workspaceId ?? session.environmentId ?? session.agentId;
}

/** The session that owns the sandbox `session` runs on: its own id, or its root's. */
export function sandboxOwnerOf(session: Pick<Session, "id" | "sandboxOf">): string {
  return session.sandboxOf ?? session.id;
}

const gone = (sessionId: string): never =>
  fail(404, `Session ${sessionId} has no sandbox: it was deleted.`, { code: "sandbox_unavailable" });

/**
 * The sandbox of session `sessionId`, as the caller reaches it: the session's own, or, for a
 * subagent's or a flow's session, the one it shares. The 404 of a missing session when the
 * caller does not reach the session.
 */
export async function sessionSandbox(
  ctx: TenantContext,
  sessionId: string,
  scope: AuthScope,
): Promise<{ session: Session; sandboxId: string }> {
  const session = await ctx.store.tx((t) => sessionOf(t, sessionId, accessOf(scope)));
  return { session, sandboxId: sandboxIdOf(session) };
}

/** When the sandbox is deleted if it stays unused: `null` unless `keep: false` under a retention. */
async function deleteAtOf(t: Tx, environment: Environment): Promise<string | null> {
  if (environment.keep) return null;
  const after = effectiveSandboxConfig(await readSandboxConfig(t)).lifecycle.deleteAfter;
  const ms = after === undefined ? undefined : parseSandboxDuration(after);
  return ms === undefined ? null : new Date(Date.parse(environment.lastUsedAt) + ms).toISOString();
}

/**
 * `GET /v1/sessions/{id}/sandbox`'s view of `environment`, owned by session `owner`; `subject`:
 * a caller acting for a person sees only its sessions on it.
 */
export async function sandboxViewOf(
  t: Tx,
  environment: Environment,
  owner: string,
  subject: string | undefined,
): Promise<SandboxView> {
  const sessions = await t.sessionsInWorkspace<Session>(environment.id);
  const visible = sessions.filter((session) => subject === undefined || session.ownerUserId === subject);
  const { state, attention } = stateOf(environment, await ranOnThisAgent(t, environment, visible));
  const pod = environment.pod;
  return {
    id: environment.id,
    session: environment.sessionId ?? owner,
    keep: environment.keep,
    kind: environment.kind === "pod" ? "pod" : "none",
    recipe: environment.kind === "none" ? null : environment.recipe,
    computer: environment.computer ?? null,
    steps: environment.steps ?? [],
    agent: environment.sandboxAgent
      ? { name: environment.sandboxAgent.name, version: environment.sandboxAgent.version }
      : null,
    state,
    attention,
    desired: environment.desiredState,
    compute: {
      state: pod ? podState(pod) : "ready",
      ...(pod
        ? {
            pod: {
              desired: pod.desired,
              observed: pod.observed,
              volumeGeneration: pod.volumeGen,
              hostEpoch: pod.hostEpoch,
              ...(pod.reason ? { reason: pod.reason } : {}),
              ...(pod.imageDigest ? { imageDigest: pod.imageDigest } : {}),
            },
          }
        : {}),
    },
    limits: storageView(limitsInForce(await readTenantLimits(t), environment.recipe.limits)),
    sessions: visible.map((session) => ({
      id: session.id,
      ownerUserId: session.ownerUserId,
      status: String(session.status),
      activeTurnId: session.activeTurnId,
    })),
    ...(environment.kind === "none"
      ? {}
      : {
          disk: {
            latestVersion: (await t.diskArtifact(environment.id))?.latestVersion || null,
            operation: diskHeld(environment)
              ? {
                  kind: environment.diskOp!.kind,
                  ...(environment.diskOp!.version === undefined ? {} : { version: environment.diskOp!.version }),
                  startedAt: environment.diskOp!.startedAt,
                }
              : null,
          },
        }),
    deleteAt: await deleteAtOf(t, environment),
    lastUsedAt: environment.lastUsedAt,
    createdAt: environment.createdAt,
    updatedAt: environment.updatedAt,
  };
}

/**
 * Creates sandbox `id` for session `sessionId` in `t` with its vault, within the Tenant's limit
 * on their number: no pod yet (`kind: none`), no manifest. `"exists"` when one has this id.
 */
export async function createSandboxIn(
  ctx: TenantContext,
  t: Tx,
  id: string,
  options: {
    sessionId: string;
    keep: boolean;
    actor: VaultActor;
    /**
     * The person whose sandbox it is (a session opened acting for them): the credential provider
     * is asked for that owner's keys. None for an application's session.
     */
    owner?: string;
    /** The session's own computer settings, checked against the Tenant's limits. */
    computer?: SandboxComputer;
    /** The session's own setup steps, checked against the Tenant's limits. */
    steps?: readonly SessionSetupStep[];
  },
): Promise<Environment | "exists"> {
  if (options.computer) await checkComputer(t, options.computer);
  const steps = options.steps?.length ? await withSteps(t, [], options.steps) : [];
  const now = new Date().toISOString();
  const config = effectiveSandboxConfig(await readSandboxConfig(t));
  const row: Environment = {
    id,
    kind: "none",
    metadata: {},
    keep: options.keep,
    sessionId: options.sessionId,
    ...(options.owner === undefined ? {} : { ownerUserId: options.owner }),
    ...(options.computer ? { computer: options.computer } : {}),
    ...(steps.length > 0 ? { steps: [...steps] } : {}),
    recipe: emptyRecipe(),
    applied: emptyRecipe(),
    version: 1,
    appliedVersion: 1,
    lastUsedAt: now,
    createdAt: now,
    updatedAt: now,
    desiredState: "on",
  };
  const created = await t.createEnvironment(row, config.limits.environments);
  if (created === "limit")
    fail(409, `This Tenant allows at most ${config.limits.environments} sandboxes.`, {
      code: "limit_exceeded",
      details: { limit: "environments", max: config.limits.environments },
      fix: "Delete sessions you no longer need (DELETE /v1/sessions/{id}), or raise the Tenant's limit.",
    });
  if (created === "exists") return "exists";
  await ctx.vault.createEnvironmentVault(t, id, options.actor);
  await t.sandboxRecord(id, "workspace.created", { keep: options.keep });
  return row;
}

/** The live sandbox `id` of session `sessionId`, or the 404 of a deleted one. */
async function liveSandbox(t: Tx, id: string, sessionId: string, lock = false): Promise<Environment> {
  return (await liveEnvironment(t, id, { lock })) ?? gone(sessionId);
}

/** `GET /v1/sessions/{id}/sandbox`. */
export async function getSandbox(ctx: TenantContext, sessionId: string, scope: AuthScope): Promise<SandboxView> {
  const { session, sandboxId } = await sessionSandbox(ctx, sessionId, scope);
  return ctx.store.tx(async (t) =>
    sandboxViewOf(t, await liveSandbox(t, sandboxId, sessionId), sandboxOwnerOf(session), accessOf(scope)?.owner),
  );
}

/**
 * `PATCH /v1/sessions/{id}/sandbox`: sets the session's own computer settings (`null` clears
 * them), from its computer's next start. The sandbox a session shares with the session that
 * opened it is changed only through that session.
 */
export async function patchSandbox(
  ctx: TenantContext,
  sessionId: string,
  body: PatchSandboxRequest,
  scope: AuthScope,
): Promise<SandboxView> {
  const { session, sandboxId } = await sessionSandbox(ctx, sessionId, scope);
  const owner = sandboxOwnerOf(session);
  if (owner !== sessionId)
    fail(409, `Session ${sessionId} runs on session ${owner}'s sandbox: change it through that session.`, {
      code: "request_rejected",
      fix: `PATCH /v1/sessions/${owner}/sandbox`,
    });
  return ctx.store.tx(async (t) => {
    const existing = await liveSandbox(t, sandboxId, sessionId, true);
    if (canonical(body.computer) !== canonical(existing.computer ?? null)) await setSandboxComputer(t, existing, body.computer);
    const now = new Date().toISOString();
    await t.updateEnvironment(sandboxId, { lastUsedAt: now }, now);
    return sandboxViewOf(t, (await t.environment(sandboxId)) ?? existing, owner, accessOf(scope)?.owner);
  });
}

/**
 * `POST /v1/sessions/{id}/sandbox/steps` (Host feature `session-setup-steps`): adds setup steps to
 * the session's sandbox. A computer that is running or suspended takes the new ones at once
 * (`runAddedSteps`, which wakes a suspended one: its resume would run no setup); one not started
 * yet runs them at its first start, as it runs every step on a new disk.
 * Only the session that owns the sandbox adds to it.
 */
export async function addSandboxSteps(
  ctx: TenantContext,
  sessionId: string,
  body: AddSandboxStepsRequest,
  scope: AuthScope,
): Promise<SandboxView> {
  const { session, sandboxId } = await sessionSandbox(ctx, sessionId, scope);
  const owner = sandboxOwnerOf(session);
  if (owner !== sessionId)
    fail(409, `Session ${sessionId} runs on session ${owner}'s sandbox: add steps through that session.`, {
      code: "request_rejected",
      fix: `POST /v1/sessions/${owner}/sandbox/steps`,
    });
  const { view, added, running } = await ctx.store.tx(async (t) => {
    const existing = await liveSandbox(t, sandboxId, sessionId, true);
    const before = existing.steps ?? [];
    const steps = await withSteps(t, before, body.steps);
    const now = new Date().toISOString();
    const added = steps.length > before.length;
    await t.updateEnvironment(sandboxId, { ...(added ? { steps: [...steps] } : {}), lastUsedAt: now }, now);
    const pod = existing.pod;
    return {
      view: await sandboxViewOf(t, (await t.environment(sandboxId)) ?? existing, owner, accessOf(scope)?.owner),
      added,
      // Running or starting: a start runs its open's setup first, then these (one at a time).
      // Suspended (idle or stopped) too: a resume runs no setup, so the steps run now, waking it.
      running: pod !== undefined && pod.desired !== "deleted" && pod.observed !== "failed" && pod.observed !== "lost",
    };
  });
  // A running or suspended computer takes them now; a failure is its event, and the steps stay to run again.
  // Sent again, a step that failed runs again now (a retry): only what the disk lacks runs.
  if (running && ctx.pods?.computer)
    void runAddedSteps(ctx, sandboxId).catch((error: unknown) =>
      ctx.config.logger.warn("sandbox setup steps not run", {
        sandboxId,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  return view;
}

/**
 * `PATCH /v1/sessions/{id}` (protocol 21): replaces its metadata and sets `keep`, which its
 * sandbox keeps (the Tenant's retention reads it there). Only a session that owns its sandbox
 * takes `keep`: a subagent's or a flow's goes with the session that opened it.
 */
export async function patchSession(
  ctx: TenantContext,
  sessionId: string,
  body: PatchSessionRequest,
  scope: AuthScope,
  view: (t: Tx, session: Session) => Promise<SessionView>,
): Promise<SessionView> {
  return ctx.store.tx(async (t) => {
    const issues = labelIssues(body.metadata, await readRuntimeLimits(t));
    if (issues.length > 0) fail(400, issues.join(" "));
    const session = await lockedSession(t, sessionId, accessOf(scope));
    if (body.keep !== undefined) {
      const owner = sandboxOwnerOf(session);
      if (owner !== sessionId)
        fail(409, `Session ${sessionId} runs on session ${owner}'s sandbox, and is kept as long as that session is.`, {
          code: "request_rejected",
          fix: `PATCH /v1/sessions/${owner} with keep.`,
        });
      const sandbox = await liveSandbox(t, sandboxIdOf(session), sessionId, true);
      if (sandbox.keep !== body.keep) {
        const now = new Date().toISOString();
        await t.updateEnvironment(sandbox.id, { keep: body.keep, lastUsedAt: now }, now);
      }
    }
    if (body.metadata !== undefined && canonical(body.metadata) !== canonical(session.metadata ?? {})) {
      session.metadata = body.metadata;
      await t.put("sessions", sessionId, session);
    }
    return view(t, session);
  });
}
