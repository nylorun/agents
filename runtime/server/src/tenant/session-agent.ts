/**
 * A session's move to another version of its agent (Host feature `session-agent`). A session
 * keeps the version it pinned when it opened until it is asked to move (`PUT
 * /v1/sessions/{id}/agent`): the move waits for its next turn's start, never a turn in progress,
 * and is recorded as `session.agent_changed`. That turn's first segment asks the harness to
 * summarize the history before it (`turn.start.compact`), so the new version starts from a summary
 * of the work rather than the old version's steps.
 *
 * The session's sandbox follows the version as when a session opens (`pointSandbox`). When
 * another session's turn holds it on other settings, or the turn's message asked for a variant the
 * new version doesn't allow, the turn runs on the version the session keeps, `turn.version_kept`
 * says why, and the move stays asked for.
 */
import { parseAgentRef } from "@nylorun/core/contracts";
import type { SessionView } from "@nylorun/core/contracts";
import type { AgentManifest } from "@nylorun/core/define";
import { canonical } from "../shared/canonical.js";
import { isWorkflowManifest } from "@nylorun/core/define";
import { turnManifestFor, type TurnManifestRequest } from "../core/turn-manifest.js";
import { hashManifest } from "@nylorun/core/compatibility";
import type { Tx } from "../store/types.js";
import { harnessOf, lockedSession, type Session, type SessionAccess, type TenantContext } from "./context.js";
import { fail, HttpError } from "./http.js";
import { sessionView, versionOf, versionPinOf } from "./session-open.js";
import { agentModelOf } from "./session-model.js";
import { pointSandbox } from "./session-sandbox.js";
import { wakeForTurn } from "./agents.js";

/**
 * Asks session `id` to move to `ref` (`name@n`, a version of the agent it runs) at its next
 * turn's start; its current version clears a move asked before. Checked now so a bad ask fails
 * here, not at the turn: the version exists, is an agent's (not a flow's), runs on the session's
 * harness, and the Runtime can run it.
 */
export async function askSessionAgent(
  ctx: TenantContext,
  id: string,
  ref: string,
  access: SessionAccess | undefined,
): Promise<SessionView> {
  return ctx.store.tx(async (t) => {
    const s = await lockedSession(t, id, access);
    const parsed = parseAgentRef(ref);
    if (!parsed || parsed.version === undefined)
      fail(400, "agent is the version to move to, name@version such as triage@3.", { code: "request_rejected" });
    if (!s.definition || isWorkflowManifest(s.manifest) || s.flowRootId !== undefined)
      fail(409, `Session ${id} runs no agent version it could move from.`, { code: "session_not_movable" });
    if (s.closedReason !== undefined) fail(409, `Session ${id} is closed.`, { code: "session_closed" });
    if (parsed!.name !== s.definition!.name)
      fail(422, `Session ${id} runs ${s.definition!.name}: it moves only to another version of it, not to ${parsed!.name}.`, {
        code: "request_rejected",
        fix: `Name a version of ${s.definition!.name}, or open a new session on ${parsed!.name}.`,
      });
    const version = await versionOf(t, ref);
    if (version.version === s.definition!.version) delete s.nextAgent;
    else {
      const { recipe } = await versionPinOf(ctx, t, version);
      if (recipe.harness !== harnessOf(s))
        fail(422, `${version.name}@${version.version} runs on harness ${recipe.harness}, and session ${id} on ${harnessOf(s)}: a session keeps its harness.`, {
          code: "request_rejected",
          fix: "Open a new session on that version.",
        });
      s.nextAgent = { name: version.name, version: version.version };
    }
    await t.put("sessions", id, s);
    return sessionView(t, s);
  });
}

/**
 * At turn `turnId`'s start on session `s` (locked, taking messages), before its checkpoint is
 * made: moves the session to the version it was asked to move to, when there is one. Returns
 * whether it moved (the caller saves the session).
 */
export async function moveAskedAgent(
  ctx: TenantContext,
  t: Tx,
  s: Session,
  turnId: string,
  request: TurnManifestRequest | undefined,
): Promise<boolean> {
  const asked = s.nextAgent;
  if (!asked || !s.definition || isWorkflowManifest(s.manifest)) return false;
  const from = { name: s.definition.name, version: s.definition.version };
  if (asked.name === from.name && asked.version === from.version) {
    delete s.nextAgent;
    return false;
  }
  const version = await t.agentManifest(asked.name, asked.version);
  // A version deleted since it was asked: the session stays, and the ask goes.
  if (!version) {
    delete s.nextAgent;
    return false;
  }
  const pin = await versionPinOf(ctx, t, version);
  const manifestHash = hashManifest(pin.manifest as never);
  const kept = async (reason: "variant_invalid" | "sandbox_busy", message: string) => {
    await t.event(s.id, turnId, "turn.version_kept", { reason, from, to: { ...asked }, message });
    return false;
  };
  // A turn manifest the message asked for must be a variant of the new version too.
  // versionPinOf refused a flow: the pin is an agent's manifest.
  if (request && !turnManifestFor({ pinned: pin.manifest as AgentManifest, pinnedHash: manifestHash, request }).ok)
    return kept(
      "variant_invalid",
      `The turn manifest the message carried is no variant of ${asked.name}@${asked.version}, so this turn runs on ${from.name}@${from.version}; the next turn without it moves.`,
    );
  const workspaceId = s.workspaceId ?? s.environmentId;
  const workspace = workspaceId === undefined ? undefined : await t.environment(workspaceId, { lock: true });
  if (workspace) {
    try {
      const pointed = await pointSandbox(ctx, t, workspace, { id: s.id }, pin.runtime);
      // The turn's checks woke the sandbox on the old settings; a repoint stopped it, so it wakes again on the new.
      if (pin.runtime.kind !== "none") await wakeForTurn(t, pointed, ctx);
    } catch (error) {
      if (error instanceof HttpError && error.rejection.code === "sandbox_mismatch")
        return kept("sandbox_busy", `${error.message} This turn runs on ${from.name}@${from.version}; a later turn moves.`);
      throw error;
    }
  }
  const changed = manifestHash !== s.manifestHash;
  s.manifest = pin.manifest;
  s.manifestHash = manifestHash;
  s.definition = { name: version.name, version: version.version };
  const loop = version.body.harness.loop as Record<string, unknown> | undefined;
  if (loop === undefined) delete s.loop;
  else s.loop = loop;
  s.runtime = pin.runtime;
  if (pin.sandbox === undefined) delete s.sandbox;
  else s.sandbox = pin.sandbox;
  // MCP discovery is per loop manifest: the new version's comes at its turn.
  if (changed) {
    delete s.mcpSnapshot;
    delete s.mcpDiagnostics;
    delete s.variants;
  }
  // A model the old version named follows the version; one the session chose stays.
  if (s.modelSource !== undefined) {
    const named = await agentModelOf(t, version.body.harness as { readonly model?: unknown; readonly roles?: unknown }, s.role);
    if (named && "choice" in named) s.model = named.choice;
    else {
      delete s.model;
      delete s.modelSource;
    }
  }
  delete s.nextAgent;
  s.agentChangedTurnId = turnId;
  await t.event(s.id, turnId, "session.agent_changed", { from, to: { name: version.name, version: version.version } });
  return canonical(from) !== canonical(s.definition);
}
