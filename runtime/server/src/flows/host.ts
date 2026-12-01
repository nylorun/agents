/**
 * The flow engine's host in the Runtime: the journal a workflow session's segment resolves its
 * effects through, in process. It is the same journal, with the same answers, as a harness's run
 * reaches over the Harness API (`harness-api/record.ts`), so the effects a turn journals here are
 * those it journaled while our harness ran flows: the same ids (`flowEffectId`), the same request
 * hashes, the same rows and events, and a turn in flight across the upgrade replays unchanged.
 *
 * - An effect the segment already settled (`outcomes`, read as the segment starts) resolves from
 *   it, its hash checked; any other is journaled with `recordIntent`, which answers it from the
 *   record, starts a linked session for an `agent` effect (or queues it past `flowConcurrency`),
 *   fails a tool stage without `http`, or answers `execute` for an HTTP stage or HTTP verifier.
 * - An HTTP stage runs here, through the Tenant's Tool Gate, keyed by its effect id
 *   (`Idempotency-Key`), and its outcome is recorded with `recordOutcome`. A gate hop that lost
 *   its answer is sent again with the same key, after the Host tuning's `engine.resendDelaysMs`;
 *   a call at a gate that outlives this process stops waiting on a shutdown (the next advance
 *   rejoins it) and is cancelled there on a cancel.
 *
 * Every write goes through the record's epoch-checked transactions: a lost lease writes nothing.
 */
import {
  HarnessApiError,
  effectRequestHash,
  type EffectIntent,
  type RecordedOutcome,
} from "@nylorun/core/harness-api";
import type { EffectResolution, HostEffect } from "@nylorun/harness/run";
import { DEFAULT_RESEND_DELAYS_MS } from "@nylorun/harness/api";
import { recordIntent, recordOutcome, type RecordScope } from "../harness-api/record.js";
import { abortOn, callHttpTool } from "../harness/calls.js";
import { GateCallLost } from "../gates/tool-client.js";
import { isOwnershipLost } from "../store/ownership.js";
import { recoversToolCalls } from "../tenant/effects.js";
import { abortKind } from "../tenant/worker.js";
import { hostTuning } from "../tuning.js";
import type { FlowHost } from "./types.js";

/** The host of one segment of workflow session `scope.lease.sessionId`. */
export function flowHost(scope: RecordScope, outcomes: readonly RecordedOutcome[]): FlowHost {
  const { ctx, signal } = scope;
  const recorded = new Map(outcomes.map((outcome) => [outcome.effectId, outcome]));
  const delays = hostTuning().engine.resendDelaysMs ?? DEFAULT_RESEND_DELAYS_MS;
  // An HTTP call at a gate that outlives this process (the gates service) goes on there.
  const recovers = recoversToolCalls(ctx);
  const kinds = recovers ? (["cancel", "shutdown"] as const) : (["cancel"] as const);

  /** Runs an HTTP stage or HTTP verifier the journal said to run, and records its outcome. */
  const execute = async (
    effect: HostEffect,
    requestHash: string,
    traceparent: string | undefined,
  ): Promise<EffectResolution> => {
    for (let resent = 0; ; resent += 1) {
      try {
        const value = await callHttpTool(ctx.toolGate, effect, abortOn(signal, kinds), traceparent);
        return await recordOutcome(scope, effect.effectId, { value });
      } catch (error) {
        // Another owner decides what the effect became.
        if (isOwnershipLost(error)) throw error;
        const kind = abortKind(signal);
        // The call goes on at its gate: the next advance re-sends it and collects its outcome.
        if (recovers && kind === "shutdown") throw error;
        // The hop lost the answer: the journal counts one more send, and the call goes again.
        if (kind === undefined && error instanceof GateCallLost) {
          await pause(delays[Math.min(resent, delays.length - 1)]!, signal);
          const again = await recordIntent(scope, effect as EffectIntent, requestHash);
          if (again.status === "execute") {
            traceparent = again.traceparent ?? traceparent;
            continue;
          }
          return again;
        }
        if (recovers && kind === "cancel")
          await ctx.toolGate.cancel?.({
            tenantId: ctx.config.tenantId,
            sessionId: effect.sessionId,
            effectId: effect.effectId,
          });
        return recordOutcome(scope, effect.effectId, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  return {
    async resolveEffect(effect) {
      if (signal.aborted) throw signal.reason;
      const requestHash = effectRequestHash(effect);
      const known = recorded.get(effect.effectId);
      if (known) {
        if (known.requestHash !== requestHash)
          throw new HarnessApiError("effect_drift", "Effect identity request drift");
        return { status: "completed", outcome: known.outcome };
      }
      const answer = await recordIntent(scope, effect as EffectIntent, requestHash);
      if (answer.status === "execute") return execute(effect, requestHash, answer.traceparent);
      return answer;
    },
  };
}

/** Waits `ms`, or throws the reason as soon as `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
