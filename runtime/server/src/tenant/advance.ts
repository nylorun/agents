/**
 * The advance: the Tenant's `WorkerHandlers.advance`. It takes ownership
 * of the session, runs one segment of its turn (an agent's in a harness, a workflow's in this
 * process with the Runtime's own flow engine) and settles the result — status, checkpoint,
 * `turn.*` events, linked-workflow wakes and fail-fast sibling cancels — then releases ownership.
 *
 * Ownership:
 * - **Take.** One transaction takes the lease (`Tx.takeOwnership`). A live lease held by
 *   another advance returns `busy` with the time left on it; the execution re-wakes later.
 * - **Take over.** A previous owner whose lease expired without release died mid-advance:
 *   its `invoking` effects become `uncertain` with `turn.uncertain` events, in the same
 *   transaction. This replaces the old startup recovery.
 * - **Epoch-checked writes.** Every transaction of the advance and of the engine host
 *   (`effects.ts`) runs through `ownedTx`/`ownedSession`, which checks the epoch first. A
 *   mismatch throws `ownership.lost` with no write; the advance stops and returns `done`.
 * - **Heartbeat.** While the segment runs the lease is renewed (a column update): by the
 *   harness that holds the run (`lease.renew`), and by core until one takes it. A failed
 *   renewal aborts the segment.
 * - **Run token**. Right after taking the lease the advance mints the run token its
 *   gate calls present (`run-grants.ts`); each renewal re-mints it before it expires, and it
 *   is dropped when the lease is lost or released. A harness gets it with its run.
 * - **Release** when the advance ends, whatever the outcome.
 *
 * An agent's segment runs in a harness (Harness API v1, `harness-api/`): the advance offers it
 * with its `turn.start`, the in-process harness (or one attached to the Tenant) readies the
 * session's MCP servers, runs the engine and reports how it ended, and the advance settles
 * that exactly as it settled the engine's result.
 *
 * A workflow session's segment never goes to a harness: a flow is something an agent calls, and
 * the Runtime runs it (`runFlowSegment`). The flow engine (`flows/`) resolves its effects through
 * the same journal a harness's run reaches (`flows/host.ts`), so its effect ids, request hashes,
 * rows and events are the ones a turn journaled while our harness ran flows, and core renews the
 * lease for the whole segment.
 *
 * Session outcomes never throw out of `advance`: a segment that throws is settled as a
 * failed turn. Only infrastructure errors (the Session Store is unreachable) throw, and the
 * execution retries them.
 *
 * Aborts (the reasons are in `worker.ts`): a `cancel` finds the turn already cancelled and
 * settles nothing; a `deadline` settles the segment (an in-flight effect becomes `uncertain`,
 * otherwise the turn fails with the deadline's message). A `shutdown` or `ownership.lost`
 * settles nothing at all: the segment stops, whatever the engine made of the abort, and the
 * session stays `running` under its checkpoint. After a `shutdown` the advance releases
 * ownership and returns `busy`, so the next advance resumes the segment with the outcomes
 * already recorded; an `ownership.lost` leaves the session to the advance that owns it.
 */
import { runDurable, type DurableCheckpoint } from "@nylorun/harness/run";
import {
  DEFAULT_FLOW_VALUE_CHARS,
  runFlowDurable,
  type FlowCheckpoint,
} from "../flows/index.js";
import { flowHost } from "../flows/host.js";
import { flowLimitsOf } from "../core/limits.js";
import { readRuntimeLimits } from "./runtime-limits.js";
import { bulkOutcomes } from "../harness-api/record.js";
import type { JsonValue } from "@nylorun/core/define";
import type { EventPayload, EventWriter } from "@nylorun/core/contracts";
import { redactTokens } from "../harness-api/redact.js";
import {
  aggregateWaits,
  cancelSiblingWork,
  isWorkflowManifest,
  wakeLinkedWorkflow,
} from "../core/flow-host.js";
import type { AdvanceResult } from "../execution/types.js";
import type { TurnOutput } from "@nylorun/core/harness-api";
import { isOwnershipLost, ownedTx } from "../store/ownership.js";
import { endAdvance } from "./scheduler.js";
import type { EffectDoc, Tx } from "../store/types.js";
import { personHoldOf, type ToolRowFacts } from "../harness-api/tool-journal.js";
import { harnessOf, type Lease, type Session, type TenantContext } from "./context.js";
import { HARNESS_ID } from "../sandbox/placement.js";
import { recoversModelCalls } from "./effects.js";
import { contextCompacted } from "./transcript.js";
import { slimModelEffects } from "./slim.js";
import {
  applyUpdates,
  leanState,
  transcriptShadow,
  withTranscript,
  type TranscriptUpdate,
} from "./history.js";
import { command, startQueuedTurn } from "./commands.js";
import { dropRunGrant, grantRun, rootAgentOf, type RunOf } from "./run-grants.js";
import { startHeartbeat } from "../harness-api/renew.js";
import { buildTurnStart, startSegment, type SegmentStart } from "../harness-api/start.js";
import type { RunEnd } from "../harness-api/server.js";
import { touchAgent } from "./agents.js";
import { endTurn, pauseTurn } from "./turn-timing.js";
import { hostTuning } from "../tuning.js";
import { AdvanceDeadlineError, abortKind, type AdvanceAbortKind } from "./worker.js";

