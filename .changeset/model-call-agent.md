---
"@nylorun/core": minor
"@nylorun/runtime": minor
---

Model calls name the subagent that made them. The Model Gate's call body may carry `agent` (Harness API 6.3), which the Runtime's harness sends for a subagent's calls; the usage ledger records it (`model_usage.agent_path`, migration 0067) when the session's version has that subagent, and `ModelCall.agent` (`{id, path}`, null for the agent's own calls) reads it back. `manifestName`, budgets and usage by agent are unchanged: a subagent's calls still count as its agent's.
