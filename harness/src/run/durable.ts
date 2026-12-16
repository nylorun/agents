import { HarnessError } from "@nylorun/core/define";
import {
  effectIdOf,
  HarnessApiError,
  type EffectTarget,
  type ModelDescriptor,
} from "@nylorun/core/harness-api";
import {
  engineFeaturesOf,
  LOAD_SKILL_TOOL,
  pluginNamesOf,
  pluginSkills,
  READ_SKILL_RESOURCE_TOOL,
  type EngineTool,
} from "@nylorun/core/engine";
import {
  hasPersonStartedSkills,
  startedSkillsCatalogBlock,
  startedSkillsOf,
  withPersonStartedSkills,
} from "../tools/person-started.js";
import type { FileContext } from "../loop/model/files.js";
import type { PromptTailHook } from "../loop/model/project.js";
import type { AgentManifest } from "@nylorun/core/define";
import type {
  ExecutionEvent,
  ExecutionInput,
  ExecutionState,
  RunResult,
} from "../types/execution.js";
import type { JsonObject, JsonValue } from "@nylorun/core/define";
import type { Implementations } from "@nylorun/core/define";
import type { EffectOutcome } from "@nylorun/core/contracts";
import type { AgentRef, ModelAdapter } from "@nylorun/core/define";
import type { DelegationHost } from "../loop/delegation.js";
import type { AgentDefinition } from "../definition/agent-definition.js";
import { AgentManifestSchema, checkMemoryCall } from "@nylorun/core/contracts";
import { agentFrom, isModelFailureOutcome, withStoredHttpTarget } from "@nylorun/core/define";
import { TOOL_CALL_TOOL } from "../tools/tool-search.js";
import type { McpToolSet } from "../tools/mcp.js";
import { definitionFor } from "../definition/agent-definition.js";
import { schemaFromJSON } from "@nylorun/core/define";
import { hashManifest } from "@nylorun/core/define";
import { withDeterministicIds } from "../utils/ids.js";
import { skillOfToolCall } from "../tools/trace.js";
import type { EngineTools } from "../tools/engine-tools.js";
import { execute } from "../loop/run.js";
import { initializeExecutionState } from "../loop/initial-state.js";
import { HostSuspension } from "../loop/host-suspension.js";
import { CHECKPOINT_VERSION, ENGINE_VERSION } from "../compatibility.js";
import type { LoopConfig } from "../loop/config.js";

/** Private persistence contract for hosts; this is not a session wire type. */
export interface DurableCheckpoint {
  readonly version: 1;
  readonly engineVersion: typeof ENGINE_VERSION;
  readonly manifestHash: string;
  readonly sessionId: string;
  readonly turnId: string;
  /** Increment for each human/event continuation, not for an action result. */
  readonly segment: number;
  readonly input: ExecutionInput;
  readonly state?: ExecutionState;
  readonly info?: JsonObject;
  /** Turn start timestamp (ms since epoch) supplied by the host for idle cache GC. */
  readonly startedAt?: number;
}
export interface HostEffect {
  readonly effectId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly agentId: string;
  readonly manifestHash: string;
  /**
   * `delegation` journals when an agent used as a tool starts and settles; hosts record it and resolve it at once.
   * Flow effects: `agent` and `tool` (node) — each carries `path`, `key`, and `iterations`.
   * `inputs` takes the messages steered into the running turn before a step; hosts answer it
   * at once with `{events}`.
   */
  readonly kind: "model" | "tool" | "delegation" | "agent" | "inputs";
  /** Set on work for an agent used as a tool; `agentId` stays the session's root agent. */
  readonly agent?: AgentRef;
  /** The name the model called a tool by, for display; the record routes by `target`. */
  readonly toolName?: string;
  /**
   * What runs a tool call (protocol 15): an `mcp` tool by its identity (`server`, and `tool`, its
   * name on the server), a `sandbox` operation, or a `harness` tool (ours, run here). An author's
   * code tool has none, and an HTTP tool of a manifest saved before names `http`: the record fails
   * either to the model.
   */
  readonly target?: EffectTarget;
  /** The skill the call ran, which the record keeps when the agent has that skill. */
  readonly skill?: string;
  /**
   * A model call that summarizes history for a compaction (protocol 15): the record writes no
   * assistant message for it, and the compaction's transcript edit names it.
   */
  readonly purpose?: "summary";
  /** Workflow node path (flow effects). */
  readonly path?: string;
  /** Workflow node key without Map indices (flow effects). */
  readonly key?: string;
  /** Iteration vector of enclosing Loops, outermost first (e.g. `"3"`, `"2.1"`); `"-"` outside Loops. */
  readonly iterations?: string;
  readonly input: unknown;
  readonly context: Record<string, unknown>;
}
export type EffectResolution =
  | { readonly status: "completed"; readonly outcome: EffectOutcome }
  | { readonly status: "pending" | "uncertain" };
