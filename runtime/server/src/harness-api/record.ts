/**
 * The Record seam of the Harness API: core's journal for the effects of a run, and of a workflow
 * segment the Runtime runs itself (`flows/host.ts`), which journals through the same calls so a
 * flow's effects are what they were when a harness ran it. `recordIntent`
 * journals an effect before anything runs it, and either answers it from the journal, hands it
 * to core's own executors (flow work, delegation), tells its caller to `execute` it (model calls;
 * an agent's tool call whose target the session has, protocol 15: an `mcp` tool it discovered
 * and the turn leaves enabled, by `{server, tool}`; a `sandbox` operation when it has a sandbox;
 * a `harness` tool), or fails a tool call it cannot run (no target, as an author's code tool has;
 * an `http` target, as an HTTP tool of a manifest saved before names, since HTTP tools are no
 * longer supported; or one the session lacks). A tool call is routed by its target, never by its name. `recordOutcome`
 * records what the harness's call returned, as the harness reported it: one record entry, refused
 * past the Runtime limit `recordEntryBytes` (`limit_exceeded`), since the harness shapes tool
 * results, not core. Both run under the advance's lease: every write is epoch-checked
 * (`ownedSession`), and a lost epoch writes nothing.
 *
 * Rows store the request's hash (`requestHash`) and, for a model call, the request without its
 * prompt: drift is a hash compare. Rows written before carry their full request, hashed on read.
 *
 * Every row a run journals keeps when it was journaled (`startedAt`), and a rejoin keeps
 * it: an outcome's `durationMs` is the journal's window, from the intent to the outcome. A model
 * call's outcome event also carries what the meter recorded for it (`modelOutcomeFacts`). A tool
 * row keeps its span's context (`traceparent`), which the `execute` answer carries to the
 * harness and the Tool Gate reads with the row.
 */
import {
  HarnessApiError,
  effectRequestHash,
  isEffectIdOf,
  type EffectIntent,
  type IntentAnswer,
  type OutcomeAnswer,
  type RecordedOutcome,
} from "@nylorun/core/harness-api";
import type { EventPayload, EventWriter } from "@nylorun/core/contracts";
import { isSandboxToolName } from "@nylorun/core/define";
import type { HostEffect } from "@nylorun/harness/run";
import {
  isFlowEffect,
  isFlowToolEffect,
  settleAgentEffect,
  type FlowEffect,
} from "../core/flow-host.js";
import { sessionSandboxSpec } from "../sandbox/share.js";
import { readRuntimeLimits } from "../tenant/runtime-limits.js";
import { checkEntry } from "../record/index.js";
import { turnManifestOf } from "../tenant/session.js";
import { takeSteeredMessages } from "../tenant/commands.js";
import { subagentModelRecordOf } from "../tenant/session-model.js";
import { isEnabledIn, manifestFor, mcpToolIn } from "../mcp/snapshot.js";
import { findServer } from "../mcp/pool.js";
import { httpToolRemoved } from "@nylorun/core/define";
import { ownedSession, type Lease, type Session, type TenantContext } from "../tenant/context.js";
import {
  isGateToolEffect,
  linkedOutcome,
  recoversModelCalls,
  recoversToolCalls,
  resolveNewFlowEffect,
} from "../tenant/effects.js";
import {
  assistantMessage,
  modelFailed,
  modelOutcomeFacts,
  reasoningSummary,
} from "../tenant/transcript.js";
import { abortKind } from "../tenant/worker.js";
import { redactTokens } from "./redact.js";
import { toolCallDecision } from "../gates/policy.js";
import type { Tx } from "../store/types.js";
import { traceKey } from "../traces/key.js";
import { serveMemoryTool } from "../memory/tool.js";
import { effectSpanOf, traceparentOf, turnTraceIdOf, type TraceKey } from "../traces/ids.js";
import {
  firstSend,
  interrupted,
  recordToolStarted,
  settleToolRow,
  toolKindOf,
  type ToolRow,
} from "./tool-journal.js";
import {
  connectionOf,
  invalidPlan,
  isInteractionOperation,
  isInvalidRequest,
  isRuntimeServerTarget,
  planAnswerOf,
  planOf,
  questionOf,
  runtimeOperationOf,
  runtimeServerFacts,
} from "@nylorun/core/engine";
import { runtimeServerTurnOf } from "./start.js";

