/**
 * `update_plan` (A2A profile v2, `progress/v1`): the agent keeps its plan, a short list of steps
 * with their states, which callers see while it works. Offered to the session's root agent when
 * the version the session runs sets `harness.loop.plan: true` (`turn.start.loop.plan`; in an agent
 * folder, `loop: { plan: true }` in `AGENT.md`).
 *
 * The Runtime serves it (`{kind: "runtime", operation: "update_plan"}`) in a turn whose `nylorun`
 * server lists it (`withRuntimeServerFacts`); our engine never runs those calls. Otherwise it runs
 * here (`harness`): each call claims one durable `plan.updated` event with the whole plan, never a
 * diff, over the Harness API's `event` request. A replayed call answers its recorded outcome and
 * claims nothing again. Both cut and word the plan alike (`planOf`, `@nylorun/core/engine`).
 */
import { HarnessApiError, type HarnessChannel } from "@nylorun/core/harness-api";
import {
  PLAN_TEXT,
  UPDATE_PLAN_TOOL,
  invalidPlan,
  planAnswerOf,
  planOf,
  planToolOf,
} from "@nylorun/core/engine";
import type { DurableSessionTool, HostEffect } from "../run/durable.js";
import type { HarnessRun } from "../api/executors.js";

export { PLAN_UPDATED, UPDATE_PLAN_TOOL, cut, planOf } from "@nylorun/core/engine";

/** The tool, and the text the model reads with it (block `plan`, `@nylorun/core/engine`). */
export function planTool(): { tool: DurableSessionTool; instructions: string } {
  return { tool: planToolOf(), instructions: PLAN_TEXT };
}

/** True when `effect` is a call of `update_plan` that our engine runs (a `harness` call). */
export function isPlanTool(effect: HostEffect): boolean {
  return effect.target?.kind === "harness" && effect.toolName === UPDATE_PLAN_TOOL;
}

/** What a call of `update_plan` runs with. */
export interface PlanToolContext {
  readonly channel: Pick<HarnessChannel, "request">;
  readonly run: HarnessRun;
  readonly signal: AbortSignal;
}

/** Answers that say the run is no longer this harness's to go on with. */
const LOST: ReadonlySet<string> = new Set(["ownership_lost", "run_not_held", "turn_cancelled"]);

/**
 * Runs a call of `update_plan`: claims `plan.updated` with the whole plan for the run's turn, and
 * answers `Plan updated`. A malformed plan, or a claim the Runtime refuses (one that does not
 * know `plan.updated`), is a failed outcome the model sees; a run this harness no longer holds
 * throws.
 */
export async function runPlanTool(effect: HostEffect, context: PlanToolContext) {
  const plan = planOf(effect.input);
  if (typeof plan === "string") return invalidPlan(plan);
  const { channel, run, signal } = context;
  try {
    await channel.request(
      "event",
      {
        runId: run.runId,
        sessionId: run.grant.sessionId,
        turnId: run.grant.turnId,
        type: "plan.updated",
        payload: { steps: plan.steps },
      },
      signal,
    );
  } catch (error) {
    if (signal.aborted || !(error instanceof HarnessApiError) || LOST.has(error.code)) throw error;
    return {
      kind: "failed",
      code: "plan.not_recorded",
      message: `The plan was not recorded: ${error.message}`,
    } as const;
  }
  return { kind: "completed", output: planAnswerOf(plan) } as const;
}
