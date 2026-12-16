/**
 * A harness's executors: the model route, the Tool Gate (remote MCP), an MCP pool and a SandboxManager, injected. They reach no store: a run's routing comes
 * with its `turn.start`, and the session's MCP discovery is recorded through core (`session.mcp`,
 * `prepare`).
 *
 * The in-process harness gets the Tenant's own pool and SandboxManager; a harness process
 * (`--service harness`, `main.ts`) its own, whose sandbox events it claims from core.
 */
import { hashManifest, type AgentManifest, type SandboxManifest } from "@nylorun/core/define";
import { sandboxToolLimitsOf, type SandboxToolLimits } from "@nylorun/harness";
import type { HarnessExecutors, HarnessRun, McpRecorder, PreparedRun } from "@nylorun/harness/api";
import type { ToolGate } from "../gates/tool-gate.js";
import { GateCallLost } from "../gates/tool-client.js";
import { serversOf, type McpPool } from "../mcp/pool.js";
import type { SandboxManager, SandboxSessionRef } from "../sandbox/manager.js";
import {
  abortOn,
  callMcpTool,
  callSandboxTool,
  invokeModel,
  isRemoteMcpCall,
  type ModelRoute,
  type ToolRouting,
} from "./calls.js";

export interface HarnessExecutorsOptions {
  /** Where model calls go. Read per call: a harness process learns its Tenant at `hello`. */
  readonly model: ModelRoute;
  readonly toolGate: Pick<ToolGate, "recovers" | "cancel">;
  readonly mcp: McpPool;
  /** The SandboxManager; a harness process creates it once `hello` names the Tenant. */
  readonly sandbox: () => SandboxManager;
  /**
   * The manager of a run whose sandbox is a computer (`routing.sandbox.computer`): one on
   * the computer backend, opened with `computer.open`. Absent: such a run's sandbox calls fail.
   */
  readonly computer?: (run: HarnessRun) => SandboxManager;
  /**
   * The sandbox tools' limits the calls run with: the harness's configuration, the same it gives
   * `createHarness({ sandboxTools })`. Each left out is its default.
   */
  readonly sandboxTools?: Partial<SandboxToolLimits>;
}

export function harnessExecutors(options: HarnessExecutorsOptions): HarnessExecutors {
  /** The run's SandboxManager: its computer's, or the harness's own. */
  const managerOf = (run: HarnessRun): SandboxManager => {
    if (run.start.routing.sandbox?.computer !== true) return options.sandbox();
    if (!options.computer) throw new Error("This harness can't reach computers: the run's sandbox is one");
    return options.computer(run);
  };
  const recoversTools = options.toolGate.recovers === true;
  const sandboxTools = sandboxToolLimitsOf(options.sandboxTools);
  const atGate = (effect: Parameters<HarnessExecutors["tool"]>[0], run: HarnessRun) => {
    const routing = routingOf(run);
    return isRemoteMcpCall(routing, effect);
  };
  const recovered = (effect: Parameters<HarnessExecutors["tool"]>[0], run: HarnessRun) =>
    recoversTools && atGate(effect, run);
  return {
    // Every call goes through the Model Gate (protocol 15); with the Tenant's fixture model on,
    // the gate answers it, metered like any call.
    // A subagent that runs on its own model (`turn.start.agentModels`) names it on each call.
    model: (effect, signal, run) => invokeModel(options.model, withAgentModel(effect, run), signal),
    tool(effect, signal, run, call) {
      const routing = routingOf(run);
      const traceparent = call?.traceparent;
      // A call at the Tool Gate outlives a shutdown there; a local one finishes and is recorded.
      const kinds = recovered(effect, run) ? (["cancel", "shutdown"] as const) : (["cancel"] as const);
      // A call is routed by what it names as its target (protocol 15).
      // A sandbox command joins its call's span: a CLI that reads TRACEPARENT traces under it.
      if (effect.target?.kind === "sandbox")
        return callSandboxTool(
          managerOf(run),
          traceparent ? { ...routing, environment: { ...routing.environment, TRACEPARENT: traceparent } } : routing,
          effect,
          signal,
          sandboxTools,
          // A computer serves a command's tool calls; another backend has no bridge.
          run.start.routing.sandbox?.computer === true ? call?.toolCalls : undefined
        );
      if (effect.target?.kind !== "mcp")
        throw new Error(`This harness runs no ${effect.target?.kind ?? "untargeted"} call of '${effect.toolName ?? ""}'`);
      return callMcpTool(
        options.mcp,
        routing,
        effect,
        abortOn(signal, kinds),
        run.start.limits.toolAnswerBytes,
        traceparent
      );
    },
    recovers: {
      get model() {
        return options.model.modelGate.recovers === true;
      },
      tool: recovered,
    },
    // A gate hop that lost the answer: the call is sent again with its key.
    resends: (effect, error, run) => error instanceof GateCallLost && atGate(effect, run),
    async cancelAtGate(effect) {
      await options.toolGate.cancel?.({
        tenantId: options.model.tenantId,
        sessionId: effect.sessionId,
        effectId: effect.effectId,
      });
    },
    prepare: (run, record) => prepareMcp(options.mcp, run, record),
    files: {
      read: (run, path, maxBytes, signal) =>
        withSandbox(run, (session, spec) => managerOf(run).readBytes(session, spec, path, maxBytes, signal)),
      write: (run, path, body, signal) =>
        withSandbox(run, (session, spec) => managerOf(run).writeBytes(session, spec, path, body, signal)),
      list: (run, dir, maxEntries, signal) =>
        withSandbox(run, async (session, spec) => {
          const listed = await managerOf(run).listFiles(session, spec, dir, maxEntries, signal);
          return listed.kind === "listed"
            ? { kind: "listed" as const, entries: listed.listing.entries, truncated: listed.listing.truncated }
            : listed.kind === "missing"
              ? { kind: "missing" as const }
              : listed;
        }),
      mount: (run, folder, files, read, signal) =>
        withSandbox(run, (session, spec) =>
          managerOf(run).mountFolder(session, spec, folder, files, read, signal)
        ),
    },
  };
}