/**
 * A segment stopped by a `shutdown` or `ownership.lost` abort before it settled. Never
 * leaves `advance`.
 */
class SegmentStopped extends Error {
  override readonly name = "SegmentStopped";
  constructor(readonly kind: Extract<AdvanceAbortKind, "shutdown" | "ownership.lost">) {
    super(`Segment stopped: ${kind}`);
  }
}

/**
 * The harness holding the run went away without giving it back (`connection.lost`): an effect
 * it was running may still be running, or may have died with it. Like a Worker that died, the
 * advance keeps the lease, which lapses, so the next advance takes the session over and marks
 * what was `invoking` `uncertain`. Never leaves `advance`.
 */
class RunLost extends Error {
  override readonly name = "RunLost";
  constructor() {
    super("The harness holding the run went away");
  }
}

/** Throws `SegmentStopped` when the signal aborted for a reason that must not settle. */
function stopIfLeaving(signal: AbortSignal): void {
  const kind = abortKind(signal);
  if (kind === "shutdown" || kind === "ownership.lost") throw new SegmentStopped(kind);
}

type SegmentResult =
  | Awaited<ReturnType<typeof runDurable>>
  | Awaited<ReturnType<typeof runFlowDurable>>;

/** No harness took the segment (`HarnessApiServer.offer`): the advance is retried later. */
class HarnessUnavailable extends Error {
  override readonly name = "HarnessUnavailable";
  constructor() {
    super("No harness took the segment");
  }
}

const DONE: AdvanceResult = { status: "done" };

type Taken =
  | { status: "owned"; lease: Lease; session: Session }
  | { status: "busy"; ownerExpiresAt: string }
  | { status: "idle" };

/**
 * Advance session `id` if it has a runnable checkpoint (`WorkerHandlers.advance`). Returns
 * `busy` when another advance holds a live lease, `done` otherwise.
 */
