/**
 * Workspaces (protocol 19, `/v1/workspaces/{id}`): where sessions run. A workspace is an id,
 * the developer's `metadata`, a vault, and a sandbox with its `/workspace` disk; it names no
 * agent. Its sandbox follows the agent versions of the sessions that run in it
 * (`workspace-sandbox.ts`): a new workspace has none (`kind: none`) until a session on a version
 * with a pod opens in it. In the store a workspace is an Environment with no manifest.
 *
 * - **keep.** A workspace made with `PUT` keeps (`keep: true`) until it is deleted. One a session
 *   makes for itself (`keep: false`) is deleted with its last session, or by the Tenant's
 *   retention once it has gone unused (`deleteAt`, `sweepUnusedAgents`).
 * - **Delete** cascades: every session in it goes with its history (`deleteWorkspace`).
 * - **Access** is an Agent's (protocol 16–18): a token caller reaches the ids its grants match,
 *   any other is the 404 of a missing one; the owner guard admits only its owner's sessions.
 */
import { createHash } from "node:crypto";
import {
  agentGranted,
  DEFAULT_HARNESS,
  type EnvironmentRecipe,
  type PatchWorkspaceRequest,
  type PutWorkspaceRequest,
  type WorkspaceComputer,
  type WorkspaceView,
} from "@nylorun/core/contracts";
import { newWorkspaceId } from "@nylorun/core/compatibility";
import { parseSandboxDuration } from "@nylorun/core/define";
import { canonical } from "../store/canonical.js";
import { checkComputer, setWorkspaceComputer } from "./workspace-sandbox.js";
import type { Environment, Tx } from "../store/types.js";
import { effectiveSandboxConfig, readSandboxConfig } from "../sandbox/tenant-config.js";
import {
  agentGrantsOf,
  checkGuard,
  diskHeld,
  liveEnvironment,
  podState,
  reachesWorkspace,
  ranOnThisAgent,
  stateOf,
  storageView,
  subjectOf,
  vaultActorOf,
} from "./agents.js";
import type { AuthScope, Session, TenantContext } from "./context.js";
import { fail, failRetryLater } from "./http.js";
import { labelIssues, limitsInForce, readTenantLimits } from "./limits.js";
import { readRuntimeLimits } from "./runtime-limits.js";
import { deleteWorkspace as deleteWorkspaceIn } from "./session-delete.js";
import type { DeleteWorkspaceResponse } from "@nylorun/core/contracts";
import type { VaultActor } from "../vault/service.js";

/** The owner guard a token caller's own workspace gets: its subject. */
function ownGuardOf(scope: AuthScope): string | undefined {
  return scope.kind === "token" ? scope.subject : undefined;
}

/** What a workspace with no sandbox yet runs: nothing, on our harness. */
export function emptyRecipe(): EnvironmentRecipe {
  return { harness: DEFAULT_HARNESS, lifecycle: {} };
}

const notFound = (id: string): never =>
  fail(404, `No workspace has the id ${id}.`, { code: "workspace_not_found" });

/**
 * Refuses (the 404 of a missing one) workspace `id` when the caller's grants miss it and, for a
 * token caller, its owner guard does not name the caller's subject.
 */
async function reachable(ctx: TenantContext, scope: AuthScope, id: string): Promise<void> {
  const grants = agentGrantsOf(scope);
  if (grants === undefined || agentGranted(grants, id)) return;
  const row = await ctx.store.tx((t) => liveEnvironment(t, id));
  if (!row || !reachesWorkspace(scope, row)) notFound(id);
}

/** When workspace `environment` is deleted if it stays unused: `null` unless `keep: false` under a retention. */
async function deleteAtOf(t: Tx, environment: Environment): Promise<string | null> {
  if (environment.keep) return null;
  const after = effectiveSandboxConfig(await readSandboxConfig(t)).lifecycle.deleteAfter;
  const ms = after === undefined ? undefined : parseSandboxDuration(after);
  return ms === undefined ? null : new Date(Date.parse(environment.lastUsedAt) + ms).toISOString();
}