/** What a run's journal writes are scoped by: the advance's lease and its signal. */
export interface RecordScope {
  readonly ctx: TenantContext;
  readonly lease: Lease;
  readonly signal: AbortSignal;
  /**
   * Who reported what this scope records: the run's harness, so the events derived from
   * its intents and outcomes are its claim. Absent, core recorded what it saw itself.
   */
  readonly writer?: EventWriter;
}

type StoredEffect = ToolRow & { agentSessionId?: string };

const TURN_CANCELLED = () => new HarnessApiError("turn_cancelled", "Turn cancelled");

/** The hash a journal row's request was recorded with. */
export function hashOf(row: { request: unknown; requestHash?: string }): string {
  return row.requestHash ?? effectRequestHash(row.request as EffectIntent);
}

/** The completed outcomes of a segment, which a run replays without asking. */
export async function bulkOutcomes(
  t: Tx,
  session: Pick<Session, "id">,
  checkpoint: { turnId: string; segment: number }
): Promise<RecordedOutcome[]> {
  const rows = await t.effectsForTurn<StoredEffect>(session.id, checkpoint.turnId, ["completed"]);
  return rows
    .filter((row) => isEffectIdOf(row.request.effectId, checkpoint.turnId, checkpoint.segment) && row.outcome)
    .map((row) => ({ effectId: row.request.effectId, requestHash: hashOf(row), outcome: row.outcome! }));
}

/**
 * Journals one effect. `effect` is the engine's request; a model intent may come without its
 * prompt, and then `requestHash` is the only record of it.
 */
