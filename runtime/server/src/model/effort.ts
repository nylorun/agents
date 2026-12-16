/**
 * Reasoning effort at the Model Gate (Host feature `model-effort`): the level a call is sent at.
 * The call names the agent's level (`call.model.controls.effort`), or none; the operator's
 * default (`gates.effortDefault`) fills it, the operator's ceiling (`gates.effortMax`) caps it,
 * and a level the model lacks goes down to the highest it has below, else its lowest, as Claude
 * Code and the AI SDK clamp. pi-ai's own clamp tries the next level up first, so the gate picks
 * the level before pi-ai sees it. A model that doesn't reason is sent none.
 */
import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { EFFORT_LEVELS } from "@nylorun/core/contracts";

export type Effort = (typeof EFFORT_LEVELS)[number];

/** The levels a model takes, low to max; empty for a model that doesn't reason. */
export function effortsOf(model: Model<Api>): Effort[] {
  if (!model.reasoning) return [];
  const supported: readonly string[] = getSupportedThinkingLevels(model);
  return EFFORT_LEVELS.filter((level) => supported.includes(level));
}

/** The level to send `model` for a call that names `asked`, or undefined when it reasons not. */
export function effortFor(
  model: Model<Api>,
  asked: Effort | undefined,
  operator: { readonly effortDefault: Effort; readonly effortMax: Effort },
): Effort | undefined {
  const levels = effortsOf(model);
  if (levels.length === 0) return undefined;
  const rank = (level: Effort) => EFFORT_LEVELS.indexOf(level);
  const wanted = Math.min(rank(asked ?? operator.effortDefault), rank(operator.effortMax));
  return levels.filter((level) => rank(level) <= wanted).at(-1) ?? levels[0];
}
