/**
 * The calls a harness executes, as pure helpers over what routes them: the Model Gate, the Tool
 * Gate, the MCP pool, the SandboxManager. No store, no record: the session's routing comes with
 * the run (`TurnStart.routing`). Every model call goes through the Model Gate, in a harness
 * process and in core's alike (protocol 15): a Runtime with a scripted model serves it from a
 * gate too (`providerModelGate`).
 */
import type { ProgramToolCalls } from "@nylorun/harness/api";
import { isSandboxToolName, type AgentManifest, type SandboxManifest } from "@nylorun/core/define";
import type { HostEffect } from "@nylorun/harness/run";
import type { SandboxToolLimits } from "@nylorun/harness";
import { runAbortKind } from "@nylorun/harness/api";
import type { AbortReason } from "@nylorun/core/harness-api";
import type { RuntimeModelCall } from "../contracts.js";
import type { ModelGate } from "../gates/model-gate.js";
import type { ToolGate } from "../gates/tool-gate.js";
import { classifyThrown } from "../shared/model/classify.js";
import { findServer, type McpPool } from "../shared/mcp/pool.js";
import type { SandboxManager } from "../sandbox/manager.js";

/** Where a Tenant's model calls go: its Model Gate. */
export interface ModelRoute {
  readonly tenantId: string;
  readonly modelGate: ModelGate;
}

/** What a session's tool calls are routed by. */
export interface ToolRouting {
  readonly rootManifest: AgentManifest;
  /** The session that owns the tree's sandbox, and the sandbox resource it is attached to. */
  readonly sandboxOwnerId: string;
  /** The sandbox spec the session pinned (`routing.sandbox.spec`); absent without a sandbox. */
  readonly spec?: SandboxManifest;
  readonly environmentId?: string;
  /** Variables every sandbox command gets: secret names set to the sentinel, plain values. */
  readonly environment?: Readonly<Record<string, string>>;
  readonly activeTurnId: string | null;
  /** Who the sandbox call's events are claimed for: the run's id. */
  readonly claim?: string;
}

/**
 * Call the model for one effect, through the Model Gate. A provider failure comes back as a
 * failure outcome, whichever provider serves the call; only an abort throws, and
 * the advance decides what the abort means. The Tenant's fixture model is answered at the gate
 * too.
 */
export async function invokeModel(route: ModelRoute, request: HostEffect, signal: AbortSignal): Promise<unknown> {
  try {
    return await route.modelGate.call(
      {
        tenantId: route.tenantId,
        sessionId: request.sessionId,
        turnId: request.turnId,
        agentId: request.agentId,
        effectId: request.effectId,
        invocationId: String(request.context.invocationId),
        ...(request.agent === undefined ? {} : { agent: request.agent }),
        ...(request.purpose === undefined ? {} : { purpose: request.purpose }),
        call: request.input as RuntimeModelCall,
      },
      signal
    );
  } catch (error) {
    if (signal.aborted) {
      // A call that outlives this process stops only when told to: on a user cancel. After a
      // shutdown or a lost lease the next owner re-sends it and picks up its outcome.
      if (runAbortKind(signal) === "cancel" && route.modelGate.cancel)
        await route.modelGate.cancel({
          tenantId: route.tenantId,
          sessionId: request.sessionId,
          effectId: request.effectId,
        });
      throw error;
    }
    return classifyThrown(error);
  }
}

/**
 * A signal that follows `signal` only for the abort kinds in `kinds`. An MCP call stops on a
 * cancel; at the Tool Gate it also stops waiting on a shutdown, since the gate keeps the call
 * for the next owner. Otherwise a shutdown or a deadline lets the call finish and records it,
 * so the next advance replays it.
 */
export function abortOn(signal: AbortSignal, kinds: readonly AbortReason[]): AbortSignal {
  const controller = new AbortController();
  const follow = () => {
    const kind = runAbortKind(signal);
    if (kind && kinds.includes(kind)) controller.abort(signal.reason);
  };
  if (signal.aborted) follow();
  else signal.addEventListener("abort", follow, { once: true });
  return controller.signal;
}

/**
 * True when `request` calls a tool of an MCP server its agent declares (every one is remote): an
 * `mcp` call, by its target's `server` (protocol 15).
 */
export function isRemoteMcpCall(routing: Pick<ToolRouting, "rootManifest">, request: HostEffect): boolean {
  if (request.kind !== "tool" || request.target?.kind !== "mcp") return false;
  return findServer(routing.rootManifest, request.agent?.id, request.target.server) !== undefined;
}

export async function callMcpTool(
  mcp: McpPool,
  routing: ToolRouting,
  request: HostEffect,
  signal: AbortSignal,
  /** The run's Runtime limit `toolAnswerBytes`: the largest answer kept where this process holds the connection. */
  maxResultBytes: number,
  /** The call's span context, sent as `traceparent` where this process holds the connection. */
  traceparent?: string
): Promise<unknown> {
  // The call names its tool by its identity (protocol 15): the server, and its own name there.
  const target = request.target;
  if (target?.kind !== "mcp") throw new Error(`'${request.toolName ?? ""}' is not an MCP tool call`);
  return mcp.call({
    sessionId: request.sessionId,
    ...(request.agent === undefined ? {} : { agentId: request.agent.id }),
    serverName: target.server,
    serverToolName: target.tool,
    args: request.input,
    manifest: routing.rootManifest,
    effectId: request.effectId,
    ...(traceparent ? { traceparent } : {}),
    maxResultBytes,
    signal,
  });
}

/**
 * Runs a `sandbox` call: the operation it names, in the session's sandbox (the one its agents
 * used as tools share), held to the harness's sandbox tool limits.
 */
export async function callSandboxTool(
  sandbox: SandboxManager,
  routing: ToolRouting,
  request: HostEffect,
  signal: AbortSignal,
  limits?: SandboxToolLimits,
  toolCalls?: ProgramToolCalls
): Promise<unknown> {
  const { spec } = routing;
  if (!spec) throw new Error(`This session has no sandbox to run '${request.toolName ?? ""}' in`);
  if (request.toolName === undefined || !isSandboxToolName(request.toolName))
    throw new Error(`'${request.toolName ?? ""}' is not a sandbox operation`);
  return sandbox.run(
    {
      id: routing.sandboxOwnerId,
      activeTurnId: routing.activeTurnId,
      ...(routing.environmentId === undefined ? {} : { environmentId: routing.environmentId }),
      ...(routing.environment === undefined ? {} : { environment: routing.environment }),
      ...(routing.claim === undefined ? {} : { claim: routing.claim }),
    },
    spec,
    request.toolName,
    request.input,
    signal,
    limits,
    agentsMdOf(request.context),
    // Only a command can call tools from its code.
    request.toolName === "bash" ? toolCalls : undefined
  );
}

/**
 * The AGENTS.md files our engine's conversation already holds, which it puts in a sandbox call's
 * context (`agentsMd.known`): present only when the engine asks for the lookup.
 */
function agentsMdOf(context: Record<string, unknown> | undefined): { known: Record<string, string> } | undefined {
  const value = context?.agentsMd as { known?: unknown } | undefined;
  if (!value || typeof value !== "object" || !value.known || typeof value.known !== "object") return undefined;
  const known: Record<string, string> = {};
  for (const [path, sha256] of Object.entries(value.known as Record<string, unknown>))
    if (typeof sha256 === "string") known[path] = sha256;
  return { known };
}
