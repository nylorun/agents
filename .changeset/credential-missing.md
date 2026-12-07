---
"@nylorun/core": minor
"@nylorun/runtime": minor
---

A call that fails for want of a credential names it. `tool.completed`'s `error` with code `credential_rejected` gains `credential: { kind: "mcp", url, sent, reason?, vault? }`: the MCP server's URL as its credential was looked up, whether one was sent, and, when the Host's credential provider had none, the `reason` (`none`, `needs_sign_in` or `needs_value`) and `vault` its `404 not_found` gave, passed on as they are. A new `runtime` event, `credential.missing` (`{ kind: "variable", name, host, reason?, vault?, plugin?, skill? }`), is written by egress-gate when a sandbox's request to a host a session's provider variable may be set on goes without it since the provider had no value, once per turn, variable and host. Both are additive, and neither ever carries a credential value. Core exports `ToolCredentialSchema`, `CredentialMissingPayloadSchema` and `CREDENTIAL_MISSING_REASONS`.