export async function advance(
  ctx: TenantContext,
  id: string,
  signal: AbortSignal
): Promise<AdvanceResult> {
  if (ctx.closing || ctx.closed) return DONE;
  const taken = await takeOwnership(ctx, id);
  if (taken.status === "busy")
    return {
      status: "busy",
      retryAfterMs: Math.min(
        // The shortest `busy` retry (`tenant.busyRetryMinMs`), so a lease about to lapse is not
        // polled in a tight loop.
        Math.max(Date.parse(taken.ownerExpiresAt) - Date.now(), hostTuning().tenant.busyRetryMinMs),
        ctx.ownerLeaseMs
      ),
    };
  if (taken.status === "idle") return DONE;
  const { lease } = taken;
  const controller = new AbortController();
  const forward = () => controller.abort(signal.reason);
  if (signal.aborted) forward();
  else signal.addEventListener("abort", forward, { once: true });
  ctx.work.running.set(id, controller);
  ctx.work.runningTurns.set(id, taken.session.activeTurnId ?? null);
  // A harness renews the lease once it holds the run; until then, and without one, core does.
  // The run token names the root agent as the engine does: the loop manifest's id, i.e. the
  // agent manifest's name (protocol 16), never the Agent the session runs on. The model gate's
  // usage rows and `manifest` budgets key on it.
  const run: RunOf = { agentId: rootAgentOf(taken.session), activeTurnId: taken.session.activeTurnId };
  const heartbeat = startHeartbeat(ctx, lease, controller, run);
  let result = DONE;
  let release = true;
  const placed: Placed = {};
  try {
    await grantRun(ctx, lease, run);
    if (isWorkflowManifest(taken.session.manifest))
      await runFlowSegment(ctx, lease, taken.session, controller, placed);
    else
      await runRemoteSegment(ctx, lease, taken.session, controller, run, () => heartbeat.stop(), placed);
  } catch (error) {
    if (error instanceof RunLost) {
      ctx.config.logger.warn("advance lost its harness; the lease lapses and the session is taken over", {
        sessionId: id,
        epoch: lease.epoch,
      });
      release = false;
      result = { status: "busy", retryAfterMs: ctx.ownerLeaseMs };
    } else if (error instanceof HarnessUnavailable) {
      ctx.config.logger.warn("advance found no harness; session left for the next advance", {
        sessionId: id,
        epoch: lease.epoch,
      });
      result = { status: "busy", retryAfterMs: hostTuning().tenant.unavailableRetryMs };
    } else if (error instanceof SegmentStopped && error.kind === "shutdown") {
      // Left for the next advance, which resumes from the checkpoint once this one releases.
      ctx.config.logger.info("advance stopped for shutdown; session left for the next advance", {
        sessionId: id,
        epoch: lease.epoch,
      });
      result = { status: "busy", retryAfterMs: 0 };
    } else if (error instanceof SegmentStopped || isOwnershipLost(error))
      ctx.config.logger.warn("advance lost ownership", {
        sessionId: id,
        epoch: lease.epoch,
      });
    else throw error;
  } finally {
    heartbeat.stop();
    dropRunGrant(ctx, lease);
    signal.removeEventListener("abort", forward);
    endAdvance(ctx.work, id, controller);
    // Best effort: a release that fails leaves a lease that simply expires.
    if (release)
      await ctx.store
      .tx((t) => t.releaseOwnership(id, lease.owner, lease.epoch))
      .catch((error) =>
        ctx.config.logger.warn("advance failed to release ownership", {
          sessionId: id,
          message: error instanceof Error ? error.message : String(error),
        })
      );
    // The Environment was used: `deleteAfter`, and a pod's idle time, count from the end
    // of each segment.
    if (placed.environment !== undefined) await touchAgent(ctx, placed.environment);
  }
  return result;
}

/** Where the segment ran: the Environment of its session, if any. */
interface Placed {
  environment?: string;
}

/** Why a pod Environment cannot run a segment, or undefined when it can. */
function podUnusable(ctx: TenantContext, segment: SegmentStart): string | undefined {
  const pod = segment.pod;
  if (!pod) return undefined;
  if (!ctx.pods) return `Environment ${pod.id} is a pod Environment, and this Runtime has no sandbox pods`;
  const state = pod.pod;
  if (state.desired === "deleted") return `Workspace ${pod.id} was deleted`;
  if (state.observed === "lost") return `Workspace ${pod.id} was lost: ${state.reason ?? "its volume is gone"}`;
  if (state.observed === "failed") return `Workspace ${pod.id} failed to start: ${state.reason ?? "its pod was not ready"}`;
  return undefined;
}

/**
 * Takes ownership of `id` in one transaction, takes over from a dead owner, and marks the
 * session `running` when it has a runnable checkpoint. Releases again when there is
 * nothing to run.
 */
async function takeOwnership(ctx: TenantContext, id: string): Promise<Taken> {
  const now = new Date();
  return ctx.store.tx(async (t): Promise<Taken> => {
    const taken = await t.takeOwnership(id, {
      owner: ctx.workerId,
      now,
      leaseMs: ctx.ownerLeaseMs,
    });
    if (taken.status === "missing") return { status: "idle" };
    if (taken.status === "busy")
      return { status: "busy", ownerExpiresAt: taken.ownerExpiresAt };
    const lease: Lease = {
      sessionId: id,
      owner: ctx.workerId,
      epoch: taken.epoch,
    };
    const s = await t.assertEpoch<Session>(id, taken.epoch);
    if (taken.takeover)
      await takeOver(t, s, {
        recoversModelCalls: recoversModelCalls(ctx),
      });
    if (!s.checkpoint || !["running", "runnable"].includes(s.status)) {
      await t.releaseOwnership(id, lease.owner, lease.epoch);
      return { status: "idle" };
    }
    s.status = "running";
    await t.put("sessions", id, s);
    return { status: "owned", lease, session: s };
  });
}

/**
 * Takeover, inside the transaction that took ownership: the dead
 * owner's `invoking` effects become `uncertain` and are never invoked again, except model
 * calls when the gate recovers them and every tool call: those stay `invoking`,
 * and the replay decides. It re-sends a model call, and an MCP tool call with the same
 * key; a sandbox or core-served tool call fails to the model as `tool.interrupted`
 * (`harness-api/tool-journal.ts`). When an effect marked `uncertain` belongs to the active
 * turn, the session becomes `uncertain` too, with an `turn.uncertain` event. Mutates and
 * writes `s`. Returns the effect ids it marked.
 */
