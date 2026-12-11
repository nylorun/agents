/**
 * Sessions in protocol 19: a session names an agent and a version (`name`, the latest when it
 * opens, or `name@n`) and runs in a workspace. It pins that version when it opens, both sections:
 * the loop manifest its harness section makes, and its runtime resolved against the Tenant's
 * limits (`Session.runtime`), which its workspace's sandbox follows (`workspace-sandbox.ts`). No
 * turn moves it to another version.
 *
 * - **Its workspace.** `workspace` names one by id, or names a session, meaning that session's
 *   workspace: a workspace with that id wins, else it is read as a session id. Left out, the
 *   session gets a workspace of its own (`keep: false`), deleted with it or by the Tenant's
 *   retention.
 * - **Access** is protocol 18's: a caller acting for a person opens and reads only its own
 *   sessions, and a workspace whose owner guard names another owner is the 404 of a missing one.
 */
import {
  agentNameGranted,
  isWorkspaceId,
  parseAgentRef,
  type DeleteSessionsResponse,
  type PutSessionRequest,
  type SessionListItem,
  type SessionSummary,
  type SessionView,
  VIRTUAL_KIND_REMOVED,
  virtualKindRefusal,
} from "@nylorun/core/contracts";
import { newWorkspaceId } from "@nylorun/core/compatibility";
import { loopManifestOf, removedBuiltinRefusal, runtimeOf } from "@nylorun/core/define";
import { hashManifest } from "@nylorun/core/compatibility";
import { isWorkflowManifest } from "../core/flow-host.js";
import { canonical } from "../store/canonical.js";
import type { AgentManifestRow, Environment, Tx } from "../store/types.js";
import { sandboxSpecOf } from "../sandbox/resolve.js";
import { effectiveSandboxConfig, readSandboxConfig } from "../sandbox/tenant-config.js";
import { checkPlacement, requirePods } from "../sandbox/placement.js";
import { resolvedRuntime } from "./agent-versions.js";
import { agentNameGrantsOf, liveEnvironment, reachesWorkspace, recordAttachment, vaultActorOf } from "./agents.js";
import { accessOf } from "./auth.js";
import { reachesSession, type AuthScope, type Session, type SessionAccess, type TenantContext } from "./context.js";
import { refuseDeletedSession } from "./deletions.js";
import { definitionFileIssues } from "./definition-files.js";
import { fail, HttpError } from "./http.js";
import { labelIssues, limitsInForce, readTenantLimits } from "./limits.js";
import { readRuntimeLimits } from "./runtime-limits.js";
import { deleteSession } from "./session-delete.js";
import { agentModelOf, noteSessionModel, sessionModelRecordOf } from "./session-model.js";
import { sessionStateView } from "./sessions.js";
import { pointWorkspace, type SessionRuntime } from "./workspace-sandbox.js";
import { createWorkspaceIn } from "./workspaces.js";

/** The owner a session of `body` has: the one it names, else the subject's, else the application's. */
function ownerOf(body: PutSessionRequest, access: SessionAccess | undefined): string {
  if (access !== undefined && body.ownerUserId !== undefined && body.ownerUserId !== access.owner)
    fail(403, "ownerUserId must be the subject");
  return body.ownerUserId ?? access?.owner ?? "application";
}

/** A session's creation identity: everything but the request id. */
const sessionIdentity = (value: unknown): string => {
  const { requestId: _requestId, ...body } = (value ?? {}) as Record<string, unknown>;
  return canonical(body);
};

/**
 * `PUT /v1/sessions/{id}` (protocol 19): opens the session, or answers the one already opened
 * with the same body. A caller acting for a person (`scope`) must be its owner. `createOnly`
 * (an A2A context's or an AG-UI thread's session, whose id the caller's own ids derive): one
 * already open for the same owner is answered as it is, whatever it was opened with.
 */
