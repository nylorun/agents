/**
 * Transcript events (Host feature `transcript-events`): what a chat UI shows, written in the
 * transaction that completes the effect, so a replayed effect never writes them again.
 * Payload schemas: `@nylorun/core/contracts` (`parseTranscriptEvent`).
 */
import type { HostEffect } from "@nylorun/harness/run";
import type { PluginLabel } from "@nylorun/core/define";
import type { ToolCredential } from "@nylorun/core/contracts";
import type { TOOL_CALL_KINDS, TOOL_CALL_STATUSES } from "@nylorun/core/contracts";
import { isModelFailureOutcome } from "@nylorun/core/define";
import { HarnessApiError, type CompactionFacts } from "@nylorun/core/harness-api";
import type { EffectDoc, Tx } from "../store/types.js";
import { attemptFacts } from "../shared/model/retry.js";
import { recordedCredential } from "../shared/credentials/url.js";

export type ToolCallStatus = (typeof TOOL_CALL_STATUSES)[number];
export type ToolCallKind = (typeof TOOL_CALL_KINDS)[number];

/** The model's tool call id and the harness invocation, for tool effects. */
export function toolIds(
  context: unknown
): { callId: string; invocationId: string; caller?: ToolCaller } | Record<string, never> {
  const c = context as { callId?: unknown; invocationId?: unknown; caller?: unknown } | null;
  if (typeof c?.callId !== "string" || typeof c.invocationId !== "string") return {};
  const caller = c.caller as { kind?: unknown; callId?: unknown } | undefined;
  return {
    callId: c.callId,
    invocationId: c.invocationId,
    // A call a command's code made names that command's call (programmatic tool calling).
    ...(caller?.kind === "code" && typeof caller.callId === "string"
      ? { caller: { kind: "code" as const, callId: caller.callId } }
      : {}),
  };
}

/** Who made a tool call other than the model: a command's code, by the command's call id. */
export interface ToolCaller {
  readonly kind: "code";
  readonly callId: string;
}

const agentOf = (request: HostEffect) =>
  request.agent ? { agent: request.agent } : {};

/**
 * `message.assistant` for a completed model effect: the step's text and tool calls. The
 * provider returns a `ModelCandidate` or a bare string. A step that said nothing (no text, no
 * tool calls; a structured answer) is still one event, with `text: ""`: every model call
 * has its outcome row. Readers that build a conversation skip it (`isEmptyAssistantMessage`).
 */
export function assistantMessage(request: HostEffect, value: unknown) {
  const invocationId = (request.context as { invocationId?: unknown })
    ?.invocationId;
  if (typeof invocationId !== "string") return undefined;
  const blocks: unknown[] =
    typeof value === "string"
      ? [{ type: "text", text: value }]
      : Array.isArray((value as { output?: unknown } | null)?.output)
      ? (value as { output: unknown[] }).output
      : [];
  let text = "";
  const toolCalls: { callId: string; name: string; input: unknown }[] = [];
  for (const block of blocks as Record<string, unknown>[]) {
    if (block?.type === "text" && typeof block.text === "string")
      text += block.text;
    else if (
      block?.type === "tool-call" &&
      typeof block.id === "string" &&
      typeof block.name === "string"
    )
      toolCalls.push({ callId: block.id, name: block.name, input: block.args });
  }
  const candidate = (typeof value === "object" && value !== null ? value : {}) as {
    finishReason?: unknown;
    usage?: unknown;
    evidence?: { extras?: { producer?: { provider?: unknown; model?: unknown } } };
  };
  const producer = candidate.evidence?.extras?.producer;
  return {
    invocationId,
    text,
    toolCalls,
    ...(typeof producer?.provider === "string" && typeof producer.model === "string"
      ? { model: { provider: producer.provider, model: producer.model } }
      : {}),
    ...(typeof candidate.finishReason === "string"
      ? { finishReason: candidate.finishReason }
      : {}),
    ...(candidate.usage && typeof candidate.usage === "object"
      ? { usage: candidate.usage }
      : {}),
    ...agentOf(request),
  };
}

const REASONING_SUMMARY_MAX_CHARS = 2000;

/**
 * `reasoning.summary` for a completed model effect when the candidate includes non-empty
 * `{ type: "reasoning", text }` blocks.
 */
