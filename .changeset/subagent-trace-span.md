---
"@nylorun/runtime": minor
---

A turn's trace has a span for each subagent's run (`invoke_agent <subagent>`), with the model it ran on, so a trace view can show the subagent and its model. `subagent.completed` carries `durationMs` and, for a subagent that names its own model, `model`.
