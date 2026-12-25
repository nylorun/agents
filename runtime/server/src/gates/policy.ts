/**
 * Tool policy. Every MCP tool call of every harness is decided as core
 * journals it (`harness-api/record.ts`), which each harness must do before it sends a call:
 * `deny` fails it to the model as `tool.denied`, unsent; `ask` holds the row until a person
 * approves it on the session; `allow` runs it. The Tool Gate sends only a call the journal holds
 * running (`journal.ts`), so a held or refused call cannot run, whichever harness asks.
 *
 * The rules are the Tenant's (`PUT /v1/tenant/tool-policy`, the `tool-policy` setting). A rule
 * matches a call when every selector it sets matches; the strictest matching rule decides
 * (`deny`, then `ask`, then `allow`), and a call no rule matches runs. A session pinned to a
 * manifest saved before the Tenant's tool policy keeps its `approval: "always"` as an ask: no session loses
 * the approval it was opened with. A policy that cannot be read refuses every call.
 *
 * A rule's `agent` matches the agent that calls: the session's root agent by its manifest's name,
 * an agent it uses as a tool by its id, and that subagent's calls by the root's name too, so a rule
 * for an agent covers the agents it uses as tools.
 *
 * A rule's `tool` matches the tool's identity (protocol 15): an MCP tool's own name on its
 * server (`server` names the server), a flow stage's key, an operation the Runtime serves (`triggers`, `memory`, `schedule_wake`), which only a rule of
 * `kind: "runtime"` matches. The name
 * a harness gave the model never matches. A stored rule whose `tool` has `__` in it (an MCP tool
 * named by its old model-facing `server__tool` name) makes the policy unreadable, so every call
 * is refused until the policy names it by `server` and `tool`: a rule never silently stops
 * matching.
 */
import { ToolPolicySchema, type ToolPolicy, type ToolRule } from "@nylorun/core/contracts";
import type { AgentManifest } from "@nylorun/core/define";
import type { HostEffect } from "@nylorun/harness/run";
import { mcpToolSettingsIn } from "../shared/mcp/snapshot.js";
import type { Tx } from "../store/types.js";
import type { Session } from "../tenant/context.js";
import { turnManifestOf } from "../tenant/session.js";
import { runtimeOperationOf } from "@nylorun/core/engine";
import { reasonOf, strictestRule, type PolicyCall } from "../shared/rules.js";

export type { PolicyCall } from "../shared/rules.js";

/** The `tenant_settings` key the policy is kept under. */
export const TOOL_POLICY_SETTING = "tool-policy";

export type PolicyDecision =
  | { readonly effect: "allow" }
  | { readonly effect: "ask" | "deny"; readonly reason: string };

/** A stored policy this Runtime cannot apply: every call is refused, with `message` as why. */
export class ToolPolicyUnreadable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolPolicyUnreadable";
  }
}

/**
 * The Tenant's policy; an empty one when none was set. Throws when it cannot be read, a
 * `ToolPolicyUnreadable` saying which rule when one names an MCP tool by a model-facing name.
 */
export async function readToolPolicy(t: Pick<Tx, "getSetting">): Promise<ToolPolicy> {
  const raw = await t.getSetting(TOOL_POLICY_SETTING);
  if (raw === undefined) return { rules: [], updatedAt: null };
  const parsed = ToolPolicySchema.safeParse(JSON.parse(raw));
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new ToolPolicyUnreadable(
    issue?.path.at(-1) === "tool"
      ? `Rule ${Number(issue.path[1]) + 1} of the Tenant's tool policy names a tool by a model-facing name: ${issue.message}. Set the policy again (PUT /v1/tenant/tool-policy)`
      : `The Tenant's tool policy could not be read: ${issue?.message ?? "malformed"}`
  );
}

/**
 * The decision for `request`, a session's MCP tool call or a Runtime operation: the Tenant's rules and the
 * pinned manifest's `approval`. A policy that cannot be read refuses the call.
 */
export async function toolCallDecision(
  t: Pick<Tx, "getSetting">,
  s: Session,
  request: HostEffect,
  kind: "mcp" | "runtime",
): Promise<PolicyDecision> {
  let rules: readonly ToolRule[];
  try {
    rules = (await readToolPolicy(t)).rules;
  } catch (error) {
    return {
      effect: "deny",
      reason:
        error instanceof ToolPolicyUnreadable
          ? `${error.message}, so no tool call runs`
          : "The Tenant's tool policy could not be read, so no tool call runs",
    };
  }
  return decide(rules, policyCallOf(s, request, kind), pinnedApproval(turnManifestOf(s), request));
}

/**
 * `request` as the policy reads it: by its target's identity (protocol 15), and by the agent that
 * calls it: an agent used as a tool by its id, with the session's root agent as its `root`, and
 * the root agent by its loop manifest's id (protocol 16: the agent manifest's name). Never the
 * session's Agent id (`s.agentId`), which protocol 16 made the Agent the session runs on
 * (`users/ada/desk` for the manifest `desk`).
 */
export function policyCallOf(s: Pick<Session, "manifest">, request: HostEffect, kind: "mcp" | "runtime"): PolicyCall {
  const target = request.target;
  // An operation the Runtime serves is read by its operation, however the harness named it.
  const operation = kind === "runtime" ? runtimeOperationOf(target) : undefined;
  return {
    kind,
    tool:
      operation !== undefined
        ? operation
        : target?.kind === "mcp"
          ? target.tool
          : (request.key ?? request.effectId),
    ...(target?.kind === "mcp" && operation === undefined ? { server: target.server } : {}),
    agent: request.agent?.id ?? (s.manifest as { id: string }).id,
    ...(request.agent === undefined ? {} : { root: (s.manifest as { id: string }).id }),
    input: request.input,
    ...(request.toolName === undefined ? {} : { name: request.toolName }),
  };
}

/** Decides `call` by `rules`; `pinnedAsk` adds the ask of a manifest saved before the Tenant's tool policy. */
export function decide(rules: readonly ToolRule[], call: PolicyCall, pinnedAsk = false): PolicyDecision {
  const rule = strictestRule(rules, call);
  if (pinnedAsk && rule?.effect !== "deny")
    return {
      effect: "ask",
      reason: `The agent's manifest asks for approval of '${call.server === undefined ? call.tool : `${call.server} / ${call.tool}`}'`,
    };
  if (!rule || rule.effect === "allow") return { effect: "allow" };
  return { effect: rule.effect, reason: reasonOf(rule, "The Tenant's tool policy") };
}

/**
 * The pinned `approval: "always"` of the call's tool, in a manifest saved before the Tenant's tool policy: an
 * MCP tool's settings by its own name.
 */
export function pinnedApproval(manifest: AgentManifest, request: HostEffect): boolean {
  const target = request.target;
  if (target?.kind === "mcp")
    return mcpToolSettingsIn(manifest, request.agent?.id, target.server, target.tool).approval === "always";
  return false;
}