/** `GET /v1/workspaces/{id}`'s view of `environment`; `owner`: a caller acting for a person sees only its sessions. */
export async function workspaceViewOf(t: Tx, environment: Environment, owner: string | undefined): Promise<WorkspaceView> {
  const sessions = await t.sessionsInWorkspace<Session>(environment.id);
  const visible = sessions.filter((session) => owner === undefined || session.ownerUserId === owner);
  const { state, attention } = stateOf(environment, await ranOnThisAgent(t, environment, visible));
  const pod = environment.pod;
  return {
    id: environment.id,
    keep: environment.keep,
    metadata: environment.metadata,
    owner: environment.ownerUserId ?? null,
    kind: environment.kind === "pod" ? "pod" : "none",
    sandbox: environment.kind === "none" ? null : environment.recipe,
    computer: environment.computer ?? null,
    sandboxAgent: environment.sandboxAgent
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
 * Creates workspace `id` in `t` with its vault, within the Tenant's limit on their number: no
 * sandbox yet (`kind: none`), no manifest. `"exists"` when one has this id already.
 */
export async function createWorkspaceIn(
  ctx: TenantContext,
  t: Tx,
  id: string,
  options: {
    keep: boolean;
    metadata: Record<string, string>;
    owner?: string;
    actor: VaultActor;
    /** Its own computer settings, checked against the Tenant's limits. */
    computer?: WorkspaceComputer;
  },
): Promise<Environment | "exists"> {
  if (options.computer) await checkComputer(t, options.computer);
  const now = new Date().toISOString();
  const config = effectiveSandboxConfig(await readSandboxConfig(t));
  const row: Environment = {
    id,
    kind: "none",
    metadata: options.metadata,
    keep: options.keep,
    ...(options.computer ? { computer: options.computer } : {}),
    recipe: emptyRecipe(),
    applied: emptyRecipe(),
    version: 1,
    appliedVersion: 1,
    ...(options.owner ? { ownerUserId: options.owner } : {}),
    lastUsedAt: now,
    createdAt: now,
    updatedAt: now,
    desiredState: "on",
  };
  const created = await t.createEnvironment(row, config.limits.environments);
  if (created === "limit")
    fail(409, `This Tenant allows at most ${config.limits.environments} workspaces.`, {
      code: "limit_exceeded",
      details: { limit: "environments", max: config.limits.environments },
      fix: "Delete workspaces you no longer need (DELETE /v1/workspaces/{id}), or raise the Tenant's limit.",
    });
  if (created === "exists") return "exists";
  await ctx.vault.createEnvironmentVault(t, id, options.actor);
  await t.workspaceEvent(id, "workspace.created", { keep: options.keep, metadata: options.metadata });
  return row;
}

/**
 * A workspace id for `POST /v1/workspaces`: a new one, or with an idempotency key the one that
 * key always makes, so a retried create finds the workspace the first one made.
 */
export function workspaceIdFor(idempotencyKey: string | undefined, scope: AuthScope): string {
  if (idempotencyKey === undefined) return newWorkspaceId();
  const caller = "principalId" in scope ? scope.principalId : scope.kind === "token" ? `${scope.issuer}:${scope.subject}` : "";
  const digest = createHash("sha256").update(`${caller}\0${subjectOf(scope) ?? ""}\0${idempotencyKey}`).digest();
  // 26 Crockford characters, as `newWorkspaceId` makes, from the digest.
  const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
  let id = "";
  for (let index = 0; index < 26; index += 1) id += alphabet[digest[index]! % 32];
  return `ws_${id}`;
}

/**
 * `PUT /v1/workspaces/{id}`: creates the workspace and its vault, or finds the one with this id,
 * so get-or-create is one call. On an existing one, `metadata` replaces its metadata, and `keep`
 * and `owner` set theirs. Every `PUT` counts as its use.
 */
export async function putWorkspace(
  ctx: TenantContext,
  id: string,
  body: PutWorkspaceRequest,
  scope: AuthScope,
): Promise<{ created: boolean; workspace: WorkspaceView }> {
  const grants = agentGrantsOf(scope);
  // A token caller its grants do not let reach the id makes the workspace its own: its owner
  // guard is the caller's subject, which is how it reaches the workspace from then on.
  const own = grants !== undefined && !agentGranted(grants, id) ? ownGuardOf(scope) : undefined;
  if (grants !== undefined && !agentGranted(grants, id) && own === undefined) notFound(id);
  if (body.from !== undefined)
    fail(400, "from is not served yet: a workspace starts with an empty disk.", {
      code: "request_rejected",
      fix: "Create the workspace without from; restore a disk version into it once it has a sandbox (POST /v1/workspaces/{id}/restore).",
    });
  return ctx.store.tx(async (t) => {
    const issues = labelIssues(body.metadata, await readRuntimeLimits(t));
    if (issues.length > 0) fail(400, issues.join(" "));
    const changed = async (existing: Environment) => {
      if (!reachesWorkspace(scope, existing)) notFound(id);
      checkGuard(scope, body.owner, existing.ownerUserId);
      return { created: false, workspace: await patchIn(t, existing, body, scope) };
    };
    const existing = await t.environment(id, { lock: true });
    if (existing) return changed(await usable(t, existing));
    checkGuard(scope, body.owner);
    if (own !== undefined && body.owner === null) notFound(id);
    const owner = body.owner ?? own;
    const made = await createWorkspaceIn(ctx, t, id, {
      keep: body.keep ?? true,
      metadata: body.metadata ?? {},
      ...(owner === undefined ? {} : { owner }),
      actor: vaultActorOf(scope),
      ...(body.computer ? { computer: body.computer } : {}),
    });
    // Created by another request since the read above: answer as for an existing one.
    if (made === "exists") return changed(await usable(t, (await t.environment(id, { lock: true })) ?? notFound(id)));
    return { created: true, workspace: await workspaceViewOf(t, made, subjectOf(scope)) };
  });
}

/** `existing`, unless it is being deleted (`409 workspace_busy`, try again). */
async function usable(t: Tx, existing: Environment): Promise<Environment> {
  if (!(await liveEnvironment(t, existing.id)))
    failRetryLater(`Workspace ${existing.id} is being deleted. Try again once it is gone.`, "workspace_busy");
  return existing;
}

/** Applies a `PUT` or `PATCH`'s metadata, keep and owner to `existing` (locked) and answers its view. */
async function patchIn(
  t: Tx,
  existing: Environment,
  body: PatchWorkspaceRequest,
  scope: AuthScope,
): Promise<WorkspaceView> {
  const now = new Date().toISOString();
  const patch: Parameters<Tx["updateEnvironment"]>[1] = { lastUsedAt: now };
  if (body.metadata !== undefined && canonical(body.metadata) !== canonical(existing.metadata)) patch.metadata = body.metadata;
  if (body.owner !== undefined && (body.owner ?? undefined) !== existing.ownerUserId) patch.ownerUserId = body.owner;
  if (body.keep !== undefined && body.keep !== existing.keep) patch.keep = body.keep;
  await t.updateEnvironment(existing.id, patch, now);
  if (body.computer !== undefined && canonical(body.computer) !== canonical(existing.computer ?? null))
    await setWorkspaceComputer(t, existing, body.computer);
  return workspaceViewOf(t, (await t.environment(existing.id)) ?? existing, subjectOf(scope));
}

/**
 * `PATCH /v1/workspaces/{id}`: changes its metadata (replaced), `keep`, owner guard or own
 * computer settings (from its computer's next start).
 */
export async function patchWorkspace(
  ctx: TenantContext,
  id: string,
  body: PatchWorkspaceRequest,
  scope: AuthScope,
): Promise<WorkspaceView> {
  await reachable(ctx, scope, id);
  return ctx.store.tx(async (t) => {
    const issues = labelIssues(body.metadata, await readRuntimeLimits(t));
    if (issues.length > 0) fail(400, issues.join(" "));
    const existing = (await liveEnvironment(t, id, { lock: true })) ?? notFound(id);
    checkGuard(scope, body.owner, existing.ownerUserId);
    return patchIn(t, existing, body, scope);
  });
}

/** `GET /v1/workspaces/{id}`. */
export async function getWorkspace(ctx: TenantContext, id: string, scope: AuthScope): Promise<WorkspaceView> {
  await reachable(ctx, scope, id);
  return ctx.store.tx(async (t) => workspaceViewOf(t, (await liveEnvironment(t, id)) ?? notFound(id), subjectOf(scope)));
}

/** What `GET /v1/workspaces` filters on: metadata (all of it), `keep` and the derived state. */
export interface WorkspaceFilters {
  metadata: Record<string, string>;
  keep?: boolean;
  state?: string;
}

/**
 * `GET /v1/workspaces?metadata.k=v&keep=false&state=s`: every workspace the caller reaches with
 * all the metadata, `keep` and state asked for, by id. With `page`, at most `limit` after the id
 * `after` (the cursor), and the id to continue from.
 */
export async function listWorkspaces(
  ctx: TenantContext,
  filters: WorkspaceFilters,
  scope: AuthScope,
  page?: { limit: number; after?: string },
): Promise<{ workspaces: WorkspaceView[]; next: string | null }> {
  const grants = agentGrantsOf(scope);
  return ctx.store.tx(async (t) => {
    const found = await t.listEnvironments({
      metadata: filters.metadata,
      ...(filters.keep === undefined ? {} : { keep: filters.keep }),
    });
    const views: WorkspaceView[] = [];
    let next: string | null = null;
    for (const environment of found) {
      if (environment.pod?.desired === "deleted") continue;
      if (grants !== undefined && !reachesWorkspace(scope, environment)) continue;
      if (page?.after !== undefined && environment.id <= page.after) continue;
      const view = await workspaceViewOf(t, environment, subjectOf(scope));
      if (filters.state !== undefined && view.state !== filters.state) continue;
      if (page !== undefined && views.length === page.limit) {
        next = views.at(-1)!.id;
        break;
      }
      views.push(view);
    }
    return { workspaces: views, next };
  });
}

/**
 * `DELETE /v1/workspaces/{id}`: deletes the workspace with every session in it and their
 * history, its vault, its disk and its versions. Refused while a session in it has a turn
 * running (`409 workspace_busy`). A missing workspace answers `deleted: false`.
 */
export async function deleteWorkspace(ctx: TenantContext, id: string, scope: AuthScope): Promise<DeleteWorkspaceResponse> {
  await reachable(ctx, scope, id);
  return deleteWorkspaceIn(ctx, id, scope);
}

/**
 * Deletes every workspace a session made for itself (`keep: false`), as the sweep's retention
 * does: after a reset of the Tenant's sessions (protocol 19), none has a session left.
 */
export async function deleteSessionWorkspaces(ctx: TenantContext): Promise<void> {
  const made = await ctx.store.tx((t) => t.listEnvironments({ metadata: {}, keep: false }));
  for (const workspace of made) await deleteWorkspaceIn(ctx, workspace.id, "sweep");
}