export async function takeOver(
  t: Tx,
  s: Session,
  options: { recoversModelCalls?: boolean } = {}
): Promise<string[]> {
  const marked: string[] = [];
  for (const effect of await t.invokingEffects<
    EffectDoc & { error?: string }
  >(s.id)) {
    // Still running at the gate, or finished there: the replay re-sends it.
    if (options.recoversModelCalls && effect.request.kind === "model") continue;
    if (effect.request.kind === "tool") continue;
    effect.status = "uncertain";
    effect.error ??= "The Worker running this effect stopped before its outcome was recorded";
    await t.put("effects", effect.request.effectId, effect);
    marked.push(effect.request.effectId);
    if (s.status !== "cancelled" && s.activeTurnId === effect.request.turnId) {
      s.status = "uncertain";
      await t.put("sessions", s.id, s);
      await t.event(s.id, s.activeTurnId, "turn.uncertain", {
        effectId: effect.request.effectId,
      });
    }
  }
  return marked;
}

/**
 * Runs one segment in a harness and settles it. Throws only `ownership.lost`, `SegmentStopped`,
 * `HarnessUnavailable` and infrastructure errors. `onTaken` runs when a harness takes the run.
 */
async function runRemoteSegment(
  ctx: TenantContext,
  lease: Lease,
  started: Session,
  controller: AbortController,
  run: RunOf,
  onTaken: () => void,
  placed: Placed = {}
): Promise<void> {
  const { signal } = controller;
  let end: RunEnd | undefined;
  try {
    const segment = await startSegment(ctx, lease, { harness: true });
    // A pod Environment's segment runs in its pod, or fails when the pod cannot run it.
    const unusable = podUnusable(ctx, segment);
    if (unusable) throw new Error(unusable);
    // A computer's run goes to the harness container; `computer.open` waits for its
    // seed and runs its setup.
    const computer = ctx.pods?.computer !== undefined;
    // A new volume being seeded from a disk version takes no turn until it holds it.
    if (!computer && segment.pod?.seeding) throw new HarnessUnavailable();
    const pod = computer ? undefined : segment.pod?.id;
    if (started.environmentId !== undefined) placed.environment = started.environmentId;
    end = await ctx.harness.offer({
      lease,
      start: buildTurnStart(ctx, segment),
      controller,
      transcript: segment.transcript,
      run,
      onTaken,
      // Only a connection of the session's harness takes its runs.
      harness: harnessOf(segment.current),
      // A pod that is starting, or resuming, takes longer than a harness already connected.
      ...(pod === undefined ? {} : { pod, waitMs: hostTuning().harnessApi.podOfferWaitMs }),
    });
    if (end.kind === "unavailable") {
      // A pod stopped, or not yet started: make sure it is asked to run.
      if (pod !== undefined) await ctx.sandboxSignal(pod, { kind: "reconcile" }).catch(() => undefined);
      throw new HarnessUnavailable();
    }
    // Aborted before a harness took it: settled as an abort of the engine would be.
    if (end.kind === "aborted") throw signal.reason;
    // Checked before the abort: whatever core's signal says, the run's effects are unaccounted for.
    if (end.kind === "released" && end.reason === "connection.lost") throw new RunLost();
    stopIfLeaving(signal);
    if (end.kind === "released")
      throw new SegmentStopped(end.reason === "ownership.lost" ? "ownership.lost" : "shutdown");
    // A harness's output never carries the Runtime's own tokens into the record.
    const output = redactTokens(end.output);
    if (output.thrown) throw thrownError(output.thrown);
    const result = resultOf(output, segment);
    let cursor: number | undefined;
    if (
      signal.reason instanceof AdvanceDeadlineError &&
      (result.status === "cancelled" || result.status === "failed")
    )
      await settleFailure(ctx, lease, started, signal.reason);
    else {
      const recorded =
        result.status === "yielded" || result.status === "completed" || result.status === "paused";
      cursor = await settle(
        ctx,
        lease,
        started,
        result,
        recorded ? output.transcript ?? [] : [],
        segment.cursor,
        // The turn's end and its transcript are what the harness reported.
        { source: { kind: "harness", id: harnessOf(started) }, evidence: "claimed", runId: output.runId }
      );
    }
    end.reply(cursor === undefined ? {} : { cursor });
  } catch (error) {
    if (end?.kind === "output") end.refuse(error);
    if (
      isOwnershipLost(error) ||
      error instanceof SegmentStopped ||
      error instanceof HarnessUnavailable ||
      error instanceof RunLost
    )
      throw error;
    stopIfLeaving(signal);
    // A segment stopped by its deadline fails with the deadline, not the abort it caused.
    const deadline = signal.aborted && signal.reason instanceof AdvanceDeadlineError;
    await settleFailure(ctx, lease, started, deadline ? signal.reason : error);
  }
}