export interface DurableHost {
  /** Atomically load-or-create by effectId; validate identical request on replay.
   * Return recorded outcomes. Record intent BEFORE invoking a provider or exposing
   * customer work. Uncertain effects must never be automatically executed again.
   */
  resolveEffect(effect: HostEffect): Promise<EffectResolution>;
}
export type DurableResult =
  | {
      readonly status: "waiting" | "uncertain";
      readonly checkpoint: DurableCheckpoint;
      readonly effectIds: readonly string[];
    }
  | {
      readonly status: "completed" | "paused" | "cancelled" | "failed" | "yielded";
      readonly checkpoint: DurableCheckpoint;
      readonly result: RunResult<unknown>;
      /**
       * The root agent's summary calls of this segment, in order: the effects a compaction edit
       * of its transcript names (`CompactionFacts.summaryEffectIds`).
       */
      readonly summaryEffectIds?: readonly string[];
    };
/**
 * A tool our engine adds to an agent for this execution (an MCP tool of the session, one of our
 * engine's own): `@nylorun/core/engine`'s `EngineTool`. It is not part of the hashed manifest.
 */
export type DurableSessionTool = EngineTool;
/** How hard the model reasons on an agent's calls (Host feature `model-effort`). */
type Effort = NonNullable<AgentManifest["effort"]>;
export function createDurableCheckpoint(input: {
  manifest: AgentManifest;
  sessionId: string;
  turnId: string;
  input: ExecutionInput;
  state?: ExecutionState;
  info?: JsonObject;
  segment?: number;
  startedAt?: number;
}): DurableCheckpoint {
  AgentManifestSchema.parse(input.manifest);
  return {
    version: CHECKPOINT_VERSION,
    engineVersion: ENGINE_VERSION,
    manifestHash: hashManifest(input.manifest),
    sessionId: input.sessionId,
    turnId: input.turnId,
    segment: input.segment ?? 0,
    input: input.input,
    ...(input.state ? { state: input.state } : {}),
    ...(input.info ? { info: input.info } : {}),
    ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt }),
  };
}
/** Deterministic reconstruction uses individually journaled effects, never a replayable whole loop.
 * A suspended checkpoint is the immutable segment start plus the host's durable effect journal.
 * Returning waiting releases all execution stacks; no process-local continuation survives.
 */
