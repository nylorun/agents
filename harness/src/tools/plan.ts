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
import type { ModelRequest } from "@nylorun/core/define";
import { HarnessApiError, type HarnessChannel } from "@nylorun/core/harness-api";
import {
  PLAN_TEXT,
  UPDATE_PLAN_TOOL,
  invalidPlan,
  planAnswerOf,
  planOf,
  planToolOf,
  runtimeToolName,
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

/**
 * How many tool calls a turn makes after its last `update_plan` before the model is reminded of
 * its plan, and again after as many more.
 */
export const PLAN_REMINDER_CALLS = 8;

/**
 * PromptTailHook for the plan plugin (`update_plan`, `progress/v1`), or `undefined`. Read from
 * the request alone, so the same transcript gives the same prompt, and never written into the
 * transcript. Nothing when the turn has no `update_plan` tool or has set no plan.
 */
export function planReminder(request: ModelRequest): string | undefined {
  const tool = planToolName(request);
  if (!tool) return undefined;
  let plan: unknown;
  let since = 0;
  let before = 0;
  for (const entry of request.transcript) {
    if (entry.turnId !== request.turnId || entry.kind !== "candidate") continue;
    before = since;
    for (const block of entry.candidate.output) {
      if (block.type !== "tool-call") continue;
      if (block.name === tool) {
        plan = block.args;
        since = 0;
        before = 0;
      } else if (plan !== undefined) since += 1;
    }
  }
  if (plan === undefined || since < PLAN_REMINDER_CALLS) return undefined;
  if (Math.floor(since / PLAN_REMINDER_CALLS) === Math.floor(before / PLAN_REMINDER_CALLS))
    return undefined;
  const step = currentStep(plan);
  if (!step) return undefined;
  return `Your plan (${tool}) still shows "${step.label}" as ${step.state}, and you have made ${since} tool calls since you last set it. The person follows the plan while you work: if that step is done or another has started, call ${tool} now with the whole plan. If it is still going, carry on.`;
}

/** The turn's plan tool as the model names it, or `undefined` when it has none. */
function planToolName(request: ModelRequest): string | undefined {
  const names = [UPDATE_PLAN_TOOL, runtimeToolName(UPDATE_PLAN_TOOL)];
  return request.configuration.tools.find((tool) => names.includes(tool.name))?.name;
}

/** The step a plan says is current: the first active or blocked one, else the first pending one. */
function currentStep(plan: unknown): { label: string; state: string } | undefined {
  const steps = (plan as { steps?: unknown } | null | undefined)?.steps;
  if (!Array.isArray(steps)) return undefined;
  const open = steps.flatMap((raw) => {
    const step = (raw ?? {}) as { label?: unknown; state?: unknown };
    return typeof step.label === "string" &&
      step.label.trim() !== "" &&
      typeof step.state === "string"
      ? [{ label: step.label.trim(), state: step.state }]
      : [];
  });
  return (
    open.find((step) => step.state === "active" || step.state === "blocked") ??
    open.find((step) => step.state === "pending")
  );
}
