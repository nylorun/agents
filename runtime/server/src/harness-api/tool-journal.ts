/**
 * The effect journal's tool calls: every tool call is a row of `nylorun.effects`, and how
 * it ends is one `tool.completed` with its status, kind, server, attempts and duration.
 *
 * Delivery. A tool call is sent at least once, and every send carries its effect
 * id as the key. After a crash, a shutdown or a lost gate hop, a row still `invoking` is sent
 * again: an MCP tool call (it crosses the Tool Gate, which hands the tool the key) up to
 * the Tenant's Runtime limit `toolAttempts` sends, then it fails to the model as
 * `tool.interrupted`. A sandbox or
 * core-served call has no key to dedupe on, so a crash fails it to the model at once, and
 * nothing runs it again. No tool call leaves its session `uncertain`.
 *
 * The row body keeps the journal's facts: `toolKind`, `server`, `tool` (the identity, protocol
 * 15), `attempts`, `startedAt` and `settledAt`. An older row has none of them.
 *
 * Spans. `tool.completed` also carries the call's effect id, the Tool Gate's own start
 * and end of its last send (`gate`, from its `tool_crossings` row: MCP calls through
 * the gateway, while the row is kept), and what the tool policy did when it did more than allow
 * (`policy`). A flow's tool stage, which names no tool call, ends in `flow.stage_completed` instead.
 */
import type { EventPayload, EventWriter } from "@nylorun/core/contracts";
import { pluginOf, type AgentManifest, type PluginLabel } from "@nylorun/core/define";
import type { HostEffect } from "@nylorun/harness/run";
import { isFlowToolEffect } from "../core/flow-host.js";
import type { Session } from "../tenant/context.js";
import {
  toolCompleted,
  toolIds,
  type GateTimes,
  type ToolCallFacts,
  type ToolCallKind,
  type ToolCallStatus,
  type ToolPolicyFact,
} from "../tenant/transcript.js";
import type { EffectDoc, Tx } from "../store/types.js";
import { toolCallDuration, toolCallStatus } from "./tool-status.js";
import { runtimeOperationOf } from "@nylorun/core/engine";

/** Why the Tenant's tool policy held a call for a person's approval, and since when. */
export interface PolicyHold {
  reason: string;
  at: string;
}

/**
 * A call that asks a person something itself (`ask`, `request_connection`, which the Runtime
 * serves): what the turn's interaction shows (kind `response`), and since when. A person's
 * `respond` settles it; no tool policy decides it.
 */
export interface PersonHold {
  kind: "question" | "connection";
  prompt: string;
  metadata: Record<string, unknown>;
  at: string;
}

/** The person's request a held row waits on, or undefined for a policy hold or no hold. */
export function personHoldOf(row: Pick<ToolRowFacts, "hold">): PersonHold | undefined {
  return row.hold !== undefined && "kind" in row.hold ? row.hold : undefined;
}

/** A tool row's journal facts, kept in its body. */
export interface ToolRowFacts {
  /** Why the call waits `held` for a person: the tool policy's approval, or its own request. */
  hold?: PolicyHold | PersonHold;
  /** A person's approval of a held call: the gate then sends it. */
  approval?: { approved: true; at: string; by?: string };
  toolKind?: ToolCallKind;
  server?: string;
  /** The tool's identity: an MCP tool's name on `server` (an HTTP tool's declared name, refused). */
  tool?: string;
  /** The skill the call ran, and the plugin that brought its skill or MCP server. */
  skill?: string;
  plugin?: PluginLabel;
  attempts?: number;
  startedAt?: string;
  settledAt?: string;
  /**
   * The tool span's context, `00-<trace>-<span>-01`: the Tool Gate reads it with the row
   * and sends it as `traceparent`, and a harness hands it to a sandbox command as `TRACEPARENT`.
   */
  traceparent?: string;
}

export type ToolRow = EffectDoc &
  ToolRowFacts & {
    requestHash?: string;
    outcome?: { value: unknown; statePatch?: Record<string, unknown> };
    error?: string;
  };