export async function putSession(
  ctx: TenantContext,
  id: string,
  body: PutSessionRequest,
  scope: AuthScope,
  options: { createOnly?: boolean } = {},
): Promise<Session> {
  const access = accessOf(scope);
  const ownerUserId = ownerOf(body, access);
  let fill: string | undefined;
  const session = await ctx.store.tx(async (t) => {
    const opened = await openSessionIn(ctx, t, id, body, ownerUserId, scope, options);
    const workspace = opened.workspaceId;
    fill = workspace !== undefined && (await ctx.vault.hasUnslottedValues(t, workspace)) ? workspace : undefined;
    return opened;
  });
  // A `{ value }` written before the workspace had slots is a plain variable: now that the
  // session binds the workspace to its version, the value fills the slot of its name, before
  // the session's first turn can need it. The vault key seals it, so this runs in `Keys`.
  if (fill !== undefined) await ctx.keys.fillEnvironmentSecretSlots(fill, vaultActorOf(scope));
  return session;
}

/** The agent version `ref` names: `404 agent_not_found` or `agent_version_not_found`. */
export async function versionOf(t: Tx, ref: string): Promise<AgentManifestRow> {
  const parsed = parseAgentRef(ref) ?? fail(400, "agent is an agent's name, or name@version such as triage@3.");
  const version = await t.agentManifest(parsed.name, parsed.version);
  if (version) return version;
  if (parsed.version !== undefined && (await t.agentManifest(parsed.name)))
    fail(404, `Agent ${parsed.name} has no version ${parsed.version}.`, {
      code: "agent_version_not_found",
      fix: `Name a version it has (GET /v1/agents/${parsed.name}/versions), or name the agent alone for its latest.`,
    });
  return fail(404, `No agent is named ${parsed.name}.`, {
    code: "agent_not_found",
    fix: `Publish it first: PUT /v1/agents/${parsed.name}.`,
  });
}

/**
 * The workspace `named` names, locked: a workspace with that id, else the workspace of the
 * session with that id. `404 workspace_not_found` when neither is there or reachable.
 */
async function namedWorkspace(
  t: Tx,
  named: string,
  sessionId: string,
  access: SessionAccess | undefined,
  scope: AuthScope,
): Promise<Environment> {
  const missing = (): never =>
    fail(404, `No workspace has the id ${named}, and no session of yours does.`, {
      code: "workspace_not_found",
      fix: "Name a workspace (GET /v1/workspaces) or a session, or leave workspace out for a workspace of the session's own.",
    });
  let found = isWorkspaceId(named) ? await liveEnvironment(t, named, { lock: true }) : undefined;
  if (!found && named !== sessionId) {
    const other = await t.lockSession<Session>(named);
    if (other && (access === undefined || (other.ownerUserId === access.owner && reachesSession(access, other)))) {
      const id = other.workspaceId ?? other.environmentId;
      if (id !== undefined) found = await liveEnvironment(t, id, { lock: true });
    }
  }
  if (!found || !reachesWorkspace(scope, found)) return missing();
  return found;
}

/** Refuses a session of `ownerUserId` in `workspace` when its owner guard names another owner. */
function checkWorkspaceOwner(workspace: Environment, ownerUserId: string, opaque: boolean): void {
  if (workspace.ownerUserId === undefined || workspace.ownerUserId === ownerUserId) return;
  // The same 404 as a workspace that is not there (`namedWorkspace`): a guard tells nothing.
  if (opaque)
    fail(404, `No workspace has the id ${workspace.id}, and no session of yours does.`, {
      code: "workspace_not_found",
      fix: "Name a workspace (GET /v1/workspaces) or a session, or leave workspace out for a workspace of the session's own.",
    });
  fail(403, `Workspace ${workspace.id} is for another owner's sessions (its owner guard).`, {
    code: "workspace_owner_mismatch",
    fix: "Open the session for that owner, or in another workspace.",
  });
}

/**
 * What a session pins of agent version `version`: its loop manifest and its runtime, resolved now.
 * Refuses a flow, a version using removed built-ins or kind `virtual`, a pod without pods, a
 * harness placement the Tenant doesn't allow, and skills over the version's limit.
 */
