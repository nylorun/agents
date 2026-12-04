---
"@nylorun/core": minor
"@nylorun/runtime": minor
---

Protocols 16–18 are removed: a Host serves protocol 19 only, and a protocol 16–18 client gets `426`.

- `@nylorun/core/compatibility` drops `HOST_PROTOCOL_18`, `PROTOCOL_18_FEATURES`, `HOST_PROTOCOL_19` and `PROTOCOL_19_FEATURES`: `HOST_PROTOCOL` and `PROTOCOL_FEATURES` are protocol 19's. The optional Host features `agent-triggers`, `api-triggers` and `computer-move` are gone.
- The Runtime no longer reads `NYLORUN_RUNTIME_PROTOCOL`, and `startEphemeralRuntime` takes no `protocol`. The protocol 16–18 routes are gone: `/v1/agent-manifests`, Agents at `/v1/agents/{id}` (with their moves, `restart` and `fork`), `/v1/agents/{id}/triggers`, `/runs` and `/memories`, `/v1/webhooks/{id}`, `/v1/runs/stream` and `/v1/tenant/agent-events`. The OpenAPI snapshots `openapi-18.json` and `management-openapi-18.json` are gone.
- A session keeps the version it opened on: no turn re-pins it. A session opened before on a version that uses memory, triggers or `selfWake` keeps its history, and its next turn is refused with `409 builtin_unavailable`.
- Migration `0058_protocol_19_cleanup` drops the columns a workspace kept of the Agent it was (its manifest, tracking or pinned reference, move target, failed version, start check and fork source). The memory and trigger tables stay.
- `tenant.upgradeIdleMs` and `tenant.upgradeStartMs` are no longer Host tuning keys.
- Fix: a secret written as `{ "value": "…" }` to a workspace whose sandbox runs no version with secret slots (a new workspace, say) is an `environment_variable`, where it was `400`.
- Fix: opening a session in a workspace guarded for another owner, acting for a subject, answers the same `404 workspace_not_found` as a workspace that is not there.