export async function runDurable(options: {
  manifest: AgentManifest;
  checkpoint: DurableCheckpoint;
  host: DurableHost;
  signal?: AbortSignal;
  /**
   * The session's MCP tools as our engine offers them (`mcpToolSet`, from `turn.start.mcp`),
   * after the agent's own and our engine's: every call an effect of the tool's identity. Their
   * layout goes into the state the segment ends with (`mcpLayout`). Not hashed.
   */
  mcp?: McpToolSet;
  /**
   * What our engine adds to each agent of the tree (root and agents used as tools,
   * `engineToolsFor`): its tools, offered after the agent's own and before the session's MCP
   * tools, and the text that goes with them, before the MCP tools' own. Run as host effects; not
   * hashed.
   */
  engineTools?: (agent: AgentManifest) => EngineTools;
  /**
   * Text to keep at the head of the conversation (`ExecutionState.pinned`): the memory index
   * block (`memoryIndexBlock`). The state keeps what it pinned at the session's first
   * turn, and compaction refreshes it synchronously with this value; without it, the state
   * drops its pinned text. Not hashed.
   */
  pinned?: readonly string[];
  /**
   * Pin `pinned` in place of what the state pinned before: at a turn's first segment, when the
   * Agent's memory changed elsewhere since (`turn.start.memory.refresh`).
   */
  refreshPinned?: boolean;
  /** Segment rollover: yield after this many steps or milliseconds. */
  yieldAfter?: { readonly steps?: number; readonly ms?: number };
  /**
   * Ask the host for the messages steered into the turn before every step but its first:
   * an `inputs` effect, which a host that serves it answers at once with `{events}`. Off unless
   * set; the Harness API run sets it, since core serves it. Not hashed.
   */
  takeInputs?: boolean;
  /**
   * Summarize the history before the turn's first step (`turn.start.compact`): the session moved
   * to another version of its agent at this turn's start. Not hashed.
   */
  compactFirst?: "agent_changed";
  /** The model the turn's calls use (`turn.start.model`), for the root and every child without its own. */
  model?: ModelDescriptor;
  /** The subagents' own models (`turn.start.agentModels`), by their path. */
  agentModels?: Readonly<Record<string, ModelDescriptor>>;
  /** How the turn's files reach the model (`representFiles`), for the root and every child. */
  files?: FileContext;
  /** The loop's settings (compaction, a failed child's partial output). Default `DEFAULT_LOOP_CONFIG`. */
  loop?: LoopConfig;
  /** Optional observer for execution trace events emitted by the loop. */
  onEvent?: (event: ExecutionEvent) => void | Promise<void>;
  /** Prompt-tail hooks evaluated against each step's request without mutating core state. */
  promptTails?: readonly PromptTailHook[];
}): Promise<DurableResult> {
  // `hostedDefinition` checks the manifest against AgentManifestSchema (`agentFrom`).
  const { manifest, checkpoint, host } = options;
  if (
    checkpoint.version !== CHECKPOINT_VERSION ||
    checkpoint.engineVersion !== ENGINE_VERSION ||
    checkpoint.manifestHash !== hashManifest(manifest)
  )
    throw new HarnessError("execution.incompatible", "Incompatible durable checkpoint");
  if (
    checkpoint.state &&
    (checkpoint.state.manifestHash !== checkpoint.manifestHash ||
      checkpoint.state.agentId !== manifest.id ||
      checkpoint.state.executionId !== checkpoint.sessionId)
  )
    throw new HarnessError("execution.incompatible", "Checkpoint definition/session mismatch");
  const pending = new Map<string, "pending" | "uncertain">();
  const inFlight = new Set<Promise<unknown>>();
  // Effect ids are derived from stable names, never call order, so replays line up.
  const effect = async (
    kind: HostEffect["kind"],
    input: unknown,
    context: Record<string, unknown>,
    identity: string,
    target: Pick<HostEffect, "toolName" | "agent" | "target" | "skill" | "purpose"> = {},
  ): Promise<EffectOutcome> => {
    const effectId = effectIdOf(checkpoint.turnId, checkpoint.segment, kind, identity);
    const request: HostEffect = JSON.parse(
      JSON.stringify({
        effectId,
        sessionId: checkpoint.sessionId,
        turnId: checkpoint.turnId,
        agentId: manifest.id,
        manifestHash: checkpoint.manifestHash,
        kind,
        input,
        context,
        ...target,
      }),
    );
    const operation = host.resolveEffect(request);
    inFlight.add(operation);
    let result: EffectResolution;
    try {
      result = await operation;
    } finally {
      inFlight.delete(operation);
    }
    if (result.status !== "completed") {
      pending.set(effectId, result.status);
      throw new HostSuspension(effectId, result.status);
    }
    return result.outcome;
  };
  /** Tools of one agent. Each agent keeps its own patch order; children namespace their effects. */
  const hostedTools = (agent: AgentManifest, ref?: AgentRef) => {
    let patchTail: Promise<void> = Promise.resolve();
    return (tool: {
      readonly name: string;
      readonly description?: string;
      readonly inputSchema: JsonObject;
      readonly outputSchema?: JsonObject;
      readonly target?: EffectTarget;
    }) => ({
      name: tool.name,
      ...(tool.description === undefined ? {} : { description: tool.description }),
      inputSchema: schemaFromJSON(tool.inputSchema),
      ...(tool.outputSchema ? { outputSchema: schemaFromJSON(tool.outputSchema) } : {}),
      // No approval here: the Tool Gate holds a call its policy asks a person about.
      async execute(args: unknown, ctx: any) {
        const previous = patchTail;
        let release!: () => void;
        patchTail = new Promise<void>((resolve) => {
          release = resolve;
        });
        try {
          const outcome = await effect(
            "tool",
            args,
            {
              executionId: ctx.executionId,
              turnId: ctx.turnId,
              stepId: ctx.stepId,
              callId: ctx.callId,
              invocationId: ctx.invocationId,
              idempotencyKey: ref
                ? `${ref.delegationId}/${ctx.idempotencyKey}`
                : ctx.idempotencyKey,
              info: ctx.info,
              state: ctx.state.entries(),
              resume: ctx.resume,
              // A sandbox call names the AGENTS.md files the conversation holds, for the
              // Runtime's lookup after it (derived from the transcript, so a replay matches).
              ...(tool.target?.kind === "sandbox" && ctx.agentsMd
                ? { agentsMd: ctx.agentsMd }
                : {}),
            },
            scoped(ref, ctx.invocationId),
            identityOf(agent, tool, args, ref),
          );
          // Apply concurrently resolved patches in manifest call order, independent of host I/O timing.
          await previous;
          for (const [key, value] of Object.entries(outcome.statePatch ?? {}))
            ctx.state.set(key, value);
          const value = outcome.value as any;
          return value?.kind === "interaction-required"
            ? {
                ...value,
                interaction: {
                  ...value.interaction,
                  id: `${checkpoint.turnId}:${checkpoint.segment}:interaction:${ctx.invocationId}`,
                },
              }
            : value;
        } finally {
          await previous;
          release();
        }
      },
    });
  };
  const sessionTools = options.mcp?.tools ?? [];
  const started = activeStartedSkills(checkpoint.input, checkpoint.state);
  /** Rebuild one agent from its manifest with every tool routed through host effects. */
  const hostedDefinition = (agent: AgentManifest, ref?: AgentRef): AgentDefinition => {
    const hostedTool = hostedTools(agent, ref);
    const engine = options.engineTools?.(agent);
    const mine = [
      ...(engine?.tools ?? []),
      ...sessionTools.filter((tool) => (tool.agentId ?? manifest.id) === agent.id),
    ];
    // Deferred tools stay out of the model's list; `tool_call` runs them.
    const owned = mine.filter((tool) => !tool.deferred);
    const deferred = new Map(mine.filter((tool) => tool.deferred).map((tool) => [tool.name, tool]));
    const allowedSkillNames = hasPersonStartedSkills(agent)
      ? new Set([
          ...Object.keys(
            withPersonStartedSkills(agent, ref === undefined ? started : undefined).skills ?? {},
          ),
          ...pluginSkills(pluginNamesOf(agent.engine)).map((skill) => skill.name),
        ])
      : undefined;
    const tools: Record<string, any> = {};
    // Agents used as tools are rebuilt from their manifest body; the engine runs them. An
    // author's code tool names no target, and an HTTP tool of a manifest saved before names its
    // `http` target: the record fails either to the model, saying why. The HTTP tool keeps its
    // target and pinned `approval` so the rebuilt definition hashes as pinned.
    for (const tool of agent.tools ?? [])
      if (tool.http)
        tools[tool.name] = withStoredHttpTarget(
          hostedTool({ ...tool, target: { kind: "http", tool: tool.name } }),
          {
            http: tool.http,
            ...(tool.approval === undefined ? {} : { approval: tool.approval }),
          },
        );
      else if (!tool.agent) tools[tool.name] = hostedTool(tool);
    // Our engine's own tools and the session's run as host effects too.
    for (const tool of owned) {
      const baseName = tool.effectName ?? tool.name;
      tools[tool.name] =
        tool.name === TOOL_CALL_TOOL
          ? deferredToolCall(tool, deferred, hostedTool)
          : tool.target?.kind === "runtime" && tool.target.operation === "memory"
            ? checkedMemoryTool(hostedTool(tool))
            : allowedSkillNames &&
                (baseName === LOAD_SKILL_TOOL || baseName === READ_SKILL_RESOURCE_TOOL)
              ? checkedSkillTool(hostedTool(tool), allowedSkillNames)
              : hostedTool(tool);
    }
    const implementations: Implementations = { tools };
    return definitionFor(
      agentFrom(agent, implementations, {
        sessionTools: owned.map((tool) => ({
          name: tool.name,
          ...(tool.instructions?.length ? { instructions: tool.instructions } : {}),
        })),
        ...(engine?.instructions.length ? { sessionInstructions: engine.instructions } : {}),
      }),
    );
  };
  /** The root agent's summary calls, in the order they completed: a compaction edit names them. */
  const summaries: string[] = [];
  /**
   * Each agent's reasoning effort, by id (Host feature `model-effort`): its own, else, for a
   * subagent on its agent's model (no `model` of its own, or the same), its agent's. With `model`,
   * the model the agent names, so its subagents can tell.
   */
  const efforts = new Map<string, { effort?: Effort; model?: string }>([
    [manifest.id, { ...(manifest.effort === undefined ? {} : { effort: manifest.effort }) }],
  ]);
  const effortOf = (child: AgentManifest, ref: AgentRef): Effort | undefined => {
    const parent = efforts.get(ref.path.slice(0, ref.path.length - child.id.length - 1)) ?? {};
    const model = (child as { model?: string }).model;
    const sameModel = model === undefined || model === parent.model;
    const effort = child.effort ?? (sameModel ? parent.effort : undefined);
    const named = model ?? parent.model;
    efforts.set(child.id, {
      ...(effort === undefined ? {} : { effort }),
      ...(named === undefined ? {} : { model: named }),
    });
    return effort;
  };
  const modelCall =
    (ref?: AgentRef, effort?: Effort): ModelAdapter =>
    async (given, ctx) => {
      const identity = scoped(ref, ctx.invocationId);
      // The agent's effort rides in the call's controls, for the Model Gate; a call that already
      // names one keeps it.
      const call =
        effort === undefined || given.model?.controls?.effort !== undefined
          ? given
          : { ...given, model: { ...given.model, controls: { ...given.model?.controls, effort } } };
      const outcome = (
        await effect(
          "model",
          call,
          // The call already holds the whole prompt; journaling the request would store it twice.
          { invocationId: ctx.invocationId },
          identity,
          {
            ...(ref ? { agent: ref } : {}),
            ...(ctx.compaction ? { purpose: "summary" as const } : {}),
          },
        )
      ).value as any;
      // Only successful root summary calls belong in the transcript's compaction edit.
      if (ctx.compaction && !ref && !isModelFailureOutcome(outcome))
        summaries.push(effectIdOf(checkpoint.turnId, checkpoint.segment, "model", identity));
      return outcome;
    };
  const delegation: DelegationHost = {
    child: (delegate, ref) => ({
      definition: hostedDefinition(delegate.manifest as AgentManifest, ref),
      onModelCall: modelCall(ref, effortOf(delegate.manifest as AgentManifest, ref)),
      artifactReads: engineFeaturesOf((delegate.manifest as AgentManifest).engine, {
        computer: false,
      }).artifactsRead,
      ...(options.agentModels?.[ref.path] === undefined
        ? {}
        : { model: options.agentModels[ref.path] }),
    }),
    // A flow agent used as a tool runs in its own linked session, like a flow's agent
    // step: the host starts it, and the effect settles when its turn ends.
    async flow(_delegate, ref, task) {
      const outcome = await effect(
        "agent",
        { agentId: ref.id, input: task, path: ref.path },
        { role: "delegate", delegationId: ref.delegationId },
        `${ref.delegationId}:flow`,
        { agent: ref },
      );
      return outcome.value as JsonValue;
    },
    async announce(phase, ref, payload, ids) {
      await effect("delegation", payload, { ...ids }, `${ref.delegationId}:${phase}`, {
        agent: ref,
      });
    },
  };
  /**
   * The messages steered into the root's turn, before step `stepNumber`: an `inputs`
   * effect, journaled by core even when empty, so a replay takes the same at the same step. A
   * core that doesn't know the kind (`invalid`) turns taking off for this run: its steers start
   * the next turn instead.
   */
  let takesInputs = true;
  const takeInputs = async (turnId: string, stepNumber: number): Promise<readonly unknown[]> => {
    if (!takesInputs) return [];
    try {
      const outcome = await effect(
        "inputs",
        { step: stepNumber },
        { turnId, stepNumber },
        `step:${stepNumber}`,
      );
      const events = (outcome.value as { events?: unknown } | null | undefined)?.events;
      return Array.isArray(events) ? events : [];
    } catch (error) {
      if (error instanceof HarnessApiError && error.code === "invalid") {
        takesInputs = false;
        return [];
      }
      throw error;
    }
  };
  const hosted = hostedDefinition(manifest);
  // Manifest reconstruction must retain definition identity, including schemas and instructions.
  if (hosted.hash !== checkpoint.manifestHash)
    throw new HarnessError("execution.incompatible", "Reconstructed definition hash mismatch");
  const initialState = withPinned(
    withLayout(
      checkpoint.state ?? initializeExecutionState(hosted, { executionId: checkpoint.sessionId }),
      options.mcp,
    ),
    options.pinned,
  );
  const extraBlocks: string[] = [];
  if (
    options.refreshPinned === true &&
    checkpoint.state?.pinned !== undefined &&
    options.pinned !== undefined &&
    options.pinned.length > 0 &&
    !sameBlocks(latestMemoryPinnedOf(checkpoint.state), options.pinned)
  )
    extraBlocks.push(...options.pinned);
  const startedCatalog = startedSkillsCatalogBlock(manifest, started);
  if (startedCatalog !== undefined) extraBlocks.push(startedCatalog);
  const turnInput =
    extraBlocks.length > 0 ? withTurnPinnedBlocks(checkpoint.input, extraBlocks) : checkpoint.input;
  try {
    const result = await withDeterministicIds(`${checkpoint.turnId}_${checkpoint.segment}`, () =>
      execute(
        hosted,
        {
          state: initialState,
          input: turnInput,
          info: checkpoint.info,
          signal: options.signal,
          onModelCall: modelCall(undefined, manifest.effort),
          ...(options.model === undefined ? {} : { model: options.model }),
          ...(options.files === undefined ? {} : { files: options.files }),
          ...(options.onEvent ? { onEvent: options.onEvent } : {}),
        },
        {
          delegation,
          ...(options.takeInputs ? { takeInputs } : {}),
          ...(options.compactFirst ? { compactFirst: options.compactFirst } : {}),
          ...(options.yieldAfter ? { yieldAfter: options.yieldAfter } : {}),
          ...(options.loop ? { loop: options.loop } : {}),
          ...(options.pinned !== undefined ? { pinnedAfterCompaction: options.pinned } : {}),
          ...(checkpoint.startedAt !== undefined ? { nowMs: checkpoint.startedAt } : {}),
          ...(options.promptTails?.length ? { promptTails: options.promptTails } : {}),
        },
      ),
    );
    return {
      status: result.status,
      checkpoint: { ...checkpoint, state: result.state },
      result,
      ...(summaries.length > 0 ? { summaryEffectIds: [...summaries] } : {}),
    };
  } catch (error) {
    // Parallel tool dispatch can suspend more than one action. Drain persistence before returning.
    await Promise.allSettled([...inFlight]);
    if (!(error instanceof HostSuspension)) throw error;
    return {
      status: [...pending.values()].includes("uncertain") ? "uncertain" : "waiting",
      checkpoint,
      effectIds: [...pending.keys()],
    };
  }
}