/**
 * Runs one segment of a workflow session in this process and settles it as a harness's run is
 * settled: the flow engine over the Runtime's journal (`flows/host.ts`), held to the Tenant's
 * Runtime limits `flowMapItems` and `flowLoopIterations`. No harness takes it, so core renews the
 * lease throughout. Throws only `ownership.lost`, `SegmentStopped` and infrastructure errors.
 */
async function runFlowSegment(
  ctx: TenantContext,
  lease: Lease,
  started: Session,
  controller: AbortController,
  placed: Placed
): Promise<void> {
  const { signal } = controller;
  if (started.environmentId !== undefined) placed.environment = started.environmentId;
  try {
    const segment = await ownedTx(ctx.store, lease.sessionId, lease.epoch, async (t, current: Session) => ({
      current,
      limits: await readRuntimeLimits(t),
      // The segment's settled effects, which it replays without asking the journal again.
      outcomes: current.checkpoint ? await bulkOutcomes(t, current, current.checkpoint) : [],
    }));
    const { current } = segment;
    const result = await runFlowDurable({
      manifest: current.manifest,
      checkpoint: current.checkpoint as FlowCheckpoint,
      host: flowHost({ ctx, lease, signal }, segment.outcomes),
      signal,
      limits: flowLimitsOf(segment.limits),
      valueChars: hostTuning().engine.flowValueChars ?? DEFAULT_FLOW_VALUE_CHARS,
    });
    stopIfLeaving(signal);
    if (
      signal.reason instanceof AdvanceDeadlineError &&
      (result.status === "cancelled" || result.status === "failed")
    )
      await settleFailure(ctx, lease, started, signal.reason);
    else await settle(ctx, lease, started, result);
  } catch (error) {
    if (isOwnershipLost(error) || error instanceof SegmentStopped) throw error;
    stopIfLeaving(signal);
    // A segment stopped by its deadline fails with the deadline, not the abort it caused.
    const deadline = signal.aborted && signal.reason instanceof AdvanceDeadlineError;
    await settleFailure(ctx, lease, started, deadline ? signal.reason : error);
  }
}

/** The error an engine threw in the harness, as it would have been thrown here. */
function thrownError(thrown: NonNullable<TurnOutput["thrown"]>): Error {
  const error = new Error(thrown.message);
  // A lost epoch stops the segment without a write, wherever it was noticed.
  return thrown.code === "ownership_lost"
    ? Object.assign(error, { code: "ownership.lost" })
    : error;
}

/**
 * A harness's output as the engine's result, so `settle` is unchanged. The checkpoint is the
 * segment's own (with the agent's new state); in shadow mode the state gets back the transcript
 * the harness edited.
 */
function resultOf(output: TurnOutput, segment: SegmentStart): SegmentResult {
  const { current } = segment;
  const status = output.status ?? "failed";
  if (status === "waiting" || status === "uncertain")
    return {
      status,
      checkpoint: current.checkpoint as DurableCheckpoint,
      effectIds: output.effectIds ?? [],
    };
  let state = output.state;
  // Our engine's transcript shadow (tests); another harness's state is stored as sent.
  if (state !== undefined && transcriptShadow() && ours(current))
    state = withTranscript(state, applyUpdates(segment.transcript, output.transcript ?? []));
  const checkpoint =
    state === undefined || isWorkflowManifest(current.manifest)
      ? current.checkpoint
      : { ...current.checkpoint!, state };
  return {
    status,
    checkpoint,
    result: {
      status,
      ...(state === undefined ? {} : { state }),
      ...(output.output === undefined ? {} : { output: output.output }),
      ...(output.pending === undefined ? {} : { pending: output.pending }),
      ...(output.error === undefined ? {} : { error: output.error }),
    },
    ...(output.cancelEffectIds ? { cancelEffectIds: output.cancelEffectIds } : {}),
  } as SegmentResult;
}

