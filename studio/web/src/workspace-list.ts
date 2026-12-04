/**
 * The workspaces list (protocol 19): one row per workspace, with the agent version its sandbox
 * was last pointed at, its owner, its derived state, its sessions and its last activity, grouped
 * by that agent. `/workspaces?state=<state>`, `?manifest=<name>`, `?owner=<owner>`
 * and `?label=key=value` (repeated, its metadata) filter it; workspaces whose sessions wait on a
 * person or fail come first. No React here, so `node --test` covers it.
 */
import type { AgentManifestView, WorkspaceView } from "@nylorun/agents";

/** A workspace, as the list reads it. */
type AgentView = WorkspaceView;

/** The query parameters of `/workspaces` that filter the list. */
export const STATE_FILTER = "state";
export const MANIFEST_FILTER = "manifest";
export const OWNER_FILTER = "owner";
export const LABEL_FILTER = "label";
/** `?keep=true` for the workspaces kept until deleted, `?keep=false` for those sessions made. */
export const KEEP_FILTER = "keep";
/** The owner filter for Agents without an owner guard: never an owner, which is not empty. */
export const NO_OWNER = "-";

/** The states the list's filter offers, those that need a person first. */
export const WORKSPACE_STATE_ORDER = ["input_required", "failing", "working", "sleeping", "paused"] as const;

/** What the list is filtered on: a state, an agent, an owner (or `NO_OWNER`), keep, and labels. */
export type WorkspaceFilter = {
  state?: string;
  manifest?: string;
  owner?: string;
  keep?: "true" | "false";
  labels: readonly string[];
};

/** `/workspaces`, filtered as given. */
export function workspacesPath(filter: Partial<WorkspaceFilter> = {}): string {
  const query = new URLSearchParams();
  if (filter.state !== undefined) query.set(STATE_FILTER, filter.state);
  if (filter.manifest !== undefined) query.set(MANIFEST_FILTER, filter.manifest);
  if (filter.owner !== undefined) query.set(OWNER_FILTER, filter.owner);
  if (filter.keep !== undefined) query.set(KEEP_FILTER, filter.keep);
  for (const label of filter.labels ?? []) query.append(LABEL_FILTER, label);
  const text = query.toString();
  return text ? `/workspaces?${text}` : "/workspaces";
}

/** The filter `search` names; a label that is not `key=value` is ignored. */
export function workspaceFilter(search: string): WorkspaceFilter {
  const query = new URLSearchParams(search);
  const state = query.get(STATE_FILTER) || undefined;
  const manifest = query.get(MANIFEST_FILTER) || undefined;
  const owner = query.get(OWNER_FILTER) || undefined;
  const keep = query.get(KEEP_FILTER);
  return {
    ...(state === undefined ? {} : { state }),
    ...(manifest === undefined ? {} : { manifest }),
    ...(owner === undefined ? {} : { owner }),
    ...(keep === "true" || keep === "false" ? { keep } : {}),
    labels: query.getAll(LABEL_FILTER).filter((label) => label.indexOf("=") > 0),
  };
}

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

/** The owner filter value an Agent matches. */
export function ownerOf(agent: Pick<AgentView, "owner">): string {
  return agent.owner ?? NO_OWNER;
}

/** The Agents the filter keeps, in the order given. */
export function filterWorkspaces<T extends Pick<AgentView, "sandboxAgent" | "metadata" | "state" | "owner" | "keep">>(
  agents: readonly T[],
  filter: WorkspaceFilter,
): T[] {
  return agents.filter((agent) => {
    if (filter.state !== undefined && agent.state !== filter.state) return false;
    if (filter.manifest !== undefined && manifestNameOf(agent) !== filter.manifest) return false;
    if (filter.owner !== undefined && ownerOf(agent) !== filter.owner) return false;
    if (filter.keep !== undefined && String(agent.keep) !== filter.keep) return false;
    return filter.labels.every((label) => {
      const at = label.indexOf("=");
      return agent.metadata[label.slice(0, at)] === label.slice(at + 1);
    });
  });
}

/** What the list knows of a session to say when an Agent was last active. */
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

/** Where a state sorts: input required, then failing, then every other state alike. */
const rank = (state: string) => (state === "input_required" ? 0 : state === "failing" ? 1 : 2);

/**
 * Agents as the list shows them: those that need input or fail first, then by last activity,
 * newest first; an Agent with no known activity goes last, and ties keep a stable order by id.
 */
export function sortWorkspaces<T extends Pick<AgentView, "id" | "state">>(
  agents: readonly T[],
  activity: ReadonlyMap<string, string> = new Map(),
): T[] {
  const time = (agent: T) => {
    const value = activity.get(agent.id);
    return value === undefined ? undefined : Date.parse(value);
  };
  return [...agents].sort((a, b) => {
    const order = rank(a.state) - rank(b.state);
    if (order !== 0) return order;
    const x = time(a);
    const y = time(b);
    if (x !== y) {
      if (x === undefined) return 1;
      if (y === undefined) return -1;
      return y - x;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** How many of the Agent's sessions wait on a person or fail, from what made its state. */
export function waitingSessions(agent: Pick<AgentView, "attention">): number {
  return agent.attention.filter(
    (item) => item.sessionId !== undefined && (item.state === "input_required" || item.state === "failing"),
  ).length;
}

/** A state as a person reads it: `Input required`. */
export function stateLabel(state: string): string {
  const text = state.replace(/_/gu, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A manifest the sidebar and the list group Agents by, with its Agents. */
export type AgentGroup = {
  /** The manifest's name. */
  name: string;
  /** Its latest saved version; absent for a manifest not listed (deleted, or not readable). */
  manifest?: AgentManifestView;
  agents: AgentView[];
};

/**
 * Each saved manifest by name, then any other manifest an Agent names, with their Agents in
 * the list's order.
 */
export function agentGroups(
  manifests: readonly AgentManifestView[],
  agents: readonly AgentView[],
  activity?: ReadonlyMap<string, string>,
): AgentGroup[] {
  const byName = new Map<string, AgentView[]>();
  for (const agent of agents) {
    const name = manifestNameOf(agent);
    byName.set(name, [...(byName.get(name) ?? []), agent]);
  }
  const groups: AgentGroup[] = [...manifests]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((manifest) => ({
      name: manifest.name,
      manifest,
      agents: sortWorkspaces(byName.get(manifest.name) ?? [], activity),
    }));
  const listed = new Set(groups.map((group) => group.name));
  for (const [name, members] of [...byName].sort(([a], [b]) => a.localeCompare(b)))
    if (!listed.has(name)) groups.push({ name, agents: sortWorkspaces(members, activity) });
  return groups;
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
