/**
 * Flows in tests. The Runtime runs a flow only as a tool an agent calls, so a test runs one the
 * way an application does (`flowCaller`): a caller agent whose only tool is the flow, which its
 * scripted model calls once with the message as the task, then answers with what came back.
 *
 * `openFlowTurn` writes what an older Runtime left when it opened a session on a flow Agent and
 * took a message: a workflow session with its turn in flight, and any journal rows that turn
 * wrote. The Runtime refuses both now, and runs such a turn to its end.
 */
import { Agent, type AgentsClient, type BuiltAgent, type BuiltWorkflow } from "@nylorun/agents";
import type { AgentManifestV8 } from "@nylorun/core/contracts";
import type { JsonValue, WorkflowManifest } from "@nylorun/core/define";
import type { HostEffect } from "@nylorun/harness/run";
import type { ModelProvider } from "../../src/core/provider.js";
import { createFlowCheckpoint, type FlowCheckpoint } from "../../src/flows/index.js";
import type { SessionStore } from "../../src/store/types.js";
import { agentManifestHash } from "../../src/tenant/agent-manifests.js";
import { emptyRecipe } from "../../src/tenant/sandboxes.js";
import { newSandboxId } from "@nylorun/core/compatibility";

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
  return callers(provider, (agentId) => (agentId === id ? flowId : undefined));
}

/** The caller of `flow` that `withFlowCallers` scripts: named `<flow id>-caller`. */
export function callerOf(flow: BuiltWorkflow): BuiltAgent {
  return flowCaller(flow, `${flow.manifest.id}${CALLER_SUFFIX}`);
}

const CALLER_SUFFIX = "-caller";

/** `withFlowCaller` for every caller `callerOf` makes, whatever its flow. */
export function withFlowCallers(provider: ModelProvider): ModelProvider {
  return callers(provider, (agentId) =>
    agentId.endsWith(CALLER_SUFFIX) ? agentId.slice(0, -CALLER_SUFFIX.length) : undefined,
  );
}

function callers(provider: ModelProvider, flowOf: (agentId: string) => string | undefined): ModelProvider {
  return (async (effect: HostEffect, signal: AbortSignal) => {
    const flowId = flowOf(effect.agentId);
    if (flowId === undefined) return provider(effect, signal);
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

/** An event of a session's log, as a test reads it. */
export type FlowEvent = { type: string; sessionId: string; payload: any };

/** How the flow's turn ended, and the log of the flow's own session. */
export interface FlowRun {
  /** The last event of the flow session's turn: `turn.completed` or `turn.failed`. */
  readonly type: string;
  readonly payload: any;
  /** The flow session's log, from its first event to the end of its turn. */
  readonly events: FlowEvent[];
  /** The linked workflow session the Runtime opened for the call. */
  readonly flowSessionId: string;
  /** The caller's session. */
  readonly sessionId: string;
}

/**
 * Sends `message` to session `sessionId` of the caller's Agent `agent` (opened when missing), whose
 * scripted model (`withFlowCaller`) calls the flow, and waits for the flow's own turn to end:
 * its session is the caller's `flow.stage_session_opened`. Throws after `timeoutMs` with what it saw.
 */
export async function runFlow(
  client: AgentsClient,
  options: {
    readonly agent?: string;
    readonly sessionId: string;
    readonly message: string;
    readonly ownerUserId?: string;
    readonly timeoutMs?: number;
  },
): Promise<FlowRun> {
  const session = await client.createSession({
    id: options.sessionId,
    agent: options.agent ?? CALLER,
    ownerUserId: options.ownerUserId ?? "user-1",
  });
  const seen: FlowEvent[] = [];
  const work = (async () => {
    let flowSessionId: string | undefined;
    for await (const event of session.observe({ follow: true })) {
      seen.push({ type: event.type, sessionId: event.sessionId, payload: event.payload });
      if (event.sessionId === session.id && event.type === "flow.stage_session_opened") {
        flowSessionId = (event.payload as { sessionId: string }).sessionId;
        break;
      }
      if (event.sessionId === session.id && (event.type === "turn.completed" || event.type === "turn.failed"))
        throw new Error(`The caller's turn ended without calling the flow: ${JSON.stringify(event.payload)}`);
    }
    if (!flowSessionId) throw new Error("The caller's log ended without calling the flow");
    const events: FlowEvent[] = [];
    for await (const event of client.session(flowSessionId).observe()) {
      if (event.sessionId !== flowSessionId) continue;
      events.push({ type: event.type, sessionId: event.sessionId, payload: event.payload });
      if (event.type === "turn.completed" || event.type === "turn.failed") break;
    }
    const last = events.at(-1)!;
    return { type: last.type, payload: last.payload, events, flowSessionId, sessionId: session.id };
  })();
  await session.input(options.message, { idempotencyKey: `${options.sessionId}-message` });
  const timeoutMs = options.timeoutMs ?? 10_000;
  return Promise.race([
    work,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`The flow did not settle in ${timeoutMs} ms; the caller's log:\n${seen.map((e) => `${e.sessionId} ${e.type} ${JSON.stringify(e.payload)}`).join("\n")}`)),
        timeoutMs,
      ),
    ),
  ]);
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
    // Its own sandbox (protocol 21), with nothing to run: a flow's stages run on it.
    const sandboxId = newSandboxId();
    await t.createEnvironment(
      {
        id: sandboxId,
        kind: "none",
        metadata: {},
        keep: false,
        sessionId: options.sessionId,
        recipe: emptyRecipe(),
        applied: emptyRecipe(),
        version: 1,
        appliedVersion: 1,
        lastUsedAt: now,
        createdAt: now,
        updatedAt: now,
        desiredState: "on",
      },
      1000,
    );
    await t.put("sessions", options.sessionId, {
      id: options.sessionId,
      agentId: sandboxId,
      workspaceId: sandboxId,
      ownerUserId: options.ownerUserId ?? "user-1",
      manifest: options.manifest,
      manifestHash: checkpoint.manifestHash,
      status: "runnable",
      activeTurnId: checkpoint.turnId,
      checkpoint,
      creation: { agent: options.agent, ownerUserId: options.ownerUserId ?? "user-1" },
      turnStartedAt: now,
      pausedMs: 0,
    });
    for (const row of options.rows ?? [])
      await t.put("effects", row.request.effectId, { ...row, startedAt: now, ...(row.status === "completed" ? { settledAt: now } : {}) });
    await t.wake(options.sessionId, { reason: "message", dedupeKey: `message:${checkpoint.turnId}:${checkpoint.segment}` });
  });
  return checkpoint;
}

/**
 * Saves `manifest` (an agent manifest v8) as the next version of its name straight into the
 * store, as a Runtime that still took a flow as an Agent's own manifest saved it: the Runtime
 * refuses such a save now (`manifest_is_flow`), and keeps the versions saved before.
 */
export async function storeFlowVersion(runtime: { handle: unknown }, manifest: AgentManifestV8): Promise<number> {
  return storeOf(runtime).tx(async (t) => {
    await t.lockAgentManifest(manifest.name);
    const version = ((await t.agentManifest(manifest.name))?.version ?? 0) + 1;
    await t.insertAgentManifest({
      name: manifest.name,
      version,
      body: manifest,
      hash: agentManifestHash(manifest),
      savedBy: { actor: "application" },
      createdAt: new Date().toISOString(),
    });
    return version;
  });
}
