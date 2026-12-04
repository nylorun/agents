---
"@nylorun/runtime": patch
---

The Session Store keeps Agents as workspaces (migration `0056_workspaces`), with no change to the Runtime API:

- `nylorun.agents` is renamed `nylorun.workspaces`, and `nylorun_streams.agent_events` `nylorun_streams.workspace_events` (`agent_id` is `workspace_id`). Constraints and indexes are renamed with them; row-level security and the vaults' foreign key follow. The stream relay's publication is unchanged.
- A workspace's `labels` column is `metadata`. New columns: `keep` (existing rows keep `true`) and `sandbox_agent`, the agent version its sandbox runs (filled from the manifest version an Agent runs). The `manifest_*` columns may be null.
- A session's body names its workspace (`workspaceId`, its Agent's id), indexed as `sessions.workspace_id`; a GIN index covers session `metadata`. Artifacts gain a nullable `workspace_id`.

Scripts and tools that query these tables by name need the new names.