export function reasoningSummary(request: HostEffect, value: unknown) {
  const invocationId = (request.context as { invocationId?: unknown })
    ?.invocationId;
  if (typeof invocationId !== "string") return undefined;
  const blocks = Array.isArray((value as { output?: unknown } | null)?.output)
    ? (value as { output: unknown[] }).output
    : [];
  const texts: string[] = [];
  for (const block of blocks as Record<string, unknown>[]) {
    if (block?.type === "reasoning" && typeof block.text === "string") {
      const trimmed = block.text.trim();
      if (trimmed) texts.push(trimmed);
    }
  }
  if (texts.length === 0) return undefined;
  const joined = texts.join("\n\n");
  const summary =
    joined.length > REASONING_SUMMARY_MAX_CHARS
      ? `${joined.slice(0, REASONING_SUMMARY_MAX_CHARS - 3)}...`
      : joined;
  return {
    invocationId,
    summary,
    blockCount: texts.length,
    chars: joined.length,
    ...agentOf(request),
  };
}

/**
 * `context.compacted` for a compaction a harness reported with its transcript edit (protocol
 * 15): its facts, the last summary call's step and model facts, and the agent. Every summary
 * effect it names must be a completed, successful model call of turn `turnId` made for a summary
 * (`purpose: "summary"`); otherwise the edit is refused (`invalid`).
 */
export async function contextCompacted(
  t: Tx,
  sessionId: string,
  turnId: string | null,
  facts: CompactionFacts
) {
  let last: { effectId: string; row: EffectDoc & { request: HostEffect; outcome?: { value: unknown }; startedAt?: string; settledAt?: string } } | undefined;
  for (const effectId of facts.summaryEffectIds) {
    const row = await t.get<EffectDoc & { request: HostEffect; outcome?: { value: unknown }; startedAt?: string; settledAt?: string }>(
      "effects",
      effectId
    );
    const request = row?.request;
    if (
      !row ||
      row.status !== "completed" ||
      request?.kind !== "model" ||
      request.sessionId !== sessionId ||
      request.turnId !== turnId ||
      request.purpose !== "summary" ||
      isModelFailureOutcome(row.outcome?.value)
    )
      throw new HarnessApiError(
        "invalid",
        `The compaction names ${effectId}, which is not a completed summary call of this turn`
      );
    last = { effectId, row };
  }
  const { effectId, row } = last!;
  const invocationId = (row.request.context as { invocationId?: unknown } | undefined)?.invocationId;
  return {
    ...(typeof invocationId === "string" ? { invocationId } : {}),
    trigger: facts.trigger,
    tokensBefore: facts.tokensBefore,
    tokensAfter: facts.tokensAfter,
    ...modelOutcomeFacts(effectId, row, await t.modelUsageOf(effectId)),
    ...agentOf(row.request),
  };
}

/** `model.failed` for a model effect that completed with a failure outcome. */
export function modelFailed(request: HostEffect, value: unknown) {
  if (!isModelFailureOutcome(value)) return undefined;
  const invocationId = (request.context as { invocationId?: unknown })
    ?.invocationId;
  return {
    ...(typeof invocationId === "string" ? { invocationId } : {}),
    code: value.code,
    message: value.message,
    retryable: value.retryable,
    // How many times the gate called the provider before it gave up, and why again.
    ...attemptFacts(value.attempts, value.retries),
    ...agentOf(request),
  };
}

/** A gate's own start and end of a call. */
export interface GateTimes {
  readonly startedAt: string;
  readonly endedAt: string;
}

/** What the usage ledger holds for a model call: its `model_usage` row's columns. */
export interface MeteredCall {
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly firstTokenMs: number | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly cachedTokens: number;
  readonly costUsd: number;
  /** The provider calls the gate made for the answer (migration 0047); null on older rows. */
  readonly attempts?: number | null;
  /** Each retry before the answer (migration 0047); null when none. */
  readonly retries?: unknown;
}

/** From `startedAt` to `endedAt` in whole milliseconds; undefined unless both are times. */
export function durationBetween(startedAt: string | undefined, endedAt: string | undefined): number | undefined {
  const started = startedAt ? Date.parse(startedAt) : NaN;
  const ended = endedAt ? Date.parse(endedAt) : NaN;
  if (!Number.isFinite(started) || !Number.isFinite(ended)) return undefined;
  return Math.max(0, Math.round(ended - started));
}

/**
 * The timing a model call's outcome event carries: its effect id, the journal's window
 * (`startedAt` on the row to `settledAt`), and, when the gate metered the call (`metered`), the
 * gate's own start and end, the first token's time and the metered usage.
 */
