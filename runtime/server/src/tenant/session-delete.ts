/**
 * Deleting sessions and workspaces with their history.
 *
 * - **A session** (`DELETE /v1/sessions/{id}`, Host feature `session-delete`) goes with
 *   everything that is its alone: its commands, effects, queued messages, turn index, booked
 *   wake, A2A push configs, its artifacts, and its record rows and log head; its stream (its
 *   events and items) is queued for deletion (`deletions.ts`). The sessions of flows it opened
 *   (linked sessions) go with it. The model usage ledger keeps its calls, so the Tenant's usage
 *   and budgets do not change. Refused while one of them has a turn running.
 * - **Its workspace** stays unless it was the session's own (`keep: false`) and no other
 *   session is left in it: then it is deleted too (`workspaceDeleted`).
 * - **A workspace** (`deleteWorkspace`) is deleted with every session in it and the files
 *   uploaded into it, refused while any of them has a turn running.
 *
 * Everything in Postgres goes in one transaction; Object store keys and streams are deleted
 * after the commit, through the deletion outbox.
 */
import type { DeleteSessionResponse, DeleteWorkspaceResponse } from "@nylorun/core/contracts";
import type { DeletionItem, Environment, StoredSession, Tx } from "../store/types.js";
import { collectContent } from "../artifacts/folders.js";
import { apiActor } from "./audit.js";
import { accessOf } from "./auth.js";
import { agentGrantsOf, deleteIn, liveEnvironment, refuseDiskCopy, vaultActorOf } from "./agents.js";
import { agentGranted } from "@nylorun/core/contracts";
import { lockedSession, type AuthScope, type Session, type TenantContext } from "./context.js";
import { drainDeletions, queueBlobDeletions, queueStreamDeletion } from "./deletions.js";
import { fail } from "./http.js";

const CANCEL_FIX =
  'Cancel the running turn first (POST /v1/sessions/{id}/commands {"type":"cancel"}), or wait for it to end, then delete again.';

/** `409 session_busy`: sessions with a turn running are not deleted. */
function refuseRunning(busy: readonly string[], what: string, code: "session_busy" | "workspace_busy"): void {
  if (busy.length === 0) return;
  fail(409, `${what} has a turn running in session ${busy.join(", ")}: it is not deleted while a turn runs.`, {
    code,
    details: { sessions: busy },
    fix: CANCEL_FIX,
  });
}

/**
 * The session and every session of a flow it opened, depth first (linked sessions first), each
 * locked. The caller holds `root`'s lock.
 */
async function sessionTree(t: Tx, root: StoredSession<Session>): Promise<StoredSession<Session>[]> {
  const tree: StoredSession<Session>[] = [];
  for (const linked of await t.linkedSessions<Session>(root.id)) {
    const child = await t.lockSession<Session>(linked.agentSessionId);
    if (child) tree.push(...(await sessionTree(t, child)));
  }
  tree.push(root);
  return tree;
}

/**
 * Deletes `sessions` (locked, none running) in `t`: their rows, their artifacts and their
 * record, and queues their artifacts' bytes and their streams for deletion after the commit.
 */
async function deleteSessionsIn(t: Tx, ctx: TenantContext, sessions: readonly Session[]): Promise<DeletionItem[]> {
  const items: DeletionItem[] = [];
  const content: string[] = [];
  let locked = false;
  for (const session of sessions) {
    for (const artifact of await t.listArtifacts({ sessionId: session.id })) {
      if (artifact.kind === "folder") {
        if (!locked) await t.lockArtifactQuota();
        locked = true;
        content.push(...(await t.artifactContentShas({ artifactId: artifact.id })));
      }
      items.push(...(await queueBlobDeletions(t, await t.deleteArtifact(artifact.id))));
    }
    await t.deleteSessionRows(session.id);
    items.push(await queueStreamDeletion(t, session.id));
    // Its workspace's stream says it left (under the workspace's lock, which orders it).
    const workspaceId = session.workspaceId ?? session.environmentId;
    if (workspaceId !== undefined && (await t.environment(workspaceId, { lock: true })))
      await t.agentEvent(workspaceId, "agent.detached", { sessionId: session.id, reason: "delete" });
  }
  // A folder's files no folder version names any more, under the quota lock.
  if (content.length > 0) await collectContent(ctx.blobs, t, [...new Set(content)]);
  return items;
}

/**
 * `DELETE /v1/sessions/{id}`: deletes the session, its history and the sessions of flows it
 * opened; with them its workspace when that was its own and no other session is left in it.
 * A missing session answers `deleted: false`, except to a caller limited to its own sessions,
 * which gets the 404 of one it does not own.
 */