/** Where a tool call runs, and what it traces to. */
export interface ToolCallPlace {
  /** Its target's kind; absent for a call that names none (an author's code tool). */
  toolKind?: ToolCallKind;
  /** Its MCP server. */
  server?: string;
  /** Its identity: an MCP tool's own name on the server (an HTTP tool's declared name, refused). */
  tool?: string;
  skill?: string;
  plugin?: PluginLabel;
}

/**
 * Where a tool call runs, and what it traces to (protocol 15): its target's kind; an MCP call
 * names its identity (server and tool) and the plugin that brought the server; an HTTP call, which
 * the record refuses, its declared name. The skill the effect names (`skill`: a skill tool's, or a
 * sandbox call in a skill's folder) is kept when the agent has it, with the plugin that brought it.
 */
export function toolKindOf(
  s: Pick<Session, "manifest">,
  agentManifest: AgentManifest | undefined,
  request: HostEffect,
): ToolCallPlace {
  const target = request.target;
  const kind = target?.kind;
  // An operation the Runtime serves: its identity is the operation, as the policy names it,
  // whether the harness named it so or called it as a tool of the `nylorun` server.
  const operation = runtimeOperationOf(target);
  if (operation !== undefined) return { toolKind: "runtime", tool: operation };
  if (target?.kind === "mcp") {
    const plugin = pluginOf(agentManifest, { server: target.server });
    return {
      toolKind: "mcp",
      server: target.server,
      tool: target.tool,
      ...(plugin === undefined ? {} : { plugin }),
    };
  }
  // An HTTP tool of a manifest saved before: refused, and kept by its declared name.
  if (target?.kind === "http") return { toolKind: "http", tool: target.tool };
  const skill =
    request.skill !== undefined && agentManifest?.skills?.[request.skill] !== undefined
      ? request.skill
      : undefined;
  const plugin = skill === undefined ? undefined : pluginOf(agentManifest, { skill });
  return {
    ...(kind === undefined ? {} : { toolKind: kind }),
    ...(skill === undefined ? {} : { skill }),
    ...(plugin === undefined ? {} : { plugin }),
  };
}


/** The facts a new tool row starts with: its first send, now. */
export function firstSend(kind: ToolCallPlace, now = new Date()): ToolRowFacts {
  return { ...kind, attempts: 1, startedAt: now.toISOString() };
}

/**
 * Writes `tool.started` for `row`, a call about to be sent (or, for a question to a person, asked):
 * the same ids, name and place its `tool.completed` will carry. A flow's tool stage, which names no
 * tool call, has none.
 */
export async function recordToolStarted(
  t: Tx,
  s: Pick<Session, "id">,
  row: ToolRow,
  writer?: EventWriter,
): Promise<void> {
  const request = row.request as HostEffect;
  if (request.kind !== "tool" || isFlowToolEffect(request)) return;
  const ids = toolIds(request.context);
  if (!("callId" in ids) || request.toolName === undefined) return;
  await t.event(
    s.id,
    request.turnId,
    "tool.started",
    {
      ...ids,
      effectId: request.effectId,
      toolName: request.toolName,
      ...(row.toolKind === undefined ? {} : { kind: row.toolKind }),
      ...(row.server === undefined ? {} : { server: row.server }),
      ...(row.tool === undefined ? {} : { tool: row.tool }),
      ...(row.skill === undefined ? {} : { skill: row.skill }),
      ...(row.plugin === undefined ? {} : { plugin: row.plugin }),
      ...(request.agent ? { agent: request.agent } : {}),
    } as EventPayload<"tool.started">,
    writer,
  );
}

/** A failed outcome the Runtime gives a call a crash interrupted: it may have run. */
export function interrupted(message: string) {
  return { kind: "failed", code: "tool.interrupted", message, retryable: false };
}

