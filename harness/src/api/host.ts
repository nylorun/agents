/**
 * The engine's `DurableHost` over the Harness API. An effect whose outcome came with the run
 * (same id, same request hash) resolves here; any other becomes an `effect.intent`. A model
 * intent carries no prompt: core stores its hash. When core answers `execute`, the harness runs
 * the call and reports its outcome: a `harness` tool (ours) here, over the Harness API's seams,
 * and anything else through the executors. Before a `sandbox` call our engine mounts the skill
 * folders of the turn's tree (`mountSkills`); the host only writes them.
 *
 * Every tool outcome is shaped before it is reported (`shapeToolOutcome`, protocol 15): the
 * record refuses an entry past `limits.recordEntryBytes`, so a large or binary MCP result,
 * or a sandbox result past what its step has left, is stored with `artifact.write` (keyed by the
 * effect) and the outcome carries a preview. One step's results share a budget (`StepBudget`),
 * which replayed outcomes count toward. A cancel skips the shaping: its outcome is discarded.
 *
 * A tool call whose gate hop lost its answer (`executors.resends`) is sent again with the same
 * key: the harness waits a moment and asks core again with the same intent, and core
 * counts the send, answering `execute` again or the call's outcome once it reached its cap.
 *
 * Programmatic tool calling: a `bash` call of an agent that calls tools from code
 * (`engine.programmaticTools`), on a computer, may call the agent's MCP tools from its program.
 * Each such call is resolved here as an effect of its own, nested in the command's
 * (`<effectId>/c<seq>`): core journals it under the same tool policy, the Tool Gate runs it, and
 * its events name the command's call as their `caller`. The program gets the tool's whole result;
 * the record keeps it shaped. A call the policy would hold for a person fails in the program
 * (`tool.needs_approval`), and the model can make it directly.
 */
import { startedSkillsOf, withPersonStartedSkills } from "../tools/person-started.js";
import {
  HarnessApiError,
  effectRequestHash,
  writeArtifactBytes,
  type EffectIntent,
  type HarnessChannel,
  type HarnessMethod,
  type ParamsOf,
  type RecordedOutcome,
  type ResultOf,
} from "@nylorun/core/harness-api";
import type { DurableHost, EffectResolution, HostEffect } from "../run/durable.js";
import { delegatesOf, schemaFromJSON, type AgentManifest } from "@nylorun/core/define";
import { engineFeaturesOf } from "@nylorun/core/engine";
import { isFileTool, runFileTool } from "../tools/files.js";
import { mediaReadOf, runMediaRead } from "../tools/read-media.js";
import { isSkillTool, mountSkills, runSkillTool } from "../tools/skills.js";
import { mountInputs } from "../tools/inputs.js";
import type { EngineToolOptions } from "../tools/engine-tools.js";
import type { McpToolSet } from "../tools/mcp.js";
import {
  StepBudget,
  jsonBytes,
  mayNeedShaping,
  shapeToolOutcome,
  spillKey,
  type Stored,
} from "../tools/results.js";
import { isToolSearch, runToolSearch } from "../tools/tool-search.js";
import { isPlanTool, runPlanTool } from "../tools/plan.js";
import { isConnectionTool, runConnectionTool } from "../tools/connection.js";
import { isAskTool, runAskTool } from "../tools/ask.js";
import { runAbortKind } from "./abort.js";
import type {
  HarnessExecutors,
  HarnessRun,
  ProgramToolAnswer,
  ProgramToolCall,
  ProgramToolCalls,
} from "./executors.js";
import type { LoopConfig } from "../loop/config.js";

/**
 * Our engine's configuration in a harness (`createHarness`): its own tools, its loop, and how it
 * sends again a tool call whose gate hop lost its answer.
 */
export interface EngineConfig extends EngineToolOptions {
  readonly loop: LoopConfig;
  /** The waits before each resend; the last repeats for every resend after. */
  readonly resendDelaysMs: readonly number[];
  /** How many tool calls one command's program may make, and how many may run at once. */
  readonly programTools: ProgramToolLimits;
}

/** The limits of a command's tool calls from code (host tuning `engine.programTools`). */
export interface ProgramToolLimits {
  readonly calls: number;
  readonly concurrentCalls: number;
}