/** The state with the MCP tools' layout our engine follows (`mcpLayout`), when it has MCP tools. */
function withLayout(state: ExecutionState, mcp: McpToolSet | undefined): ExecutionState {
  if (mcp === undefined) return state;
  const { factsHash, deferred } = mcp.layout;
  return { ...state, mcpLayout: { factsHash, deferred: [...deferred] } };
}

/**
 * Keeps `state.pinned` stable after first pin so earlier turns keep their prompt prefix;
 * dropped only when pinned context is removed (`pinned === undefined`) or refreshed at compaction.
 */
function withPinned(state: ExecutionState, pinned: readonly string[] | undefined): ExecutionState {
  if (pinned === undefined) {
    if (state.pinned === undefined) return state;
    const { pinned: _dropped, ...rest } = state;
    return rest;
  }
  return state.pinned === undefined ? { ...state, pinned: [...pinned] } : state;
}

const STARTED_SKILLS_PREFIX = "Skills started by the person for this turn:";

function sameBlocks(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function latestMemoryPinnedOf(state: ExecutionState): readonly string[] {
  for (let index = state.transcript.length - 1; index >= 0; index--) {
    const entry = state.transcript[index]!;
    if (entry.kind !== "input") continue;
    if (entry.event.kind !== "user-message" && entry.event.kind !== "interrupt") continue;
    const pinned = (entry.event.metadata as { pinned?: unknown } | undefined)?.pinned;
    if (!Array.isArray(pinned)) continue;
    const memoryBlocks = pinned.filter(
      (item): item is string =>
        typeof item === "string" && item.length > 0 && !item.startsWith(STARTED_SKILLS_PREFIX),
    );
    if (memoryBlocks.length > 0) return memoryBlocks;
  }
  return state.pinned ?? [];
}

function activeStartedSkills(
  input: ExecutionInput,
  state: ExecutionState | undefined,
): ReadonlySet<string> {
  const fromInput = startedSkillsOf(input);
  if (fromInput.size > 0) return fromInput;
  const activeTurnId = state?.plan?.turnId ?? state?.turn?.turnId;
  if (!activeTurnId || !state) return fromInput;
  const names = new Set<string>();
  for (const entry of state.transcript) {
    if (entry.kind !== "input" || entry.turnId !== activeTurnId) continue;
    if (entry.event.kind !== "user-message" && entry.event.kind !== "interrupt") continue;
    for (const name of startedSkillsOf(entry.event)) names.add(name);
  }
  return names;
}

function attachPinnedMetadata<T extends { readonly metadata?: JsonObject }>(
  message: T,
  blocks: readonly string[],
): T {
  const existing = Array.isArray((message.metadata as { pinned?: unknown } | undefined)?.pinned)
    ? (message.metadata as { pinned: readonly unknown[] }).pinned.filter(
        (item): item is string => typeof item === "string",
      )
    : [];
  return {
    ...message,
    metadata: { ...(message.metadata ?? {}), pinned: [...existing, ...blocks] },
  };
}

function withTurnPinnedBlocks(input: ExecutionInput, blocks: readonly string[]): ExecutionInput {
  if (typeof input === "string") return { text: input, metadata: { pinned: [...blocks] } };
  if ("kind" in input) {
    if (input.kind === "messages" && input.messages.length > 0) {
      const last = input.messages.at(-1)!;
      const updated =
        typeof last === "string"
          ? { text: last, metadata: { pinned: [...blocks] } }
          : attachPinnedMetadata(last, blocks);
      return { ...input, messages: [...input.messages.slice(0, -1), updated] };
    }
    if (input.kind === "user-message" || input.kind === "interrupt")
      return attachPinnedMetadata(input, blocks);
    return input;
  }
  return attachPinnedMetadata(input, blocks);
}

/**
 * `load_skill` / `read_skill_resource`: checks that the requested skill is active for this
 * agent and turn before sending a host effect.
 */
function checkedSkillTool(
  run: ReturnType<HostedTool>,
  allowed: ReadonlySet<string>,
): ReturnType<HostedTool> {
  return {
    ...run,
    async execute(args: unknown, ctx: unknown) {
      const name = (args as { name?: unknown } | undefined)?.name;
      if (typeof name !== "string" || !allowed.has(name))
        return {
          kind: "failed",
          code: "tool.invalid-arguments",
          message: `Skill '${typeof name === "string" ? name : ""}' is not available for this turn.`,
        };
      return run.execute(args, ctx);
    },
  };
}

/**
 * `memory`: each command's parameters are checked before the call is sent
 * (`checkMemoryCall`), so a call the Runtime would refuse is never journaled; the model reads the
 * error text and may call again.
 */
function checkedMemoryTool(run: ReturnType<HostedTool>): ReturnType<HostedTool> {
  return {
    ...run,
    async execute(args: unknown, ctx: unknown) {
      const checked = checkMemoryCall(args);
      if ("error" in checked)
        return { kind: "failed", code: "tool.invalid-arguments", message: checked.error };
      return run.execute(args, ctx);
    },
  };
}

/** What a tool effect names beside its input: the tool, what runs it, its skill and its agent. */
function identityOf(
  agent: AgentManifest,
  tool: { readonly name: string; readonly target?: EffectTarget; readonly effectName?: string },
  input: unknown,
  ref: AgentRef | undefined,
): Pick<HostEffect, "toolName" | "agent" | "target" | "skill"> {
  const skill = skillOfToolCall(agent, tool, input);
  return {
    // A Runtime plugin's tool carries its own name: `memory`, not `nylorun__memory`.
    toolName: tool.effectName ?? tool.name,
    ...(tool.target === undefined ? {} : { target: tool.target }),
    ...(skill === undefined ? {} : { skill }),
    ...(ref ? { agent: ref } : {}),
  };
}

/** Effect identities of an agent used as a tool live under its delegation. */
function scoped(ref: AgentRef | undefined, identity: string): string {
  return ref ? `${ref.delegationId}/${identity}` : identity;
}

type HostedTool = (tool: DurableSessionTool) => {
  execute(args: unknown, ctx: unknown): Promise<unknown>;
};

/**
 * `tool_call`: runs a deferred tool by name, as that tool's own call. It checks the
 * arguments against the tool's `inputSchema` first, so a mistake comes back to the model as a
 * failed result it can fix. The effect then names the tool and its identity (`target`), so the
 * record routes it and records `tool.completed` as for a direct call, the host shapes its result,
 * and the Tool Gate holds it as it would a direct call.
 */
function deferredToolCall(
  tool: DurableSessionTool,
  deferred: ReadonlyMap<string, DurableSessionTool>,
  hostedTool: HostedTool,
) {
  const hosted = new Map<string, ReturnType<HostedTool>>();
  const targetOf = (args: unknown) => {
    const name = (args as { name?: unknown } | undefined)?.name;
    return typeof name === "string" ? deferred.get(name) : undefined;
  };
  return {
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    inputSchema: schemaFromJSON(tool.inputSchema),
    async execute(args: unknown, ctx: unknown) {
      const call = args as { name: string; arguments?: Record<string, unknown> };
      const target = targetOf(call);
      if (!target)
        return {
          kind: "failed",
          code: "tool.unknown",
          message: `No deferred tool is named '${call.name}'. Find one with tool_search, and pass its name as it returned it.`,
        };
      const checked = schemaFromJSON(target.inputSchema).validate(call.arguments ?? {});
      if (!checked.ok)
        return {
          kind: "failed",
          code: "tool.invalid-arguments",
          message: `The arguments do not match the inputSchema of '${target.name}': ${checked.issues
            .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
            .join("; ")}`,
        };
      let run = hosted.get(target.name);
      if (!run) {
        run = hostedTool(target);
        hosted.set(target.name, run);
      }
      return run.execute(checked.value, ctx);
    },
  };
}