/**
 * Runs `use` on the run's sandbox (the session's, which its agents used as tools share), or
 * answers `file.no_sandbox` for a session without one.
 */
async function withSandbox<T>(
  run: HarnessRun,
  use: (session: SandboxSessionRef, spec: SandboxManifest) => Promise<T>
): Promise<T | { kind: "failed"; code: string; message: string }> {
  const routing = routingOf(run);
  const { spec } = routing;
  if (spec === undefined)
    return { kind: "failed", code: "file.no_sandbox", message: "This session has no sandbox." };
  return use(
    {
      id: routing.sandboxOwnerId,
      activeTurnId: routing.activeTurnId,
      ...(routing.environmentId === undefined ? {} : { environmentId: routing.environmentId }),
      ...(routing.claim === undefined ? {} : { claim: routing.claim }),
    },
    spec
  );
}

/**
 * Readies the run's MCP servers: a run without MCP facts (`turn.start.mcp`, the
 * session's first) discovers their tools and records the snapshot (the first recorded wins);
 * later ones reconnect the snapshot's servers and record what failed. A turn's first segment also
 * discovers again each declared server the snapshot lacks (one that failed or was refused before),
 * and records the ones that answer now: they join the snapshot, and the turn offers their tools.
 * Answers the facts the run goes on with. Nothing for a session without MCP servers.
 */
export async function prepareMcp(
  pool: McpPool,
  run: HarnessRun,
  record: McpRecorder
): Promise<PreparedRun | undefined> {
  const routing = routingOf(run);
  const manifest = routing.rootManifest;
  if (serversOf(manifest).length === 0) return undefined;
  const sessionId = run.grant.sessionId;
  let answer: Awaited<ReturnType<McpRecorder>>;
  const facts = run.start.mcp;
  if (!facts) {
    const found = await pool.discover({
      sessionId,
      manifest,
      manifestHash: hashManifest(manifest),
      maxInstructionBytes: run.start.limits.recordEntryBytes,
      signal: run.signal,
    });
    answer = await record({ snapshot: found.snapshot, diagnostics: found.diagnostics });
  } else {
    const diagnostics = await pool.reconnect({ sessionId, manifest, servers: facts.servers, signal: run.signal });
    // Not mid-turn: a turn's tools stay what its first segment offered.
    const first = (run.start.checkpoint as { segment?: number } | undefined)?.segment === 0;
    const known = new Set(facts.servers.map((server) => JSON.stringify([server.agentId ?? null, server.name])));
    const missing = first
      ? serversOf(manifest).filter((item) => !known.has(JSON.stringify([item.agentId ?? null, item.server.name])))
      : [];
    const found =
      missing.length === 0
        ? undefined
        : await pool.discover({
            sessionId,
            manifest,
            manifestHash: hashManifest(manifest),
            maxInstructionBytes: run.start.limits.recordEntryBytes,
            signal: run.signal,
            servers: missing,
          });
    const all = [...diagnostics, ...(found?.diagnostics ?? [])];
    if (all.length === 0) return undefined;
    answer = await record({
      ...(found && found.snapshot.servers.length > 0 ? { snapshot: found.snapshot } : {}),
      diagnostics: all,
    });
  }
  return answer.mcp === undefined ? undefined : { mcp: answer.mcp };
}

/** A run's routing, as the call helpers take it. Its sandbox events are claimed for the run. */
export function routingOf(run: HarnessRun): ToolRouting {
  const { routing } = run.start;
  return {
    rootManifest: routing.rootManifest as AgentManifest,
    sandboxOwnerId: routing.sandbox?.ownerId ?? run.grant.sessionId,
    ...(routing.sandbox?.spec === undefined ? {} : { spec: routing.sandbox.spec as SandboxManifest }),
    ...(routing.sandbox?.environmentId === undefined ? {} : { environmentId: routing.sandbox.environmentId }),
    ...(routing.sandbox?.environment === undefined ? {} : { environment: routing.sandbox.environment }),
    activeTurnId: run.grant.turnId,
    claim: run.runId,
  };
}

/**
 * `effect` naming its agent's own model as the call's (`model.id`, `<provider>/<model>`) when the
 * turn runs that agent on one (`turn.start.agentModels`, Host feature `subagent-model`); the Model
 * Gate takes it only for a subagent the session's version names it for. Named after the call is
 * journaled, so a replay's request is the same whichever model the segment resolved.
 */
function withAgentModel(effect: Parameters<HarnessExecutors["model"]>[0], run: HarnessRun) {
  const path = effect.agent?.path;
  const descriptor = path === undefined ? undefined : run.start.agentModels?.[path];
  if (!descriptor) return effect;
  const call = (effect.input ?? {}) as { model?: Record<string, unknown> };
  return { ...effect, input: { ...call, model: { ...call.model, id: `${descriptor.provider}/${descriptor.id}` } } };
}