export async function versionPinOf(
  ctx: TenantContext,
  t: Tx,
  version: AgentManifestRow,
): Promise<{
  manifest: ReturnType<typeof loopManifestOf>;
  recipe: Awaited<ReturnType<typeof resolvedRuntime>>;
  runtime: SessionRuntime;
  /** The sandbox spec a pod version's session keeps. */
  sandbox?: ReturnType<typeof sandboxSpecOf>;
}> {
  const manifest = loopManifestOf(version.body);
  // A flow runs only as a tool an agent calls (Host feature `flows-as-tools`).
  if (isWorkflowManifest(manifest))
    fail(409, `${version.name}@${version.version} is a flow, and a flow runs only as a tool an agent calls: no session opens on it.`, {
      code: "agent_is_flow",
      details: { agent: `${version.name}@${version.version}` },
      fix: "Publish an agent whose subagent is the flow (a harness.tools entry whose agent is the flow), and open the session on it.",
    });
  const removed = removedBuiltinRefusal(version.body);
  if (removed)
    fail(409, `${version.name}@${version.version} uses built-ins this Runtime no longer serves. ${removed.message}`, {
      code: "builtin_unavailable",
      details: { fields: removed.fields },
      fix: `Publish a version without them (${removed.fix}), and open the session on it.`,
    });
  const kind = runtimeOf(version.body).kind;
  const virtual = virtualKindRefusal(kind);
  if (virtual)
    fail(409, `${version.name}@${version.version} has kind "virtual". ${virtual}`, {
      code: VIRTUAL_KIND_REMOVED,
      fix: "Publish a version with runtime.kind pod or none.",
    });
  const recipe = await resolvedRuntime(t, version);
  if (kind === "pod") await requirePods(ctx.pods, `${version.name}@${version.version} runs in a pod, and its session`);
  const config = await readSandboxConfig(t);
  // Placement: where this session's harness may run, decided now and kept. A computer's harness
  // runs in the harness container.
  checkPlacement(config, kind, recipe.harness, ctx.pods?.computer !== undefined);
  await checkSkillLimit(t, manifest, version, recipe.limits);
  const runtime: SessionRuntime = {
    kind: kind === "pod" ? "pod" : "none",
    recipe,
    agent: { name: version.name, version: version.version, hash: version.hash },
  };
  const sandbox = runtime.kind === "none" ? undefined : sandboxSpecOf(recipe, effectiveSandboxConfig(config).limits.idle);
  return { manifest, recipe, runtime, ...(sandbox === undefined ? {} : { sandbox }) };
}