/** Wake the workflow a linked agent belongs to, in the agent's settle transaction. */
async function wakeWorkflowOf(
  ctx: TenantContext,
  t: Tx,
  agent: Session,
  turnId: string | null,
  type: string,
  payload: unknown
): Promise<void> {
  if (type === "turn.completed" || type === "turn.failed")
    await wakeLinkedWorkflow({
      t,
      agentSessionId: agent.id,
      turnId,
      output:
        type === "turn.completed"
          ? (payload as { output?: JsonValue }).output ?? null
          : undefined,
      failed: type === "turn.failed",
      error:
        type === "turn.failed"
          ? String((payload as { message?: string }).message ?? "")
          : undefined,
    });
  else if (type === "turn.cancelled")
    await wakeLinkedWorkflow({
      t,
      agentSessionId: agent.id,
      turnId,
      cancelled: true,
      error: "Agent turn was cancelled",
    });
}

/**
 * Record a segment result, then cancel failed siblings and wake a linked workflow. Returns the
 * cursor of the transcript it recorded (`cursor` when it recorded no edit), or undefined when
 * the transcript was not kept.
 */
async function settle(
  ctx: TenantContext,
  lease: Lease,
  s: Session,
  result: SegmentResult,
  updates: readonly TranscriptUpdate[] = [],
  cursor?: number,
  /** Who reported the result: the run's harness. */
  writer?: EventWriter
): Promise<number | undefined> {
  const id = lease.sessionId;
  let kept: number | undefined;
  const siblingCancelIds = await ownedTx<string[], Session>(
    ctx.store,
    id,
    lease.epoch,
    async (t, current) => {
      const siblings: string[] = [];
      if (
        current.status === "cancelled" ||
        current.activeTurnId !== s.activeTurnId
      )
        return siblings;
      // A result can arrive during concurrent action persistence. Preserve the runnable marker.
      const resumeRequested = current.status === "runnable";
      if (result.status === "waiting" || result.status === "uncertain") {
        // Tool calls the Tool Gate held for approval: the turn pauses for a person.
        const held = resumeRequested ? [] : await heldCalls(t, result.effectIds);
        if (held.length > 0) {
          current.status = "paused";
          pauseTurn(current);
          current.waits = held;
          const payload = { interactions: held };
          await recordInteractionsRequested(t, id, s.activeTurnId, held);
          await t.event(id, s.activeTurnId, "turn.paused", payload);
          await t.put("sessions", id, current);
          await wakeWorkflowOf(ctx, t, current, s.activeTurnId, "turn.paused", payload);
          return siblings;
        }
        const linkedWaits = isWorkflowManifest(current.manifest)
          ? await aggregateWaits({ t, workflowSessionId: id })
          : [];
        if (linkedWaits.length > 0 && !resumeRequested) {
          current.status = "paused";
          pauseTurn(current);
          current.waits = linkedWaits;
        } else {
          current.status = resumeRequested
            ? "runnable"
            : current.status === "uncertain"
            ? "uncertain"
            : result.status;
          current.waits =
            linkedWaits.length > 0 ? linkedWaits : { effectIds: result.effectIds };
        }
        await t.put("sessions", id, current);
        return siblings;
      }
      if (!("result" in result)) {
        await t.put("sessions", id, current);
        return siblings;
      }
      if (result.status === "yielded") {
        // The turn goes on in a new segment: same turn, next checkpoint, woken right away.
        const finished = result.checkpoint as DurableCheckpoint;
        kept = (await recordTranscript(t, id, s.activeTurnId, current, updates, writer)) ?? cursor;
        current.state = leanOf(current, (result.result as any).state);
        current.checkpoint = {
          ...finished,
          segment: finished.segment + 1,
          input: { kind: "continue" },
          state: current.state,
        };
        current.status = "runnable";
        current.waits = undefined;
        await slimModelEffects(t, id, s.activeTurnId);
        await t.put("sessions", id, current);
        const segment = finished.segment + 1;
        await t.wake(id, {
          reason: "rollover",
          dedupeKey: `rollover:${s.activeTurnId}:${segment}`,
        });
        return siblings;
      }
      const flow = isWorkflowManifest(current.manifest);
      if (!flow) {
        if (result.status !== "failed") {
          const last = await recordTranscript(t, id, s.activeTurnId, current, updates, writer);
          if (result.status !== "cancelled") kept = last ?? cursor;
        }
        current.state =
          result.status === "failed"
            ? current.turnStartState
            : leanOf(current, (result.result as any).state);
      }
      current.checkpoint = leanCheckpoint(current, result.checkpoint);
      current.status = result.status;
      current.waits =
        result.status === "paused" ? (result.result as any).pending : undefined;
      if (result.status === "completed")
        current.lastOutput = (result.result as any).output;
      // Fail-fast: cancel pending Parallel/Map siblings before clearing the turn.
      if (
        result.status === "failed" &&
        flow &&
        "cancelEffectIds" in result &&
        Array.isArray(result.cancelEffectIds) &&
        result.cancelEffectIds.length > 0 &&
        s.activeTurnId
      ) {
        const cancelResult = await cancelSiblingWork({
          t,
          workflowSessionId: id,
          turnId: s.activeTurnId,
          cancelEffectIds: result.cancelEffectIds,
        });
        siblings.push(...cancelResult.agentSessionIds);
      }
      // The turn's span: a pause starts its wait; an end, its duration and totals.
      const ended = result.status === "paused" ? undefined : await endTurn(t, current, s.activeTurnId);
      if (result.status === "paused") pauseTurn(current);
      else {
        current.activeTurnId = null;
        if (s.activeTurnId) current.lastTurnId = s.activeTurnId;
        await slimModelEffects(t, id, s.activeTurnId);
      }
      const type = `turn.${result.status}` as
        | "turn.completed"
        | "turn.paused"
        | "turn.failed"
        | "turn.cancelled";
      const payload =
        result.status === "completed"
          ? { output: (result.result as any).output, ...ended }
          : result.status === "paused"
          ? {
              interactions: ((result.result as any).pending ?? []).map(
                (call: any) => ({
                  invocationId: call.invocationId,
                  ...(typeof call.callId === "string" ? { callId: call.callId } : {}),
                  interaction: call.interaction,
                  wait: call.wait,
                  status: call.status,
                  // A flow's tool node that asked.
                  ...(typeof call.path === "string" ? { path: call.path } : {}),
                  ...(typeof call.toolName === "string" ? { toolName: call.toolName } : {}),
                })
              ),
            }
          : result.status === "failed"
          ? {
              error: {
                code: (result.result as any).error?.code,
                message: (result.result as any).error?.message,
                ...((result.result as any).error?.path
                  ? { path: (result.result as any).error.path }
                  : {}),
              },
              ...ended,
            }
          : { ...ended };
      if (result.status === "paused")
        await recordInteractionsRequested(t, id, s.activeTurnId, (payload as { interactions: unknown[] }).interactions, writer);
      await t.event(id, s.activeTurnId, type, payload, writer);
      await t.put("sessions", id, current);
      await wakeWorkflowOf(ctx, t, current, s.activeTurnId, type, payload);
      // Messages that waited for this turn start the next one (protocol 17).
      if (await startQueuedTurn(ctx, t, current, id)) await t.put("sessions", id, current);
      return siblings;
    }
  );
  for (const agentId of siblingCancelIds) {
    try {
      await command(
        ctx,
        agentId,
        {
          type: "cancel",
          requestId: `flow-sibling-${id}-${agentId}`,
          idempotencyKey: `flow-sibling-cancel:${id}:${agentId}:${s.activeTurnId}`,
          reason: "sibling branch failed",
        },
        {
          kind: "application",
          principalId: "flow-host",
        }
      );
    } catch {
      /* agent may already be terminal */
    }
  }
  return kept;
}

