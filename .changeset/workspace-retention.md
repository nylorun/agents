---
"@nylorun/runtime": minor
"@nylorun/core": minor
---

Operators can set a retention for unkept workspaces: `PUT /v1/tenant/sandbox` takes `lifecycle.deleteAfter`, and the setting is off by default.

- The Tenant sweep deletes an Agent made with `keep: false` once it has gone that long unused. Its sessions and their history, its vault and its disk go with it.
- An Agent with `keep: true`, the default, is never deleted by retention.
- `PUT /v1/agents/{id}` takes `keep`, both when it creates an Agent and on an existing one.
- `GET /v1/tenant/sandbox` reports `effective.lifecycle.deleteAfter` when it is set.
- A manifest's own `runtime.lifecycle.deleteAfter` works as before.
