import { isText, modelInputOf } from "@nylorun/core/contracts";
import {
  mediaReferenceOf,
  type JsonValue,
  type ToolResult,
  type TranscriptEntry,
} from "@nylorun/core/define";
import { fileKeyOf, fileView, type FilePart, type FileViewContext } from "../model/files.js";
import type { CompactionConfig } from "./config.js";

/** Monotonic boundary indices recording cold-cache cleanup and batched observation masking. */
export interface PromptGcState {
  readonly coldBefore?: number;
  readonly coldAppliedAt?: number;
  readonly coldSavedTokens?: number;
  readonly maskedBefore?: number;
  readonly maskedAppliedAt?: number;
  readonly maskedSavedTokens?: number;
}

export interface MaskedToolOutput {
  readonly masked: boolean;
  readonly output: JsonValue;
  readonly savedChars: number;
}

function hasArtifactReference(result: Extract<ToolResult, { kind: "completed" }>): boolean {
  if ((result.files?.length ?? 0) > 0) return true;
  const output = result.output;
  if (!output || typeof output !== "object" || Array.isArray(output)) return false;
  // `fileId` since protocol 22; `artifactId` in transcripts from before.
  const record = output as Record<string, unknown>;
  return typeof record.fileId === "string" || typeof record.artifactId === "string";
}

/** Deterministic replacement stub for an old completed tool output that exceeded `minChars`. */
export function maskedToolOutput(result: ToolResult, minChars = 600): MaskedToolOutput {
  if (result.kind !== "completed") {
    return {
      masked: false,
      output: result.kind === "denied" ? result.reason : result.message,
      savedChars: 0,
    };
  }
  const serialized = JSON.stringify(result.output ?? null);
  const origChars = serialized.length;
  if (origChars < minChars) {
    return { masked: false, output: result.output, savedChars: 0 };
  }
  const preserved = hasArtifactReference(result)
    ? "; artifact reference preserved"
    : " to save context";
  const stub = `[Observation masked: tool ${result.toolName} output (${origChars} chars) cleared${preserved}]`;
  const savedChars = Math.max(0, serialized.length - JSON.stringify(stub).length);
  if (savedChars === 0) {
    return { masked: false, output: result.output, savedChars: 0 };
  }
  return { masked: true, output: stub, savedChars };
}

/** Token watermark below compaction `limit` at which batched observation masking triggers. */
export function maskLimit(
  limit: number | undefined,
  config: Pick<CompactionConfig, "maskThreshold" | "maskShare">,
): number | undefined {
  if (limit === undefined) return undefined;
  const byThreshold =
    config.maskThreshold !== undefined && config.maskThreshold > 0
      ? config.maskThreshold
      : undefined;
  const byShare =
    config.maskShare > 0 && config.maskShare < 1 ? Math.floor(limit * config.maskShare) : undefined;
  if (byThreshold === undefined && byShare === undefined) return undefined;
  const target =
    byThreshold !== undefined && byShare !== undefined
      ? Math.min(byThreshold, byShare)
      : (byThreshold ?? byShare)!;
  return target < limit ? target : undefined;
}

/**
 * Earliest transcript index protected from observation masking: keeps any leading compaction
 * entry untouched, protects the most recent `maskKeepTurns` prior turns (plus the active turn),
 * and protects the most recent `maskKeepToolSteps` tool-result entries.
 */
export function findMaskCutoff(
  transcript: readonly TranscriptEntry[],
  turnId: string,
  config: Pick<CompactionConfig, "maskKeepTurns" | "maskKeepToolSteps">,
): number {
  const first = transcript[0]?.kind === "compaction" ? 1 : 0;
  const turns: string[] = [];
  const seenTurns = new Set<string>();
  for (let i = first; i < transcript.length; i++) {
    const tid = transcript[i]!.turnId;
    if (!seenTurns.has(tid)) {
      seenTurns.add(tid);
      turns.push(tid);
    }
  }
  if (!seenTurns.has(turnId)) turns.push(turnId);
  const keepCount = Math.max(1, config.maskKeepTurns + 1);
  let turnCutoff = first;
  if (turns.length > keepCount) {
    const oldestProtected = turns[turns.length - keepCount]!;
    const idx = transcript.findIndex((entry, i) => i >= first && entry.turnId === oldestProtected);
    turnCutoff = idx === -1 ? transcript.length : idx;
  }

  const toolResultIndices: number[] = [];
  for (let i = first; i < transcript.length; i++) {
    if (transcript[i]!.kind === "tool-results") toolResultIndices.push(i);
  }
  let stepCutoff = first;
  if (toolResultIndices.length > config.maskKeepToolSteps) {
    stepCutoff = toolResultIndices[toolResultIndices.length - config.maskKeepToolSteps]!;
  }
  return Math.max(first, turnCutoff, stepCutoff);
}