/** `putSession`'s work in transaction `t`. */
async function openSessionIn(
  ctx: TenantContext,
  t: Tx,
  id: string,
  body: PutSessionRequest,
  ownerUserId: string,
  scope: AuthScope,
  options: { createOnly?: boolean } = {},
): Promise<Session> {
  const access = accessOf(scope);
  const opaque = access !== undefined;
  const prior = await t.lockSession<Session>(id);
  if (opaque && prior && (prior.ownerUserId !== access.owner || !reachesSession(access, prior)))
    fail(404, "Session not found");
  if (prior && options.createOnly) {
    if (prior.ownerUserId !== ownerUserId) fail(404, "Session not found");
    return prior;
  }
  if (prior) {
    if (sessionIdentity(prior.creation) !== sessionIdentity(body))
      fail(409, "Session already exists with different creation parameters");
    return prior;
  }
  // A deleted session's id opens again once its history is gone.
  await refuseDeletedSession(t, id);
  const metadataIssues = labelIssues(body.metadata, await readRuntimeLimits(t));
  if (metadataIssues.length > 0) fail(400, metadataIssues.join(" "));
  // The version, both sections: its loop manifest and its runtime, resolved now.
  const version = await versionOf(t, body.agent);
  // A token caller opens sessions only on the agents its grants name: another is the 404 of a
  // missing one.
  const names = agentNameGrantsOf(scope);
  if (names !== undefined && !agentNameGranted(names, version.name))
    fail(404, `No agent is named ${version.name}.`, { code: "agent_not_found" });
  const { manifest, recipe, runtime, sandbox } = await versionPinOf(ctx, t, version);
  // Where it runs: the workspace it names, or one of its own.
  let workspace: Environment;
  if (body.workspace === undefined) {
    const made = await createWorkspaceIn(ctx, t, newWorkspaceId(), {
      keep: false,
      metadata: {},
      ...(opaque ? { owner: ownerUserId } : {}),
      actor: vaultActorOf(scope),
      ...(body.computer ? { computer: body.computer } : {}),
    });
    if (made === "exists") return fail(409, "A new workspace id was taken; open the session again.");
    workspace = made;
  } else {
    if (body.computer !== undefined)
      fail(400, "computer sets up the workspace a session makes for itself: a named workspace has its own (PATCH /v1/workspaces/{id}).", {
        code: "request_rejected",
        fix: "Leave computer out, or leave workspace out.",
      });
    workspace = await namedWorkspace(t, body.workspace, id, access, scope);
    checkWorkspaceOwner(workspace, ownerUserId, opaque);
  }
  // Its sandbox follows the version, unless another session's turn holds other settings.
  workspace = await pointWorkspace(ctx, t, workspace, { id }, runtime);
  // The model the version names (`harness.model`), or names for the session's role.
  const asked = await agentModelOf(t, version.body.harness as { readonly model?: unknown; readonly roles?: unknown }, body.role);
  const model = asked && "choice" in asked ? asked.choice : undefined;
  const loop = version.body.harness.loop as Record<string, unknown> | undefined;
  const created: Session = {
    id,
    agentId: workspace.id,
    ownerUserId,
    manifest,
    manifestHash: hashManifest(manifest as never),
    definition: { name: version.name, version: version.version },
    ...(loop === undefined ? {} : { loop }),
    info: body.info,
    status: "idle",
    activeTurnId: null,
    creation: body,
    harness: recipe.harness,
    workspaceId: workspace.id,
    environmentId: workspace.id,
    environmentVersion: workspace.version,
    runtime,
    metadata: body.metadata ?? {},
    ...(workspace.ownerUserId === undefined ? {} : { workspaceOwner: workspace.ownerUserId }),
    ...(sandbox === undefined ? {} : { sandbox }),
    ...(model === undefined ? {} : { model, modelSource: body.role === undefined ? ("manifest" as const) : ("role" as const) }),
    ...(body.role === undefined ? {} : { role: body.role }),
  };
  await t.put("sessions", id, created);
  await recordAttachment(t, id, workspace.id);
  const now = new Date().toISOString();
  await t.updateEnvironment(workspace.id, { lastUsedAt: now }, now);
  const fallback = asked && "fallback" in asked ? asked.fallback : undefined;
  if (await noteSessionModel(t, created, await sessionModelRecordOf(t, created, fallback))) await t.put("sessions", id, created);
  return created;
}

/**
 * Refuses a version whose skills are larger than it allows now: its `limits.skills.totalBytes`,
 * never above the Tenant's (`413 limit_exceeded`).
 */
async function checkSkillLimit(
  t: Tx,
  manifest: unknown,
  version: AgentManifestRow,
  limits: Parameters<typeof limitsInForce>[1],
): Promise<void> {
  const limitBytes = limitsInForce(await readTenantLimits(t), limits).skills.totalBytes;
  const { oversized } = await definitionFileIssues(t, manifest, limitBytes);
  if (oversized.length === 0) return;
  fail(
    413,
    `${version.name}@${version.version} allows a skill's files at most ${limitBytes} bytes together, and carries ${oversized.map((skill) => `'${skill.name}' (${skill.bytes})`).join(", ")}.`,
    { code: "limit_exceeded", details: { limitBytes, skills: oversized } },
  );
}

/** What a session read says of the agent version it pinned and the workspace it runs in. */
function agentAndWorkspaceOf(s: Session): Pick<SessionSummary, "agent" | "workspace" | "metadata" | "usage"> {
  const agent = s.runtime?.agent ?? (s.definition ? { ...s.definition, hash: s.manifestHash } : undefined);
  return {
    agent: agent ? { name: agent.name, version: agent.version, hash: agent.hash } : null,
    workspace: s.workspaceId ?? s.environmentId ?? s.agentId,
    metadata: s.metadata ?? {},
    // Its finished turns' active time (`turn-timing.ts`), so a reader needs no replay.
    ...(s.usage ? { usage: { turns: s.usage.turns, activeMs: s.usage.activeMs } } : {}),
  };
}