export async function recordIntent(
  scope: RecordScope,
  effect: EffectIntent,
  requestHash: string
): Promise<IntentAnswer> {
  const { ctx, lease, signal } = scope;
  const request = effect as HostEffect;
  // Read before the transaction: the first read of the Tenant may create the key.
  const key = await traceKey(ctx.store);
  const answer = await ctx.store.tx(async (t): Promise<IntentAnswer | "flow"> => {
    const s = await ownedSession(t, lease, request.sessionId);
    if (s.status === "cancelled" || s.activeTurnId !== request.turnId) throw TURN_CANCELLED();
    // A tool call's span context, kept on its row.
    const traced = () => ({ traceparent: toolTraceparent(key, ctx.store.tenantId, s, request) });
    // An aborted advance starts no effect; the advance decides what the abort means.
    signal.throwIfAborted();
    const existing = await t.get<StoredEffect>("effects", request.effectId);
    if (existing) {
      if (hashOf(existing) !== requestHash) {
        // What changed between the journal and the replay, for the fix at its source: the effect
        // and both hashes, never the request itself.
        ctx.config.logger.warn("effect drift on replay", {
          sessionId: request.sessionId,
          turnId: request.turnId,
          effectId: request.effectId,
          kind: request.kind,
          journaled: hashOf(existing),
          replayed: requestHash,
        });
        throw new HarnessApiError("effect_drift", "Effect identity request drift");
      }
      if (existing.status === "completed") return { status: "completed", outcome: existing.outcome! };
      // A call its previous owner left running at the gate: re-send it, same key and request,
      // to join it or collect its outcome.
      if (existing.status === "invoking" && request.kind === "model" && recoversModelCalls(ctx))
        return { status: "execute", rejoin: true };
      // An operation the Runtime serves that a person approved while it was held: served
      // now, as the turn resumes, in this transaction; never resent.
      if (
        existing.status === "invoking" &&
        existing.request.kind === "tool" &&
        runtimeOperationOf((existing.request as HostEffect).target) !== undefined &&
        existing.approval?.approved === true
      )
        return { status: "completed", outcome: await serveRuntimeRow(t, s, existing, scope) };
      // A tool call a crash, a shutdown or a lost gate hop interrupted.
      if (existing.status === "invoking" && existing.request.kind === "tool")
        return resend(t, s, existing, recoversToolCalls(ctx));
      if (request.kind === "agent" && existing.status === "pending" && existing.agentSessionId) {
        const agent = await t.get<Session>("sessions", existing.agentSessionId);
        const outcome = await linkedOutcome(t, existing, agent);
        if (outcome) {
          await settleAgentEffect({ t, effect: existing as FlowEffect, outcome });
          return { status: "completed", outcome };
        }
      }
      return {
        status: existing.status === "uncertain" || existing.status === "invoking" ? "uncertain" : "pending",
      };
    }
    if (request.kind === "agent" || isFlowToolEffect(request)) return "flow";
    if (request.kind !== "model" && effectRequestHash(request) !== requestHash)
      throw new HarnessApiError("invalid", "The request hash does not match the request");
    if (request.kind === "inputs") {
      // The messages steered into the running turn, taken before a step: journaled with
      // what was taken, empty or not, so a replay takes the same messages at the same step.
      const step = Number((request.input as { step?: unknown } | null | undefined)?.step);
      const events = await takeSteeredMessages(t, s, s.id, Number.isInteger(step) && step > 0 ? step : 1);
      if (events.length > 0) await t.put("sessions", s.id, s);
      const outcome = { value: { events } };
      const at = new Date().toISOString();
      await t.put("effects", request.effectId, {
        request,
        requestHash,
        status: "completed",
        outcome,
        startedAt: at,
        settledAt: at,
      });
      return { status: "completed", outcome };
    }
    if (request.kind === "delegation") {
      // Lifecycle points of an agent used as a tool: journaled once, so replays never re-emit.
      const outcome = { value: null };
      const at = new Date().toISOString();
      await t.put("effects", request.effectId, {
        request,
        requestHash,
        status: "completed",
        outcome,
        startedAt: at,
        settledAt: at,
      });
      const settled = request.effectId.endsWith(":settled");
      const callId = (request.context as { callId?: unknown } | undefined)?.callId;
      // A subagent that names its own model: the one it runs on, and why when it is the agent's.
      // The settled point names it too, with how long the subagent ran from its start, so the
      // turn's trace makes the subagent's span from that one row.
      const model = request.agent ? await subagentModelRecordOf(t, s, request.agent.path) : undefined;
      const started = settled
        ? await t.get<StoredEffect>("effects", `${request.effectId.slice(0, -":settled".length)}:started`)
        : undefined;
      const durationMs = started?.startedAt ? Math.max(0, Date.parse(at) - Date.parse(started.startedAt)) : undefined;
      await t.event(
        s.id,
        s.activeTurnId,
        settled ? "subagent.completed" : "subagent.started",
        {
          agent: request.agent!,
          ...(typeof callId === "string" ? { callId } : {}),
          ...(request.input as object),
          ...(model ? { model } : {}),
          ...(durationMs !== undefined && Number.isFinite(durationMs) ? { durationMs } : {}),
        },
        scope.writer
      );
      return { status: "completed", outcome };
    }
    const agentManifest = manifestFor(s.manifest, request.agent);
    if (!agentManifest) throw new Error(`Agent '${request.agent?.id ?? ""}' is not used as a tool`);
    // An operation the Runtime serves itself: settled here, in the call's own
    // transaction, keyed by its effect id, so a replay finds it completed. The Tenant's tool
    // policy decides it first: a rule of kind `runtime` may deny it or hold it for a person.
    // A harness names it as a `runtime` operation, or calls it as a tool of the `nylorun`
    // server the turn's facts list (`runtimeServerFacts`); both are the same call.
    const operation = request.kind === "tool" ? runtimeOperationOf(request.target) : undefined;
    if (request.kind === "tool" && (operation !== undefined || isRuntimeServerTarget(request.target))) {
      const row: StoredEffect = { request, requestHash, status: "invoking", ...firstSend(toolKindOf(s, agentManifest, request)) };
      // A `nylorun` tool the Runtime didn't list for this agent and turn is unknown to it, and so
      // are `update_plan`, `ask` and `request_connection` however they are named: the Runtime
      // serves them only in a turn it lists them for.
      const listed =
        request.target?.kind === "mcp" ? request.target.tool : isInteractionOperation(operation) ? operation : undefined;
      const unlisted =
        listed !== undefined && !(await listsRuntimeTool(t, s, request.agent?.id, listed))
          ? { kind: "failed", code: "tool.unknown", message: `The Runtime does not serve ${listed} to this agent` }
          : undefined;
      // Off means off: a call the session's agent cannot make is refused unasked.
      const unavailable = unlisted;
      if (unavailable) {
        row.attempts = 0;
        return { status: "completed", outcome: await settleToolRow(t, s, row, unavailable, { writer: coreIn(scope) }) };
      }
      // A question or an app to connect is the person's to answer, never the tool policy's: the
      // row waits `held` with what to ask, the segment ends waiting, and the turn pauses on it
      // (`heldCalls`) until `respond` settles it.
      if (operation === "ask" || operation === "request_connection") {
        const asked = operation === "ask" ? questionOf(request.input) : connectionOf(request.input);
        if (isInvalidRequest(asked))
          return { status: "completed", outcome: await settleToolRow(t, s, row, asked, { writer: coreIn(scope) }) };
        await recordToolStarted(t, s, row, coreIn(scope));
        row.status = "held";
        row.hold = {
          kind: operation === "ask" ? "question" : "connection",
          prompt: asked.prompt,
          metadata: { ...asked.metadata },
          at: new Date().toISOString(),
        };
        await t.put("effects", request.effectId, row);
        return { status: "pending" };
      }
      const decided = await bypolicy(t, s, row, "runtime");
      if (decided) return decided;
      await recordToolStarted(t, s, row, coreIn(scope));
      return { status: "completed", outcome: await serveRuntimeRow(t, s, row, scope) };
    }
    const refused = request.kind === "tool" ? refusal(s, request) : undefined;
    if (refused) {
      // A call with no target (an author's code tool, refused at save, so a backstop), an HTTP
      // tool's, or one whose target the session lacks: an MCP tool it never discovered or the turn
      // disables, a sandbox call without a sandbox. The model sees the failure; nothing runs.
      const row: StoredEffect = {
        request,
        requestHash,
        status: "invoking",
        ...toolKindOf(s, agentManifest, request),
        attempts: 0,
      };
      const outcome = await settleToolRow(t, s, row, refused, { writer: coreIn(scope) });
      return { status: "completed", outcome };
    }
    const row: StoredEffect = {
      // A model row keeps no prompt; a tool row its whole request.
      request: storedRequest(request) as HostEffect,
      requestHash,
      status: "invoking",
      ...(request.kind === "tool"
        ? { ...firstSend(toolKindOf(s, agentManifest, request)), ...traced() }
        : { startedAt: new Date().toISOString() }),
    };
    // The Tenant's tool policy decides an MCP tool call as it is journaled.
    if (row.toolKind === "mcp") {
      const decided = await bypolicy(t, s, row, row.toolKind);
      if (decided) return decided;
    }
    await t.put("effects", request.effectId, row);
    if (request.kind === "tool") await recordToolStarted(t, s, row, coreIn(scope));
    return { status: "execute", ...(row.traceparent ? { traceparent: row.traceparent } : {}) };
  });
  if (answer !== "flow") return answer;
  if (!isFlowEffect(request)) return { status: "pending" };
  return resolveNewFlowEffect(ctx, request, signal, lease);
}

