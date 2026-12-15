import { HostSuspension } from "../host-suspension.js";
import type { ExecutionSnapshot, StepInput, StepRuntime } from "./runtime.js";
import type { DefinitionPart, TurnOutputContract } from "@nylorun/core/define";
import type { ModelCandidate, ModelConfigurationSnapshot } from "@nylorun/core/define";
import type { ObserveEvent, ObserveModelConfigurationSnapshot } from "@nylorun/core/define";
import type { InputEvent } from "@nylorun/core/define";
import type { ToolResult } from "@nylorun/core/define";
import { normalizeCandidate } from "../model/normalize.js";
import { HarnessError, isHarnessError, isModelFailureOutcome } from "@nylorun/core/define";
import { copyJson } from "@nylorun/core/define";
import type { ObserveEmit } from "../observe.js";
import { StepContext } from "./step-context.js";
import { liveFilesOf, projectModelCall, type PromptTailHook } from "../model/project.js";
import { fileLinesOf, representFiles } from "../model/files.js";
import { structuredAnswer } from "../model/json-answer.js";
import { resolveModelRequest } from "./resolve.js";
import { sealStep, type SealedStepOutput } from "./seal.js";
import { describeConfiguration } from "./describe.js";
import { ModelConfigurationDraft } from "./model-configuration.js";
import { createId } from "../../utils/ids.js";
export interface StepRunResult {
  readonly stepId: string;
  readonly candidate?: ModelCandidate;
  readonly output: SealedStepOutput;
  readonly requestedModelId?: string;
  readonly modelInvocationId?: string;
}

