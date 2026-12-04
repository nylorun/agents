---
"@nylorun/core": minor
"@nylorun/runtime": minor
"@nylorun/agents": minor
"nylorun": minor
---

The Runtime no longer saves new versions that use the memory or triggers built-ins. No protocol change: versions saved before still read and run, with their memory, triggers and wakes.

- `PUT /v1/agent-manifests/{name}` answers `400 builtin_unavailable` for a manifest with `harness.memory`, `harness.engine.triggers`, `runtime.triggers` or `runtime.selfWake: true`, which is also what an agent manifest v9 or a folder that lists `nylorun-memory` or `nylorun-triggers` lowers to. `details.fields` names them, and the refusal's new `fix` says what to remove. A dry run lists it among its errors.
- `@nylorun/core/define`: `removedBuiltinRefusal(manifest)` and `BUILTIN_UNAVAILABLE`. Folders that use them still compile.
- `@nylorun/agents`: `agentManifests.save` and `saveFolder` refuse such a manifest before sending anything; `plan` and `planFolder` send it, and the Runtime lists the refusal. `nylorun apply` refuses it the same way.
- A Runtime refusal may carry `fix`, what to do about it.

To keep saving an agent, remove its memory, triggers and `selfWake` (or `nylorun-memory` and `nylorun-triggers`), then save it again.