/**
 * Whether the turn's `nylorun` server lists `tool` for the agent `agentId` (the root agent when
 * absent): what the Runtime told the harness it serves.
 */
async function listsRuntimeTool(t: Tx, s: Session, agentId: string | undefined, tool: string): Promise<boolean> {
  const servers = runtimeServerFacts(turnManifestOf(s), await runtimeServerTurnOf(t, s));
  return servers.some((server) => server.agentId === agentId && server.tools.some((item) => item.name === tool));
}

/**
 * Serves the `runtime` effect of tool row `row` in `t` and settles the row: `memory` or
 * `update_plan`. `schedule_wake` and `triggers` are not served: a version that declares them
 * starts no turn (`builtin_unavailable`), so a call is a failure the model reads. (`ask` and
 * `request_connection` wait for a person instead: `respond` settles them.)
 */
async function serveRuntimeRow(
  t: Tx,
  s: Session,
  row: StoredEffect,
  scope: RecordScope,
): Promise<{ value: unknown }> {
  const request = row.request as HostEffect;
  const operation = runtimeOperationOf(request.target);
  let served: unknown;
  if (operation === "memory") served = await serveMemoryTool(t, s, request);
  else if (operation === "update_plan") served = await recordPlan(t, s, request, scope);
  else
    served = {
      kind: "failed",
      code: "tool.unavailable",
      message: `This Runtime does not serve ${operation ?? "this tool"}: agent triggers and wakes are not available.`,
    };
  return settleToolRow(t, s, row, served, { writer: coreIn(scope) });
}

