/** Tool rules: which rule decides a tool call. The Tenant's tool policy and an agent folder's rules are both read by it. */
import type { ToolInputCondition, ToolRule } from "@nylorun/core/contracts";
import { canonical } from "../store/canonical.js";

/** A call as the policy reads it. */
export interface PolicyCall {
  readonly kind: "mcp" | "runtime";
  /**
   * The tool's identity: an MCP tool's own name on its server, a flow stage's key.
   */
  readonly tool: string;
  /** The MCP server's name. */
  readonly server?: string;
  /** The agent that calls it: its manifest's id (an agent manifest's name), never an Agent's id. */
  readonly agent: string;
  /**
   * The session's root agent (its loop manifest's id), when `agent` is an agent it uses as a
   * tool: a rule whose `agent` names the root matches its subagents' calls too.
   */
  readonly root?: string;
  readonly input: unknown;
  /** The name the model called it by, for display only: no rule matches it. */
  readonly name?: string;
}

const STRICTNESS = { allow: 0, ask: 1, deny: 2 } as const;

/** The strictest rule that matches `call`, the first of equals; undefined when none does. */
export function strictestRule(rules: readonly ToolRule[], call: PolicyCall): ToolRule | undefined {
  let strictest: ToolRule | undefined;
  for (const rule of rules) if (matches(rule, call) && (!strictest || STRICTNESS[rule.effect] > STRICTNESS[strictest.effect])) strictest = rule;
  return strictest;
}

function matches(rule: ToolRule, call: PolicyCall): boolean {
  if (rule.kind !== undefined && rule.kind !== call.kind) return false;
  // A runtime operation matches only a rule that names kind `runtime`: rules written for
  // MCP tools keep their meaning.
  if (call.kind === "runtime" && rule.kind !== "runtime") return false;
  if (rule.tool !== undefined && !glob(rule.tool).test(call.tool)) return false;
  if (rule.server !== undefined && (call.server === undefined || !glob(rule.server).test(call.server))) return false;
  if (rule.agent !== undefined && !agentMatches(glob(rule.agent), call)) return false;
  for (const [path, condition] of Object.entries(rule.when ?? {}))
    if (!holds(condition, fieldOf(call.input, path))) return false;
  return true;
}

/**
 * A rule's `agent` matches the agent that calls (an agent used as a tool by its id), and the
 * session's root agent for its subagents' calls: a rule for the agent covers the agents it uses.
 */
function agentMatches(pattern: RegExp, call: PolicyCall): boolean {
  return pattern.test(call.agent) || (call.root !== undefined && pattern.test(call.root));
}

/** A pattern where `*` is any run of characters, matched whole. */
function glob(pattern: string): RegExp {
  return new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
}

/** The value at a dotted `path` of `input`, or undefined. */
function fieldOf(input: unknown, path: string): unknown {
  let value = input;
  for (const key of path.split(".")) {
    if (!value || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function holds(condition: ToolInputCondition, value: unknown): boolean {
  if (value === undefined) return false;
  if (condition.equals !== undefined && canonical(value) !== canonical(condition.equals)) return false;
  if (condition.in !== undefined && !condition.in.some((item) => canonical(item) === canonical(value))) return false;
  const number = typeof value === "number" ? value : undefined;
  if (condition.gt !== undefined && !(number !== undefined && number > condition.gt)) return false;
  if (condition.gte !== undefined && !(number !== undefined && number >= condition.gte)) return false;
  if (condition.lt !== undefined && !(number !== undefined && number < condition.lt)) return false;
  if (condition.lte !== undefined && !(number !== undefined && number <= condition.lte)) return false;
  if (condition.matches !== undefined && !(typeof value === "string" && new RegExp(condition.matches).test(value)))
    return false;
  return true;
}

/** Why `rule` holds or refuses a call: its own words, or what it names. `policy` is whose rules they are. */
export function reasonOf(rule: ToolRule, policy: string): string {
  if (rule.reason !== undefined) return rule.reason;
  const what = [
    rule.tool === undefined ? undefined : `tool '${rule.tool}'`,
    rule.server === undefined ? undefined : `server '${rule.server}'`,
    rule.kind === undefined ? undefined : `${rule.kind} tools`,
    rule.agent === undefined ? undefined : `agent '${rule.agent}'`,
    rule.when === undefined ? undefined : `input ${Object.keys(rule.when).join(", ")}`,
  ].filter((part) => part !== undefined);
  const verb = rule.effect === "deny" ? "refuses" : "asks a person about";
  return `${policy} ${verb} ${what.length === 0 ? "every tool call" : `calls of ${what.join(", ")}`}`;
}
