/**
 * `ask` (`nylorun-interactions`): the agent asks whoever gave it the task a question it
 * can't answer itself, and waits. Offered to the session's root agent when the version sets
 * `harness.loop.ask: true` (`turn.start.loop.ask`; in an `agent-folder/3` folder, the
 * `nylorun-interactions` plugin with its `ask` tool on).
 *
 * The Runtime serves it (`{kind: "runtime", operation: "ask"}`) in a turn whose `nylorun` server
 * lists it (`withRuntimeServerFacts`): the call waits `pending` and the turn pauses on the
 * Runtime's interaction. Otherwise it runs here (`harness`), as `request_connection` does. A first
 * call pauses the turn with an interaction of kind `response` whose `metadata` is `{ kind:
 * "question", choices?, why? }`, which the session's waits carry and the A2A server shows as a
 * question (`TASK_STATE_INPUT_REQUIRED`). The answer (`respond`) runs it again, in the next
 * segment, with the value: `Answer: <value>`. A replayed call answers its recorded outcome. Both
 * ask and answer alike (`questionOf`, `@nylorun/core/engine`).
 */
import { ASK_TOOL, isInvalidRequest, questionAnswerOf, questionOf } from "@nylorun/core/engine";
import type { HostEffect } from "../run/durable.js";

export { ASK_LIMITS, ASK_TOOL } from "@nylorun/core/engine";

/** True when `effect` is a call of `ask` that our engine runs (a `harness` call). */
export function isAskTool(effect: HostEffect): boolean {
  return effect.target?.kind === "harness" && effect.toolName === ASK_TOOL;
}

/** Runs a call of `ask`: the interaction to wait on, or, once answered, the answer. */
export function runAskTool(effect: HostEffect) {
  const asked = questionOf(effect.input);
  if (isInvalidRequest(asked)) return asked;
  const resume = effect.context?.resume as { kind?: unknown; value?: unknown } | undefined;
  if (resume?.kind === "response")
    return { kind: "completed", output: questionAnswerOf(resume.value) } as const;
  return {
    kind: "interaction-required",
    interaction: { kind: "response", prompt: asked.prompt, metadata: asked.metadata },
  } as const;
}