/**
 * A call of `update_plan`: the whole plan its input states, cut to the limits (`planOf`), recorded
 * as `plan.updated` for the call's turn, which A2A shows as the task's progress. A malformed plan
 * is a failure the model reads (`plan.invalid_input`), and records nothing.
 */
async function recordPlan(t: Tx, s: Session, request: HostEffect, scope: RecordScope) {
  const plan = planOf(request.input);
  if (typeof plan === "string") return invalidPlan(plan);
  // As a harness's claim of it is: the model's words never carry the Runtime's own tokens.
  await t.event(s.id, request.turnId, "plan.updated", redactTokens({ steps: plan.steps }), coreIn(scope));
  return { kind: "completed", output: planAnswerOf(plan) } as const;
}

/**
 * Why an agent's tool call cannot run, by what it names as its target (protocol 15), or
 * undefined when it can:
 *
 * - `mcp`: the tool `{server, tool}` of an MCP server its agent declares, as the session
 *   discovered it (`tool.unknown` otherwise), left enabled by the turn's manifest
 *   (`tool.disabled`);
 * - `http`: an HTTP tool of a manifest saved before. HTTP tools are no longer supported: it
 *   fails (`tool.unavailable`), saying to serve the tool from a remote MCP server;
 * - `sandbox`: one of the sandbox operations, in a session with a sandbox;
 * - `harness`: a tool the harness runs in its own process; its egress gate is its only control.
 * - `runtime`: served by `recordIntent` itself, before this (`schedule_wake`, `memory`,
 *   `triggers`, `update_plan`), after the Tenant's tool policy; `ask` and `request_connection`
 *   wait for a person.
 *
 * No target, and anything else, runs nothing (`tool.unavailable`).
 */
function refusal(s: Session, request: HostEffect): ToolRefusal | undefined {
  const target = request.target;
  switch (target?.kind) {
    case "mcp": {
      const agentId = request.agent?.id;
      if (!findServer(s.manifest, agentId, target.server) || !mcpToolIn(s.mcpSnapshot, agentId, target.server, target.tool))
        return {
          kind: "failed",
          code: "tool.unknown",
          message: `Tool '${target.tool}' of MCP server '${target.server}' was not discovered for this session.`,
        };
      if (!isEnabledIn(turnManifestOf(s), agentId, target.server, target.tool))
        return {
          kind: "failed",
          code: "tool.disabled",
          message: `Tool '${target.tool}' is disabled by its MCP server's tools settings.`,
        };
      return undefined;
    }
    case "http":
      return { kind: "failed", code: "tool.unavailable", message: httpToolRemoved(target.tool) };
    case "sandbox":
      return sessionSandboxSpec(s) !== undefined &&
        request.toolName !== undefined &&
        isSandboxToolName(request.toolName)
        ? undefined
        : unrunnableTool(request);
    case "harness":
      return undefined;
    default:
      return unrunnableTool(request);
  }
}

interface ToolRefusal {
  readonly kind: "failed";
  readonly code: string;
  readonly message: string;
}

/** Core's own write during the scope's run: core saw it, in that run. */
function coreIn(scope: RecordScope): EventWriter | undefined {
  const runId = scope.writer?.runId;
  return runId === undefined ? undefined : { source: { kind: "core", id: "runtime" }, runId };
}

/**
 * The answer to a tool row still `invoking`: a crash, a shutdown or a lost gate
 * hop interrupted its send. An MCP call (it crosses the Tool Gate, which hands the tool
 * its key) is sent again, one more attempt, until the Tenant's `toolAttempts`; then it fails to the
 * model. Any other call (sandbox, harness, core-served) has no key to dedupe on: it fails to the
 * model now, and is not run again.
 */
async function resend(t: Tx, s: Session, row: StoredEffect, rejoin: boolean): Promise<IntentAnswer> {
  if (!isGateToolEffect(s, row.request)) {
    const outcome = await settleToolRow(
      t,
      s,
      row,
      interrupted("A crash interrupted this call before its outcome was recorded. It may have run; it is not run again."),
    );
    return { status: "completed", outcome };
  }
  const attempts = (row.attempts ?? 1) + 1;
  const { toolAttempts } = await readRuntimeLimits(t);
  if (attempts > toolAttempts) {
    const outcome = await settleToolRow(
      t,
      s,
      row,
      interrupted(`The call was interrupted ${toolAttempts} times and may have run (the Runtime limit toolAttempts).`),
    );
    return { status: "completed", outcome };
  }
  row.attempts = attempts;
  await t.put("effects", row.request.effectId, row);
  const traced = row.traceparent ? { traceparent: row.traceparent } : {};
  return rejoin ? { status: "execute", rejoin: true, ...traced } : { status: "execute", ...traced };
}

