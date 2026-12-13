# Compaction of the transcript

Keeps a long conversation inside the model's context: cleans up expired inline files and turn-scoped reasoning once the prompt cache is cold (`mask.ts`), masks stale tool outputs in batches below the compaction threshold, and summarizes older history (sharing the parent KV cache prefix when safe, falling back to a standalone call) into one two-part compaction entry.

## Interface

- `CompactionConfig`, `compactionConfigOf(set?)`, `DEFAULT_COMPACTION_CONFIG` (`config.ts`): `threshold`, `coldCacheGcMs`, `maskThreshold`, `maskShare`, `maskKeepTurns`, `maskKeepToolSteps`, `maskMinToolChars`, `maskMinSavingsTokens`, `keepTokens`, `keepShare`, `reserveTokens`, `maxReserveTokens`, `maxReserveShare`, `clipChars`, `summaryOverheadTokens`, `imageTokens`, `fileBytesPerToken`, `fileTokensMax`, `minChunkTokens`, `minSummaryTokens`, `summaryShare`, `charsPerToken`.
- `estimateTokens`, `entryTokens` (`index.ts`): what a transcript, or one entry, takes in tokens (accounting for active cold-cache collapse and observation masking).
- `contextBudget`, `ContextBudget` (`index.ts`): the room a request has in the model's window.
- `compactionLimit` (`index.ts`): the token count past which a transcript is compacted.
- `findCut` (`index.ts`): where the kept tail starts.
- `compact(input)`, `CompactionInput`, `CompactionPrefix` (`index.ts`): compacts the transcript, sharing the warm parent prompt prefix when one chunk fits safely and falling back to a standalone call otherwise.
- `summaryPrompt(entry)` (`index.ts`): the prompt that summarizes a `TranscriptCompactionEntry`.
- `PromptGcState`, `maskedToolOutput`, `maskLimit`, `findMaskCutoff`, `planObservationMask`, `planColdCacheGc` (`mask.ts`): monotonic prompt cleanup planning.

## Rules

- The kept tail is at most `keepTokens` and at most `keepShare` of the context window (`config.ts`).
- Compaction starts at `threshold` (`175,000` by default) when that is lower than the window less the reply reserve; without `threshold`, only at the window's line (`config.ts`).
- Cold-cache cleanup runs at turn start when the idle gap exceeds `coldCacheGcMs` (`3,600,000` ms by default; `0` disables), advancing `promptGc.coldBefore` without busting a warm cache (`mask.ts`).
- Batched observation masking triggers once estimated tokens cross `maskLimit` (`maskThreshold` `125,000` or `maskShare` `0.72`), replacing completed tool outputs past `maskKeepTurns` (`2`) and `maskKeepToolSteps` (`6`) that exceed `maskMinToolChars` (`600`) when total savings meet `maskMinSavingsTokens` (`mask.ts`).
- Prefix-shared compaction appends the summary request directly after the cut prefix using two sections (`## Anchored Facts & Constraints` and `## Recent Progress & Next Steps`), falling back to a standalone `tools: []` call on overflow or empty/tool-only replies (`index.ts`).
- Compacted session file references are deduplicated by artifact id, keeping the highest version (`index.ts`).
- The reply reserve is `reserveTokens` when the model reports no output limit, held under `maxReserveTokens` and `maxReserveShare` of the window (`config.ts`).
- One summary call takes at least `minChunkTokens` of history, and a summary has at least `minSummaryTokens` and at most `summaryShare` of the reserve (`config.ts`).
- Tool inputs and results are clipped to `clipChars` in the standalone summarizer's input (`config.ts`).
- Estimation is `charsPerToken` characters a token, `imageTokens` an image and `fileBytesPerToken` bytes a token up to `fileTokensMax` for a file that is neither text nor an image (`config.ts`).

## Side effects

- A compaction's summary is a model call; the transcript records one `compaction` entry and the kept tail in place of the summarized history, never an assistant message, and a durable run journals successful root summary calls with `purpose: "summary"` (`index.ts`, `compact`; `../../run/durable.ts`).

## Verification

- Run: `npm test` from `harness/`