/** `PUT` and `GET /v1/sessions/{id}`. */
export async function sessionView(t: Tx, s: Session): Promise<SessionView> {
  return { ...(await sessionStateView(t, s)), ...agentAndWorkspaceOf(s) } as SessionView;
}

/** What `GET /v1/sessions` filters on: all must hold. */
export interface SessionListFilters {
  agent?: string;
  workspace?: string;
  status?: string;
  metadata: Record<string, string>;
}

/** Whether `s` holds every filter. */
function matches(s: Session, filters: SessionListFilters): boolean {
  if (filters.agent !== undefined && s.definition?.name !== filters.agent) return false;
  if (filters.workspace !== undefined && (s.workspaceId ?? s.environmentId) !== filters.workspace) return false;
  if (filters.status !== undefined && s.status !== filters.status) return false;
  return Object.entries(filters.metadata).every(([key, value]) => s.metadata?.[key] === value);
}

/** `GET /v1/sessions`: the sessions the caller reaches that hold every filter, by id. */
export async function listSessions(
  ctx: TenantContext,
  filters: SessionListFilters,
  scope: AuthScope,
): Promise<{ sessions: SessionSummary[] }> {
  const access = accessOf(scope);
  const sessions = await ctx.store.tx((t) =>
    t.listSessions<Session>(access === undefined ? {} : { ownerUserId: access.owner }),
  );
  return {
    sessions: sessions
      .filter((s) => reachesSession(access, s) && matches(s, filters))
      .map((s) => ({
        id: s.id,
        ownerUserId: s.ownerUserId,
        status: s.status as SessionSummary["status"],
        activeTurnId: s.activeTurnId,
        ...agentAndWorkspaceOf(s),
      })),
  };
}

/** A page of the session list, each with its agent version and workspace. */
export async function sessionPageView(
  ctx: TenantContext,
  page: { sessions: readonly { id: string; agentId: string }[]; nextCursor: string | null },
): Promise<{ sessions: SessionListItem[]; nextCursor: string | null }> {
  return ctx.store.tx(async (t) => {
    const sessions: SessionListItem[] = [];
    for (const item of page.sessions) {
      const s = await t.get<Session>("sessions", item.id);
      const { agentId: _agentId, ...rest } = item as Record<string, unknown> & { agentId: string };
      sessions.push({ ...rest, ...(s ? agentAndWorkspaceOf(s) : { agent: null, workspace: item.agentId, metadata: {} }) } as SessionListItem);
    }
    return { sessions, nextCursor: page.nextCursor };
  });
}

/**
 * `DELETE /v1/sessions?metadata.<key>=<value>` (protocol 19): deletes every session the caller
 * reaches with all that metadata, each in its own transaction as `DELETE /v1/sessions/{id}`
 * does; one with a turn running is left, and named in `skipped`.
 */
export async function deleteSessionsByMetadata(
  ctx: TenantContext,
  metadata: Record<string, string>,
  scope: AuthScope,
): Promise<DeleteSessionsResponse> {
  if (Object.keys(metadata).length === 0)
    fail(400, "Name the sessions to delete by their metadata: at least one metadata.<key>=<value>.", {
      code: "query_invalid",
      fix: "Add metadata.<key>=<value> to the query, or delete one session with DELETE /v1/sessions/{id}.",
    });
  const { sessions } = await listSessions(ctx, { metadata }, scope);
  const deleted: string[] = [];
  const skipped: { id: string; code: string }[] = [];
  for (const session of sessions) {
    try {
      if ((await deleteSession(ctx, session.id, scope)).deleted) deleted.push(session.id);
    } catch (error) {
      if (!(error instanceof HttpError) || error.status === 500) throw error;
      skipped.push({ id: session.id, code: error.rejection.code ?? "request_rejected" });
    }
  }
  return { deleted, ...(skipped.length > 0 ? { skipped } : {}) };
}
