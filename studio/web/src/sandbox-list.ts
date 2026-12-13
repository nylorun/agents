/**
 * How Studio reads a session's sandbox (protocol 21): its state, the agent version it was last
 * pointed at, and whether it is kept. Each session owns one; its subagents and the flows it opens
 * run on it. No React here, so `node --test` covers it.
 */
import type { AgentManifestView, SandboxView } from "@nylorun/agents";

/** The agent version a sandbox was last pointed at, as a list shows it: `triage@3`. */
export function agentVersionOf(sandbox: Pick<SandboxView, "agent">): string {
  return sandbox.agent ? `${sandbox.agent.name}@${sandbox.agent.version}` : "—";
}

/** A state as a person reads it: `Input required`. */
export function stateLabel(state: string): string {
  const text = state.replace(/_/gu, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** True when an agent runs a flow: its manifest's harness section is `kind: "workflow"`. */
export function isFlowManifest(manifest: Pick<AgentManifestView, "manifest"> | undefined): boolean {
  return (manifest?.manifest.harness as { kind?: unknown } | undefined)?.kind === "workflow";
}

/** The compute state a sandbox shows: a pod's observed state, else its compute's. */
export const computeOf = (sandbox: Pick<SandboxView, "compute">) =>
  sandbox.compute.pod?.observed ?? sandbox.compute.state;

/** Why a sandbox is in its state, for a tooltip: the reasons behind it. */
export const attentionOf = (sandbox: Pick<SandboxView, "attention" | "state">) =>
  sandbox.attention
    .filter((item) => item.state === sandbox.state)
    .map((item) => (item.sessionId ? `${item.sessionId}: ${item.reason}` : item.reason))
    .join("\n");

/**
 * " 2 subagent or flow sessions run on it too." for a confirmation, or nothing: the sessions on
 * a sandbox other than the one that owns it.
 */
export function othersOnItNote(sandbox: Pick<SandboxView, "sessions" | "session">): string {
  const others = sandbox.sessions.filter((s) => s.id !== sandbox.session).length;
  return others === 0
    ? ""
    : ` ${others} subagent or flow ${others === 1 ? "session runs" : "sessions run"} on it too.`;
}

/** What deleting a session deletes with it: its sandbox, and the sessions of flows it opened. */
export function cascadeText(sessions: number): string {
  return sessions <= 1
    ? ", its sandbox and its secrets"
    : `, its sandbox and its secrets, and the ${sessions - 1} ${sessions === 2 ? "session" : "sessions"} of flows it opened`;
}

/**
 * Whether a session stays: kept until deleted, or deleted with its sandbox once unused for the
 * Tenant's retention (`deleteAt`, when the Tenant sets one).
 */
export function keepText(sandbox: Pick<SandboxView, "keep" | "deleteAt">, now = new Date()): string {
  if (sandbox.keep) return "kept";
  if (sandbox.deleteAt === null) return "not kept";
  const at = new Date(sandbox.deleteAt);
  if (Number.isNaN(at.getTime())) return "not kept";
  return at.getTime() <= now.getTime()
    ? "not kept: deleted once unused"
    : `not kept: deleted if unused by ${at.toISOString().slice(0, 10)}`;
}
