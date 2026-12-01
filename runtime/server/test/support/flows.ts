/**
 * Flows in tests. The Runtime runs a flow only as a tool an agent calls, so a test runs one the
 * way an application does (`flowCaller`): a caller agent whose only tool is the flow, which its
 * scripted model calls once with the message as the task, then answers with what came back.
 *
 * `openFlowTurn` writes what an older Runtime left when it opened a session on a flow Agent and
 * took a message: a workflow session with its turn in flight, and any journal rows that turn
 * wrote. The Runtime refuses both now, and runs such a turn to its end.
 */
import { Agent, type BuiltAgent, type BuiltWorkflow } from "@nylorun/agents";
import type { JsonValue, WorkflowManifest } from "@nylorun/core/define";
import type { HostEffect } from "@nylorun/harness/run";
import type { ModelProvider } from "../../src/core/provider.js";
import { createFlowCheckpoint, type FlowCheckpoint } from "../../src/flows/index.js";
import type { SessionStore } from "../../src/store/types.js";

/** The caller agent's id: its tool is the flow, by the flow's id. */
export const CALLER = "caller";

/** An agent whose one subagent is `flow`, under the caller's id (or `id`). */
export function flowCaller(flow: BuiltWorkflow, id = CALLER): BuiltAgent {
  return Agent({ id, description: `Runs ${flow.manifest.id}.` })
    .instructions(`Call ${flow.manifest.id} with the request as the task, then report what it returned.`)
    .subagents(flow)
    .build();
}

type Prompt = { kind?: string; role?: string; content?: { text?: string }[] }[];
const textOf = (prompt: Prompt, kind: string) =>
  prompt
    .filter((item) => item.kind === kind)
    .flatMap((item) => item.content ?? [])
    .map((part) => part.text ?? "")
    .join("");

/**
 * `provider` with the caller's turns scripted: its first call asks for the flow `flowId` with the
 * user's message as the task, its second answers with the tool result. Every other agent's calls
 * go to `provider`.
 */
export function withFlowCaller(provider: ModelProvider, flowId: string, id = CALLER): ModelProvider {
  return (async (effect: HostEffect, signal: AbortSignal) => {
    if (effect.agentId !== id) return provider(effect, signal);
    const prompt = (effect.input as { prompt?: Prompt }).prompt ?? [];
    const result = textOf(prompt, "tool-result");
    if (result) return { output: [{ type: "text", text: `flow said: ${result}` }] };
    const task = prompt
      .filter((item) => item.kind === "message" && item.role === "user")
      .map((item) => (item.content ?? []).map((part) => part.text ?? "").join(""))
      .at(-1);
    return { output: [{ type: "tool-call", id: "flow-call", name: flowId, args: { task: task ?? "" } }] };
  }) as ModelProvider;
}

/** The Tenant's own Session Store, whose commits deliver their wakes to its execution. */
export function storeOf(runtime: { handle: unknown }): SessionStore {
  return (runtime.handle as unknown as { ctx: { store: SessionStore } }).ctx.store;
}

/** A journal row as an older Runtime wrote one for a flow effect. */
export interface JournalRow {
  readonly request: HostEffect;
  readonly requestHash?: string;
  readonly status: string;
  readonly outcome?: { readonly value: JsonValue };
  readonly agentSessionId?: string;
}

/**
 * Writes workflow session `sessionId` on Agent `agent` (which must exist) with a turn in flight
 * on `manifest` (`checkpoint`, or a new one for `input`), and `rows` in its journal, then wakes
 * it, as an older Runtime left it.
 */
export async function openFlowTurn(
  runtime: { handle: unknown },
  options: {
    readonly sessionId: string;
    readonly agent: string;
    readonly manifest: WorkflowManifest;
    readonly ownerUserId?: string;
    readonly input?: JsonValue;
    readonly checkpoint?: FlowCheckpoint;
    readonly rows?: readonly JournalRow[];
  },
): Promise<FlowCheckpoint> {
  const checkpoint =
    options.checkpoint ??
    createFlowCheckpoint({
      manifest: options.manifest,
      sessionId: options.sessionId,
      turnId: `turn-${options.sessionId}`,
      input: options.input ?? null,
    });
  const now = new Date().toISOString();
  await storeOf(runtime).tx(async (t) => {
    await t.put("sessions", options.sessionId, {
      id: options.sessionId,
      agentId: options.agent,
      ownerUserId: options.ownerUserId ?? "user-1",
      manifest: options.manifest,
      manifestHash: checkpoint.manifestHash,
      status: "runnable",
      activeTurnId: checkpoint.turnId,
      checkpoint,
      creation: { agent: options.agent, ownerUserId: options.ownerUserId ?? "user-1" },
      environmentId: options.agent,
      turnStartedAt: now,
      pausedMs: 0,
    });
    for (const row of options.rows ?? [])
      await t.put("effects", row.request.effectId, { ...row, startedAt: now, ...(row.status === "completed" ? { settledAt: now } : {}) });
    await t.wake(options.sessionId, { reason: "message", dedupeKey: `message:${checkpoint.turnId}:${checkpoint.segment}` });
  });
  return checkpoint;
}