export function modelOutcomeFacts(
  effectId: string,
  window: { startedAt?: string; settledAt?: string },
  metered: MeteredCall | undefined,
) {
  const durationMs = durationBetween(window.startedAt, window.settledAt);
  return {
    effectId,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(metered?.startedAt && metered.endedAt
      ? { gate: { startedAt: metered.startedAt, endedAt: metered.endedAt } }
      : {}),
    ...(metered?.firstTokenMs !== null && metered?.firstTokenMs !== undefined
      ? { firstTokenMs: metered.firstTokenMs }
      : {}),
    ...(metered
      ? {
          meteredUsage: {
            inputTokens: metered.inputTokens,
            outputTokens: metered.outputTokens,
            totalTokens: metered.totalTokens,
            ...(metered.cachedTokens > 0 ? { cachedTokens: metered.cachedTokens } : {}),
            ...(metered.costUsd > 0 ? { costUsd: metered.costUsd } : {}),
          },
        }
      : {}),
    ...attemptFacts(metered?.attempts, metered?.retries),
  };
}

/** What the Tenant's tool policy did with a call, when it did more than allow it. */
export interface ToolPolicyFact {
  readonly decision: "ask" | "deny";
  readonly reason: string;
  readonly approvedBy?: string;
}

/** What the journal knows of a tool call when it ends, for its `tool.completed`. */
export interface ToolCallFacts {
  readonly status: ToolCallStatus;
  readonly kind?: ToolCallKind;
  readonly server?: string;
  /** The tool's identity: an MCP tool's name on `server` (an HTTP tool's declared name, refused). */
  readonly tool?: string;
  readonly skill?: string;
  readonly plugin?: PluginLabel;
  readonly attempts?: number;
  readonly durationMs?: number;
  readonly effectId?: string;
  readonly gate?: GateTimes;
  readonly policy?: ToolPolicyFact;
}

/**
 * A `credential_rejected` outcome's `credential`, its named fields alone, its URL without a query
 * string or fragment: whatever else the outcome carried is never recorded.
 */
function credentialOf(value: unknown): { credential?: ToolCredential } {
  const credential = recordedCredential(value);
  return credential === undefined ? {} : { credential };
}

/**
 * `tool.completed` for a tool call that ended: its output, or the tool error it reported, and
 * how it ended.
 */
export function toolCompleted(request: HostEffect, value: unknown, facts?: ToolCallFacts) {
  const ids = toolIds(request.context);
  if (!("callId" in ids)) return undefined;
  const outcome = value as {
    kind?: unknown;
    output?: unknown;
    code?: unknown;
    message?: unknown;
    server?: unknown;
    gateway?: unknown;
    credential?: unknown;
    retryable?: unknown;
    redacted?: unknown;
  } | null;
  const result =
    outcome?.kind === "failed"
      ? {
          error: {
            code: String(outcome.code ?? "tool.failed"),
            message: String(outcome.message ?? ""),
            // `credential_rejected`: which server.
            ...(typeof outcome.server === "string" ? { server: outcome.server } : {}),
            // And the gateway that refused the Runtime's workload token (#496).
            ...(typeof outcome.gateway === "string" ? { gateway: outcome.gateway } : {}),
            // And the credential it needed: its URL, whether one was sent, the provider's reason.
            ...credentialOf(outcome.credential),
            ...(typeof outcome.retryable === "boolean" ? { retryable: outcome.retryable } : {}),
          },
        }
      : { output: outcome?.kind === "completed" ? outcome.output : value };
  // Credential values the server echoed, replaced before the outcome was recorded.
  const redacted =
    (outcome?.kind === "completed" || outcome?.kind === "failed") &&
    typeof outcome.redacted === "number" &&
    outcome.redacted > 0
      ? { redacted: outcome.redacted }
      : {};
  return {
    ...ids,
    toolName: request.toolName!,
    ...(facts
      ? {
          status: facts.status,
          ...(facts.kind === undefined ? {} : { kind: facts.kind }),
          ...(facts.server === undefined ? {} : { server: facts.server }),
          ...(facts.tool === undefined ? {} : { tool: facts.tool }),
          ...(facts.skill === undefined ? {} : { skill: facts.skill }),
          ...(facts.plugin === undefined ? {} : { plugin: facts.plugin }),
          ...(facts.attempts === undefined ? {} : { attempts: facts.attempts }),
          ...(facts.durationMs === undefined ? {} : { durationMs: facts.durationMs }),
          ...(facts.effectId === undefined ? {} : { effectId: facts.effectId }),
          ...(facts.gate === undefined ? {} : { gate: facts.gate }),
          ...(facts.policy === undefined ? {} : { policy: facts.policy }),
        }
      : {}),
    ...result,
    ...redacted,
    ...agentOf(request),
  };
}