/** Plan a single batched observation-mask advance when eligible dumps yield sufficient savings. */
export function planObservationMask(
  transcript: readonly TranscriptEntry[],
  turnId: string,
  prevMaskedBefore: number | undefined,
  limit: number,
  config: Pick<
    CompactionConfig,
    | "maskKeepTurns"
    | "maskKeepToolSteps"
    | "maskMinToolChars"
    | "maskMinSavingsTokens"
    | "charsPerToken"
  >,
): Pick<PromptGcState, "maskedBefore" | "maskedAppliedAt" | "maskedSavedTokens"> | undefined {
  const first = transcript[0]?.kind === "compaction" ? 1 : 0;
  const start = Math.max(first, prevMaskedBefore ?? 0);
  const cut = findMaskCutoff(transcript, turnId, config);
  if (cut <= start) return undefined;

  let savedChars = 0;
  for (let i = start; i < cut; i++) {
    const entry = transcript[i]!;
    if (entry.kind !== "tool-results") continue;
    for (const result of entry.results) {
      if (result.kind !== "completed") continue;
      savedChars += maskedToolOutput(result, config.maskMinToolChars).savedChars;
    }
  }
  const savedTokens = Math.floor(savedChars / config.charsPerToken);
  const minSavings = Math.max(250, Math.min(config.maskMinSavingsTokens, Math.floor(limit * 0.15)));
  if (savedTokens < minSavings) return undefined;
  return {
    maskedBefore: cut,
    maskedAppliedAt: transcript.length,
    maskedSavedTokens: savedTokens,
  };
}

function filePartsOfEntry(entry: TranscriptEntry): readonly FilePart[] {
  if (entry.kind === "input") {
    const event = entry.event;
    if (
      (event.kind !== "user-message" && event.kind !== "interrupt") ||
      !("content" in event) ||
      !event.content
    )
      return [];
    return event.content.filter((part) => part.type === "media");
  }
  if (entry.kind === "tool-results") {
    return entry.results.flatMap((result) =>
      result.kind === "completed" && result.files ? result.files : [],
    );
  }
  return [];
}

function isTurnScopedReasoning(block: {
  readonly type: string;
  readonly providerMetadata?: unknown;
}): block is {
  readonly type: "reasoning";
  readonly text: string;
  readonly providerMetadata?: { readonly replay?: unknown };
} {
  return (
    block.type === "reasoning" &&
    typeof (block.providerMetadata as { replay?: unknown } | undefined)?.replay === "string" &&
    (block.providerMetadata as { replay?: unknown }).replay === "turn"
  );
}

/**
 * Plan opportunistic cold-cache cleanup over entries `[prevColdBefore..transcript.length)`.
 * Collapses inline files and drops turn-scoped reasoning only after cache expiry has already passed.
 */
export function planColdCacheGc(
  transcript: readonly TranscriptEntry[],
  files: FileViewContext | undefined,
  prevColdBefore: number | undefined,
  config: Pick<
    CompactionConfig,
    "charsPerToken" | "imageTokens" | "fileBytesPerToken" | "fileTokensMax"
  >,
): Pick<PromptGcState, "coldBefore" | "coldAppliedAt" | "coldSavedTokens"> | undefined {
  const start = Math.max(0, prevColdBefore ?? 0);
  if (start >= transcript.length) return undefined;

  const seen = new Set<string>();
  let hasCollapsible = false;
  let savedTokens = 0;

  for (let i = start; i < transcript.length; i++) {
    const entry = transcript[i]!;
    for (const part of filePartsOfEntry(entry)) {
      hasCollapsible = true;
      const key = fileKeyOf(part);
      if (seen.has(key)) continue;
      seen.add(key);
      const size = mediaReferenceOf(part.reference)?.size ?? 0;
      if (files && fileView(part, files.model, files.limits).kind === "note") continue;
      if (isText(part.mediaType)) savedTokens += Math.ceil(size / config.charsPerToken);
      else if (modelInputOf(part.mediaType) === "image") savedTokens += config.imageTokens;
      else
        savedTokens += Math.min(Math.ceil(size / config.fileBytesPerToken), config.fileTokensMax);
    }
    if (entry.kind === "candidate") {
      for (const block of entry.candidate.output) {
        if (isTurnScopedReasoning(block)) {
          hasCollapsible = true;
          savedTokens += Math.ceil(block.text.length / config.charsPerToken);
        }
      }
    }
  }
  if (!hasCollapsible) return undefined;
  return {
    coldBefore: transcript.length,
    coldAppliedAt: transcript.length,
    coldSavedTokens: savedTokens,
  };
}
