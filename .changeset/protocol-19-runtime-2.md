---
"@nylorun/runtime": minor
"@nylorun/core": minor
---

Protocol 19, behind `NYLORUN_RUNTIME_PROTOCOL=19` (the default stays 18, and protocol 18 is unchanged):

- A2A and AG-UI name an agent (`name`, or `name@n`): each context or thread opens a session on it in a workspace of its own, unless its first message names one (A2A `message.metadata.workspace`, AG-UI `forwardedProps.nylorun.session.workspace`).
- Scopes: `agents:read` and `agents:publish` for agents, `workspaces:read` and `workspaces:write` for workspaces; `agents:write` and `agent-manifests:write` are refused with their new names.
- The identity file's `agents` names agents and `workspaces` holds the workspace grants; a protocol 18 file is refused at boot. A token caller reaches the workspaces whose owner guard is its subject, such as the one its session made for itself. `GET /v1/me` reports both grants.
- Workspace events (`workspace.*`, with `workspace.created` and `workspace.repointed`) on `GET /v1/workspaces/{id}/events` and `GET /v1/tenant/workspace-events`.
- Management API: reset `sessions`, `workspaces` or `all`; credential coverage of `{agent, workspace}`; MCP preview with `workspace`; the Tenant status lists `workspaces`.
- Deleting an agent a session pins is `409 agent_in_use`.
- core: the protocol 19 scopes (`SUBJECT_SCOPES_19`, `TOKEN_SCOPES_19`), `parseSubjectHeaders(subject, scopes, 19)`, agent name grants, and the schemas of these answers and requests.
