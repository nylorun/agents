---
"@nylorun/core": minor
"@nylorun/runtime": minor
"nylorun": patch
---

Improve Agent Channels interoperability and ergonomics across MCP, A2A, AG-UI, and sandbox manifests:

- **AG-UI**: Omit legacy `result` on `RUN_FINISHED` when `outcome` is set to preserve strict schema mutual exclusivity, and emit `CUSTOM` `nylorun.file` events for user-visible file and folder artifacts written during a turn.
- **MCP**: Add `cancel_run`, include `files` on run results, prepend the agent's description to `run_agent`, validate agent existence (`404`) on `initialize` and `tools/list`, set `capabilities.tools.listChanged` to `false`, accept `application/json` and omitted `Accept` headers for stateless JSON callers while returning `406` on incompatible types, map missing run errors to `"Run not found"`, and answer `GET`/`DELETE` with `405` (`Allow: POST`).
- **A2A**: Serve `GET /v1/a2a/agents/{agentId}/.well-known/agent-card.json` alongside `/card`, and wait for the committed `turn.cancelled` event to reach the session stream before returning `CancelTask` responses.
- **Manifest `runtime.env` & Helm chart**: Support plain `runtime.env` variables in agent manifests (`agent-manifest/v8.12`, `v9.5`, `runtime-manifest/v1.3`, `agent-folder/v1/runtime.3`, `agent-plugin-runtime.2`) through to sandbox recipes, and add `a2a.push.*` configuration to `charts/nylorun-runtime` to configure `NYLORUN_A2A_PUSH_SECRET` and `NYLORUN_A2A_PUSH_ALLOW_HOSTS`.
