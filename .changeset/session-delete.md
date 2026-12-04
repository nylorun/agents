---
"@nylorun/runtime": minor
"@nylorun/agents": minor
"@nylorun/core": patch
"@nylorun/studio": patch
---

Sessions can be deleted with their history (Host feature `session-delete`).

- `DELETE /v1/sessions/{id}` (`session.delete()` in `@nylorun/agents`) deletes the session, its events and items, turns, queued messages, commands and artifacts, and the sessions of flows it opened. The answer is `{ id, deleted, workspaceDeleted }`. The usage ledger keeps the session's model calls, a running turn refuses the delete (`409 session_busy`), and a caller acting for a person deletes only its own sessions. The Tenant's audit records `session.deleted`, and the Agent's stream records `agent.detached` with reason `delete`.
- Object store keys and session streams that a delete frees go through a new deletion outbox (`nylorun.deletions`, migration `0057_deletions`). They are deleted after the commit, and the Tenant sweep retries failures with backoff. Deleting an Agent, an artifact, a disk version or the Tenant's sessions no longer ignores a failed Object store delete.
