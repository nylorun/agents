/**
 * What a call of `update_plan` states, and what it answers: one implementation for every place
 * that serves the tool, the Runtime (the `runtime` operation `update_plan`) and our harness (a
 * `harness` call of a turn that started before the Runtime served it), so both cut and word a plan
 * alike.
 *
 * Long input is cut, never refused: at most `PLAN_LIMITS.steps` steps (the first ones), a label of
 * at most `labelChars` and a note of at most `noteChars`, each cut ending in `…`.
 */
import { PLAN_LIMITS, PLAN_STEP_STATES, type PlanStep, type PlanStepState } from "../contracts.js";

/** What a call answers once its plan is recorded. */
export const PLAN_UPDATED = "Plan updated";

/** `text` cut to at most `max` UTF-16 units, ending in `…` when cut, never inside a surrogate pair. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

const STATES: ReadonlySet<string> = new Set(PLAN_STEP_STATES);

/** The plan a call's input states, cut to the limits; a string naming the problem when it is not one. */
export function planOf(input: unknown): { steps: PlanStep[]; dropped: number } | string {
  const steps = (input as { steps?: unknown } | null | undefined)?.steps;
  if (!Array.isArray(steps)) return "Give steps: the whole plan, as a list of { label, state, note? }.";
  const plan: PlanStep[] = [];
  for (const [index, raw] of steps.slice(0, PLAN_LIMITS.steps).entries()) {
    const step = (raw ?? {}) as { label?: unknown; state?: unknown; note?: unknown };
    const label = typeof step.label === "string" ? step.label.trim() : "";
    if (label === "") return `Step ${index + 1} has no label.`;
    if (typeof step.state !== "string" || !STATES.has(step.state))
      return `Step ${index + 1}'s state is one of ${PLAN_STEP_STATES.join(", ")}.`;
    if (step.note !== undefined && typeof step.note !== "string") return `Step ${index + 1}'s note is text.`;
    const note = typeof step.note === "string" ? step.note.trim() : "";
    plan.push({
      label: cut(label, PLAN_LIMITS.labelChars),
      state: step.state as PlanStepState,
      ...(note === "" ? {} : { note: cut(note, PLAN_LIMITS.noteChars) }),
    });
  }
  return { steps: plan, dropped: Math.max(0, steps.length - PLAN_LIMITS.steps) };
}

/** The failed outcome of a call whose input is no plan: `problem`, as `planOf` names it. */
export function invalidPlan(problem: string) {
  return { kind: "failed", code: "plan.invalid_input", message: problem } as const;
}

/** What a call answers once the plan `planOf` made of its input is recorded. */
export function planAnswerOf(plan: { readonly dropped: number }): string {
  return plan.dropped === 0 ? PLAN_UPDATED : `${PLAN_UPDATED}: only the first ${PLAN_LIMITS.steps} steps were kept.`;
}
