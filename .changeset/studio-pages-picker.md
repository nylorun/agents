---
"@nylorun/studio": patch
"@nylorun/agents": patch
---

Studio's agents, workspaces and new-session picker for protocol 19. **New session** (atop the sidebar, and on the sessions list, an agent's version, a workspace or a session) picks the agent and its version (the latest by default), where the session runs (a workspace of its own, an existing workspace, or an earlier session's) and its metadata; a refusal such as `409 workspace_sandbox_mismatch` shows with its fix. An agent's page lists the sessions on each version. A workspace's page shows whether it is kept and, if not, its `deleteAt`, keeps or stops keeping it, names how many sessions its delete takes with it, and lists its files (its sessions' and its uploads) in a Files tab; the workspaces list filters on `?keep=`.

`@nylorun/agents`: `artifacts.list({ workspace })` and `artifacts.page({ workspace })` read one workspace's artifacts, and `artifacts.upload(…, { workspace })` uploads into one (protocol 19).
