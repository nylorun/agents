---
"@nylorun/runtime": minor
"@nylorun/core": patch
---

The Runtime serves protocol 19: agents at `/v1/agents/{name}`, workspaces at `/v1/workspaces/{id}`, and sessions that name an agent version and a workspace, pin the version when they open, and run in a workspace whose sandbox follows them. A Host speaks one protocol; a client of another gets `426`.

- Agents are definitions at `/v1/agents/{name}`, with the routes agent manifests have at `/v1/agent-manifests`. A publish moves no session, and a delete is refused while a session runs a version.
- Workspaces at `/v1/workspaces`: create (`POST`, or `PUT` with an id), read, list by metadata, `keep` and state, change (`PATCH`), and delete with every session in it. Stop, reset, events, disk versions and secrets keep their routes under `/v1/workspaces/{id}`.
- `PUT /v1/sessions/{id}` takes `agent` (`name` or `name@n`) and an optional `workspace` (a workspace id, or a session id meaning its workspace). Without one, the session gets a workspace of its own with `keep: false`. The session pins its version when it opens and keeps it.
- A workspace's sandbox follows its sessions' versions. Sessions running at once need the same sandbox settings (`409 workspace_sandbox_mismatch` with a `fix`); with no turn running, the workspace is repointed and keeps `/workspace`.
- Session reads carry `agent`, `workspace` and `metadata`. `GET /v1/sessions` filters on them, and `DELETE /v1/sessions?metadata.<key>=<value>` deletes every match.
- Uploads and session outputs are in a workspace: `POST` and `GET /v1/artifacts` take `workspace`.
- core: the answer of `DELETE /v1/sessions?metadata.…` may name the sessions it left (`skipped`).
