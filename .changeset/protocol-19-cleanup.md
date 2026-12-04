---
"@nylorun/core": minor
"@nylorun/runtime": minor
"@nylorun/agents": patch
"@nylorun/admin": patch
"nylorun": patch
"@nylorun/harness": patch
---

Protocol 19 drops the names protocols 16–18 left behind. See "Protocol 16–18 removed" in `docs/upgrading/migration.md`.

- `@nylorun/core/contracts`: the Agent instance schemas (`AgentViewSchema`, `PutAgentRequestSchema`, `ListAgentsResponseSchema`, `AgentPageSchema`, `DeleteAgentResponseSchema`, `ForkAgent*`, `AgentForkPlanSchema`, `AgentMovePlanSchema`, `RestartAgentRequestSchema`, `PutAgentDryRunResponseSchema`) and the trigger route schemas (`TriggerViewSchema`, `TriggerListSchema`, `TriggerPutSchema`, `TriggerRunSchema`, `TriggerRunPageSchema`, `TenantRunSchema`, `TenantRunEventSchema`, `WebhookSecretResponseSchema`, `WebhookAcceptedResponseSchema`, `RunTriggerResponseSchema`, `TRIGGER_ORIGINS`, `TRIGGER_RUN_STATUSES`) are gone. The protocol 19 schemas lose their `V19` suffix and replace protocol 18's: `PutSessionRequestSchema`, `SessionViewSchema`, `SessionSummarySchema`, `ListSessionsResponseSchema`, `SessionListItemSchema`, `SessionPageSchema`, `MeResponseSchema`, `ResetTenantRequestSchema`, `CredentialCoverageRequestSchema`, `CredentialCoverageSchema` (with `CoverageCredentialSchema` and `CredentialCoverageEntrySchema`), `TenantStatusSchema` and `McpPreviewRequestSchema` (`workspace` in place of `agentId`). So do the scopes: `SUBJECT_SCOPES`, `TOKEN_SCOPES`, `ISSUER_SCOPES`, `CALLER_SCOPES` and `RENAMED_SCOPES` are protocol 19's, and `parseSubjectHeaders(subject, scopes)` takes no protocol.
- `@nylorun/core/compatibility`: the error codes `agent_busy`, `agent_lost`, `agent_unavailable`, `agent_owner_mismatch`, `agent_not_granted`, `agent_fixed_field`, `manifest_not_found`, `manifest_in_use`, `trigger_expired`, `trigger_paused` and `memory_conflict` are gone, and `agent_in_use` is listed.
- `@nylorun/runtime`: a workspace's refusals say workspace (`workspace_busy`, `workspace_lost`, `workspace_unavailable`, `workspace_owner_mismatch`, `workspace_not_granted`), and a missing agent or version is `404 agent_not_found` or `agent_version_not_found`. `sandboxes:write` and `environments:write`, in `Nylorun-Scopes` or an identity file, are refused naming `workspaces:write` (they named `agents:write`, itself refused). The OpenAPI components lose their `V19` suffix (`SessionView`, `PutSessionRequest`, `ListSessionsResponse`, `SessionPage`, `MeResponse`, `ResetTenantRequest`, `CredentialCoverageRequest`, `CredentialCoverage`, `TenantStatus`, `McpPreviewRequest`).
- Fix (`@nylorun/runtime`): a session on a version with no sandbox (`kind: none`) points a workspace with no sandbox at its version, so the version's secret slots apply there: a `{ "value": "…" }` write takes the slot's type and URL, and the MCP server gets the credential. It was written as a plain variable and never sent. A workspace with a pod is left as it is.
- `nylorun`: `--scopes` takes protocol 19's scopes, and `nylorun export` tells a missing agent from a version saved as JSON by the new codes.
- `@nylorun/harness`: `HOST_CONTRACT.md` describes protocol 19.