export async function runStep(input: {
  agent: StepRuntime;
  observe: ObserveEmit;
  state: ExecutionSnapshot;
  executionId: string;
  turnId: string;
  stepId: string;
  turnNumber: number;
  stepNumber: number;
  arrivals: readonly InputEvent[];
  toolResults: readonly ToolResult[];
  signal: AbortSignal;
  info?: unknown;
  output?: TurnOutputContract;
  maskMinToolChars?: number;
  promptTails?: readonly PromptTailHook[];
}): Promise<StepRunResult> {
  let requestedModelId: string | undefined;
  let modelInvocationId: string | undefined;
  const stepInput = Object.freeze({
    executionId: input.executionId,
    turnId: input.turnId,
    stepId: input.stepId,
    turnNumber: input.turnNumber,
    stepNumber: input.stepNumber,
    info: input.info,
    arrivals: Object.freeze([...input.arrivals]),
    toolResults: Object.freeze([...input.toolResults]),
    transcript: Object.freeze([...input.state.transcript]),
    ...(input.state.pinned ? { pinned: Object.freeze([...input.state.pinned]) } : {}),
    ...(input.state.promptGc ? { promptGc: input.state.promptGc } : {}),
  });
  const configuration = new ModelConfigurationDraft();
  const context = new StepContext(stepInput, configuration);
  input.observe(() => ({
    type: "step.started",
    turnId: input.turnId,
    stepId: input.stepId,
    turnNumber: input.turnNumber,
    stepNumber: input.stepNumber,
    attributes: snapshotStepStart(stepInput),
  }));
  /** Seal the step's configuration and call the model; a failure ends the step as a tripwire. */
  const invokeModel = async (): Promise<void> => {
    input.signal.throwIfAborted();
    if (context.currentTripwire) return;

    try {
      const selected = configuration.snapshot();
      for (const tool of selected.tools) input.agent.registry.reference(tool);
      context.sealConfiguration(selected);
    } catch (error) {
      if (error instanceof HostSuspension) throw error;
      const message = error instanceof Error ? error.message : String(error);
      context.tripwire({
        code: isHarnessError(error) ? error.code : "configuration.invalid",
        message,
      });
      return;
    }
    const request = resolveModelRequest({
      context,
      arrivals: input.arrivals,
      toolResults: input.toolResults,
      output: input.output,
    });
    requestedModelId = request.model?.id;
    // How each file of the turn reaches the model is ours to decide (protocol 15): text is read
    // and inlined here, the rest goes as its reference or a note.
    const readable = fileLinesOf(input.agent.files);
    const files = await representFiles(
      liveFilesOf(request, readable, { promptGc: input.state.promptGc }),
      input.agent.files,
      input.signal,
    );
    const tailTexts: string[] = [];
    for (const hook of input.promptTails ?? []) {
      const text = hook(request);
      if (text) {
        tailTexts.push(text);
        input.observe(() => ({
          type: "context.injected",
          turnId: input.turnId,
          stepId: input.stepId,
          kind: "plan_reminder",
          bytes: new TextEncoder().encode(text).byteLength,
          summary: text.slice(0, 160),
        }));
      }
    }
    const call = projectModelCall(request, files, readable, {
      promptGc: input.state.promptGc,
      ...(input.maskMinToolChars === undefined ? {} : { maskMinToolChars: input.maskMinToolChars }),
      ...(tailTexts.length ? { promptTails: tailTexts.map((text) => () => text) } : {}),
    });
    const invocationId = createId("invocation");
    modelInvocationId = invocationId;
    input.observe(() => ({
      type: "model.requested",
      invocationId,
      turnId: input.turnId,
      stepId: input.stepId,
      ...(request.model?.id === undefined ? {} : { requestedModelId: request.model.id }),
      attributes: Object.freeze({
        call,
        configuration: snapshotConfiguration(request.configuration),
        context: copyJson(request.context),
      }),
    }));
    try {
      let prepared = false;
      const outcome = await input.agent.invoke(call, {
        request,
        invocationId,
        signal: input.signal,
        reportPreparedCall(value) {
          if (prepared)
            throw new HarnessError(
              "model.adapter-invalid-options",
              "Model adapter may report only one prepared call per invocation",
            );
          if (typeof value.adapter !== "string" || value.adapter === "")
            throw new HarnessError(
              "model.adapter-invalid-options",
              "Prepared model call adapter must be a non-empty string",
            );
          prepared = true;
          const reported = Object.freeze({ adapter: value.adapter, call: copyJson(value.call) });
          input.observe(() => ({
            type: "model.prepared",
            invocationId,
            turnId: input.turnId,
            stepId: input.stepId,
            ...(request.model?.id === undefined ? {} : { requestedModelId: request.model.id }),
            attributes: reported,
          }));
        },
      });
      if (input.signal.aborted) throw input.signal.reason;
      // A provider failure the adapter classified ends the step with `model.<code>`.
      if (isModelFailureOutcome(outcome))
        throw new HarnessError(`model.${outcome.code}`, outcome.message, {
          details: {
            retryable: outcome.retryable,
            ...(outcome.retryAfterMs === undefined ? {} : { retryAfterMs: outcome.retryAfterMs }),
          },
        });
      // With an output schema, the final answer's text is read as JSON here (protocol 15). An
      // answer that is not JSON stays in the transcript, as evidence, and fails the step.
      const candidate = normalizeCandidate(outcome);
      let answer: ModelCandidate;
      try {
        answer = structuredAnswer(candidate, request.outputSchema);
      } catch (error) {
        context.mintFromModel(candidate);
        throw error;
      }
      context.mintFromModel(answer);
      if (!context.currentCandidate)
        throw new HarnessError("model.candidate-missing", "Model candidate missing after mint");
    } catch (error) {
      if (error instanceof HostSuspension) throw error;
      if (input.signal.aborted) throw input.signal.reason;
      context.tripwire({
        code: isHarnessError(error) ? error.code : "model.failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };
  configureParts(input.agent.parts, configuration, context);
  await invokeModel();
  const output = sealStep(context, input.output);
  const candidate = output.kind === "tools" ? output.plan.candidate : context.currentCandidate;
  return Object.freeze({
    stepId: input.stepId,
    ...(candidate ? { candidate } : {}),
    ...(requestedModelId === undefined ? {} : { requestedModelId }),
    output,
    ...(modelInvocationId ? { modelInvocationId } : {}),
  });
}

function snapshotStepStart(
  input: StepInput,
): Extract<ObserveEvent, { type: "step.started" }>["attributes"] {
  return Object.freeze({
    arrivals: copyJson(input.arrivals),
    toolResults: copyJson(input.toolResults),
    transcript: input.transcript,
  });
}

function snapshotConfiguration(
  configuration: ModelConfigurationSnapshot,
): ObserveModelConfigurationSnapshot {
  return copyJson(configuration);
}

/** Snapshot the parts' model configuration without executing a step (e.g. prefix-shared compaction). */
export function describePartsConfiguration(
  parts: readonly DefinitionPart[],
): ModelConfigurationSnapshot {
  const draft = new ModelConfigurationDraft();
  parts.forEach((part, order) => {
    const tools = [...(part.tools ?? []), ...(part.sessionTools ?? [])];
    const instructions = [...(part.instructions ?? []), ...(part.sessionInstructions ?? [])];
    if (tools.length) draft.setTools(part.id, order, part.id, tools);
    if (instructions.length) draft.setInstructions(part.id, order, part.id, instructions);
  });
  return describeConfiguration(draft.snapshot());
}

/**
 * Offer each part's tools and instructions to the model, in part order. A part whose tools or
 * text the configuration refuses ends the step with that error.
 */
function configureParts(
  parts: readonly DefinitionPart[],
  configuration: ModelConfigurationDraft,
  context: StepContext,
): void {
  parts.forEach((part, order) => {
    const tools = [...(part.tools ?? []), ...(part.sessionTools ?? [])];
    const instructions = [...(part.instructions ?? []), ...(part.sessionInstructions ?? [])];
    try {
      if (tools.length) configuration.setTools(part.id, order, part.id, tools);
      if (instructions.length) configuration.setInstructions(part.id, order, part.id, instructions);
    } catch (cause) {
      context.tripwire({
        code: isHarnessError(cause) ? cause.code : "tool.invalid-schema",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  });
}