/**
 * One `interaction.requested` per open interaction of a pausing turn (an entry with an
 * interaction id and no other status), written just before its `turn.paused`.
 */
async function recordInteractionsRequested(
  t: Tx,
  sessionId: string,
  turnId: string | null,
  interactions: readonly unknown[],
  writer?: EventWriter,
): Promise<void> {
  for (const entry of interactions) {
    const e = entry as { status?: unknown; interaction?: { id?: unknown }; invocationId?: unknown };
    if ((e.status !== undefined && e.status !== "interaction") || typeof e.interaction?.id !== "string") continue;
    if (typeof e.invocationId !== "string") continue;
    const { status: _status, ...requested } = entry as Record<string, unknown>;
    await t.event(sessionId, turnId, "interaction.requested", requested as EventPayload<"interaction.requested">, writer);
  }
}

/**
 * The approvals a waiting segment's held tool calls ask for, as `turn.paused`
 * interactions: each one's id is the call's effect id, which `approve` answers.
 */
async function heldCalls(t: Tx, effectIds: readonly string[]) {
  const held = [];
  for (const effectId of effectIds) {
    const row = await t.get<EffectDoc & ToolRowFacts>("effects", effectId);
    if (row?.status !== "held") continue;
    const request = row.request;
    const context = (request.context ?? {}) as { callId?: unknown; invocationId?: unknown };
    const toolName = request.toolName ?? request.key ?? effectId;
    const asks = personHoldOf(row);
    if (asks !== undefined) {
      // A call that asks a person itself (`ask`, `request_connection`): the interaction our
      // harness would pause on, so every reader of a paused turn shows it alike; `respond`
      // answers it by the call's effect id.
      held.push({
        invocationId: typeof context.invocationId === "string" ? context.invocationId : effectId,
        ...(typeof context.callId === "string" ? { callId: context.callId } : {}),
        interaction: { id: effectId, kind: "response", prompt: asks.prompt, metadata: asks.metadata },
        status: "interaction",
        toolName,
      });
      continue;
    }
    // A person approves the tool by its identity (protocol 15): an MCP tool by server and tool.
    const what = row.server !== undefined && row.tool !== undefined && row.toolKind === "mcp"
      ? `${row.server} / ${row.tool}`
      : (row.tool ?? toolName);
    const reason = (row.hold as { reason?: string } | undefined)?.reason ?? "The Tenant's tool policy asks a person about this call";
    held.push({
      invocationId: typeof context.invocationId === "string" ? context.invocationId : effectId,
      ...(typeof context.callId === "string" ? { callId: context.callId } : {}),
      interaction: {
        id: effectId,
        kind: "approval",
        prompt: `Approve ${what}?`,
        reason,
        ...(row.server === undefined ? {} : { server: row.server }),
        ...(row.tool === undefined ? {} : { tool: row.tool }),
        input: request.input ?? null,
        // What a client renders the approval from: the tool's identity and the call's input.
        metadata: {
          tool: row.tool ?? toolName,
          ...(row.toolKind === undefined ? {} : { kind: row.toolKind }),
          ...(row.server === undefined ? {} : { server: row.server }),
          input: request.input ?? null,
        },
      },
      status: "interaction",
      toolName,
    });
  }
  return held;
}