/** The defaults of `ProgramToolLimits`. */
export const DEFAULT_PROGRAM_TOOL_LIMITS: ProgramToolLimits = Object.freeze({
  calls: 200,
  concurrentCalls: 8,
});

/**
 * The host of one run. A `harness` tool call is one of our engine's own tools, run here: the skill
 * tools over `definition.file`, the artifact tools over the artifact seam and `executors.files`,
 * `tool_search` over the run's MCP tools (`mcp`), and, in a turn that started before the Runtime
 * served them, `update_plan` as a `plan.updated` claim and `ask` and `request_connection` as
 * interactions. Every other tool call goes to `executors.tool`, which routes it by its target; a
 * `runtime` call (the Runtime's own) core answers as it journals it, and never reaches here.
 */
export function apiHost(
  channel: HarnessChannel,
  executors: HarnessExecutors,
  run: HarnessRun,
  engine: EngineConfig,
  mcp?: McpToolSet,
): DurableHost {
  const recorded = new Map<string, RecordedOutcome>(
    run.start.outcomes.map((outcome) => [outcome.effectId, outcome]),
  );
  const { signal, runId } = run;
  const { limits } = run.start;
  const budget = new StepBudget(engine.toolResults, limits);
  const ask = async <M extends HarnessMethod>(
    method: M,
    params: ParamsOf<M>,
  ): Promise<ResultOf<M>> => {
    try {
      return await channel.request(method, params);
    } catch (error) {
      // Core stopped the run: the engine sees the abort, as it would its own.
      if (signal.aborted) throw signal.reason;
      throw error;
    }
  };

  const execute = async (
    effect: HostEffect,
    requestHash: string,
    traceparent: string | undefined,
    keep?: (value: unknown) => void,
  ): Promise<EffectResolution> => {
    const model = effect.kind === "model";
    for (let resent = 0; ; resent += 1) {
      try {
        const value = model
          ? await executors.model(effect, signal, run)
          : effect.target?.kind === "harness"
            ? await engineTool(effect)
            : ((await mounted(effect)) ??
              (await media(effect)) ??
              (await executors.tool(effect, signal, run, {
                ...(traceparent ? { traceparent } : {}),
                ...(programmatic(effect) ? { toolCalls: programCalls(effect) } : {}),
              })));
        keep?.(value);
        const outcome = model ? value : await shape(effect, value);
        const answer = await ask("effect.outcome", {
          runId,
          effectId: effect.effectId,
          value: outcome,
        });
        if (answer.status === "completed") budget.count(effect, answer.outcome.value);
        return answer;
      } catch (error) {
        // Another owner decides what the effect became.
        if (error instanceof HarnessApiError && error.code === "ownership_lost") throw error;
        const recoverable = model ? executors.recovers.model : executors.recovers.tool(effect, run);
        const kind = runAbortKind(signal);
        // The call goes on at its gate: the next run re-sends it and collects its outcome.
        if (recoverable && kind === "shutdown") throw error;
        // The hop lost the answer: core counts one more send, and the call goes again.
        if (!model && kind === undefined && executors.resends?.(effect, error, run)) {
          const delays = engine.resendDelaysMs;
          await pause(delays[Math.min(resent, delays.length - 1)]!, signal);
          const again = await ask("effect.intent", {
            runId,
            effect: intentOf(effect),
            requestHash,
          });
          if (again.status === "execute") {
            traceparent = again.traceparent ?? traceparent;
            continue;
          }
          return again;
        }
        if (recoverable && !model && kind === "cancel") await executors.cancelAtGate?.(effect, run);
        return ask("effect.outcome", {
          runId,
          effectId: effect.effectId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  /**
   * A tool call's outcome as it is recorded: shaped to fit what its step has left (an MCP
   * tool also to the inline cap), its stored parts written as artifacts of the call. Our
   * engine's own tools are sized by their own configuration and go as they are; after a cancel
   * nothing is stored, since the outcome is discarded.
   */
  const shape = (effect: HostEffect, value: unknown): Promise<unknown> => {
    const kind = effect.target?.kind;
    if (effect.kind !== "tool" || kind === "harness" || effect.toolName === undefined)
      return Promise.resolve(value);
    if (runAbortKind(signal) === "cancel" || !mayNeedShaping(value, engine.toolResults)) {
      budget.count(effect, value);
      return Promise.resolve(value);
    }
    return budget.serialize(effect, async () => {
      // The AGENTS.md files a sandbox call brought take their room first: the output is cut to
      // what they leave, never them.
      const agentsMd = (value as { agentsMd?: unknown } | undefined)?.agentsMd;
      const result = await shapeToolOutcome(value, {
        effect,
        limit: Math.max(
          engine.toolResults.stubBytes,
          budget.reserve(effect, kind === "mcp") -
            (agentsMd === undefined ? 0 : jsonBytes(agentsMd)),
        ),
        ...(run.start.model ? { model: run.start.model } : {}),
        limits,
        config: engine.toolResults,
        ...(readsArtifacts(effect) ? {} : { retrievable: false }),
        store: (bytes, artifact) => store(effect, bytes, artifact),
      });
      // Shaping keeps a result under its cap; one that a store could not hold is refused here,
      // never by the record.
      const fitted = jsonBytes(result) > budget.budget ? tooLarge(result) : result;
      budget.count(effect, fitted);
      return fitted;
    });
  };

  /**
   * Whether `effect` is a command whose program may call its agent's tools: a `bash` call of an
   * agent that declares `engine.programmaticTools`, in a session whose sandbox is a computer.
   */
  const programmatic = (effect: HostEffect): boolean => {
    if (effect.kind !== "tool" || effect.target?.kind !== "sandbox" || effect.toolName !== "bash")
      return false;
    if (run.start.routing?.sandbox?.computer !== true) return false;
    const root = run.start.manifest as AgentManifest | undefined;
    if (!root || typeof root !== "object") return false;
    return agentOf(root, effect).engine?.programmaticTools === true;
  };

  /** Answers the tool calls of `parent`'s program, within the limits of one command. */
  const programCalls = (parent: HostEffect): ProgramToolCalls => {
    const { calls, concurrentCalls } = engine.programTools ?? DEFAULT_PROGRAM_TOOL_LIMITS;
    let made = 0;
    let running = 0;
    const waiting: (() => void)[] = [];
    return async (call) => {
      made += 1;
      if (made > calls)
        return failedCall(
          "tool.call_limit",
          `One command may make at most ${calls} tool calls; this was call ${made}. Split the work across commands.`,
        );
      while (running >= concurrentCalls)
        await new Promise<void>((resolve) => waiting.push(resolve));
      running += 1;
      try {
        return await programCall(parent, call);
      } catch (error) {
        if (signal.aborted) return failedCall("tool.cancelled", "The turn stopped");
        return failedCall("tool.failed", error instanceof Error ? error.message : String(error));
      } finally {
        running -= 1;
        waiting.shift()?.();
      }
    };
  };

  /** One call of `parent`'s program, resolved as an effect nested in `parent`'s. */
  const programCall = async (
    parent: HostEffect,
    call: ProgramToolCall,
  ): Promise<ProgramToolAnswer> => {
    const rootId = (run.start.manifest as AgentManifest).id;
    const agentId = parent.agent?.id ?? rootId;
    const tool = mcp?.tools.find(
      (candidate) =>
        (candidate.agentId ?? rootId) === agentId &&
        candidate.target?.kind === "mcp" &&
        (call.name !== undefined
          ? candidate.name === call.name
          : candidate.target.server === call.server && candidate.target.tool === call.tool),
    );
    const named = call.name ?? `${call.server ?? ""}.${call.tool ?? ""}`;
    if (!tool)
      return failedCall(
        "tool.unknown",
        `This agent has no MCP tool '${named}'. Code calls the agent's MCP tools, by the name the model knows them by.`,
      );
    const checked = schemaFromJSON(tool.inputSchema).validate(call.input ?? {});
    if (!checked.ok)
      return failedCall(
        "tool.invalid-arguments",
        `The input does not match the inputSchema of '${tool.name}': ${checked.issues
          .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
          .join("; ")}`,
      );
    const context = parent.context as {
      executionId?: unknown;
      turnId?: unknown;
      callId?: unknown;
      invocationId?: unknown;
      idempotencyKey?: unknown;
      info?: unknown;
    };
    const suffix = `/c${call.seq}`;
    const effect: HostEffect = JSON.parse(
      JSON.stringify({
        effectId: `${parent.effectId}${suffix}`,
        sessionId: parent.sessionId,
        turnId: parent.turnId,
        agentId: parent.agentId,
        manifestHash: parent.manifestHash,
        kind: "tool",
        input: checked.value,
        // No stepId: a call from code is no model step's, and shares no step's budget.
        context: {
          executionId: context.executionId,
          turnId: context.turnId,
          ...(typeof context.callId === "string" ? { callId: `${context.callId}${suffix}` } : {}),
          invocationId: context.invocationId,
          ...(typeof context.idempotencyKey === "string"
            ? { idempotencyKey: `${context.idempotencyKey}${suffix}` }
            : {}),
          info: context.info,
          caller: {
            kind: "code",
            ...(typeof context.callId === "string" ? { callId: context.callId } : {}),
          },
        },
        toolName: tool.name,
        target: tool.target,
        ...(parent.agent ? { agent: parent.agent } : {}),
      }),
    );
    let raw: unknown;
    let kept = false;
    const resolution = await resolve(effect, (value) => {
      raw = value;
      kept = true;
    });
    if (resolution.status !== "completed")
      return failedCall(
        "tool.needs_approval",
        `'${tool.name}' needs a person's approval, which a call from code can't wait for. Call it directly.`,
      );
    return answerOf(kept ? raw : resolution.outcome.value);
  };

  /** Whether the call's agent (the root, or the agent used as a tool) has `read_result`. */
  const readsArtifacts = (effect: HostEffect): boolean => {
    const root = run.start.manifest as AgentManifest | undefined;
    if (!root || typeof root !== "object") return true;
    const agent =
      effect.agent === undefined
        ? root
        : (delegatesOf(root).find(({ manifest }) => manifest.id === effect.agent!.id)?.manifest ??
          root);
    return engineFeaturesOf(agent.engine, { computer: false }).artifactsRead;
  };

  /** Stores a tool result's bytes as an artifact of the run's session, linked to its call. */
  const store = async (
    effect: HostEffect,
    bytes: Uint8Array,
    artifact: { readonly name: string; readonly contentType: string; readonly index?: number },
  ): Promise<Stored> => {
    try {
      const { artifact: written } = await writeArtifactBytes(
        channel,
        {
          runId,
          key: spillKey(effect.effectId, artifact.index ?? "whole", bytes),
          name: artifact.name,
          contentType: artifact.contentType,
          effectId: effect.effectId,
          // A result too large to show is the model's record, never a file the user sees.
          audience: "model",
          chunkBytes: limits.chunkBytes,
          signal,
        },
        bytes,
      );
      return {
        fileId: written.artifactId,
        version: written.version,
        contentType: written.contentType,
        size: written.size,
      };
    } catch (error) {
      if (signal.aborted) throw error;
      // A limit is the Tenant's to raise: the preview stays, and the model learns why the rest
      // is gone. A run core no longer lets this harness hold is not ours to go on with.
      if (!(error instanceof HarnessApiError) || LOST.has(error.code)) throw error;
      return {
        dropped: `The result could not be stored as an artifact: ${error.message}`,
        size: bytes.byteLength,
      };
    }
  };

  /**
   * Before a `sandbox` call, the skill folders of the turn's tree, which our engine decides about
   * (protocol 15), and the session's inputs (protocol 22): a failed outcome, the call's own, when
   * one cannot be put in the sandbox.
   */
  const mounted = async (effect: HostEffect) =>
    effect.target?.kind === "sandbox" && executors.files
      ? ((await mountSkills(executors.files, channel, run, signal)) ??
        (await mountInputs(executors.files, channel, run, signal)))
      : undefined;

  /**
   * A sandbox `read` of a file the model reads as media, which our engine runs over
   * the run's sandbox files and the artifact seam: undefined for every other call.
   */
  const media = async (effect: HostEffect) => {
    const target = executors.files ? mediaReadOf(effect) : undefined;
    return target === undefined
      ? undefined
      : runMediaRead(effect, target, { channel, run, files: executors.files!, signal });
  };

  /** Runs a call of one of our engine's own tools. */
  const engineTool = (effect: HostEffect): Promise<unknown> => {
    if (isToolSearch(effect))
      return Promise.resolve(
        runToolSearch(effect, mcp?.deferredOf(effect.agent?.id) ?? [], engine.mcpTools),
      );
    if (isPlanTool(effect)) return runPlanTool(effect, { channel, run, signal });
    if (isConnectionTool(effect)) return Promise.resolve(runConnectionTool(effect));
    if (isAskTool(effect)) return Promise.resolve(runAskTool(effect));
    if (isFileTool(effect.toolName))
      return runFileTool(effect, {
        channel,
        run,
        ...(executors.files ? { files: executors.files } : {}),
        pageBytes: engine.artifactPageBytes,
        signal,
      });
    if (isSkillTool(effect.toolName))
      return runSkillTool(effect, {
        channel,
        run,
        // A skill only a person starts is served for the root's turn that names it, never a subagent.
        agent: withPersonStartedSkills(
          agentOf(run.start.manifest as AgentManifest, effect),
          effect.agent === undefined
            ? startedSkillsOf((run.start.checkpoint as { input?: unknown }).input)
            : undefined,
        ),
        readBytes: engine.skillReadBytes,
        sandboxed: run.start.agent?.sandbox !== undefined,
        signal,
      });
    return Promise.resolve({
      kind: "failed",
      code: "tool.unknown",
      message: `This harness runs no tool named '${effect.toolName ?? ""}'.`,
    });
  };

  const resolve = async (
    effect: HostEffect,
    keep?: (value: unknown) => void,
  ): Promise<EffectResolution> => {
    if (signal.aborted) throw signal.reason;
    const requestHash = effectRequestHash(effect);
    const known = recorded.get(effect.effectId);
    if (known) {
      if (known.requestHash !== requestHash)
        throw new HarnessApiError("effect_drift", "Effect identity request drift");
      // A replayed result took its share of its step's budget.
      budget.count(effect, known.outcome.value);
      return { status: "completed", outcome: known.outcome };
    }
    const answer = await ask("effect.intent", { runId, effect: intentOf(effect), requestHash });
    if (answer.status === "execute") return execute(effect, requestHash, answer.traceparent, keep);
    if (answer.status === "completed") budget.count(effect, answer.outcome.value);
    return answer;
  };

  return {
    resolveEffect: (effect) => resolve(effect),
  };
}

/** A program's call that failed. */
function failedCall(code: string, message: string): ProgramToolAnswer {
  return { error: { code, message } };
}

/** What a program gets of a tool's result: its output, or its failure. */
function answerOf(value: unknown): ProgramToolAnswer {
  const outcome = value as {
    kind?: unknown;
    output?: unknown;
    code?: unknown;
    message?: unknown;
  } | null;
  if (outcome?.kind === "failed")
    return failedCall(String(outcome.code ?? "tool.failed"), String(outcome.message ?? ""));
  return { output: outcome?.kind === "completed" ? outcome.output : value };
}

/** A tool result our engine could not make fit its step: the model sees why. */
function tooLarge(value: unknown) {
  return {
    kind: "failed",
    code: "tool.result-too-large",
    message: `The tool's result is ${jsonBytes(value)} bytes as shaped, more than one step's results may hold, and it could not be stored as an artifact.`,
  };
}

/** Answers that say the run is no longer this harness's to go on with. */
const LOST: ReadonlySet<string> = new Set(["ownership_lost", "run_not_held", "turn_cancelled"]);

/** Waits `ms`, or throws the reason as soon as `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** The agent of the turn's manifest an effect is for: the root, or an agent it uses as a tool. */
function agentOf(
  manifest: AgentManifest,
  effect: HostEffect,
): Pick<AgentManifest, "skills" | "engine" | "plugins"> {
  if (effect.agent === undefined) return manifest;
  return (
    delegatesOf(manifest).find((delegate) => delegate.manifest.id === effect.agent!.id)?.manifest ??
    {}
  );
}

/** What crosses for an effect: a model call's prompt stays here. */
function intentOf(effect: HostEffect): EffectIntent {
  if (effect.kind !== "model") return effect;
  const { input: _, ...intent } = effect;
  return intent;
}