/** The span context of tool call `request`: its turn's trace, and its own span. */
function toolTraceparent(
  key: TraceKey,
  tenantId: string,
  s: Pick<Session, "id" | "turnTrace">,
  request: HostEffect,
): string {
  const traceId = turnTraceIdOf(key, { tenantId, sessionId: s.id, turnId: request.turnId }, s.turnTrace);
  return traceparentOf(traceId, effectSpanOf(key, request.effectId));
}

/**
 * The Tenant's tool policy on a tool call being journaled (`gates/policy.ts`), or
 * undefined when it runs. `deny`: the call fails to the model as `tool.denied`, unsent. `ask`:
 * the row waits as `held` and the effect is pending; the segment ends waiting, the turn pauses,
 * and `approve` answers it (`tenant/commands.ts`). The Tool Gate refuses a row not `invoking`, so
 * neither runs whichever harness sends it. Writes `row`.
 */
async function bypolicy(
  t: Tx,
  s: Session,
  row: StoredEffect,
  kind: "mcp" | "runtime",
): Promise<IntentAnswer | undefined> {
  const decision = await toolCallDecision(t, s, row.request as HostEffect, kind);
  if (decision.effect === "allow") return undefined;
  // Nothing was sent.
  row.attempts = 0;
  if (decision.effect === "deny") {
    const outcome = await settleToolRow(t, s, row, {
      kind: "failed",
      code: "tool.denied",
      message: decision.reason,
      retryable: false,
    });
    return { status: "completed", outcome };
  }
  // A call from a command's code can't wait for a person: it fails there, and the model may make
  // the call itself, which the policy then holds (programmatic tool calling).
  if (isFromCode(row.request as HostEffect)) {
    const outcome = await settleToolRow(t, s, row, {
      kind: "failed",
      code: "tool.needs_approval",
      message: `'${(row.request as HostEffect).toolName ?? ""}' needs a person's approval (${decision.reason}), which a call from code can't wait for. Call it directly.`,
      retryable: false,
    });
    return { status: "completed", outcome };
  }
  // Held for a person, the call has started: its `tool.started` precedes the pause.
  await recordToolStarted(t, s, row);
  row.status = "held";
  row.hold = { reason: decision.reason, at: new Date().toISOString() };
  await t.put("effects", row.request.effectId, row);
  return { status: "pending" };
}

/** Whether a tool call came from a command's code (`context.caller.kind`, programmatic tool calling). */
function isFromCode(request: HostEffect): boolean {
  return (request.context as { caller?: { kind?: unknown } } | undefined)?.caller?.kind === "code";
}

/**
 * The failed outcome of a tool call the Runtime cannot run: one that names no target (an author's
 * code tool: the Runtime runs agents from their manifests alone), or one whose target the session
 * lacks (a sandbox call without a sandbox).
 */
function unrunnableTool(request: HostEffect): ToolRefusal {
  if (request.target?.kind === "sandbox")
    return {
      kind: "failed",
      code: "tool.unavailable",
      message: `Tool '${request.toolName ?? ""}' runs in a sandbox, and this session has none.`,
    };
  if (request.target !== undefined)
    return {
      kind: "failed",
      code: "tool.unavailable",
      message: `Tool '${request.toolName ?? ""}' is not one this session can run (${request.target.kind}).`,
    };
  return {
    kind: "failed",
    code: "tool.unavailable",
    message: `Tool '${request.toolName ?? ""}' runs your code, but the Runtime runs agents from their manifests alone. Serve it from a remote MCP server.`,
  };
}

/**
 * Records the outcome of a call the harness ran: `value`, with its transcript events, or the
 * `error` that left it uncertain. Only a cancel discards an outcome in hand: after any
 * other abort (shutdown, deadline) it is recorded, so the next advance replays it.
 */
