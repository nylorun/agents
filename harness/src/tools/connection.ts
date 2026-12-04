/**
 * `request_connection` (A2A profile v2, `interactions/v1` kind `connection`): the agent asks
 * whoever started the task to connect an app it needs (an account, a workspace), and waits.
 * Offered to the session's root agent when the version the session runs sets
 * `harness.loop.connections: true` (`turn.start.loop.connections`; in an agent folder,
 * `loop: { connections: true }` in `AGENT.md`), unless the agent has its own tool of that name.
 *
 * The Runtime serves it (`{kind: "runtime", operation: "request_connection"}`) in a turn whose
 * `nylorun` server lists it (`withRuntimeServerFacts`): the call waits `pending` and the turn
 * pauses on the Runtime's interaction. Otherwise it runs here (`harness`). A first call pauses the
 * turn with an interaction of kind `response` whose `metadata` is `{ kind: "connection", app,
 * reason }`, which the session's waits carry and the A2A server shows as kind `connection`. The
 * answer (`respond`) runs it again, in the next segment, with the value: `true` or `{ connected:
 * true }` answers `Connected: <app>`, anything else `Not connected: <app>`. A replayed call
 * answers its recorded outcome. Both ask and answer alike (`connectionOf`, `@nylorun/core/engine`).
 */
import {
  CONNECTION_TEXT,
  REQUEST_CONNECTION_TOOL,
  connectionAnswerOf,
  connectionOf,
  connectionToolOf,
  isInvalidRequest,
} from "@nylorun/core/engine";
import type { DurableSessionTool, HostEffect } from "../run/durable.js";

export { CONNECTION_LIMITS, REQUEST_CONNECTION_TOOL, connectedIn } from "@nylorun/core/engine";

/** The tool, and the text the model reads with it (block `connection`, `@nylorun/core/engine`). */
export function connectionTool(): { tool: DurableSessionTool; instructions: string } {
  return { tool: connectionToolOf(), instructions: CONNECTION_TEXT };
}

/** True when `effect` is a call of `request_connection` that our engine runs (a `harness` call). */
export function isConnectionTool(effect: HostEffect): boolean {
  return effect.target?.kind === "harness" && effect.toolName === REQUEST_CONNECTION_TOOL;
}

/**
 * Runs a call of `request_connection`: the interaction to wait on, or, once answered (the effect's
 * `context.resume`), what the answer says.
 */
export function runConnectionTool(effect: HostEffect) {
  const asked = connectionOf(effect.input);
  if (isInvalidRequest(asked)) return asked;
  const resume = effect.context?.resume as { kind?: unknown; value?: unknown } | undefined;
  if (resume?.kind === "response")
    return { kind: "completed", output: connectionAnswerOf(asked.app, resume.value) } as const;
  return {
    kind: "interaction-required",
    interaction: { kind: "response", prompt: asked.prompt, metadata: asked.metadata },
  } as const;
}
