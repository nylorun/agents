---
"@nylorun/core": minor
"@nylorun/harness": minor
"@nylorun/runtime": minor
"@nylorun/agents": minor
---

A subagent may run on its own model (Host feature `subagent-model`): `model: <provider>/<model>` in a subagent's `AGENT.md` or `agents/<name>.md`, `.model()` on it in code, or `model` on an agent used as a tool in an agent manifest v7. Its calls use that model while the Tenant has the provider connected and its catalog lists the model; otherwise it runs on the agent's model. `subagent.started` carries `model` (`source: "subagent"`, or `source: "inherit"` with the `reason` and the model `requested`). A session's own model or role changes only the agent's model. Claude Code's `inherit` is the same as leaving `model` out, and its `sonnet`, `opus` and `haiku` are noted (`host_key`) and ignored.

The builder gains `.model()`, which names the agent's model as `model:` in `AGENT.md` does.

`turn.start.agentModels` (Harness API 6.2), sent only to the Runtime's own harness, names each such subagent's model by path; its calls name it as `model.id`, which the Model Gate takes only for a model the session's version names for a subagent. The schema revisions are agent manifest v8.10 and v9.3, harness manifest v1.10 and Harness API v6.2.