export async function deleteSession(
  ctx: TenantContext,
  id: string,
  scope: AuthScope,
): Promise<DeleteSessionResponse> {
  const access = accessOf(scope);
  const done = await ctx.store.tx(async (t) => {
    if (access === undefined && !(await t.lockSession(id))) return undefined;
    const root = (await lockedSession(t, id, access)) as StoredSession<Session>;
    // A flow's session is deleted with the session that opened it.
    if (await t.get("links", id))
      fail(409, `Session ${id} belongs to a flow: delete the session that opened the flow.`, {
        code: "session_busy",
        fix: "Delete the session whose turn called the flow; its flow sessions go with it.",
      });
    const tree = await sessionTree(t, root);
    refuseRunning(
      tree.filter((session) => session.activeTurnId !== null).map((session) => session.id),
      `Session ${id}`,
      "session_busy",
    );
    const items = await deleteSessionsIn(t, ctx, tree);
    // Its own workspace goes with it once no session is left in it.
    const workspaceId = root.workspaceId ?? root.environmentId;
    let workspace: Environment | undefined;
    if (workspaceId !== undefined) {
      const found = await liveEnvironment(t, workspaceId, { lock: true });
      if (found && !found.keep && (await t.sessionsInWorkspace(workspaceId)).length === 0) {
        refuseDiskCopy(found);
        items.push(...(await deleteIn(ctx, t, found, vaultActorOf(scope), "delete")));
        workspace = found;
      }
    }
    await t.tenantEvent(
      "session.deleted",
      {
        sessionId: id,
        linked: tree.filter((session) => session.id !== id).map((session) => session.id),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        workspaceDeleted: workspace !== undefined,
      },
      apiActor(scope),
    );
    return { items, workspace };
  });
  if (!done) return { id, deleted: false, workspaceDeleted: false };
  await drainDeletions(ctx, { keys: done.items });
  if (done.workspace) await ctx.sandbox.removeSandbox(done.workspace.id);
  return { id, deleted: true, workspaceDeleted: done.workspace !== undefined };
}

/**
 * Deletes workspace `id` with every session in it and their history, its vault, its disk and its
 * versions. Refused while a session in it has a turn running (`409 workspace_busy`), or while its
 * disk is being copied. `reason` is what its stream records (`agent.deleted`).
 */
export async function deleteWorkspace(
  ctx: TenantContext,
  id: string,
  scope: AuthScope | "sweep",
  options: {
    reason?: "delete" | "deleteAfter";
    /** Checked under the workspace's lock: false leaves it (`deleted: false`). */
    due?: (workspace: Environment) => boolean;
  } = {},
): Promise<DeleteWorkspaceResponse> {
  if (scope !== "sweep") {
    const grants = agentGrantsOf(scope);
    if (grants !== undefined && !agentGranted(grants, id)) fail(404, "Agent not found");
  }
  const done = await ctx.store.tx(async (t) => {
    if (!(await liveEnvironment(t, id))) return undefined;
    // Sessions before their workspace, as a turn start locks them.
    const trees: StoredSession<Session>[] = [];
    const seen = new Set<string>();
    const lockSessions = async () => {
      for (const session of await t.sessionsInWorkspace<Session>(id)) {
        if (seen.has(session.id)) continue;
        seen.add(session.id);
        const locked = await t.lockSession<Session>(session.id);
        // A flow's sessions go with the session that opened it.
        if (locked && !(await t.get("links", locked.id))) trees.push(...(await sessionTree(t, locked)));
      }
    };
    await lockSessions();
    const workspace = await liveEnvironment(t, id, { lock: true });
    if (!workspace || (options.due && !options.due(workspace))) return undefined;
    // One opened in it since.
    await lockSessions();
    const all = [...new Map(trees.map((session) => [session.id, session])).values()];
    refuseRunning(
      all.filter((session) => session.activeTurnId !== null).map((session) => session.id),
      `Workspace ${id}`,
      "workspace_busy",
    );
    refuseDiskCopy(workspace);
    const items = await deleteSessionsIn(t, ctx, all);
    // Files uploaded into it with no session (protocol 19) go with it too.
    for (const artifact of await t.listArtifacts({ workspaceId: id }))
      items.push(...(await queueBlobDeletions(t, await t.deleteArtifact(artifact.id))));
    items.push(
      ...(await deleteIn(ctx, t, workspace, scope === "sweep" ? "sweep" : vaultActorOf(scope), options.reason ?? "delete")),
    );
    return { items, sessions: all.length };
  });
  if (!done) return { id, deleted: false, sessions: 0 };
  await drainDeletions(ctx, { keys: done.items });
  await ctx.sandbox.removeSandbox(id);
  return { id, deleted: true, sessions: done.sessions };
}