export async function recordOutcome(
  scope: RecordScope,
  effectId: string,
  reported: { value: unknown } | { error: string }
): Promise<OutcomeAnswer> {
  const { ctx, lease, signal } = scope;
  const result = "error" in reported ? { error: redactTokens(reported.error) } : reported;
  if ("error" in result) {
    return ctx.store.tx(async (t): Promise<OutcomeAnswer> => {
      const s = await t.assertEpoch<Session>(lease.sessionId, lease.epoch);
      const effect = await t.get<StoredEffect>("effects", effectId);
      if (!effect) return { status: "uncertain" };
      const { request } = effect;
      const active = s && s.status !== "cancelled" && s.activeTurnId === request.turnId;
      // A tool call whose fate the harness could not learn fails to the model: it may
      // have run, and nothing sends it again. A cancel already settled it.
      if (request.kind === "tool") {
        if (effect.status === "completed") return { status: "completed", outcome: effect.outcome! };
        if (effect.status !== "invoking" || !active) return { status: "uncertain" };
        effect.error = result.error;
        const outcome = await settleToolRow(
          t,
          s,
          effect,
          interrupted(`${result.error} (the call may have run; it is not sent again)`),
          { writer: coreIn(scope) }
        );
        return { status: "completed", outcome };
      }
      effect.status = "uncertain";
      effect.error = result.error;
      await t.put("effects", effectId, effect);
      if (active)
        await t.event(s.id, request.turnId, "turn.uncertain", { effectId, message: result.error }, scope.writer);
      return { status: "uncertain" };
    });
  }
  // What a harness reports never carries the Runtime's own tokens into the record.
  const value = redactTokens(result.value);
  return ctx.store.tx(async (t) => {
    const s = await t.assertEpoch<Session>(lease.sessionId, lease.epoch);
    const effect = await t.get<StoredEffect>("effects", effectId);
    if (!effect) throw new HarnessApiError("invalid", `Effect ${effectId} was never journaled`);
    // An entry of the record (S0): past the Tenant's `recordEntryBytes`, `limit_exceeded`. The
    // harness shapes what it reports to fit, storing the rest with `artifact.write`; the row
    // stays as it was.
    checkEntry(
      `The outcome of effect ${effectId} (store the rest with artifact.write)`,
      value,
      (await readRuntimeLimits(t)).recordEntryBytes
    );
    const { request } = effect;
    if (s.status === "cancelled" || s.activeTurnId !== request.turnId || abortKind(signal) === "cancel")
      throw TURN_CANCELLED();
    if (request.kind === "tool") {
      // Settled already: a re-send after a lost hop collected what the first send recorded.
      if (effect.status === "completed") return { status: "completed" as const, outcome: effect.outcome! };
      // What the call returned is the harness's claim.
      const outcome = await settleToolRow(t, s, effect, value, { writer: scope.writer });
      return { status: "completed" as const, outcome };
    }
    effect.status = "completed";
    effect.outcome = { value };
    effect.settledAt = new Date().toISOString();
    await t.put("effects", effectId, effect);
    const model = request.kind === "model";
    const failed = model ? modelFailed(request, value) : undefined;
    // A summary call is never an assistant message: the compaction's transcript edit names it,
    // and `context.compacted` is written with that edit.
    const summarizing = model && request.purpose === "summary";
    const transcript = failed || summarizing || !model ? undefined : assistantMessage(request, value);
    const writer = scope.writer;
    // The call's span: the journal's window, and the meter's row for it when a gate ran it.
    const facts =
      failed || transcript
        ? modelOutcomeFacts(effectId, effect, await t.modelUsageOf(effectId))
        : undefined;
    if (failed) await t.event(s.id, request.turnId, "model.failed", { ...failed, ...facts }, writer);
    if (transcript) {
      await t.event(
        s.id,
        request.turnId,
        "message.assistant",
        { ...transcript, ...facts } as EventPayload<"message.assistant">,
        writer
      );
      const reasoning = reasoningSummary(request, value);
      if (reasoning) {
        await t.event(
          s.id,
          request.turnId,
          "reasoning.summary",
          reasoning as EventPayload<"reasoning.summary">,
          writer
        );
      }
    }
    return { status: "completed" as const, outcome: effect.outcome };
  });
}

/** What a journal row keeps of a request: a model call without its prompt. */
function storedRequest(request: HostEffect): EffectIntent {
  if (request.kind !== "model" || request.input === undefined) return request;
  const { input: _, ...stored } = request;
  return stored;
}
