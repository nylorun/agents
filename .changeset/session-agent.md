---
"@nylorun/core": minor
"@nylorun/harness": minor
"@nylorun/runtime": minor
---

A session can move to another version of its agent (Host feature `session-agent`):
`PUT /v1/sessions/{id}/agent` with `{ agent: "name@n" }` asks for it, and the move waits for the
session's next turn to start. That turn runs the new version after our harness summarizes the
history before it (`context.compacted` `trigger: "agent_changed"`, Harness API `turn.start.compact`),
and `session.agent_changed` records the move. The session view's `nextAgent` names a move while it
waits; its current version clears it. A turn whose workspace sandbox is held on other settings, or
whose message asks for a variant the new version doesn't allow, keeps the old version
(`turn.version_kept`, new reason `sandbox_busy`). `turn.started` names the version each turn runs.