/** A segment threw: fail the turn, restore the turn-start state, wake a linked workflow. */
async function settleFailure(
  ctx: TenantContext,
  lease: Lease,
  s: Session,
  error: unknown
): Promise<void> {
  const id = lease.sessionId;
  await ownedTx<void, Session>(ctx.store, id, lease.epoch, async (t, current) => {
    if (
      current.status === "cancelled" ||
      current.activeTurnId !== s.activeTurnId
    )
      return;
    current.status = "failed";
    current.state = current.turnStartState;
    current.error = error instanceof Error ? error.message : String(error);
    const payload = { message: current.error, ...(await endTurn(t, current, current.activeTurnId)) };
    await t.event(id, current.activeTurnId, "turn.failed", payload);
    await slimModelEffects(t, id, current.activeTurnId);
    if (current.activeTurnId) current.lastTurnId = current.activeTurnId;
    current.activeTurnId = null;
    await t.put("sessions", id, current);
    await wakeWorkflowOf(
      ctx,
      t,
      current,
      s.activeTurnId,
      "turn.failed",
      payload
    );
    if (await startQueuedTurn(ctx, t, current, id)) await t.put("sessions", id, current);
  });
}


/** Whether the session runs our harness, whose state core may store lean. */
const ours = (session: Session) => harnessOf(session) === HARNESS_ID;

/**
 * `state` as the session row stores it: our engine's without its transcript (`history.ts`);
 * another harness's as it sent it, never read.
 */
function leanOf<T>(session: Session, state: T): T {
  return ours(session) ? leanState(state) : state;
}

/** `checkpoint` with its engine state stored lean (`leanOf`). */
function leanCheckpoint<T extends object | undefined>(session: Session, checkpoint: T): T {
  const state = (checkpoint as { state?: unknown } | undefined)?.state;
  if (!checkpoint || !state) return checkpoint;
  return { ...checkpoint, state: leanOf(session, state) };
}

/**
 * Appends a segment's transcript edits; a snapshot moves `history.snapshot`. An edit the harness
 * marks as a compaction (`kind: "compaction"`) also writes `context.compacted`, from its facts
 * and the summary calls it names. Returns the seq of the last edit, if any.
 */
async function recordTranscript(
  t: Tx,
  id: string,
  turnId: string | null,
  s: Session,
  updates: readonly TranscriptUpdate[],
  writer?: EventWriter
): Promise<number | undefined> {
  let last: number | undefined;
  for (const update of updates) {
    const event = await t.event(id, turnId, "transcript.updated", update, writer);
    if ("compaction" in update)
      await t.event(id, turnId, "context.compacted", await contextCompacted(t, id, turnId, update.compaction), writer);
    if (update.keep === 0) s.history = { from: s.history?.from ?? event.seq, snapshot: event.seq };
    last = event.seq;
  }
  return last;
}
