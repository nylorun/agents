---
"@nylorun/core": minor
---

`@nylorun/core/contracts` and `@nylorun/core/compatibility` add the contracts of protocol 19 (agents, sessions and workspaces).

- Workspaces: `WorkspaceIdSchema`, `isWorkspaceId`, `workspaceGranted`, `WorkspaceMetadataSchema`, `PutWorkspaceRequestSchema` (`metadata`, `keep`, `owner`, `from`, `idempotencyKey`), `PatchWorkspaceRequestSchema`, `WorkspaceViewSchema` (with `keep`, `kind`, `sandbox`, `sandboxAgent` and `deleteAt`, and no manifest), `ListWorkspacesResponseSchema`, `WorkspacePageSchema`, `DeleteWorkspaceResponseSchema`, and the workspace events (`WORKSPACE_EVENT_TYPES`, `WORKSPACE_EVENT_PAYLOADS`, `WorkspaceEventSchema`, including `workspace.repointed`). `newWorkspaceId()` makes `ws_` ids.
- Sessions that name an agent and version and a workspace: `AgentVersionRefSchema` and `parseAgentRef` (`name` or `name@n`), `PutSessionRequestSchema` (`agent`, `workspace`, `metadata`, optional `ownerUserId`), `SessionViewSchema`, `SessionSummarySchema`, `ListSessionsResponseSchema`, `SessionPageSchema`, and the delete answers `DeleteSessionResponseSchema` and `DeleteSessionsResponseSchema`.
- The protocol 19 features `workspaces` and `session-pinned`, in place of `agents`.
- Error codes `workspace_sandbox_mismatch`, `workspace_busy`, `workspace_lost`, `workspace_unavailable`, `workspace_owner_mismatch`, `workspace_not_granted`, `workspace_not_found`, `agent_not_found`, `agent_version_not_found` and `builtin_unavailable`.
- `RejectedResponseSchema` takes optional `fix` (what to do) and `docs` (a URL).
