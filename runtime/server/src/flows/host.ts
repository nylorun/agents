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
 *   or fails a tool stage, which would run the developer's code. Nothing here sends a request:
 *   HTTP stages and HTTP verifiers, which the host once ran through the Tool Gate, are no longer
 *   supported, and the engine fails them before they become effects.
 *
 * Every write goes through the record's epoch-checked transactions: a lost lease writes nothing.
 */
import {
  HarnessApiError,
  effectRequestHash,
  type EffectIntent,
  type RecordedOutcome,
} from "@nylorun/core/harness-api";
import { recordIntent, type RecordScope } from "../harness-api/record.js";
import type { FlowHost } from "./types.js";

/** The host of one segment of workflow session `scope.lease.sessionId`. */
export function flowHost(scope: RecordScope, outcomes: readonly RecordedOutcome[]): FlowHost {
  const { signal } = scope;
  const recorded = new Map(outcomes.map((outcome) => [outcome.effectId, outcome]));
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
      // The record runs a flow's effects itself, or starts them: none is this host's to send.
      if (answer.status === "execute")
        throw new HarnessApiError("invalid", `Effect ${effect.effectId} is not one a flow's host sends`);
      return answer;
    },
  };
}
