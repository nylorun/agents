/**
 * How Studio reads a workspace (protocol 19): the agent version its sandbox was last pointed at,
 * its metadata, its state, when it was last used, and whether it is kept. A workspace is a filter
 * of the sessions list, with its header above it. No React here, so `node --test` covers it.
 */
import type { AgentManifestView, WorkspaceView } from "@nylorun/agents";

/** A workspace, as Studio reads it. */
type AgentView = WorkspaceView;

/**
 * The name of the agent a workspace's sandbox was last pointed at; empty before any session with
 * a sandbox ran in it.
 */
export function manifestNameOf(agent: Pick<AgentView, "sandboxAgent">): string {
  return agent.sandboxAgent?.name ?? "";
}

/** The agent version a workspace's sandbox was last pointed at, as the list shows it: `triage@3`. */
export function manifestVersionOf(agent: Pick<AgentView, "sandboxAgent">): string {
  return agent.sandboxAgent ? `${agent.sandboxAgent.name}@${agent.sandboxAgent.version}` : "—";
}

/** `key=value` for each of a workspace's metadata entries, in key order. */
export function labelsOf(agent: Pick<AgentView, "metadata">): string[] {
  return Object.entries(agent.metadata)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`);
}

/** What Studio knows of a session to say when a workspace was last used. */
export type SessionActivity = {
  /** The workspace the session runs in. */
  readonly workspace: string;
  readonly createdAt: string | null;
  readonly lastEventAt: string | null;
};

/**
 * When each Agent was last active: its latest session event (or session opening), or when it
 * was last used (a turn, a secret write, a stop or a reset), whichever is later.
 */
export function workspaceActivity(
  agents: readonly Pick<AgentView, "id" | "lastUsedAt">[],
  sessions: readonly SessionActivity[],
): Map<string, string> {
  const at = new Map<string, string>();
  const later = (id: string, value: string | null | undefined) => {
    if (!value || Number.isNaN(Date.parse(value))) return;
    const known = at.get(id);
    if (known === undefined || Date.parse(value) > Date.parse(known)) at.set(id, value);
  };
  for (const agent of agents) later(agent.id, agent.lastUsedAt);
  for (const session of sessions) later(session.workspace, session.lastEventAt ?? session.createdAt);
  return at;
}

/** A state as a person reads it: `Input required`. */
export function stateLabel(state: string): string {
  const text = state.replace(/_/gu, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** True when an Agent runs a flow: its manifest's harness section is `kind: "workflow"`. */
export function isFlowManifest(manifest: Pick<AgentManifestView, "manifest"> | undefined): boolean {
  return (manifest?.manifest.harness as { kind?: unknown } | undefined)?.kind === "workflow";
}

/** What deleting a workspace deletes with it: ", and its 3 sessions with their history"; "" for none. */
export function cascadeText(sessions: number): string {
  return sessions === 0
    ? ""
    : sessions === 1
      ? ", and its 1 session with its history"
      : `, and its ${sessions} sessions with their history`;
}

/**
 * Whether a workspace stays: kept until deleted, or, made by a session for itself, deleted with
 * its sessions once unused for the Tenant's retention (`deleteAt`, when the Tenant sets one).
 */
export function keepText(workspace: Pick<AgentView, "keep" | "deleteAt">, now = new Date()): string {
  if (workspace.keep) return "kept";
  if (workspace.deleteAt === null) return "not kept";
  const at = new Date(workspace.deleteAt);
  if (Number.isNaN(at.getTime())) return "not kept";
  return at.getTime() <= now.getTime()
    ? "not kept: deleted once unused"
    : `not kept: deleted if unused by ${at.toISOString().slice(0, 10)}`;
}
