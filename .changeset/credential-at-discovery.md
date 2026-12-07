---
"@nylorun/core": minor
"@nylorun/runtime": minor
---

A server that refuses a session's credential at discovery names it. A server that answers `401` before it lists its tools adds none, so the model never calls it and no `credential_rejected` error names the credential. Its `mcp.discovered` entry, still `outcome: "failed"` with the message `MCP server returned 401`, now carries the same `credential: { kind: "mcp", url, sent, reason?, vault? }` a call's `error.credential` would: the server's URL without its query string or fragment, whether one was sent, and the Host credential provider's `reason` and `vault` from its `404 not_found`, when it gave them. It travels through the gates service as a call's does, and an `sse` server's `401` names it too. Additive, and never a credential value. Core's `McpServerOutcomeSchema` gains the optional `credential` (`ToolCredentialSchema`).
