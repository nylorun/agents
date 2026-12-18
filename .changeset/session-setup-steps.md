---
"@nylorun/core": minor
"@nylorun/runtime": minor
"@nylorun/agents": minor
---

A session can give its sandbox its own setup steps (Host feature `session-setup-steps`): a command (`{ id, command, cwd?, timeout? }`) or definition files by hash (`{ id, files: { path, files } }`). Give them with `steps` when the session opens (`PUT /v1/sessions/{id}`, `createSession({ steps })`), or add more while it runs (`POST /v1/sessions/{id}/sandbox/steps`, `client.sandboxes.addSteps`). Each step runs once on each disk, tracked by its `id` in the disk's setup marker, after the input files and before the agent version's setup commands: a running computer runs added steps now, a stopped one at its next start. Steps never change: the same `id` again is a no-op when it is the same and `409 step_conflict` when it differs. Each run is a `sandbox.setup_completed` event whose steps carry their `id`, with the new reason `added` for steps added to a running computer; an added step that fails records its event and leaves the sandbox usable. `SandboxView.steps` lists them, and the Runtime limit `sessionSetupSteps` (default 50) caps them. Migration `0070_sandbox_steps` adds a `steps` column to sandboxes.