/** The facts `tool.completed` carries for `row`, settled with `status`, and the gate's times. */
export function factsOf(row: ToolRow, status: ToolCallStatus, gate?: GateTimes): ToolCallFacts {
  const durationMs = toolCallDuration(row);
  const policy = policyOf(row);
  return {
    status,
    ...(row.toolKind === undefined ? {} : { kind: row.toolKind }),
    ...(row.server === undefined ? {} : { server: row.server }),
    ...(row.tool === undefined ? {} : { tool: row.tool }),
    ...(row.skill === undefined ? {} : { skill: row.skill }),
    ...(row.plugin === undefined ? {} : { plugin: row.plugin }),
    ...(row.attempts === undefined ? {} : { attempts: row.attempts }),
    ...(durationMs === undefined ? {} : { durationMs }),
    effectId: row.request.effectId,
    ...(gate === undefined ? {} : { gate }),
    ...(policy === undefined ? {} : { policy }),
  };
}

/**
 * What the Tenant's tool policy did with `row`, when it did more than allow it: held
 * it for a person (`ask`, with who approved it, when someone did), or refused it unsent (`deny`).
 */
export function policyOf(row: ToolRow): ToolPolicyFact | undefined {
  // A call that asks a person itself was never the policy's to hold.
  if (row.hold && !("kind" in row.hold))
    return {
      decision: "ask",
      reason: row.hold.reason,
      ...(row.approval?.by === undefined ? {} : { approvedBy: row.approval.by }),
    };
  const value = row.outcome?.value as { code?: unknown; message?: unknown } | null | undefined;
  // `bypolicy` refuses a call before its first send.
  if (row.attempts === 0 && value?.code === "tool.denied")
    return { decision: "deny", reason: String(value.message ?? "") };
  return undefined;
}

/**
 * The Tool Gate's own start and end of `row`'s last send, from its `tool_crossings` row:
 * an MCP or HTTP call the gateway ran and settled. Undefined for any other call, one never sent,
 * and one whose crossing is gone (pruned a day after it settled) or not settled.
 */
async function gateOf(t: Tx, row: ToolRow): Promise<GateTimes | undefined> {
  if ((row.toolKind !== "mcp" && row.toolKind !== "http") || !row.attempts) return undefined;
  const crossing = await t.toolCrossing(row.request.effectId);
  return crossing?.settledAt ? { startedAt: crossing.startedAt, endedAt: crossing.settledAt } : undefined;
}

/**
 * Settles a tool row with `value` (`completed`) or as `cancelled`, and writes its one
 * `tool.completed` (an agent's tool call), or `flow.stage_completed` (a flow's tool stage,
 * which names no call). Writes `row`.
 */
export async function settleToolRow(
  t: Tx,
  s: Pick<Session, "id">,
  row: ToolRow,
  value: unknown,
  options: {
    cancelled?: boolean;
    now?: Date;
    /** Who reported the outcome: the harness that ran the call; absent, core. */
    writer?: EventWriter;
  } = {},
): Promise<{ value: unknown }> {
  const request = row.request as HostEffect;
  row.status = options.cancelled ? "cancelled" : "completed";
  row.outcome = { value };
  row.settledAt = (options.now ?? new Date()).toISOString();
  await t.put("effects", request.effectId, row);
  const status = toolCallStatus(row) as ToolCallStatus;
  const gate = await gateOf(t, row);
  if (isFlowToolEffect(request)) {
    const durationMs = toolCallDuration(row);
    await t.event(
      s.id,
      request.turnId,
      "flow.stage_completed",
      {
        path: request.path!,
        kind: row.toolKind ?? "http",
        key: request.key!,
        ...(request.iterations !== undefined ? { iterations: request.iterations } : {}),
        effectId: request.effectId,
        status,
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(gate === undefined ? {} : { gate }),
      },
      options.writer,
    );
    return row.outcome;
  }
  const transcript = toolCompleted(request, value, factsOf(row, status, gate));
  if (transcript)
    await t.event(s.id, request.turnId, "tool.completed", transcript as EventPayload<"tool.completed">, options.writer);
  return row.outcome;
}
