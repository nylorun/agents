---
"@nylorun/core": minor
"@nylorun/harness": minor
"@nylorun/runtime": minor
---

Improve prompt-cache prefix stability, compaction efficiency, harness concurrency safety, and trace observability:

- **Core (`@nylorun/core`)**: Register `context.injected`, `tool.validation_failed`, `reasoning.summary`, and `subagent.compaction` in `EVENT_CATALOG` (Harness API JSON Schema `v5.13.json`) and allow harnesses to claim `context.injected`, `tool.validation_failed`, and `subagent.compaction`.
- **Harness (`@nylorun/harness`)**:
  - Refresh pinned context synchronously at compaction boundaries, deduplicate compaction file references by `artifactId`, and cap the default compaction threshold at `175,000` tokens.
  - Anchor uploaded files inline inside user messages, tool text/notes inside tool results, tool media directly after their tool-results entry, and message context / pinned updates / person-started skill catalogs at their introducing turn while keeping system instructions and skill tool schemas invariant across turns.
  - Retain turn-scoped provider-metadata reasoning across warm turns until compaction or idle expiry.
  - Add opportunistic cold-cache garbage collection (`coldCacheGcMs`), batched Tier-1 observation masking (`maskThreshold`, `maskShare`, `maskKeepTurns`, `maskKeepToolSteps`, `maskMinToolChars`, `maskMinSavingsTokens`), and prefix-shared Tier-2 compaction with automatic standalone fallback.
  - Decouple `planReminder` from the core projection loop into `PromptTailHook` in `tools/plan.ts`, remove unused `tools/wake.ts`, cap default concurrent runs via `DEFAULT_MAX_RUNS` (`64`), add `harness.drain(waitMs?)`, cancel lease retry timers on close/drain/stop, abort runs immediately on lost lease renewal errors, and claim hosted trace events before turn settlement.
- **Runtime (`@nylorun/runtime`)**:
  - Default `piModel` prompt cache retention to `"long"` (`1h` extended retention).
  - Expose `engine.maxRuns` and new `engine.compaction.*` tuning keys, record `reasoning.summary` events after assistant steps containing reasoning blocks, snapshot active runs during WebSocket `detach()`, and update committed OpenAPI documents.
