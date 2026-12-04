---
"@nylorun/runtime": patch
---

A `{ "value": "…" }` secret written to a workspace before its first session now fills the secret slot of its name once a session binds the workspace to an agent version: it takes the slot's type and binding (a `bearer` token for the slot's URL, say), sealed. It used to stay a plain `environment_variable`, so the documented order (create the workspace, write the secret, open a session) gave the MCP server no credential.
