---
"@nylorun/harness": patch
---

The plan reminder fires for an agent that takes the Runtime's plugins: it matched only `update_plan`, and such an agent calls `nylorun__update_plan`, so it was never reminded of its plan. The reminder names the tool as the model sees it.
