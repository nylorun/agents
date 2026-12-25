# Changelog

## 0.43.12-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.52.1-beta
  - @nylorun/admin@0.27.12-beta

## 0.43.11-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [2765264]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.52.0-beta
  - @nylorun/admin@0.27.11-beta

## 0.43.10-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.51.2-beta
  - @nylorun/admin@0.27.10-beta

## 0.43.9-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.51.1-beta
  - @nylorun/admin@0.27.9-beta

## 0.43.8-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [78e8e4e]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.51.0-beta
  - @nylorun/admin@0.27.8-beta

## 0.43.7-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.50.5-beta
  - @nylorun/admin@0.27.7-beta

## 0.43.6-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.50.4-beta
  - @nylorun/admin@0.27.6-beta

## 0.43.5-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.50.3-beta
  - @nylorun/admin@0.27.5-beta

## 0.43.4-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.50.2-beta
  - @nylorun/admin@0.27.4-beta

## 0.43.3-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.50.1-beta
  - @nylorun/admin@0.27.3-beta

## 0.43.2-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [4a08ccc]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.50.0-beta
  - @nylorun/admin@0.27.2-beta

## 0.43.1-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.49.1-beta
  - @nylorun/admin@0.27.1-beta

## 0.43.0-beta

### Minor Changes

- 3df7327: Protocol 23: every file is one session's. `POST /v1/files` requires `sessionId`, and the upload is that session's input from the start, mounted at `/workspace/inputs/<name>`. There are no Tenant uploads and no claim step: another session is refused the file, and uploads its own copy (the Tenant stores the bytes once). Create the session, upload into it, then send the message that names the file.

  Definition files, an agent's skills and runtime `files` named by hash, move to `PUT`/`HEAD /v1/definition-files/sha256:<hex>`, with no alias. In `@nylorun/agents`, `client.files` is now a session's files (it was `client.artifacts`, which is gone) and `client.definitionFiles` is the definition files (it was `client.files`); the types follow (`FilesClient`, `DefinitionFilesClient`, `UploadFileOptions` with a required `sessionId`). A runtime `files` entry naming a session's file (`{ artifactId, version, path }`) is refused at publish: name the files by hash. `nylorun files upload` requires `--session`.

  A Host serves protocol 23 only (feature `session-owned-files`): a client of protocol 22 or earlier gets `426`. Stored data is kept.

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [3df7327]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.49.0-beta
  - @nylorun/admin@0.27.0-beta

## 0.42.0-beta

### Minor Changes

- 53ad876: Protocol 22: a session's files are its inputs and its outputs. Inputs are the files given to a session; the Runtime mounts them read-only at `/workspace/inputs/<name>` when the computer opens and lists them in each turn's message. Outputs are the files the model shares with the new `share_file` tool (a path in the sandbox, or content), stored at once and versioned by path. Working files stay on the sandbox's durable disk and are never listed. `read_result` reads a stored tool result, and `read_input` reads an upload when the agent has no computer. `save_artifact`, `read_artifact` and the `outputs` folder saved at each turn's end are gone.

  The routes are `/v1/files`, `/v1/files/{file}/…`, `/v1/file-links/{token}` and `/v1/tenant/files`, with no alias. Each file has a `role` (`input` or `output`); lists are newest first by `updatedAt`, take `role=`, and leave out records and disk folders. A version records its `path`, `turnId` and `callId`, and a file its `title`. Tool-result stubs name `fileId`; errors are `file.*`.

  The file tools ship in the core plugin `nylorun-files` (renamed from `nylorun-artifacts`, whose name is accepted and ignored) with a `files` skill; `nylorun-sandbox` keeps the workspace tools. Both are on for every agent. The manifest's `engine.artifacts` and `engine.outputs` are ignored, and the tuning key `engine.outputs` is removed. The Harness API is 6.1 (`harness-api/v6.1.json`): `turn.start.inputs`, and `artifact.write` begins carry `path` and `title`. A session's sandbox wakes in the background at turn start when its computer was opened before.

  A Host serves protocol 22 only: a client of protocol 21 or earlier gets `426`. Stored data is kept. The CLI's `nylorun artifacts` is `nylorun files` (`--role`); `client.artifacts` in `@nylorun/agents` reads the new paths and takes `role`. Studio reads `/v1/files`.

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [53ad876]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.48.0-beta
  - @nylorun/admin@0.26.0-beta

## 0.41.0-beta

### Minor Changes

- 708a18b: Protocol 21: each session owns its sandbox, and workspaces are gone. A session opened with `PUT /v1/sessions/{id}` gets a sandbox of its own (`sbx_…`): its computer, its `/workspace` disk, the disk's versions and a vault of secrets; its subagents and flows run on it, and it is deleted with the session, or by the Tenant's retention unless the session has `keep: true`. `from: { session, version }` starts a new session's disk from another session's disk version, `computer` gives a session its own computer settings, and `PATCH /v1/sessions/{id}` changes `metadata` and `keep`. Group sessions by `metadata` (per user, per project) and list them with `metadata.<key>`.

  The `/v1/workspaces` routes are replaced by `/v1/sessions/{id}/sandbox` (`GET`, `PATCH { computer }`, `events`, `stop`, `reset`, `snapshot`, `restore`, `versions`) and `/v1/sessions/{id}/secrets/{name}`; `GET /v1/tenant/workspace-events` is `GET /v1/tenant/sandbox-events`, and its events are `sandbox.*`, each naming the owning `sessionId`. Errors are `sandbox_busy`, `sandbox_lost`, `sandbox_mismatch` and `sandbox_unavailable`. The scopes `workspaces:read` and `workspaces:write`, and an identity file's `workspaces` grants, are refused with a fix: `sessions:own` reaches a subject's own sessions with their sandboxes and secrets. Model `callHeaders` read `session.metadata`, `session.id` and `session.owner` (`agent.label` and `agent.id` are read as those). Credential coverage and MCP previews take `session`, and a Tenant reset takes `sessions` or `all`.

  The Harness API is version 6 (schema `harness-api/v6.0.json`): `hello.features.sandbox` and the requests `sandbox.read`, `sandbox.write`, `sandbox.exec`, `sandbox.report`, `sandbox.sweep` and `sandbox.remove` replace their `workspace` names, and `turn.start.agent.id` is the session's sandbox id. The Tenant status's harness says `sandboxes`.

  A Host serves protocol 21 only: a client of protocol 20 or earlier gets `426`. Stored data is kept: migration 0063 gives each existing sandbox the first session that ran in it as its owner. `@nylorun/agents` adds `client.sandboxes`, `client.secrets` and `patchSession` and drops `client.workspaces`; `@nylorun/admin` renames `exportWorkspaceEvents` to `exportSandboxEvents`. The CLI's `nylorun workspaces` becomes `nylorun sessions sandbox …` and `nylorun sessions secrets …`, with `sessions create --keep --from <session>[@<version>]`. Studio shows each session's sandbox on its Agent tab, filters sessions by metadata, and opens old workspace links on the sessions list.

### Patch Changes

- 6f2ec92: Refresh development dependencies and use one version of the React types across Studio and its Markdown renderer.
- 23166d7: Refresh workspace dependencies and migrate the runtime's trace provider and span processors to OpenTelemetry SDK 3 to match the OTLP and Prometheus exporters.

  The pi-ai 1.9.0 catalog no longer lists `groq/llama-3.1-8b-instant` or `anthropic/claude-sonnet-4-5`. If a tenant uses either ID, select an available model from the updated catalog.

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [23166d7]
- Updated dependencies [7762d33]
- Updated dependencies [708a18b]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.47.0-beta
  - @nylorun/admin@0.25.0-beta

## 0.40.2-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.46.2-beta
  - @nylorun/admin@0.24.8-beta

## 0.40.1-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.46.1-beta
  - @nylorun/admin@0.24.7-beta

## 0.40.0-beta

### Minor Changes

- 013de7a: Protocol 20: session events are named for what happened, by the product's nouns. 19 types are renamed (`command.message` is `message.user`, `command.approve` and `command.respond` are `interaction.answered` with `kind`, `effect.uncertain` is `turn.uncertain`, `agent.attached` is `workspace.attached` with `workspaceId`, `session.model` is `session.model_changed`, `delegation.*` is `subagent.*`, `node.*` and `loop.*` are `flow.stage_*` and `flow.loop_*`, `environment.state` is `sandbox.starting`, `sandbox.running` or `sandbox.stopped`, `environment.exec` is `sandbox.command_completed`, `artifact.*` is `file.*`), and four are new: `turn.started`, `turn.resumed`, `interaction.requested` and `tool.started`. Turn ends carry `workspaceId` beside the deprecated `agentId`. Stored events keep their names and are read under the new ones; a Host serves protocols 19 and 20, and a protocol 19 client reads the old names. A harness may still claim the old names (Harness API schema `v5.11.json`). `@nylorun/core` adds `LEGACY_EVENT_TYPES`, `currentEvent`, `currentEventType`, `protocol19Event` and `storedEventTypes`. Studio labels the new names.

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [013de7a]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.46.0-beta
  - @nylorun/admin@0.24.6-beta

## 0.39.18-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.45.6-beta
  - @nylorun/admin@0.24.5-beta

## 0.39.17-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.45.5-beta
  - @nylorun/admin@0.24.4-beta

## 0.39.16-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.45.4-beta
  - @nylorun/admin@0.24.3-beta

## 0.39.15-beta

### Patch Changes

- 63d0255: The Studio image runs Node 24.22.3.
- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.45.3-beta
  - @nylorun/admin@0.24.2-beta

## 0.39.14-beta

### Patch Changes

- d5985b6: Studio's **New session** asks only what a first session needs: the **Agent**, a **Message** (⌘/Ctrl+Enter starts the session) and **Files**. **Start** opens the session, uploads the files into it and sends the message as its first, then shows its page; with neither, the session opens waiting for one. Where it runs, its version and its metadata move into a folded **Advanced options**, which holds the defaults (**Workspace**: **Its own**; **Version**: **Latest**, and a session stays on the version it started on) and says them on its header (`Its own workspace · Latest version`, or only what differs). Opened on a workspace (**New session here**), a session's workspace or a version (**New session on vN…**), Advanced options open on their own so that choice shows. With no agent yet, **New session** still opens: its Agent field says **No agents yet**, how to publish one (**Upload folder** on Agents, or `nylorun apply`) and links to Agents with **Create an agent**; the rest of the form waits.

## 0.39.13-beta

### Patch Changes

- 152c188: Studio's workspaces are a filter of its sessions. The sidebar lists **Sessions** first, then **Agents**, and has no **Workspaces** item. The sessions list's **Workspace** filter picks every workspace, the kept ones (`/sessions?workspaces=kept`, with **New workspace**), or one, found by id or metadata or typed (`/sessions?workspace=<id>`). One workspace picked shows a header above the list: its id (with copy), whether it is kept or its `deleteAt`, when it was last used, its agent version and metadata, **New session here**, and a ⋯ menu to edit its metadata and owner, keep it, stop or reset its compute, and delete it (the confirm names its sessions; a `409 workspace_busy` shows the Runtime's fix). Its **Files**, **Disk**, **Activity** and **Vault** tabs sit beside its **Sessions**. `/workspaces` redirects to `/sessions?workspaces=kept` and `/workspaces/<id>?tab=` to `/sessions?workspace=<id>&tab=`, in embeds too.

  `@nylorun/agents`: `studioRoute()`'s docs say how Studio opens a workspace and the `workspaces` list.

- Pin agents to the tested release.
- Updated dependencies [152c188]
  - @nylorun/agents@0.45.2-beta

## 0.39.12-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [e1cd109]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.45.1-beta
  - @nylorun/admin@0.24.1-beta

## 0.39.11-beta

### Patch Changes

- 59b2447: **Breaking: protocol 19, agents, sessions and workspaces.** Clients speak protocol 19 and a Runtime serves it by default; a protocol 16–18 client gets `426`. Upgrade the Runtime, the SDKs, the CLI and Studio together, and start from an empty database: protocol 18 data is not migrated. Custom harnesses need no change (Harness API 5). See "Agents, sessions and workspaces (protocol 19)" in `docs/upgrading/migration.md`.

  - `@nylorun/core`: `PROTOCOL_VERSION` is 19, `PROTOCOL_FEATURES` and `HOST_PROTOCOL` are protocol 19's, and `parseSubjectHeaders` reads protocol 19 scopes.
  - `@nylorun/runtime`: serves protocol 19, and so do `startEphemeralRuntime` and the OpenAPI documents. The protected resource metadata names the workspace scopes.
  - `@nylorun/agents`: `client.agents` is agents (definitions) at `/v1/agents/{name}`: `publish`, `publishFolder`, `plan`, `planFolder`, `get`, `list`, `versions`, `source`, `sourceDiff` and `delete` (`client.agentManifests` and `save` are gone). `client.workspaces` replaces the Agents client: `create`, `put`, `patch`, `get`, `list`, `page`, `stop`, `reset`, `snapshot`, `restore`, `versions`, `delete`, `events` and `secrets`; fork, restart, triggers, memories and `client.runs` are gone. `createSession({ agent, workspace?, metadata?, message? })` opens a session on `name` or `name@n`, in a workspace or one of its own, and sends its first message; `listSessions` and `sessions.page` filter on `agent`, `workspace`, `status` and `metadata`, and `deleteSessions({ metadata })` deletes by metadata. Session views carry `agent`, `workspace` and `metadata` in place of `agentId`. The AG-UI and A2A handlers take agent names, and AG-UI's `session` may name a `workspace` and `metadata`.
  - `@nylorun/admin`: `tenant.reset` takes `sessions`, `workspaces` or `all`; `tenant.exportWorkspaceEvents` replaces `exportAgentEvents`; `coverage({ agent, workspace })`; `mcp.preview({ workspace })`; `tenant.status()` lists `workspaces`.
  - `nylorun`: `apply` publishes (`--agent` is refused); `nylorun agents` is agents (definitions: `list`, `get`, `versions`, `diff`, `rm`); `nylorun workspaces` replaces the Agent verbs; `sessions create --agent [--workspace] [--message]`, `sessions list` filters and `sessions rm`; `chat <agent>[@n] [--workspace]`; `tenant reset --sessions|--workspaces|--all`. The old verbs and `agent-manifests` are refused with what to run instead, and the scopes `agents:write` and `agent-manifests:write` with their new names.
  - `@nylorun/create-agent`: the starter publishes its agents, then opens one session with a first message and prints the reply.
  - Studio: works on protocol 19; its Agent pages show workspaces, and the Triggers, Memory and Fork tabs are gone.

- c7713b7: Sessions can be deleted with their history (Host feature `session-delete`).

  - `DELETE /v1/sessions/{id}` (`session.delete()` in `@nylorun/agents`) deletes the session, its events and items, turns, queued messages, commands and artifacts, and the sessions of flows it opened. The answer is `{ id, deleted, workspaceDeleted }`. The usage ledger keeps the session's model calls, a running turn refuses the delete (`409 session_busy`), and a caller acting for a person deletes only its own sessions. The Tenant's audit records `session.deleted`, and the Agent's stream records `agent.detached` with reason `delete`.
  - Object store keys and session streams that a delete frees go through a new deletion outbox (`nylorun.deletions`, migration `0057_deletions`). They are deleted after the commit, and the Tenant sweep retries failures with backoff. Deleting an Agent, an artifact, a disk version or the Tenant's sessions no longer ignores a failed Object store delete.

- 40a165e: Studio's session inspector follows protocol 19: its tabs are **Agent** (the version the session pinned, and the workspace it runs in), **Files** (its workspace's files, or the session's own), **Events** and **Usage**. Old `?inspector=` names (`manifest`, `record`, `artifacts`, `environment`) still open their place. An embedded Studio's session page is `/tenants/<id>/sessions/<sessionId>`, which it no longer leaves for a route under the workspace. Studio's browser tests run on protocol 19.

  `@nylorun/agents`: `studioRoute(tenant, place)` in `@nylorun/agents/studio-embed` names the Studio page an embedder opens: a session, an agent, a workspace, or a list.

- 9eacdba: Studio's agents, workspaces and new-session picker for protocol 19. **New session** (atop the sidebar, and on the sessions list, an agent's version, a workspace or a session) picks the agent and its version (the latest by default), where the session runs (a workspace of its own, an existing workspace, or an earlier session's) and its metadata; a refusal such as `409 workspace_sandbox_mismatch` shows with its fix. An agent's page lists the sessions on each version. A workspace's page shows whether it is kept and, if not, its `deleteAt`, keeps or stops keeping it, names how many sessions its delete takes with it, and lists its files (its sessions' and its uploads) in a Files tab; the workspaces list filters on `?keep=`.

  `@nylorun/agents`: `artifacts.list({ workspace })` and `artifacts.page({ workspace })` read one workspace's artifacts, and `artifacts.upload(…, { workspace })` uploads into one (protocol 19).

- f47046a: Studio's routes and sidebar follow protocol 19: agents at `/agents` and `/agents/<name>?version=<n>` (the Tenant's Manifests tab moved there), sessions at `/sessions` and `/sessions/<id>` (each session's own page; Studio opens on the sessions), and workspaces at `/workspaces` and `/workspaces/<id>`. The sidebar has three groups: Agents with their latest versions, recent Sessions with their status and how many wait on a person, and the kept Workspaces. Old links redirect, including a session's page under its workspace and the workspace links from when they lived at `/agents`.
- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [909016f]
- Updated dependencies [f98b697]
- Updated dependencies [59b2447]
- Updated dependencies [c7713b7]
- Updated dependencies [40a165e]
- Updated dependencies [9eacdba]
- Updated dependencies [55d7a32]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.45.0-beta
  - @nylorun/admin@0.24.0-beta

## 0.39.10-beta

### Patch Changes

- 431e357: The Runtime no longer runs HTTP tools. No protocol changes: the schemas still parse an HTTP target, so a session pinned to a manifest version saved with one reads and runs, and only its HTTP calls fail.

  - A tool call whose target is `{ kind: "http", tool }` is answered by the record as a failed call, `tool.unavailable`, with `HTTP tools are no longer supported: serve tool '<name>' from a remote MCP server (see MIGRATION.md)`; nothing is sent. The Tool Gate's `POST /nylorun/v1/http-calls` answers `200 {ok: true, result: {kind: "failed", code: "tool.unavailable", message}}` and makes no request. A flow's HTTP stage fails as `tool.unavailable` and a Loop's HTTP verifier as `loop.verify-failed`, before anything is sent.
  - The tool policy decides MCP tool calls and the Runtime's own operations: a stored rule of `kind: "http"` still reads and matches no call.
  - Credential coverage lists MCP servers only (entries keep `kind: "mcp" | "http"` in the schema), and the `http.client.request.duration` metric is gone.
  - `@nylorun/core/define` drops `withHttpTarget`, `httpToolOf`, `httpToolRequest`, `HTTP_TOOL_DEFAULT_TIMEOUT_MS`, `flowHttpTarget` and their types; `withStoredHttpTarget` and `storedHttpTargetOf` keep a rebuilt tool's stored HTTP target so its definition hashes as pinned.
  - `@nylorun/harness`: our harness names an HTTP tool of a pinned manifest by its `http` target and lets the record refuse it; only MCP results take the inline cap.
  - Studio shows an HTTP tool of a version saved before as no longer supported, notes no tool policy rule on it, and its Traffic view drops the HTTP client metric.

  To move a tool to a remote MCP server, see the migration notes.

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [ede19f8]
- Updated dependencies [431e357]
- Updated dependencies [5b0e7c6]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.44.0-beta
  - @nylorun/admin@0.23.6-beta

## 0.39.9-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [0b2d162]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.43.6-beta
  - @nylorun/admin@0.23.5-beta

## 0.39.8-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [65d4384]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.43.5-beta
  - @nylorun/admin@0.23.4-beta

## 0.39.7-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.43.4-beta
  - @nylorun/admin@0.23.3-beta

## 0.39.6-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.43.3-beta
  - @nylorun/admin@0.23.2-beta

## 0.39.5-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.43.2-beta
  - @nylorun/admin@0.23.1-beta

## 0.39.4-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [f2ce855]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.43.1-beta
  - @nylorun/admin@0.23.0-beta

## 0.39.3-beta

### Patch Changes

- 8390f9b: An Agent Plugin's subagents work like the agent's own. In `format: agent-folder/4`, each `agents/*.md` of a plugin under `plugins/<name>/` is a subagent of the manifest that installs the plugin, read by the same rules as the root's own files: it inherits the manifest's library, narrows it with `tools`, `disallowedTools`, `skills`, `mcpServers`, `readonly` and `flow`, and is checked and reported at its own path in the plugin. Its tool in `harness.tools` carries `plugin: { name, version }`, as the plugin's skills and MCP servers do; no subagent inherits another. A subagent file is now named by its frontmatter `name`, whatever the file is called, as Claude Code and Cursor name theirs; the name must be a tool name (`name_invalid` otherwise). A name used twice is `plugin_duplicate` when a plugin's file is involved and `tool_twice` otherwise. `license` is noted and ignored in a subagent file. In formats 1 to 3 a plugin's `agents/` stays a note, which now names `nylorun migrate folder <dir> --to 4`.

  The agent manifest's tool entry takes the optional `plugin` label, published as `agent-manifest/v8.6.json` and `harness-manifest/v1.6.json`; a Runtime announcing the Host feature `plugin-subagents` accepts it and keeps it through a run's rebuild, and the run is otherwise unchanged. `nylorun check` prints a line per plugin naming the subagents, skills and servers it brings, and Studio shows a subagent's plugin as it does a skill's.

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [807b302]
- Updated dependencies [8b3df7c]
- Updated dependencies [f872ddd]
- Updated dependencies [0ebf870]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.43.0-beta
  - @nylorun/admin@0.22.3-beta

## 0.39.2-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.42.3-beta
  - @nylorun/admin@0.22.2-beta

## 0.39.1-beta

### Patch Changes

- b9b0965: A subagent used as a tool receives `{ task }` as a string, so one that declares an `inputSchema` that can't take a string is now refused when it is built or saved: `delegation.input` in the builder and the manifest contract, `delegation_input` in a manifest's files. Before, the manifest saved and the flow's first stage got a string it didn't declare. Messages and Studio now use the same words: an agent manifest is driven by a model loop or by a flow, and a flow's stages can be subagents; "flow agent" is no longer a kind. Studio's Agent manifests list filters by **Driven by** (Model loop or Flow), a flow's section is **Stages**, and a subagent used as a tool shows as "Subagent". No code, diagnostic code or wire format changes.
- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.42.2-beta
  - @nylorun/admin@0.22.1-beta

## 0.39.0-beta

### Minor Changes

- 13eb181: No image carries the engine (breaking; see docs/upgrading/migration.md). The Tenant's `engine.images` is retired: `PUT /v1/tenant/sandbox` refuses it, `GET`, the `PUT` answer, the admin SDK and Studio's Compute tab no longer show it, and a value an older Runtime stored is dropped on read. The sandboxes service refuses `entrypoint: "builtin"`, so every pod copies or mounts the Runtime's engine and every computer runs the computer agent. A pod engine no longer reports an engine of its own at join. nylorun/agents no longer publishes `ghcr.io/nylorun/dev` or its `engine-<runtime>` builds (`images/dev`, `images/dev-engine` and their workflows are removed): pin your own computer image, built from the recipe in `docs/self-hosting/computer-images.md`.

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [13eb181]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.42.1-beta
  - @nylorun/admin@0.22.0-beta

## 0.38.0-beta

### Minor Changes

- 9f17705: The event log is for developers, telemetry for operators. Each event type in the catalog names its layer: `agent`, what the agent saw and did, or `runtime`, what the Runtime did to the session. `eventLayer(type)` and `EVENT_LAYERS` are exported from `@nylorun/core/contracts` and `@nylorun/agents`, with the `TurnTrace` and `OtlpSpan` types; the envelope does not change. Studio's Events tab opens on the agent's events, with Runtime and All beside them and each row's writer, and gains a Trace view: a turn's spans as a waterfall, from the per-turn trace route, with Open trace on an event and Open event on a span. Studio's proxy allows a session's tool calls and a turn's trace. `guides/OBSERVABILITY.md` is the guide for both readers.
- b61e72f: Studio's Tenant › Traffic: the runtime's and the gateway's own metrics, read live from their `/metrics` every 10 s, with no store: API requests by route and client, model calls with tokens, MCP tool calls, turns, queue waits, egress outcomes and dropped telemetry, as counts since each process started, the rate since the last read, and p50 and p95. Studio reads the sources in `NYLORUN_STUDIO_METRICS_URLS`, which `nylorun start` and the chart set; the chart lets Studio scrape both even with `metrics.from` set. `examples/observability` has Grafana's all-in-one OpenTelemetry backend, a dashboard of the golden signals and a Collector with tail sampling.
- 2b80f71: A Tenant stream with an audit read (Host feature `tenant-audit`). Keys put and deleted (`key.created`, `key.revoked`), signing keys rotated and revoked (`signing_key.rotated`, `signing_key.revoked`), the tool policy and every other setting changed (`policy.changed` with the rule count, `settings.changed` with the setting's key), vault credentials written, replaced, deleted and used (`credential.created`, `.rotated`, `.deleted`, `.used`, beside the `vault_audit` rows, which are still written) and Studio sign-ins (`studio.signed_in`) are recorded in `nylorun_streams.tenant_events` (migration `0050_tenant_events`), each in the transaction of the change it records, with who acted (`principal`, from the request's credential) and what wrote it (`source`), and never a secret value: every payload is strict. The stream is not relayed to S2 and a reset keeps it. `TENANT_EVENT_TYPES`, `TENANT_EVENT_PAYLOADS`, `TenantEventSchema` and `TenantAuditPageSchema` are in `@nylorun/core/contracts`.

  The Management API reads it newest first with `GET /v1/tenant/audit?since&until&types&cursor&limit`, a management key only; `POST /v1/tenant/audit/studio-sign-in` takes only Studio's key. `@nylorun/admin` adds `tenant.audit({ since, until, types, cursor, limit })` and exports the Tenant event types. Studio records each sign-in (`token`, `forwarded`, and `loopback` at most hourly) in the background, so a failure never blocks one, and adds a Tenant › Audit tab: time, type, who and a one-line summary, with a type filter and Load more. Its proxy allows the read and nothing else under the audit. `guides/OBSERVABILITY.md` has an Audit part for operators.

### Patch Changes

- c8b2bc6: Telemetry for operators. Each runtime and gateway process makes OpenTelemetry metrics and spans with the SDK, configured by the standard `OTEL_*` variables, and stores none: Prometheus metrics on `/metrics` (port 9464, on by default; `OTEL_METRICS_EXPORTER`, `OTEL_EXPORTER_PROMETHEUS_HOST` and `_PORT`), and with an OTLP endpoint, metrics and live spans over OTLP, sampled by `OTEL_TRACES_SAMPLER` and `_ARG`. The metrics are `http.server.request.duration` (by declared route and `nylorun.client`), `gen_ai.client.inference.duration`, `.time_to_first_chunk` and `.usage.input_tokens`/`.output_tokens`, `mcp.client.operation.duration`, `http.client.request.duration`, `gen_ai.invoke_agent.duration`, `nylorun.queue.wait`, `nylorun.egress.connections`, `nylorun.egress.bytes` and `nylorun.telemetry.dropped`, which counts what a failed export dropped. An API request makes a server span that becomes the parent of the turn a command starts; a remote MCP tool call makes a client span; log lines written meanwhile carry `trace_id` and `span_id`. `service.name` is `nylorun-runtime` or `nylorun-gateway` (the turn traces' default was `nylorun`).

  One content switch: `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` (`NO_CONTENT` by default, `SPAN_ONLY`; `EVENT_ONLY` and `SPAN_AND_EVENT` warn and act as `NO_CONTENT` and `SPAN_ONLY`). `NYLORUN_TRACE_CONTENT` and `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` still work for this release, with a deprecation warning. Content is recorded as structured OTLP values, each text cut at `traceContentBytes`, and `execute_tool` spans gain `gen_ai.tool.call.arguments`. The GenAI conventions move to `semantic-conventions-genai@622b2b6`.

  `@nylorun/agents` and `@nylorun/admin` send `Nylorun-Client: sdk`, nylorun `cli` and Studio `studio` on what it forwards. nylorun's local stack passes the `OTEL_*` variables, `OTEL_METRICS_EXPORTER`, `OTEL_TRACES_SAMPLER`, `_ARG` and `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` included, to the runtime and the gateway. The Helm chart names port 9464 `metrics` on the runtime and gateway containers and their internal Services, with `metrics.from` for who may scrape it.

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [9f17705]
- Updated dependencies [c8b2bc6]
- Updated dependencies [2b80f71]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.42.0-beta
  - @nylorun/admin@0.21.0-beta

## 0.37.1-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [d688ce5]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.41.0-beta
  - @nylorun/admin@0.20.8-beta

## 0.37.0-beta

### Minor Changes

- b2bb30f: A session's Usage tab is built around the model call. It opens on the context the agent sent at its last call (with its peak and a sparkline) beside what the session sent in all, and says how much of the resent input came from the cache. One chart shows every call as a thin bar stacked by token kind, in tokens or, with the `#`/`$` switch, in cost, and marks where the context was compacted. New sections list each compaction (when, why, the context the calls measured before and after, and the summary call's time and cost) and each subagent (runs, calls, peak context, tokens, cost). The calls table gains a Context column and tags a subagent's calls and the compaction summary. The session header shows the context the agent sent at its last call, from the session's events; it opens Usage. Every figure comes from the usage and model-call reads and the session's events: no Runtime change.

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [50f5684]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.40.0-beta
  - @nylorun/admin@0.20.7-beta

## 0.36.2-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [7b56c2b]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.39.0-beta
  - @nylorun/admin@0.20.6-beta

## 0.36.1-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.38.1-beta
  - @nylorun/admin@0.20.5-beta

## 0.36.0-beta

### Minor Changes

- 17951fe: A client can give one Agent a trigger over the API (Host feature `api-triggers`). `PUT /v1/agents/{agentId}/triggers/{triggerId}` creates or replaces the Agent's trigger of a fourth origin, `api`: the body is a `Trigger` exactly as a definition's `runtime.triggers` entry holds it (one of `schedule` with `timezone`, `at` or `webhook`; `session`; `prompt`) and an optional `title`. A new one is active with its next time; a replaced one gets its next time again and keeps its status; the same body again changes nothing and records no event. An id the definition declares, or one an agent's trigger or a booked wake holds, is `409 trigger_conflict`. The checks and limits are a definition's, and `runtime.limits.triggers.count` now counts the triggers an Agent's agents made and those clients put together (`422 trigger_limit`). Upgrades and moves never touch an `api` trigger, `DELETE` removes it, and pause, resume, run and a webhook's secret work as for any trigger.

  - `@nylorun/core`: `TRIGGER_ORIGINS` adds `api`; `TriggerPutSchema`; `TriggerView.principal`; `agent.trigger_created` and `agent.trigger_updated` carry `origin`, `principal`, the timing and `changed` (their `sessionId` is now optional, set for `agent` only; `kind` adds `webhook`), and `agent.trigger_deleted` carries `origin`; Host feature `api-triggers`.
  - `@nylorun/runtime`: the route; `agent_triggers.principal` and the `api` origin (store migration 0049, run at start).
  - `@nylorun/agents`: `agents.putTrigger(agentId, triggerId, trigger)`; `deleteTrigger` deletes `api` triggers too.
  - `nylorun`: `nylorun agents triggers put <id> <trigger>` with `--schedule`, `--timezone`, `--at`, `--webhook`, `--session`, `--prompt` and `--title`, or a JSON file; `rm` deletes `api` triggers.
  - `@nylorun/studio`: the Triggers tab shows where each trigger came from (the definition's version, the agent that made it, or the principal that put it), its prompt and time zone for every origin, and deletes one an agent made or a client put; Activity words trigger changes and filters them.

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [17951fe]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.38.0-beta
  - @nylorun/admin@0.20.4-beta

## 0.35.13-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.37.2-beta
  - @nylorun/admin@0.20.3-beta

## 0.35.12-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.37.1-beta
  - @nylorun/admin@0.20.2-beta

## 0.35.11-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [6b49200]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.37.0-beta
  - @nylorun/admin@0.20.1-beta

## 0.35.10-beta

### Patch Changes

- fe118db: The Tenant's sandbox settings round-trip, and `engine.images` comes back (#588).

  - **Breaking (`@nylorun/runtime`, `@nylorun/core`, `@nylorun/admin`): `config` is the settings as stored.** `GET` and `PUT /v1/tenant/sandbox` (`admin.settings.sandbox`) answer `config` as the Tenant set it, with no defaults, in exactly the shape `PUT` takes (`limits.resources.memory: "8GiB"`), so `put(get().config)` changes nothing and saves no default as a setting. The settings in force, every default filled in and sizes in MiB (`memoryMiB`), are `effective`, which is what `config` was. Before, `PUT` refused what `GET` answered (`unrecognized_keys "memoryMiB"`). Read the settings in force from `effective` (`view.effective.limits.resources.memoryMiB`), and build a `PUT` body from `view.config`. `TenantSandboxViewSchema` has `config: TenantEnvironmentsConfigSchema` and `effective: EffectiveSandboxConfigSchema`.
  - **`engine.images` is answered.** A `PUT` with `engine.images` was stored and used, but left out of its answer and of the next `GET`. Both now carry it, in `config` as set and in `effective` (`[]` when unset).
  - `@nylorun/studio`: Edit compute settings puts the stored settings with only the fields it changed, so it no longer erases `engine.images` set through the API, keeps `placement`, and saves no default as a setting; clearing idle, stop grace or most Agents puts back the default. The Compute tab lists the engine images.
  - `nylorun`: `nylorun tenant settings sandbox put` takes what `get` printed and puts back its `config`. `nylorun doctor sandbox` reads the limits in force from `effective`, or from `config` on an older Runtime.

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [fe118db]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.36.4-beta
  - @nylorun/admin@0.20.0-beta

## 0.35.9-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.36.3-beta
  - @nylorun/admin@0.19.16-beta

## 0.35.8-beta

### Patch Changes

- 0c6634b: `GET /v1/tenant/sandbox`'s `cluster` names its `backend` (`agent-sandbox` or `substrate`) and, on Agent Substrate, its `atespace`. `nylorun doctor sandbox` prints the Tenant's pods line (backend, context, namespace, ready), and Studio's Sandbox section says Agent Substrate with the atespace.
- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.36.2-beta
  - @nylorun/admin@0.19.15-beta

## 0.35.7-beta

### Patch Changes

- 1d3a5c5: Queued messages no longer wait for good (Host feature `queue-recovery`). When a turn ends and its
  Agent refuses to start the next one for the session's queued messages (its disk being copied, its
  pod lost, the Agent deleted), the messages wait with the session's `queueStalled`, and the Tenant
  sweep tries the start again (Host tuning `sweep.queueRetryMs`, 30 seconds), as does the end of the
  Agent's disk copy. A message that has waited longer than the new Runtime limit `queuedStartMs`
  (15 minutes) is removed with the new event `queue.failed` (`queue.start_expired`, with the
  refusal's code as `reason`); a refusal no retry changes (a turn request the version no longer
  resolves, another harness) fails the messages at once (`queue.start_refused`), and the messages
  behind them are tried next. Before, nothing started such a queue until another message arrived.

  On the A2A endpoint (profile v2), a queued task that fails is `TASK_STATE_FAILED` with a status
  message saying why, in `GetTask`, its pushes and a blocking `SendMessage`. `CancelTask` on a queued
  task now takes it out of the queue, whether a task runs in its context or not, and answers
  `TASK_STATE_CANCELED` (the new event `queue.cancelled`), pushed; before, it was
  `TaskNotCancelableError`.

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.36.1-beta
  - @nylorun/admin@0.19.14-beta

## 0.35.6-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [c649f33]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.36.0-beta
  - @nylorun/admin@0.19.13-beta

## 0.35.5-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [2afa44d]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.35.0-beta
  - @nylorun/admin@0.19.12-beta

## 0.35.4-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [714bee2]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.34.0-beta
  - @nylorun/admin@0.19.11-beta

## 0.35.3-beta

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [78787e2]
  - @nylorun/agents@0.33.0-beta

## 0.35.2-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [67ed2ea]
- Updated dependencies [67ed2ea]
- Updated dependencies [67ed2ea]
- Updated dependencies [67ed2ea]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.32.0-beta
  - @nylorun/admin@0.19.10-beta

## 0.35.1-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.31.1-beta
  - @nylorun/admin@0.19.9-beta

## 0.35.0-beta

### Minor Changes

- d48b6ef: The Events tab names a `plan.updated` event "Plan" and sums it up as how many of its steps are done and the step under way, such as `1/3 done · active: Build in parts`.

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [d48b6ef]
- Updated dependencies [d48b6ef]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.31.0-beta
  - @nylorun/admin@0.19.8-beta

## 0.34.1-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [2f3fc06]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.30.0-beta
  - @nylorun/admin@0.19.7-beta

## 0.34.0-beta

### Minor Changes

- 0aad339: A session's Events tab exports its events: an icon button at the right end of its toolbar downloads the rows its filters show, as JSON (each event whole) or CSV (time, type, label, summary, delivery, event id, turn id), named `events-<session>.json` or `.csv`. Each chat message from you or the assistant has a ⋯ menu beside its time, shown while the message is hovered or focused, with "Copy text" and "View event" (its row in the Events tab). The chat no longer scrolls sideways: long unbroken text such as a path or an id wraps inside its message, a message's text keeps its line breaks, and a cancelled or failed turn's details wrap.

## 0.33.1-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.29.1-beta
  - @nylorun/admin@0.19.6-beta

## 0.33.0-beta

### Minor Changes

- 1359cee: A flow agent's Manifest tab (Declared, Layout) draws its stages as a diagram, top to bottom, as its manifest declares them: a chain as a sequence, a switch as a decision with an edge per case, a parallel as a fork with an edge per branch, a map over one stage as a stack, a loop as its body and verifier with a dotted retry edge, an embedded flow agent as a box of its own stages, and HTTP stages with their method and host. It has a legend, counts the agent and tool stages, and "Copy Mermaid" copies the diagram's Mermaid text (zinc `classDef`s included). Mermaid loads only when a flow is shown, in strict mode. The design adds that a diagram is not a chart: it is zinc and white, flat, with no Sage.
- e54037d: One manifest layout on all three pages. A session's Manifest tab (Declared), an Agent page's Manifest tab and the Tenant's Manifests pane now share one component: the harness, then (on the Agent and Tenant pages) the runtime, each item one line with a quiet note, and a flow agent's stages drawn as a diagram atop its harness, so the Tenant's Manifests pane draws a flow too. A line opens its part of the manifest in a side panel on the Agent page and below it in the narrower session and Tenant panes. The session's Declared view moves from cards and counts to these lines: a skill or MCP server notes the plugin that brought it and whether each call waits for approval, a tool's schemas are in its line's JSON, and an Agent with a sandbox lists the sandbox's tools.
- d99b3ac: A session can have its own model (optional Host feature `session-model`). `PUT /v1/sessions/{id}/model` chooses one of a connected provider's models for that session's turns, `DELETE` clears it, and `GET` answers the model the next turn uses (`source: "session"` or `"tenant"`). The Tenant's model and every other session's stay as they are. The Model Gate calls the session's model on its provider's credential (a refreshed OAuth credential is written back to that provider), `turn.start.model` describes it, and the usage ledger records it. A choice names a connected provider and a model its catalog lists, is set by the application only (a trusted issuer's token can read it, not change it), and is refused while a turn runs or waits (`409 session_busy`); while its provider is disconnected the session uses the Tenant's model. The SDK adds `session.model()`, `setModel({ provider, model })` and `clearModel()`.

  Studio's model picker under the message box now sets the model of that session only, instead of the Tenant's: "Tenant model" clears the session's choice, the picker is locked while a turn runs, it groups models by provider, and its search keeps what is typed. A Runtime without `session-model` shows no picker.

### Patch Changes

- b85ae8c: A flow agent's Agent page draws its stages as a diagram too: the Manifest tab's harness opens with a Flow section (the same Mermaid diagram, legend, stage counts and "Copy Mermaid" as a session's Manifest tab), above the flow's agents, with its own entry in the section nav.
- d99b3ac: A session's Usage tab names the model of each call, and of a turn when its calls used one (several are counted, named on hover); its bars share their width by proportion after the 1px gaps, so the output segment is no longer clipped; the session summary is a plain section, not a card around a table; its cells are 14px; and it loads as skeleton rows. The design gains one rule, with no exception: a chart fill under 3:1 on white (chart-3, chart-4, chart-5 and ring) carries a 1px chart-2 hairline inside its edge (`chart-hairline`), so the cached and uncached segments and swatches and the budget's track now show their shape. The composer's model picker says what each model reads, links to the Tenant page's Models tab, and reads the providers again each time it opens.
- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [d99b3ac]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.29.0-beta
  - @nylorun/admin@0.19.5-beta

## 0.32.0-beta

### Minor Changes

- b3dad06: Studio shows and uploads agent folders.

  - **From folder.** A manifest version saved from an agent folder is marked beside its number in the Manifests table, and in the pane's subtitle.
  - **Source.** The manifest pane has two views, **Spec** and **Source** (`&view=source`). Source is the folder the version was saved from, read only: its files as a tree, each marked when it was added or changed since the version before (`source/diff`), the removed ones last; a file opens beside it as text, or as its size when it is not text. A version saved as JSON says it has no source.
  - **Upload folder…** on the Manifests toolbar picks a directory in the browser (leaving out `.git`, `.hg`, `.svn` and `node_modules`), hashes each file with WebCrypto, uploads the ones the Runtime does not hold by hash, and shows the plan of saving it (changes, errors, warnings and the compiler's diagnostics by file, line and column) before **Save v<n>** saves it under `If-Match`. The manifest takes the name `AGENT.md` gives it.
  - The proxy allows a version's source reads, `source/diff`, `HEAD` and same-origin `PUT /v1/files/sha256:<hex>`, and a manifest save sent as `application/vnd.nylorun.folder+json`; a source file is delivered as a download.
  - The Limits tab has an **Agent folders** group: `folderFiles`, `folderBytes` and `folderTextFileBytes`.
  - The manifests list shows beside an open manifest only where both fit, so its columns no longer run under the pane, and a long note on a status (such as a tool policy rule) ends in an ellipsis instead of running over its row.

### Patch Changes

- 8e7cdfb: A session's Usage tab colours its token kinds with the design's Sage series from chart-2: cached input forest (chart-2), uncached input sage (chart-3) and output mist (chart-4), with forest-ink (chart-1) only for cache writes, which some providers report. The design's series now start at chart-2, the colour a single series already takes.
- 9f9d27e: Chart series run light to dark, as the design now says: chart-4, chart-3, chart-2, then chart-1. A session's Usage tab follows: cached input in Sage mist (chart-4), uncached input in sage (chart-3), cache writes in forest (chart-2) and output in forest-ink (chart-1).
- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [7bcdc85]
- Updated dependencies [498d972]
- Updated dependencies [b3dad06]
- Updated dependencies [b3dad06]
- Updated dependencies [b3dad06]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.28.0-beta
  - @nylorun/admin@0.19.4-beta

## 0.31.1-beta

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [aaa079f]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.27.0-beta
  - @nylorun/admin@0.19.3-beta

## 0.31.0-beta

### Minor Changes

- a7b9459: Studio follows its design: shadcn/ui on the Zinc base color, with zinc and white everywhere and color only in charts. Charts take the Sage scale: a session's tokens by kind run from forest to mist, and a budget's used bar is forest on a mist track. State is a grey dot and a word, darkest when something failed or waits on a person; waiting counts are zinc badges, errors are foreground text, and an approval waiting on you is outlined, not amber. Headings are in Space Grotesk, text in DM Sans and ids in JetBrains Mono, bundled with the image.

### Patch Changes

- fce0c9b: Headers for a custom model endpoint (#493). A custom endpoint's `settings` (`PUT /v1/tenant/model`) take `headers`, sent on every call, and `callHeaders`, whose values the Runtime resolves per call from the calling Agent: one of its labels (`{ from: "agent.label", key: "org" }`), its id (`agent.id`) or the session's owner when it is a person (`session.owner`). A source with no value sends no header. A Runtime that serves several orgs' Agents can then send each call's org (`x-nylorun-org` from the `org` label), so a model gateway attributes and budgets it while the call is made, in process and through the gates service alike. They are settings, read back by `GET /v1/tenant/model`: neither map may set `authorization`, a hop-by-hop or transport header, or `Nylorun-*`, and a name appears once across both. Studio keeps them when it saves the model.
- 1752f42: Studio's controls take the design's Nova sizes: buttons are 32px (small 28px, large 36px), icon buttons 32px and 28px, inputs, selects and toggles 32px. Section headings and side panel titles are `title-sm` (Space Grotesk 14px, semibold). shadcn's table heads are 36px, 13px and muted, and its rows 40px. A form opens in a 448px side panel (forking an Agent included) and a file, payload or spec to read in a 672px one, as the design now says. The Artifacts page's tabs are underline tabs, and its Versions tab carries no count.
- 4a563e7: The workload token (#496). A Runtime given `NYLORUN_WORKLOAD_TOKEN_FILE`, a token a platform rotates through a file, reads it at each use and keeps nothing, so a rotation applies to the next request with no restart; a missing, unreadable or empty file fails the request, naming the variable, and nothing is sent without it. A custom model with `auth: { type: "workload" }` sends it as the endpoint's bearer. A new credential type, `workload` (`{ url, via, identity?, toolPrefix? }`, no value), sends `Authorization: Bearer <token>` to its `via` only, and only when `via`'s origin is in `NYLORUN_WORKLOAD_TOKEN_ORIGINS`, since an Agent's writer chooses `via`. A gateway's `401` is `credential_rejected` with `gateway`, its origin. The token stays in the process that makes the call: never in a sandbox, the model, an event or a log. Studio shows the credential and the model's auth.
- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [ab7c08a]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.26.0-beta
  - @nylorun/admin@0.19.2-beta

## 0.30.0-beta

### Minor Changes

- 7ef7358: Each sidebar item opens the page it names. **Agents** opens the Agents list, where Studio now opens, and each Agent under it opens its page, which opens on its sessions. The session list is gone, since every session runs on one Agent: `/` and `/sessions` open the Agents list, and `/sessions?agent=<id>` opens that Agent's page. The sidebar's **New session** menu is replaced by a **+** that appears when you hover an Agent and starts a session on it; an Agent's page and each row's ⋯ in the Agents list start one too. The Agents list uses the Agent page's table style (single-line rows, a search, its filters, a count and a ⋯ per row), shows each Agent's kind, and shows how many of its sessions wait on a person.
- 59e1e16: The agent manifests list is one table of single-line rows, like the Agents list and an Agent's page: each manifest's name, description, latest version, kind, Agents and when it was saved, with a search and Kind, Type and Agents filters on top. A row opens the manifest beside the list instead of on its own page (`/agent-manifests?selected=<name>&version=<n>`; `/agent-manifests/<name>` opens it so too): a version picker, the Agents made from it, and the version as a readable spec, its harness section then its runtime section, one line each, a line opening its part of the manifest. Its ⋯ makes an Agent from the version shown, shows the whole manifest as JSON, or copies its name.
- b3fa15e: The Tenant has a page (`/tenant`), opened from the Tenant at the top of the sidebar; the sidebar's Configure section (Manifests, Models) is gone. Its header names the Tenant, its id, the model it runs, its sandbox and how many Agents and sessions it holds, and its ⋯ resets the Tenant's sessions, Agents or everything, each after a confirm. One row of tabs follows, in the order an Agent's turn meets them: **Status** (its checks, what runs it, what it holds), **Manifests** (the manifests list, with one open beside it), **Models**, **Compute** (the sandbox, the backends found, what an Agent may ask for, placement and storage, editable), **Tool policy** (the rules, strictest first, each edited in a panel), **Limits** (the Runtime limits by area beside their defaults, each editable or reset), **Usage** (model usage today, this month and in all, and the budgets, editable) and **Keys** (application and signing keys, read only). An Agent's Manifest tab and a manifest beside the list note the tool policy rules on each HTTP tool and MCP server. `/settings`, `/settings/models` and `/agent-manifests` open the page's tabs. The Studio proxy allows the Tenant's settings reads, their `PUT`s and `POST /v1/tenant/reset`; no key write.

## 0.29.0-beta

### Minor Changes

- 9a7d957: An Agent's page is redesigned as a dashboard of the manifest version it is an instance of. Its header names that version (tracking or pinned), its kind, owner and labels, with **New session** and a ⋯ menu (Edit labels and owner, Stop compute, Reset disk, Fork, Delete). It opens on **Sessions**, then **Triggers**, **Artifacts**, **Memory**, **Disk** and **Activity**, and on the right **Vault** and **Manifest**: each tab is one full-width table of single-line rows with a search, filter menus and a count, row actions behind ⋯, and a row's details in a panel on the right. **Triggers** (pause, resume, run now, and every run) and **Memory** (each memory's content and history, and delete) are new; the proxy now allows `GET …/triggers`, `…/runs`, `…/memories`, `…/memories/{path}`, `…/memory_versions` and `…/memory_versions/{id}`, `POST …/triggers/{id}/pause|resume|run` and `DELETE …/memories/{path}`. **Vault** lists the slots the manifest declares; setting one asks only for its value. **Manifest** reads the version as a spec, its harness section then its runtime section, with the moves (Pin, Track, Move to v<n>, Restart, Retry) in its ⋯ menu. The Overview, Secrets, Setup & files and Events tabs are gone: `?tab=overview`, `secrets`, `setup` and `events` open Sessions, Vault, Manifest and Activity, and old Credentials and vault links open the Vault.

## 0.28.0-beta

### Minor Changes

- eeb6294: Session usage as one ledger (protocol 18). The usage ledger keeps each model call's cost by token kind (uncached input, cache read, cache write, output) at the prices the adapter applied (migration 0037). For a protocol 18 client, `GET /v1/sessions/{id}/calls/model` returns each call's `startedAt`, `endedAt` and `usage.costSplit` (null for a call recorded before), and `GET /v1/sessions/{id}/usage` adds `costSplit` with `splitCalls`, and the calls' durations added up as `modelTimeMs` with `timedCalls`. A protocol 16 or 17 client reads usage as before. Studio's Usage tab is rebuilt on them: a Session card with one tokens bar and a ledger of tokens and cost by kind adding up to a total row, then the model calls grouped by turn with the same columns (cached, uncached, output, total, time, cost), and a row menu whose View event opens the call's event in the Events tab.
- 8a1d186: A simpler Studio sidebar. Agents is one flat list, one row per Agent with its state's dot, and a count only when its sessions wait on a person or fail. Agents opens every session, and an Agent filters the session table to its own sessions, as the table's Agent filter does. The table links to the Agent's page (Agent details) or, unfiltered, to the Agents list (Manage Agents). The Sessions entry and the manifest rows under Agents are gone; Manifests and Models sit under Configure at the foot of the sidebar, and New session lists the Agents without grouping them by manifest.
- 524f648: A session's inspector has four tabs, one per kind of data and the same for agent and workflow sessions: **Manifest** (what the agent is), **Record** (what the session holds), **Events** (what happened) and **Usage** (what it cost). Manifest's two views are **Declared**, the manifest the session pinned (the old Manifest tab, also for a workflow), and **Deployed**, where it runs (the old Agent tab). Record holds the session's artifacts (the Artifacts tab, earlier Outputs). A workflow's Tree and Iterations tabs are Events' **Progress** and **Iterations** views, beside **Log**; a workflow session opens on Progress. `?view=` names a tab's view, and the old `?inspector=` values (`agent`, `environment`, `artifacts`, `tree`, `iterations`) still open their place.

### Patch Changes

- ec1b546: Studio's message box inserts the text a paste carries instead of letting the browser read the clipboard again. Dictation tools that paste and then put the clipboard back (Wispr Flow in Chrome) lost that race after the first message: nothing went in, or the clipboard's earlier text did.
- bf68ad2: A session's Outputs tab is now Artifacts, since it also holds the files a client uploads. It lists each artifact as a row (type, a version badge past v1, time) and opens one in place of the list, with a way back and the previous or next artifact, so its preview is no longer pushed below the list. The inspector puts the preview first under a one-line summary (type, size, source, time) and folds the IDs, owner and hash into Details; its refresh buttons are icons.
- ed08ba8: Restart on vN and Retry vN work again. Studio's proxy forwards `POST /v1/agents/{id}/restart` (with `retry`) to the Runtime, as it forwards stop and reset, instead of answering `404 Unsupported Studio operation`.
- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [ed08ba8]
- Updated dependencies [ed08ba8]
- Updated dependencies [ed08ba8]
- Updated dependencies [eeb6294]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.25.0-beta
  - @nylorun/admin@0.19.1-beta

## 0.27.0-beta

### Minor Changes

- cc8d034: Agents that evolve, in the clients. The SDK has `client.agents.plan(id, input)` (what a move would do), `client.agents.restart(id, { retry? })` and `list({ outdated: true })`. The CLI has `nylorun agents pin <id> <n>`, `track <id>`, `restart <id> [--retry]`, `put --dry-run`, and `list --outdated` (`--behind` kept as its alias), and prints the version an Agent moves to. Studio's Agent page moves an Agent (Move to vN, Pin, Track), restarts it on a pending version or retries a failed one, and shows "vN at next start", a version waiting for secrets, or one that failed to start. The starter's dev loop no longer deletes and remakes its Agent: the tracking Agent moves on each save.
- 22c61ce: Protocol 16, Agents from one manifest, a fresh start. An agent manifest (v8) is one versioned document at `/v1/agent-manifests/{name}` with a `harness` section (what runs inside the loop, including the harness's id) and a `runtime` section (what an environment manifest said). The Runtime checks the two against each other when it is saved (`422 manifest_inconsistent` with `details.gaps`), in place of `requires` at session open. Agent definitions and environment manifests are gone.

  Environments are Agents: `/v1/agents/{id}` and its sub-routes, made from a saved manifest only (`manifest: "name"` tracks it, `"name@n"` pins a version; either resolves once, into `resolvedVersion`), with a derived `state` (`working`, `sleeping`, `input_required`, `failing`, `paused`) and `attention`. Every session runs on one Agent (`PUT /v1/sessions/{id} { agent, ownerUserId }`) and pins its manifest version. No session is special. Error codes, events (`agent.*`), scopes (`agents:write`, `agent-manifests:write`) and identity-file grants (`agents`) say Agent; model budget scope `agent` is `manifest`. Harness API 5: `turn.start.agent` replaces `turn.start.environment`, with `definition` and `loop`. Migration 0032 closes older sessions (`protocol_16`) and drops Environments with their disks and vaults.

  The SDK has `client.agentManifests`, `client.agents` and `composeManifest(dir)` for three-file authoring; the CLI has `nylorun apply`, `nylorun agent-manifests`, `nylorun agents` and `nylorun migrate v8`; Studio has an Agents screen, an Agent page and an Agent manifests screen. See MIGRATION.md.

### Patch Changes

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [cc8d034]
- Updated dependencies [22c61ce]
- Updated dependencies [1ded443]
- Updated dependencies [4fa160d]
- Updated dependencies [ffeb3bb]
- Updated dependencies [9e60e40]
- Updated dependencies [f85483d]
- Updated dependencies [ae54de7]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.24.0-beta
  - @nylorun/admin@0.19.0-beta

## 0.26.0-beta

### Minor Changes

- 0a2fbc5: **Artifacts reach the harness through the Harness API; `read_artifact` and `save_artifact` run in the harness (protocol 15, Harness API 4).** The first step of the harness boundary: model-facing work belongs to the harness, and the Runtime offers primitives and holds limits and access. A fresh start for agent sessions: the Runtime speaks protocol 15 only. See MIGRATION.md.

  - **The artifact seam.** A harness reads and writes the artifacts of the run it holds: `artifact.read {artifactId, version?, offset?, length?}` answers the version's metadata (`ArtifactMetaSchema`) and its bytes from `offset`, at most `turn.start.limits.chunkBytes`; `artifact.write` (`begin`, `chunk`, `commit`, `abort`) makes a file artifact of the session or a new version of one of its own, streamed with backpressure into the Object store and committed in Postgres within the Tenant's and the Environment's artifact limits. The scope is always the run's session: its own artifacts, and the Tenant-wide ones its messages named; anything else is the new error code `not_found`, alike. A write's `key` makes it idempotent within the session (`artifact_versions.write_key`, migration 0028), and its `effectId` links the artifact to a tool call of the turn, whose call id `artifact.created` carries. An upload the run leaves open commits nothing. Client helpers: `readArtifact`, `openArtifactWrite`, `writeArtifactBytes`, `toBase64` and `fromBase64` in `@nylorun/core/harness-api`.
  - **Our harness runs the artifact tools.** `read_artifact` (every agent) and `save_artifact` (with a sandbox) are our engine's tools, defined in `@nylorun/harness` (`artifactToolsFor`, `runArtifactTool`) and run over the seam and the run's sandbox files (`HarnessExecutors.files`, `SandboxManager.writeBytes`); their calls are kind `harness`. `save_artifact` keys its write by its effect id. `read_artifact` takes `path` with a sandbox, which copies the whole artifact into it, and hands a file of any other type to the model as a file of the result (the Model Gate writes the note for one the model does not read; `artifact.unsupported` is gone). Its page is harness configuration, `createHarness({ artifactPageBytes })` (32 KiB by default), and now always ends on a whole character. `runDurable` takes `engineTools`; `apiHost` takes the engine's configuration.
  - **The Runtime pins no artifact tools.** `runtimeManifestFor` has no `save` or `read`; `RUNTIME_TOOL_NAMES` no longer holds the two names, so an author tool may take one (our harness then refuses the turn). A session without a sandbox or skills pins its definition unchanged. Core no longer runs either tool (`tenant/artifact-tool.ts` is gone). Migration 0029 closes every agent session that pinned them (`closedReason: "protocol_15"`, `409 session_closed`); workflow sessions carry over.
  - **Media types are core's.** `contentTypeFor`, `essence`, `normalizeContentType`, `isText`, `isModelImage`, `modelInputOf`, `inputLabel`, `extensionFor`, `unreadableReason`, `MODEL_IMAGE_TYPES` and `DEFAULT_CONTENT_TYPE` are exported from `@nylorun/core/contracts`, for the Runtime and harnesses alike.
  - `PROTOCOL_VERSION` 15 with required feature `harness-boundary`; `HARNESS_API_VERSION` 4. The SDKs and the CLI send protocol 15.

- efe5874: **Studio's Environments page is laid out like Sessions, grouped by environment manifest.**

  - One table of every Environment: its manifest and version (or inline fields), kind, state, owner guard, labels, sessions and last use. It filters to one manifest from the table, the **All manifests** menu or the manifests now listed under Environments in the sidebar with their counts (`/environments?manifest=<name>`, `?manifest=-` for inline fields). A label in the table filters on it (`?label=key=value`).
  - Filtered to a manifest, a one-line bar shows its latest version and who saved it, with **View manifest** (its JSON in a side panel, with Copy JSON) and **New version**; **New manifest** is in the menu. **New Environment** makes one from the filtered manifest, or asks which manifest or inline fields.
  - Studio's proxy now forwards environment manifest reads and saves (`GET /v1/environment-manifests…`, `PUT /v1/environment-manifests/{name}` with `If-Match`) and Environment forks (`POST /v1/environments/{id}/fork`). Before, the manifests list failed with `404 Unsupported Studio operation` and forking from an Environment's page failed the same way.

- d23a195: **Studio shows when each session was last active, and a session's token usage.**

  - **Last activity.** The Sessions table has a **Last activity** column: the session's last committed event, else when it opened. Sessions list newest activity first, and the column's header sorts oldest first. Studio reads the list in pages of 200 (`GET /v1/sessions?limit=200`, Host feature `session-reads`); a Runtime without it is listed as before, with no times.
  - **Usage tab.** A session's inspector has a **Usage** tab: its recorded tokens (total, input, output, cache read and write, reasoning), cost and model calls, what the totals count twice or leave out, and each model call with its model, tokens and cost. It is read again when a turn ends. The proxy now allows `GET /v1/sessions/{id}/usage` and `GET /v1/sessions/{id}/calls/model`.
  - **Hide the inspector.** A button in a session's header hides the inspector so the chat takes the whole width, and shows it again; the browser remembers the choice.
  - **Message times.** A chat message shows its time while it is hovered or focused, with the full time in its tooltip.
  - **New session in the sidebar.** **New session** moved from the Sessions table to the top of the sidebar, so it is on every page; it is a menu of the registered agents, and an icon when the sidebar is collapsed.

### Patch Changes

- ebe7348: **The harness decides how files reach the model; the Model Gate only fetches and translates (protocol 15).** The second step of the harness boundary, still protocol 15 and Harness API 4. See MIGRATION.md.

  - **Any file may be sent.** A message naming a file the model does not read is accepted: `422 attachment_unsupported` and its error code are gone, and AG-UI and A2A accept such files too. Files are still held to the artifact size limits at upload.
  - **`turn.start.model`** is the model descriptor (`ModelDescriptorSchema`): the provider, id, inputs, context window and output limit of the model the turn's calls use, absent for flows and without a model. One resolution (`model/descriptor.ts`) serves it, the catalog's inputs and the gate.
  - **Our engine shows each file.** An image or document the model reads goes as its artifact reference, a text file is read over the artifact seam and inlined as a `<file>` block, and anything else (past `modelFileBytes`, a kind the model does not read) is a note it writes. `fileView`, `representFiles`, `fileBlock`, `fileNote` and `mediaReferenceLine` (moved from `@nylorun/core/define`) are exported from `@nylorun/harness`. A budget from the descriptor bounds the prompt before the first answer, and compaction counts files as the model gets them.
  - **The Model Gate refuses instead of writing notes.** A text file as a media part, or a kind the model or its API does not read, fails the call with the new model failure code `unsupported_input`; a reference it cannot fetch fails `invalid_request`. Nothing is sent, and neither is retried.
  - **Structured answers are the engine's.** `ModelCall.outputSchema` is removed: our engine writes the JSON instruction and parses the answer (fenced, with control characters repaired; `parseJsonWithRepair` ported from pi-ai). `message.assistant` for a structured answer now carries its JSON text.
  - **`read_artifact`** refuses a file the turn's model does not read (`artifact.unsupported`, with the reason).
  - `unreadableReason` is removed; `isOffice` joins the media type helpers in `@nylorun/core/contracts`.
  - Studio's file picker accepts every file, and the refusal chips are gone.

- ff6470e: **The harness writes the model's instructions and defines the sandbox and skill tools; no `runtime` block (protocol 15).** The third step of the harness boundary, still protocol 15 and Harness API 4. See MIGRATION.md.

  - **No `runtime` block.** The Runtime no longer pins model-facing text or tools on a session's manifest: a session pins its definition as registered (`manifestHash` equals `definitionHash`) and keeps its sandbox spec on the session. The manifest schema refuses `runtime` with what replaces it (`REMOVED_MANIFEST_FIELDS`). `runtimeManifestFor`, `runtimeToolOf`, `RuntimeManifest`, `RUNTIME_TOOL_NAMES`, `isRuntimeToolName`, `createSandboxTools`, `SANDBOX_INSTRUCTIONS`, the skill tool names, `isSkillTool`, `SKILLS_USAGE`, `formatSkillCatalog` and `skillOfToolCall` leave `@nylorun/core/define`; `RUNTIME_PART_ID` is `SESSION_PART_ID` (`"session"`), and `agentFrom` takes `sessionInstructions`. `@nylorun/agents` no longer re-exports the skill catalog helpers. Migration 0030 closes the agent sessions that still pinned a `runtime` block (`closedReason: "protocol_15"`).
  - **`turn.start` states facts.** `environment` (`TurnEnvironmentSchema`: `{id, kind, sandbox?: {workspace}}`) and `routing.sandbox.spec` (the pinned spec) join the agent's `skills`.
  - **Our engine words them.** `@nylorun/harness` writes the skill catalog, the sandbox note and the skills' folder note, and defines the six sandbox tools, `load_skill` and `read_skill_resource`, in the order and bytes the `runtime` block had, so the prompt's prefix is unchanged (`engineToolsFor`, `sandboxTools`, `sandboxInstructions`, `skillCatalogText`, `skillFolderNote`, `skillTools`, all exported for a harness of your own). The skill tools run in the harness over `definition.file` (`runSkillTool`), and core no longer runs them (`tenant/skill-tool.ts` is gone). The sandbox tools' limits are harness configuration (`createHarness({ sandboxTools })`, `harnessExecutors({ sandboxTools })`, `DEFAULT_SANDBOX_TOOL_LIMITS`), as is the most a skill read takes into the context (`createHarness({ skillReadBytes })`, 10 MiB by default), held to the run's `limits.recordEntryBytes`.
  - **Effects name their target.** A tool effect carries `target: {kind: "mcp" | "http" | "sandbox" | "harness" | "platform"}` (`EffectTargetSchema`) and may carry `skill`; the record routes by the kind, never by the tool's name, and a call without a target or one the session lacks is `tool.unavailable`. `hello.features.tools` and `NativeToolSchema` are removed, no tool name is reserved, and the record keeps the skill the intent names when the agent has it. A skill tool's `tool.completed` is `kind: "harness"` (it was `platform`).
  - **Studio** drops the manifest panel's Runtime section: it shows the sandbox tools when the session's Environment has a sandbox.

- f443475: **The harness builds the MCP tool list and shapes tool results; tools are identified by server and tool (protocol 15).** The fourth step of the harness boundary, still protocol 15 and Harness API 4. See MIGRATION.md.

  - **Tools have an identity.** An MCP tool call's target is `{kind: "mcp", server, tool}` (the server's own name for the tool) and an HTTP tool call's `{kind: "http", tool}` (its declared name); `platform` is gone. `toolName` is the model's name, for display. The record checks an MCP call against the session's discovery (`tool.unknown`) and the turn's tool settings (`tool.disabled`), and `tool.completed`, tool-call rows (`tool`), approvals (`Approve server / tool?`, `interaction.tool`) and traces (`nylorun.tool.identity`) carry the identity. The Tool Gate matches a call to its journaled target.
  - **Tool policy keys on identity.** A rule's `tool` is the tool's identity, never the model's name. A rule whose `tool` has `__` in it is refused at `PUT /v1/tenant/tool-policy`; a stored one makes the policy unreadable, so every call is denied (and `GET` answers `409`) until the policy names the tool by `server` and `tool`.
  - **`turn.start.mcp` states facts.** The session pins what its servers listed, raw (`McpSnapshot` v2: servers, scrubbed instructions, tools as named); each turn gets `mcp` (`McpFactsSchema`: every tool with `enabled` and the manifest's `deferred` hint) in place of `sessionTools` and `routing.mcpSnapshot`, and `session.mcp` answers `{mcp}`. `mcp.discovered` has no `renamed` or `deferred`. Migration 0031 closes the sessions that pinned the former snapshot (`closedReason: "protocol_15"`).
  - **Our engine names, defers and searches.** `@nylorun/harness` names MCP tools (`mcpToolName`, `mcpToolNames`, within the 64-character provider ceiling), defers them by the manifest's setting or the model's window and pins that layout in its state (`mcpToolSet`, `McpLayout`), and runs `tool_search` (BM25) itself; core's `tool_search`, `deferredToolsTools`, `TOOL_SEARCH_TOOL` and `TOOL_CALL_TOOL` leave `@nylorun/core/define`, and `runDurable` takes `mcp` instead of `sessionTools`.
  - **Our engine shapes tool results.** Core no longer stores large or binary tool results: the record refuses an outcome past `limits.recordEntryBytes` (`limit_exceeded`). Our engine spills them with `artifact.write`, keyed by the call and its bytes (`spillKey`), with a preview, an image as a file for a model that reads images, and one budget per step (`shapeToolOutcome`, `StepBudget`, exported for a harness of your own). The Tool Gate still scrubs credentials and refuses answers past `limits.toolAnswerBytes`.
  - **Harness configuration.** `createHarness({ mcpTools, toolResults })` sets the deferral share, characters per token, fallback window, the note's instruction length, `tool_search`'s limits, the inline cap, preview head and tail, step budget, stub, small size and entry envelope (`DEFAULT_MCP_TOOL_CONFIG`, `DEFAULT_TOOL_RESULT_CONFIG`).
  - **The MCP preview** names tools as Nylorun's engine would (`modelName`, `renamed`) and shows a server's instructions uncut.
  - **Studio** shows an MCP tool as `server / tool` in tool and approval cards, with the model's name, and links the artifacts a tool's result was stored in.
  - **`examples/harness-minimal`** spills a large `bash` output with `artifact.write` and keeps a preview; its README shows how a harness of your own offers MCP tools.

- 23774c4: **The last hard-coded limits are configuration.** Still protocol 15 and Harness API 4. Every default is the value before. See MIGRATION.md, and DEPLOYMENT.md's Runtime limits and Host tuning.

  - **21 more Runtime limits** (`GET`/`PUT /v1/tenant/limits`): a message's parts (`messageParts`), page sizes (`pageItems`, `exportPageItems`, `environmentEventItems`; a page asked larger holds that many), labels (`artifactLabels`, `labelKeyChars`, `labelValueChars`), a manifest's setup command, descriptions and secret hosts (`setupCommandChars`, `manifestDescriptionChars`, `secretDescriptionChars`, `secretHosts`), a failed pod's reason (`setupReasonChars`, `setupCommandExcerptChars`), secret values (`secretValueChars`), the tool policy and budgets (`toolRules`, `toolRuleFieldChars`, `toolRuleTextChars`, `modelBudgets`) and flows (`flowConcurrency`, `flowMapItems`, `flowLoopIterations`, replacing the `NYLORUN_FLOW_*` variables no Host read). Request schemas lose these maxima; the Runtime checks the Tenant's.
  - **More Host tuning** (`NYLORUN_TUNING`): token lifetimes and clock tolerance (`keys.*`), the advance deadline and grace (`execution.*`), `nylorun-operate`'s waits, the credential store's lock, sweep arming, Postgres batches and the replication pool, a basin repair's log cadence, egress sockets, the engine poll and sandbox memory floor, MCP listing pages and diagnostics, sandbox helper commands, the scrub threshold, exec event and local stream sizes; and in the engine, `flowValueChars` and `toolResults.minPreviewBytes`.
  - **The CLI's own waits are `NYLORUN_CLI_TUNING`**: `nylorun start`'s waits and polls, the Compose healthchecks and WAL cap, and `nylorun local sandbox`'s waits.
  - **Studio follows the Runtime's limits**: no upload cap of its own, the Tenant's `requestBodyBytes` read for a write it parses past the default (`@nylorun/agents` exports `RUNTIME_LIMIT_DEFAULTS`), no CPU cap in its form.
  - **Kept, each justified where it is defined**: Linux's `MAX_ARG_STRLEN` (a setup command's ceiling) and `PATH_MAX` (a link target), a model-facing tool name's 64 characters, RFC 6838's media type length, Postgres's 65,535 bind parameters, a tmpfs page, and identifier grammars (the protocol's).

- 6772612: **The remaining request, upload, token and sandbox limits are Tenant settings.** Still protocol 15 and Harness API 4. See MIGRATION.md and DEPLOYMENT.md's Runtime limits.

  - **27 more Runtime limits** in `GET`/`PUT /v1/tenant/limits`, each with today's value as its default and a ceiling from a dependency (a JavaScript string or timer, a request read as one string, a Harness API frame, a JavaScript number): request bodies and inline files (`requestBodyBytes`, `inlineFileBytes`), `a2aWaitMs`, `errorExcerptChars`, `traceContentBytes`, an Environment's labels, setup and input files (`environmentLabels`, `environmentSetupCommands`, `environmentFiles`, `environmentFilesPerEntry`, `environmentSecretSlots`, `setupCommandMs`, `setupOutputChars`), disk versions (`diskVersionEntries`, `diskVersionBytes`, `diskLeaseMs`, `diskPodWaitMs`; an Environment's manifest may lower the first two with `limits.disk`), model calls (`modelRequestMs`, `modelIdleMs`, `modelAttempts`, `modelRetryDelayMs`, `modelProviderRetries`, `modelRetryDelayMaxMs`, read by the gates for each call) and tools (`toolAttempts`, `httpToolTimeoutMs`, `mcpPreviewMs`, `mcpMetadataBytes`, and the new `mcpSnapshotBytes`: what a session pins of its MCP servers' tools and instructions, past which a server is left out with a diagnostic).
  - **Schema maxima are checked against the Tenant's limits**: an Environment's labels, setup commands, input files, files per entry, secret slots and setup timeout, and an HTTP tool's `timeoutMs` (at deploy and at each call). `limits.environments` and `lifecycle.stopGrace` lose their arbitrary caps; an identity file's issuer takes any number of grants and `jwksFetch` settings.
  - **`turn.start.limits` carries only a harness's limits** (`HarnessLimitsSchema`, `harnessLimitsOf`), and a harness drops one it does not know. `transcriptUpdates` takes `recordEntryBytes` and fills each event up to it; `CHUNK_BYTES` is gone.
  - **Constants a dependency or a standard fixes stay, named for it**: a token is read up to Node's `http.maxHeaderSize`; artifact names and folder paths keep `FILE_NAME_MAX` (255) and `FILE_PATH_MAX` (1,024); a skill file's path is what `FILE_PATH_MAX` leaves under its mount folder; `tracestate` keeps W3C's 512.
  - **Removed**: `ENVIRONMENT_LABELS_MAX`, `ENVIRONMENT_SETUP_MAX`, `ENVIRONMENT_SETUP_TIMEOUT_MAX_MS` (now `ENVIRONMENT_SETUP_TIMEOUT_DEFAULT`), `ENVIRONMENT_FILES_MAX`, `ENVIRONMENT_SECRET_SLOTS_MAX`, `TOKEN_ENVIRONMENT_GRANTS_MAX`, `HTTP_TOOL_MAX_TIMEOUT_MS`, `READ_ARTIFACT_MAX_BYTES` and `CHUNK_BYTES` from `@nylorun/core`; the image checks (`decodeImageBase64`, `validateImageBytes`, `IMAGE_MEDIA_TYPES`, `MAX_IMAGE_BYTES`), the Tenant configuration's `modelCall` and `TrustedIssuersOptions`' `refetchMs`/`maxAgeMs` from `@nylorun/runtime`. Studio's Environment form no longer caps setup commands and input files at 16: the Runtime checks the Tenant's limit.

- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [0a2fbc5]
- Updated dependencies [ebe7348]
- Updated dependencies [ff6470e]
- Updated dependencies [f443475]
- Updated dependencies [cf425c6]
- Updated dependencies [23774c4]
- Updated dependencies [b1e815d]
- Updated dependencies [2459430]
- Updated dependencies [f2e9b0a]
- Updated dependencies [6772612]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.23.0-beta
  - @nylorun/admin@0.18.0-beta

## 0.25.1-beta

### Patch Changes

- 1fbd4eb: Studio's message box stays focused while a turn runs: it is read-only, not disabled, until the turn ends, so dictation and other assistive tools that paste into the focused field reach it for the next message without a reload.
- b897c60: Studio renders an assistant reply as GitHub-flavored Markdown: tables, bold, lists, links and code show formatted instead of as raw `|` and `**` text. Raw HTML in a reply stays escaped text, and a reply that is not a string still shows as JSON.
- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [620072d]
- Updated dependencies [a0cf8b2]
- Updated dependencies [000ff75]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.22.0-beta
  - @nylorun/admin@0.17.1-beta

## 0.25.0-beta

### Minor Changes

- 104f24f: **Environment manifests, and Environments that never change (protocol 14).** An Environment's definition can now be saved like an agent: a named, versioned environment manifest, written as a JSON file with a published schema and checked with a plan before it is saved. An Environment is made from one version and keeps it for life; a save changes no Environment. The Runtime speaks protocol 14 only; sessions, Environments and vaults carry over. See MIGRATION.md.

  - **Environment manifests.** `PUT /v1/environment-manifests/{name}` saves the next version, or answers the latest `unchanged`; `If-Match: <version>` refuses a save over a newer one (`412 manifest_changed`), and `?dryRun=true` answers the plan (changes, errors, warnings, the Environments behind) and saves nothing. Each version records `savedBy`. `GET` (latest), `GET /v1/environment-manifests`, `.../versions`, `.../versions/{n}` and `DELETE` (refused while an Environment names it, `409 manifest_in_use`). Migration 0025.
  - **Pinned Environments.** `PUT /v1/environments/{id}` takes `manifest: "name"` (the latest at creation) or `"name@n"`. On an existing Environment only `labels` and `ownerUserId` may change; fields that match are accepted, and anything else is `409 environment_immutable` with `details.fields`. The view's `recipe` is now `manifest`, with `manifestName`, `manifestVersion`, `manifestHash` and `slots`; `version` and `appliedVersion` no longer move. `environment.created` names the manifest.
  - **Secret slots.** A manifest's (or inline) `secrets` declares each secret's name, type, binding, `required` and `description`, never a value. On such an Environment a secret write sends only `{ value }` (or `{ headers }`), the binding comes from the slot, and an undeclared name is `409 secret_not_in_manifest`.
  - **`requires`.** Agent manifest v7 takes `requires: { sandbox?: "none" | "any" | "pod", secrets? }` (`.requires()` in `@nylorun/core/define`), checked when a session opens (`409 environment_unsuitable`, `details.missing`). Turn variants keep it.
  - **Dry runs.** `PUT /v1/agents/{id}?dryRun=true` checks a definition and saves nothing (`dryRun: true` in the answer).
  - `@nylorun/core`: `PROTOCOL_VERSION` 14, `HOST_PROTOCOL` `{ min: 14, max: 14 }`, required feature `environment-manifests`; `EnvironmentManifestSchema`, `EnvironmentSecretSlotSchema`, `parseEnvironmentManifestRef` and the view, plan and save schemas; JSON Schemas at `@nylorun/core/schemas/environment-manifest.json` and `@nylorun/core/schemas/agent-manifest.json` (`$id` `https://docs.nylorun.com/schemas/environment-manifest/v1.json` and `.../agent-manifest/v7.json`).
  - `@nylorun/agents`: `client.environments.manifests` (`save`, `plan`, `get`, `list`, `versions`, `delete`), `environmentManifest()`, `EnvironmentInput` (was `EnvironmentRecipeInput`), value-only `secrets.put`, and `saveAgent(agent, { dryRun })`.
  - **Studio** edits only an Environment's labels and owner guard, shows the manifest it was made from, and its setup and files are read-only.
  - `nylorun environments put` help says what it runs never changes.

- c96b9a8: **An agent manifest is flat: manifest v7, a `runtime` block the Runtime writes, and tools known by name (protocol 13, Harness API 3).** A manifest listed capabilities, each with its own instructions, tools, skills and servers, and the Runtime added its own as more capabilities. Now the agent's parts sit at the top level, a plugin's skills and servers say which plugin brought them, and what the Runtime adds to a session's agent is one `runtime` block. A fresh start: the Runtime speaks protocol 13 only, so save your agents again; sessions from protocol 12 do not carry over. See MIGRATION.md.

  - **Manifest v7.** `{ manifestSchemaVersion: 7, id, name?, description?, metadata?, outputSchema?, instructions?, tools?, skills?, mcpServers?, runtime? }`. Versions 3 to 6 and a `capabilities` field are refused with a message to rebuild. `SkillManifest.plugin` and `McpServerManifest.plugin` are `{ name, version? }`, set by `.plugin(dir)` from `plugin.json`.
  - **The `runtime` block.** `{ sandbox?, tools?, instructions? }`, written only by the Runtime when a session pins the agent: the sandbox spec and tools, `save_artifact`, `read_artifact`, `load_skill` and `read_skill_resource`, the skill catalog and the notes that go with them. A definition or a turn variant that sets it is refused. `runtimeManifestFor` in `@nylorun/core/define` replaces `sandboxCapabilityManifest`, `artifactsCapabilityManifest` and `toolsCapabilityManifest`. `.skills()` and `.plugin()` no longer add the skill tools or the catalog.
  - **Names.** An agent's tool may not take a Runtime tool's name (`RUNTIME_TOOL_NAMES`) or contain `__`, and names are unique across tools, skills and servers.
  - **Turn variants** may remove tools, tighten MCP servers and change instructions, name, description and metadata. Skills are fixed, and a variant never sets `runtime` or changes `outputSchema`.
  - **Tools by name.** `capabilityId` is gone from `tool.completed`, `mcp.discovered`, tool call rows, `EffectIntent`, gate requests, checkpoints and `SessionToolRef`. An HTTP tool's `server` is its URL's host. `Implementations` is `{ tools }`, keyed by tool name (`Agent.from(json, { tools })`), `AgentBinding.declarations` is `parts`, and observe events say `partId`.
  - **Harness API 3.** `hello.capabilities` is `features`, and the `harness` pseudo-capability is gone: a native tool is known by its name, and one whose name is taken fails the turn at its start. `createHarness({ features })` in `@nylorun/harness`. `examples/harness-minimal` speaks it.
  - **Studio.** The Agent tab shows instructions, tools (HTTP and agent badges), skills and MCP servers, each skill and server with its plugin's badge and a filter by plugin, and a session's Runtime section: its sandbox, tools and instructions.
  - `@nylorun/core`: `PROTOCOL_VERSION` 13, `HOST_PROTOCOL` `{ min: 13, max: 13 }`, required feature `flat-manifest`, `HARNESS_API_VERSION` 3; `PluginLabel`, `RuntimeManifest`, `RUNTIME_TOOL_NAMES`, `isRuntimeToolName`, `runtimeToolOf`, `isSkillTool`, `SKILLS_USAGE` and `formatSkillCatalog` in `/define`.
  - `@nylorun/agents`, `@nylorun/admin`, `@nylorun/studio` and `nylorun` send protocol 13.

- 94bf329: **Each model says what it reads, a file it does not read is refused before a turn starts, and a file is an artifact the model reads again after its turn (protocol 12).** A message could name any file, and a model that could not read it failed the turn at its model call; every later turn sent the file's bytes again. Now the Runtime knows what the Tenant's model reads, checks a message's files when it is accepted, and sends a file's bytes only in the turn that brought it. Protocol 12 only adds to 11: the Runtime serves both.

  - **Model inputs.** A model reads `text`, and `image`, `pdf`, `office`, `audio` or `video` when its catalog says so or the operator adds it where its API carries it natively (images everywhere; PDFs on the Anthropic, OpenAI, Azure and Google APIs; Office documents on the OpenAI Responses APIs; audio and video on Google's APIs and OpenAI-compatible completions). `GET /v1/tenant/models` gives each model `inputs` and `addableInputs`, `GET /v1/tenant/providers` each provider's `inputs`, and **`PUT /v1/tenant/models/inputs`** (the Management API; `admin.models.setInputs({ provider, model, inputs })`) sets the added ones, kept in the Tenant setting `model.inputs`. The Model Gate gives the provider adapter a model with an added image, so it is sent.
  - **A custom endpoint reads text only by default.** It used to be sent images. Set `settings.inputs` on `PUT /v1/tenant/model` (`image`, `pdf`, `audio`, `video`) for what yours reads; `office` is refused there. See MIGRATION.md.
  - **The accept check.** A message naming a file of a type the Tenant's model does not read is `422 attachment_unsupported`, with `details.parts` (`artifactId`, `name`, `mediaType`, `reason`), and no turn starts. Only the type is checked, never the size. Without a model in the vault nothing is refused.
  - **Files as artifacts.** After its turn a file is a reference line, `[Uploaded artifact "name" · <artifactId> v<n> · read_artifact to view]` (a tool's: `[Tool <name> returned artifact …]`). Our harness sends the turn's own files once more, as media, in one user message after the conversation, so a message reads the same in every later call. At the gate, an image the model reads is an image, a text file a `<file>` block, and any other file, or one that cannot be read, a note: no file fails a call. PDFs, Office documents, audio and video are notes until the gate sends them natively.
  - **`read_artifact` for every agent.** Every agent's session has it (an agent that declares its own keeps it), so every agent session pins its definition with it added. It takes a `version`, reads the Tenant-wide artifacts the session's messages named, and shows any file the Tenant's model reads; one it does not read fails `artifact.unsupported`.
  - **Compaction** keeps the summarized part's reference lines (`files` on the compaction entry), and counts the turn's files by type and size in its token estimate.
  - `@nylorun/core`: `PROTOCOL_VERSION` 12, required feature `model-inputs`, `HOST_PROTOCOL` `{ min: 11, max: 12 }`, error code `attachment_unsupported`; `MODEL_INPUTS`, `ModelInputSchema`, `PutModelInputsRequestSchema`, `ModelInputsViewSchema`, `CustomModelSettings.inputs`; `mediaReferenceLine` and `mediaReferenceOf` in `/define`; `TranscriptCompactionEntry.files`.
  - `@nylorun/agents`, `@nylorun/studio` and `nylorun` send protocol 12.

- 6014c0f: **Attach files to a message.** The message card has a paperclip, and a paste or a drop onto the card attaches files too. Each file shows as a chip, an image's thumbnail or a file icon with its name and size, until the message is sent. The picker offers what the active model reads, from its provider's `inputs` (text and images when the Runtime does not say). Files go as they are: Studio resizes and converts nothing. On **Send** each file is uploaded into the session, then the message goes as text and file parts. When the model does not read a file (`422 attachment_unsupported`), the draft and its chips stay, the refused chips say why, and a resend does not upload the other files again. In the chat, a message's files show their name, type and an image's thumbnail, and open the artifact. The Events table sums up such a message as its text and how many files it carries.

  The proxy streams an attachment to `POST /v1/artifacts`, keeping only `name` and `sessionId`, into a session that exists; it needs a `Content-Length` and refuses a file over `maxUploadBytes` (a new Studio server option, 32 MiB by default). It also allows `PUT /v1/tenant/models/inputs` for Model settings.

  **Model inputs in Model settings.** Each connected provider's model has an **Inputs** line: what its catalog reads is checked and fixed, and what the operator may add (`addableInputs`) toggles through `models.setInputs()`. The custom endpoint's form has Images, PDF, Audio and Video checkboxes, saved in `settings.inputs` and restored when the form opens. The provider form now scrolls when it is taller than the window.

- 0b7cbbd: **Studio shows an Environment's connections.** The Environment page's Events tab filters all events, its lifecycle, or the connections its sandbox opened, each with its host, outcome, bytes and the turns that were running. A session's Environment tab lists the connections a pod Environment opened while that session's turns ran, and names the other sessions whose turns ran too, since a connection is the Environment's. `@nylorun/agents` exports `ENVIRONMENT_EVENT_TYPES` and the types `EnvironmentEventType` and `EgressRunningTurn`.
- 9b07bdd: **Studio and the starter for environment manifests (protocol 14).**

  - **Studio, Environments page:** lists the environment manifests (each one's latest version, its kind, how many Environments were made from it, and who saved it). It saves a new version from JSON, with Check showing the plan first, under `If-Match`, so a save over someone else's is refused. It also makes an Environment from a version. Studio is one more client: any credential that may write Environments can do the same from the CLI or the SDK.
  - **Studio, Environment page:** shows the manifest version it was made from and whether a newer one exists ("Fork to vN"), the Environment it was forked from, its secret slots set or missing, and its pod's image digest. **Fork** opens the fork with its plan (disk, secrets copied and left behind, slots still missing, changes) before it makes the new Environment.
  - **The starter** ships `environments/scratch.json` (a virtual workspace with no network). `src/main.ts` saves each manifest in `environments/` beside the agents.
  - `@nylorun/agents` exports the manifest and fork contract types (`EnvironmentManifestView`, `EnvironmentManifestPlan`, `EnvironmentForkPlan`, …).

- c8e640b: **A tool call is traced from the log alone to its skill or MCP server and the plugin that brought it.** No protocol change beyond 13. See MIGRATION.md.

  - **`tool.completed`** gains `skill` and `plugin` (`{ name, version? }`), and tool call rows (`GET /v1/sessions/{id}/calls/tool`, `session.toolCalls()`) gain `skill` and `plugin`, `null` when there is none. An MCP call gets its server's plugin. `load_skill` and `read_skill_resource` get the skill they name, and a sandbox tool whose input names `/skills/<name>/` gets that skill; both get the skill's plugin.
  - **`kind: "harness"`** (`TOOL_CALL_KINDS`): a tool the turn's harness declared in `hello.features.tools`. Such a call said `platform` before.
  - **`mcp.discovered`** names each server's `plugin`.
  - `@nylorun/core`: `skillOfToolCall`, `pluginOf` and `ToolCallTrace` in `/define`.
  - **Studio** shows each tool call's kind, server or skill, and a plugin badge, in the chat and the event details and summaries, and the plugin of each server `mcp.discovered` lists.

### Patch Changes

- 3a32a57: **Files by hash and images by digest.** An Environment's `files` entry may name files by content hash, and a pod Environment runs its image by digest once a pod ran it.

  - **Files by hash.** `{ path, files: { "<relative path>": "sha256:<hex>" } }` copies each definition file the Tenant holds (`PUT /v1/files/sha256:<hex>`, at most 10 MiB each, at most 1000 per entry) under `path`, before `setup`. A file the Tenant does not hold is refused when the manifest is saved or the Environment made. The engine reads them as a folder through `host/files/{index}`. `@nylorun/agents`: `environmentFiles(path, contents)` hashes them, and `manifests.save(manifest, { files })` and `plan()` upload those the Runtime lacks.
  - **Images by digest.** The sandboxes service reports the workload container's `imageID`; the first time a pod is ready the Runtime records it (`pod.imageDigest` in the view) and every later apply runs that digest, so a stop, relaunch or reset never pulls another image under the same tag. A fork pulls afresh. Migration 0027.
  - **Studio** lists files by hash on the Environment page.

- f5c8a64: **The sidebar holds Sessions and Environments only.** Artifacts is no longer a sidebar entry: an artifact opens from where it belongs, a session's Outputs tab or an Environment's Disk or Setup & files tab. `/artifacts` and `/artifacts?selected=<id>` still open, so existing and embedded links keep working.
- 9d33ed9: **A better message box in a session's chat.** The text and one round button now sit in a single card, with the model picker under it. The box grows with its text, **Enter** sends and **Shift+Enter** adds a line. While a turn runs the button stops it, taking over from the **Cancel** button in the session header. The chat opens at the newest message, follows new ones while you are at the bottom, and offers a button back to the latest when you scroll up. The bar above the chat is gone: the session's short id (click to copy), its status and its Environment now sit in the page header next to the agent's name, the header drops the Tenant badge the sidebar already shows, and Refresh is an icon button. The inspector's tabs read Events, Agent (Workflow for a flow), Environment, Outputs.
- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [3a32a57]
- Updated dependencies [af90d1e]
- Updated dependencies [104f24f]
- Updated dependencies [c96b9a8]
- Updated dependencies [94bf329]
- Updated dependencies [b5ea2b5]
- Updated dependencies [f44c018]
- Updated dependencies [bc22487]
- Updated dependencies [0b7cbbd]
- Updated dependencies [9b07bdd]
- Updated dependencies [c8e640b]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.21.0-beta
  - @nylorun/admin@0.17.0-beta

## 0.24.0-beta

### Minor Changes

- 35e29b7: **Environments replace sandboxes and vaults (protocol 11). This is a fresh start: upgrading deletes your sandboxes, their disks and every vault except the model's, and closes every open session (its history stays readable).** List what you have before upgrading; see "Environments replace sandboxes and vaults" in MIGRATION.md.

  An Environment is where sessions run: one sandbox (kind `virtual`, `pod` or `none`) with a recipe that can change, and one vault of secrets for its shell, MCP servers and HTTP tools. The app decides who uses which Environment; the Runtime keeps it by id and holds its lifecycle.

  - `@nylorun/core`: protocol 11 (the Host accepts 11 only; older clients get `426`), required feature `environments`. `PutEnvironmentRequestSchema`, `EnvironmentViewSchema` (`recipe`, `version`, `appliedVersion`, `ownerUserId`, `lastUsedAt`), `PutEnvironmentSecretRequestSchema`, `EnvironmentSecretViewSchema`, `ENVIRONMENT_EVENT_TYPES`, `TenantEnvironmentsConfigSchema`, `environmentGranted`. `PutSessionRequest.environment` replaces `sandbox`, `vaultIds` and `credentialSelections`; `SessionView.environment` replaces the session's sandbox and vault fields. Error codes `environment_busy`, `environment_unavailable`, `environment_lost`, `environment_not_granted`, `environment_owner_mismatch` and `session_closed` (the `sandbox_*` codes and `sandbox_expired` are gone); session events `environment.state`, `environment.exec` and `environment.attached`; scope `environments:write`. Credential coverage takes `environmentId` and answers `covered` or `missing`; the MCP preview takes `environmentId`. The vault Management schemas are removed.
  - `@nylorun/runtime`: `/v1/environments/{id}` replaces `/v1/sandboxes/{id}`: `PUT` creates, finds or changes one (`kind` and `storage` fixed; a recipe change bumps `version`; a pod gets a new image or resources at its next start from stopped, a new allowlist within seconds), with list by label, events (`nylorun.environment-event/1`), stop, reset and delete. Each Environment owns one vault: `PUT|GET|DELETE /v1/environments/{id}/secrets/{name}` on the Runtime API, write-only, with a second credential for a host or URL refused at the write (`409 credential_conflict`). An optional owner guard (`ownerUserId`) is checked when a session opens and at every turn start. `lifecycle.deleteAfter` deletes an Environment unused that long; TTL and `onExpiry` are gone. Kind `none` holds secrets for MCP-only agents. `/v1/tenant/vaults`, user and installation vaults, the Tenant's default sandbox, inline sandboxes and `{ session }` sharing are removed. The Tenant setting is `environments.config` (`limits.environments`). Identity files grant `environments:` (an old `sandboxes:` key, or `sandboxes:write`, stops the Runtime with a message naming the new key). Migration `0020_environments`.
  - `@nylorun/harness`: the Harness API claims `environment.state` and `environment.exec`, and its workspace fields name `environmentId`.
  - `@nylorun/agents`: `client.environments` (`put`, `get`, `list`, `page`, `stop`, `reset`, `delete`, `events`, `secrets.put|list|get|delete`, `forSession`) replaces `client.sandboxes`; `createSession({ environment })`; `sessions.page({ environmentId })` filters by Environment. The AG-UI handler's session options take `environment`.
  - `@nylorun/admin`: `admin.coverage({ agentId, environmentId })` replaces `admin.vaults`; `admin.mcp.preview({ url, environmentId })`.
  - `@nylorun/studio`: Environments replace Sandboxes, with a create form, stop, reset, delete and their secrets; the Credentials forms write an Environment's secrets; New session picks an Environment and shows its coverage.
  - `nylorun`: `nylorun sandbox ls|rm` list and delete Environments; `nylorun mcp inspect --environment <id>` replaces `--vault`; `nylo reset --environments` replaces `--sandboxes`; `nylo doctor sandbox` reports the Environment limits.

- 6061a3a: **Tool approvals are the Tenant's tool policy.** An agent's manifest used to say which tool calls wait for a person, and only the Runtime's own harness asked; a harness built from the Harness API could skip it. Now the operator sets one tool policy for every agent and every harness, and the Runtime enforces it before anything is sent.

  - **`GET`/`PUT /v1/tenant/tool-policy`** (the Management API; `admin.toolPolicy.get()`/`.put({ rules })`): rules `{ effect: "allow" | "ask" | "deny", tool?, server?, kind?, agent?, when?, reason? }`. A rule matches a call when every selector it sets matches (`tool` and `server` take `*` globs; `when` tests input fields by dotted path with `equals`, `in`, `gt`, `gte`, `lt`, `lte` or `matches`). The strictest matching rule decides; a call no rule matches runs.
  - **Enforced for every harness.** Core decides an MCP or HTTP tool call as it journals it. `deny` fails it to the model as `tool.denied`, unsent. `ask` holds the call (`held` at `/calls/tool`) and pauses the turn with one `approval` interaction per held call (`turn.paused`, with the tool, its input and the reason). `approve` sends that exact call, or fails it as `tool.denied`. The Tool Gate runs only calls the journal holds running, so a held or refused call cannot run. Nothing holds a process while it waits: an approval survives a restart. A flow's HTTP stages are decided the same way.
  - **`approval` leaves the manifest.** `PUT /v1/agents/:id` and `saveAgent()` refuse a definition that sets `approval` on an HTTP tool, an MCP server or an MCP tool's settings; `http({ approval })` and `.mcp({ … approval })` throw; a turn manifest can no longer add one. The engine never asks for an HTTP or MCP tool's approval itself. A session pinned to a manifest saved with `approval: "always"` keeps it, as an ask.
  - `@nylorun/studio`: a paused session shows an approval card for each held call, with its tool, why it is held and its input, and **Approve** / **Deny**.
  - Migration: move each `approval: "always"` to an `ask` rule (see MIGRATION.md).

- 17a97e9: **Studio lists the Tenant's artifacts.** **Artifacts** is back in the sidebar: one table of every artifact, newest first, 50 at a time (`artifact-reads` pages), filtered by kind, session and labels. Each row names its owner: a session, an Environment's disk (linked to its Disk tab) or the Tenant itself, such as an input file for a pod's recipe. The artifact inspector shows the owner too. A Host without `artifact-reads` gets the session lookup as before, and opening an artifact by id still works.
- 1e2ff11: **Studio is built around Environments.** An Environment holds a session's sandbox, its vault's secrets and its disk versions, so Studio shows them together instead of as separate pages.

  - **Sidebar:** Sessions and Environments; Settings has Models only. **Artifacts** and **Credentials** are gone from the sidebar.
  - **Each Environment has its own page** at `/environments/<id>`, with tabs (`?tab=`):
    - **Overview:** its sandbox, recipe and use, as fields.
    - **Secrets:** the full Credentials editor, moved here.
    - **Disk:** keep a version of the disk, restore one, start a new Environment from one, delete one, and browse a version's files and changes.
    - **Setup & files:** a pod's setup commands and input files.
    - **Sessions** and **Events**.
  - **The recipe form** gains the harness, and for pods the setup commands and input files. Stop, Reset, Restore and Delete confirmations say how many other sessions name the Environment.
  - **Sessions:** a session's **Environment** tab shows the Environment it runs in, the recipe version it opened on, what the agent's MCP servers and HTTP tools get from its secrets, its disk, and the other sessions that share it, or that it names none. The tab only reads; changes are made on the Environment's page. The Artifacts tab is now **Outputs**.
  - **Old links redirect:** `/environments?selected=<id>`, `/settings/credentials?environment=<id>`, `/vault` and `/sandboxes` open the Environment's page, and `/artifacts?selected=<id>` still opens an artifact.
  - **The Studio proxy** also forwards `GET /v1/environments/{id}/versions`, `POST …/snapshot`, `POST …/restore` and `DELETE …/versions/{n}`.

### Patch Changes

- 8d8f8a7: **Studio: one session list, and Tenant settings in the sidebar.** **Sessions** replaces the sidebar's agents and their nested sessions: one table of every session in the Tenant (session, agent, owner, status), filtered to an agent with the table's Agent filter or the agents listed under Sessions in the sidebar, each with its session count. A flow's embedded agent that has sessions is a filter too. **New session** starts a session of the filtered agent, or of the agent picked from its menu, through the Environment picker. Sessions show in the list before any agent registers; the Tenant overview shows only while there are neither. Sandboxes and Artifacts sit under Sessions. The filtered list is `/sessions?agent=<agentId>`; `/agents/<agentId>` redirects there, and session URLs are unchanged. Models and Credentials are their own sidebar entries, pinned to its bottom, instead of tabs under one **Tenant settings** entry, and selecting the Tenant in the sidebar's header opens its Overview, beside the Runtime's status (Running, Connecting or Offline); the sidebar's footer of agent count and status is gone. Settings URLs are unchanged. A Tenant path Studio has no page for shows "Page not found" instead of the agent list.
- Pin agents to the tested release.
- Pin admin to the tested release.
- Updated dependencies [b6214d9]
- Updated dependencies [5165451]
- Updated dependencies [35e29b7]
- Updated dependencies [a0cbca1]
- Updated dependencies [3013501]
- Updated dependencies [6061a3a]
- Updated dependencies [7800358]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.20.0-beta
  - @nylorun/admin@0.16.0-beta

## 0.23.3-beta

### Patch Changes

- ef5fa01: **Studio: a malformed agent or session URL is "not found", not a crash.** A route segment that is no valid percent-encoding (`/tenants/<id>/agents/%E0`, reached by in-app or embedder navigation) threw a URIError while the dashboard rendered, and the error panel it left survived navigation. Studio now decodes route segments the way it already decodes the Tenant id, so such a URL shows "Agent not found" or "Session not found", and the outer error panel clears on the next route like the inner one does. Dead code is gone: the unused chat composer, the `textarea` and `skeleton` UI components, unused `sidebar`, `card`, `sheet` and `table` exports, and the old Studio discovery protocol module (`studio/src/protocol.ts`), which nothing served or read.
- 2b67586: **Studio: create and rotate shell credentials.** The Credentials page's Add credential form gains **Secret** and **Variable**, for skills' CLIs in pod sandboxes. A secret takes the variable name the sandbox sees (as `nylorun-managed`), its allowed hosts, an optional header and format (default `Authorization: Bearer {value}`, with a preview of what requests carry) and its value; a variable takes a name and a visible value. Hosts are checked in the form, naming the entry the Runtime would refuse. Rotate replaces a secret's value; **Change value** edits a variable from its current value. The table shows a secret's variable and hosts and a variable's value; **Preview tools** stays on MCP credentials only.
- Pin admin to the tested release.
- Updated dependencies [554df94]
- Updated dependencies [1345f61]
  - @nylorun/admin@0.15.0-beta

## 0.23.2-beta

### Patch Changes

- 212364b: **Credentials for skills.** A skill's CLI in a pod sandbox authenticates with a vault credential whose value never enters the sandbox.

  - `@nylorun/core`: vault credentials gain `environment_secret` (`secretName`, `secretValue`, `allowedHosts`, optional `inject: { header, format }`) and `environment_variable` (`variableName`, `variableValue`), in create, rotate and `CredentialInfo` (whose `binding.url` is now optional). `ENVIRONMENT_SECRET_SENTINEL` (`nylorun-managed`), `ENVIRONMENT_SECRET_DEFAULT_INJECT`, `isInjectFormat`, `renderInjectFormat`, `EnvironmentNameSchema` and `RESERVED_ENVIRONMENT_NAMES` are exported; `ERROR_CODES` gains `credential_conflict`; the Harness API's `RunRouting.sandbox` gains `environment`.
  - `@nylorun/runtime`: every sandbox command gets each secret's name set to `nylorun-managed` and each variable's value. egress-gate terminates TLS for port 443 of a host an `environment_secret` of the sandbox's sessions is bound to, with a fresh leaf signed by the installation's egress CA (held by keys; its certificate reaches the pod in the join answer, and the engine points `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO` and `AWS_CA_BUNDLE` at a bundle with it), and sets the credential's header on every request from the vault, uncached. Every other host stays an opaque tunnel. Session open answers `409 credential_conflict` for two credentials with one variable name or one host, or two owners' secrets on one sandbox. No protocol change.
  - `@nylorun/studio`: the Credentials page lists shell credentials (their variable and hosts) and deletes them; create and rotate them with the Management API.

- Pin agents to the tested release.
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.19.1-beta
  - @nylorun/admin@0.14.1-beta

## 0.23.1-beta

### Patch Changes

- 7780b2f: **One client and connection layer.** The Project link and credentials are read one way, and every Runtime client shares one `/health` probe.

  - `@nylorun/core`: `@nylorun/core/project` (Node only, the one Core subpath that imports Node modules) reads the Nylorun home, a local Tenant's Host root (`tenantHostRoot`), the Project root (`findProjectRoot`) and the Project link and credentials (`findLinkedProject`, `readProjectLink`, `readCredentialsFile`), validated with `ProjectLinkFileSchema` and `ProjectCredentialsFileSchema`; a broken or newer file throws `ProjectFileError`. `@nylorun/core/transport` (browser-safe) holds the `/health` compatibility probe (`checkHealth`), `parseProtocolRange` (on `ProtocolRangeSchema`, ignoring fields a newer Host adds), `describeIncompatibility`, `requestHeaders` and `readBody`.
  - `@nylorun/agents`: `resolveConnection` and `createClient()` find the Project as every reader does: the nearest directory with `.nylorun/` from `cwd` upwards, never the home directory or above it (they used to walk to the filesystem root, and past a `.nylorun/` without a link). A link without `credentials.json`, or a link or credentials file that does not validate, is now `connection_missing` naming the file and `npx nylorun start`, instead of a raw file-system or parse error. `@nylorun/agents/client` loads the link reader only when `createClient()` resolves a connection, so it imports no Node module. The root entry re-exports `checkHealth`, `describeIncompatibility` and `parseProtocolRange`.
  - `@nylorun/admin`: `createAdmin` reads the Project link with the same reader. A link that does not validate is now refused like one from an older nylorun (when nothing else names the Host root), and a linked Project's `credentials.json` that does not validate is `connection_missing` instead of being skipped. `@nylorun/admin/project` re-exports `@nylorun/core/project` for tools that depend on this package. The `/health` check and request headers come from `@nylorun/core/transport`.
  - `nylorun`: reads the Project link and credentials with `@nylorun/core/project`; a credentials file whose keys are not 64 hex characters is replaced by `start`, as an unreadable one was. No command changes.
  - `@nylorun/cli`: `nylo` reads the Project root, link and credentials through `@nylorun/admin/project` instead of its own copies, with the same messages. No command changes.
  - `@nylorun/studio`: the server's Runtime compatibility probe is `checkHealth` from `@nylorun/agents`.

- e2498ce: **Studio: one client for Tenant settings.** Model settings and the session model picker call the Runtime through the Management client (`models.get/catalog/providers/put/select`) instead of raw `fetch` with hand-written response types, and opening `/tenants/<id>/sessions/<session>` reads the session through the SDK. The raw `tenantRuntime` helper and the unused `breadcrumb` and `select` UI components are gone, and the embed-bearer (`v2`) and forwarded sign-in (`v3`) session formats share one sign-and-verify helper; their wire format is unchanged, so existing sessions stay valid.
- Pin agents to the tested release.
- Updated dependencies [7780b2f]
- Updated dependencies [070674d]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.19.0-beta
  - @nylorun/admin@0.14.0-beta

## 0.23.0-beta

### Minor Changes

- e0e39ff: **Header map, gateway and identity header credentials; `credential_rejected` on a `401`**. For remote MCP servers and HTTP tools alike, in installation and user vaults. MIGRATION.md (protocol 10, "Header and gateway credentials" and "Tool errors the model sees") has the details.

  - `@nylorun/core`: `CreateCredentialRequest` and `RotateCredentialRequest` gain `type: "headers"` with a `headers` map, and optional `via` (where requests go, such as a gateway: `https`, or `http` to a loopback host, with no userinfo, query string or fragment) and `identity: { header }` on both kinds; a rotation may change them, and `null` removes one. `CredentialInfo` gains `headers` in its type, `headerNames`, `via` and `identity`, never a value. `ERROR_CODES` gains `credential_rejected`, and `tool.completed`'s `error` documents `server` and `vault`. The admin client's vault methods take the new bodies through these types.
  - `@nylorun/runtime`: a `headers` credential is sealed like a token and sends every header in its map; the transport's headers, `Idempotency-Key` and `Nylorun-*` are refused (`400`), and a credential header replaces a manifest header of the same name. A credential with `via` sends the server's requests there, while the manifest's URL still picks the credential and names the tools. An identity header carries the session owner's subject from the session record, and is left out for a session owned by `installation`. A `401` from an MCP server or HTTP tool is a failed tool call with code `credential_rejected` that the model sees, never retried and never `uncertain`. `via`, `identity` and the header names are stored unsealed in the credential's binding: no migration.
  - `@nylorun/studio`: the Credentials page adds Bearer or Headers credentials (name and value rows), with an optional gateway URL and identity header, and shows them without values.

- da93711: **Preview an MCP server's tools**. MIGRATION.md (protocol 10, "Previewing a server's tools") has the details.

  - `@nylorun/core`: `McpPreviewRequestSchema` and `McpPreviewSchema` (`McpPreviewTool`), and the error code `mcp_preview_failed`.
  - `@nylorun/runtime`: `POST /v1/tenant/mcp/preview` (the Management API) connects to a remote MCP server with the installation vault's credential for its URL (headers and `via`, no identity header), under the Host's address policy and within 15 s, and answers its server info, instructions, tools (model names, annotations, schema sizes) and renames; a `401` is `authRequired`, with the server's RFC 9728 protected-resource metadata. It runs in the keys service (`Keys.previewMcp`), which holds the plaintext, and calls no tool. Both OpenAPI documents list it.
  - `@nylorun/admin`: `admin.mcp.preview({ url, type?, name?, vaultId? })`.
  - `nylorun`: `nylorun mcp inspect <url> [--server <name>] [--vault <id>] [--sse] [--json]` prints the running Tenant's preview: a table of tools, the renames, or that the server needs a person's sign-in. Its `connect` subcommand still says it was removed, and now points to `inspect`.
  - `@nylorun/studio`: **Preview tools** on each credential of the Credentials page lists the tools behind its URL.

- 90a817d: **MCP and HTTP tool results that fit**. MIGRATION.md (protocol 10, "Tool results that fit") has the details.

  - `@nylorun/core`: a completed `ToolOutcome` may carry `files` (`ToolResultFile`: a media type and the host's reference) and `truncated`; a completed `ToolResult` carries the `files`. `artifactsCapabilityManifest({ save, read })` adds the built-in `read_artifact` (`READ_ARTIFACT_TOOL`, `READ_ARTIFACT_MAX_BYTES`), and `codeToolsOf` leaves it alone. `SessionView` gains `definitionHash`, the definition the session was opened from. Transcript edits are split at 48 KiB, down from 256 KiB, so each `transcript.updated` event stays under 64 KiB when no entry is larger.
  - `@nylorun/harness`: a tool result's files go to the model after its output, as media parts; an outcome marked `truncated` is not checked against the tool's output schema.
  - `@nylorun/runtime`: an agent's remote MCP or HTTP tool result past 32 KiB is stored as a file artifact of the session, and the model gets `{ truncated: true, artifactId, size, preview }` (the first 4 KiB and the last 1 KiB). Image, audio and blob resource parts become artifacts too, an image also shown to a model that reads images (a note for one that does not); each part of a mixed result is shaped alone, and a `resource_link` stays a link. One step's results share a 256 KiB budget, so many parallel results never make an event near S2's 1 MiB record: past it, a result is a stub naming its artifact. When an artifact cannot be stored, the preview stays and `dropped` says why. An MCP answer past 8 MiB is `mcp.too-large`. `read_artifact { artifactId, offset?, length? }` reads 32 KiB of the session's own artifact a call, with or without a sandbox: a session gets it for each agent with an MCP server or an HTTP tool. The session view names its `definitionHash`.
  - `@nylorun/studio`: a session is shown as running an older manifest only when the definition it was opened from is not the registered one, not because the Runtime pinned its own tools (a sandbox's, `save_artifact`, `read_artifact`) beside it.

### Patch Changes

- 50e2f7e: **Protocol 10: MCP credentials come from a session's vaults only.** Nylorun no longer signs the installation in to MCP servers with OAuth and no longer asks a credential resolver. Upgrade every package together; MIGRATION.md has the details.

  - **Breaking (`@nylorun/runtime`): the MCP OAuth connect is gone.** `POST /v1/tenant/vaults/{vaultId}/oauth/start` and `GET /v1/oauth/callback` answer `404`. The vault credential type `oauth` and its refresh are gone: a credential is a `bearer` token or a `headers` map bound to a URL. Migration `0016_mcp_oauth_removed` drops the table of pending connects and deletes every `oauth` credential, writing one audit row each (actor `migration`); the Runtime logs `oauth_credential_removed` once for each, naming its vault, id and URL.
  - **Breaking (`@nylorun/runtime`): the credential resolver is gone.** The gateway no longer asks the operator's resolver for a person's credential when the session's vaults hold none. A process that still sets a `NYLORUN_RESOLVER_*` variable logs `resolver_removed` and ignores it. Keep a person's own keys in their user vault and attach it to their sessions (`vaultIds`). `TenantConfig.resolver`, `TenantConfig.publicUrl`, `TenantConfig.vaultFetch`, `startEphemeralRuntime({ resolver })`, the `ResolverConfig` export and `VaultService`'s `fetch` option are removed; `NYLORUN_PUBLIC_URL` still sets the protected resource metadata's `resource`.
  - **Breaking (`@nylorun/core`):** `PROTOCOL_VERSION` is 10 and `HOST_PROTOCOL` 4–10. `StartOAuthRequest`, `StartOAuthResponse`, the `oauth` variants of `CreateCredentialRequest` and `RotateCredentialRequest`, `oauth` in `CredentialInfo.type` and `CredentialInfo.expiresAt` are removed, and `ERROR_CODES` drops `oauth_client_required`, `oauth_state_invalid` and `oauth_failed`. `@nylorun/agents` and `@nylorun/cli` send protocol 10.
  - **Breaking (`@nylorun/admin`):** `admin.vaults` loses its OAuth start method.
  - **Breaking (`nylorun`):** the `connect` subcommand of `nylorun mcp` is removed (`nylorun mcp inspect` lists a server's tools instead), and the gateway's Compose service no longer passes the `NYLORUN_RESOLVER_*` variables.
  - `@nylorun/studio`: the Credentials page loses the OAuth type, the Expires column and the OAuth connect hint.

- Pin agents to the tested release.
- Updated dependencies [50e2f7e]
- Updated dependencies [fed5e58]
- Updated dependencies [da93711]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.18.0-beta
  - @nylorun/admin@0.13.0-beta

## 0.22.2-beta

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [cf5eb9c]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.17.0-beta
  - @nylorun/admin@0.12.0-beta

## 0.22.1-beta

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [cb29dea]
  - @nylorun/agents@0.16.1-beta

## 0.22.0-beta

### Minor Changes

- 4bd2a0b: **Flows run no code: workflow manifest v3 (manifest-only agents).** A flow agent is data: each stage gets the previous stage's output, a switch reads it, a map runs over it and a loop asks a verifier agent. See MIGRATION.md for what replaces each function.

  - **Breaking (`@nylorun/core`, `@nylorun/agents`):** stage `input` functions, `switch` `on`, loop `verify` functions and `decide` are removed; a builder option that names one is refused with what replaces it. `.loop()` takes a verifier agent and a required `max`. New `.pipe(...children)` adds one stage per child; `.step()` is a deprecated alias (`NYLORUN_DEP_STEP`). `Chain`, `Switch`, `Parallel`, `Map`, `Loop`, `withInstructions`, `withoutTools`, `isSlot`, `functionKey` and the `StageArgs`, `LoopVerifyFn`, `LoopDecideArgs`, `LoopChoice` and v1 workflow types are removed. `Agent.from` for a flow takes tool nodes only.
  - **Breaking (`@nylorun/core`):** workflow manifests are `workflowSchemaVersion: 3`; no node carries `input`, a switch has no `on`, a loop's `verify` is an agent and `max` is required. A v1 or v2 manifest is refused with a message naming the change. The `fn` and `verify` Actions and effect kinds, and the `loop.decided` event, are removed. `WorkflowManifestV2` / `WorkflowNodeV2` / `isWorkflowManifestV2` are now `WorkflowManifest` / `WorkflowNode` / `isWorkflowManifest`.
  - **Breaking (`@nylorun/harness`):** the flow engine is `flow-3` and runs only v3 manifests; v1 and v2 engines, `agentTurnValue` and the `fn` / `verify` effect kinds are removed. A switch picks the case named by the previous output or its `route` field, a map runs over an array or an `items` array, and a loop retries with its verifier's feedback until `max`. An `agent` effect carries the flow's input as `flowInput` when the stage's input differs.
  - **Breaking (`@nylorun/runtime`):** no `fn` or `verify` Actions are offered or delivered. An agent stage's message shows the flow's input as the original request before its own input, and each verifier verdict is recorded as `loop.verified`.
  - `@nylorun/studio`: the workflow tree draws v3 manifests (a loop shows its verifier agent and `max`); the loop timeline drops decide outcomes, and `loop.verified` shows the feedback.

- 40b7648: **HTTP tools and static approval (manifest-only agents).** A tool can be one HTTP request the Runtime makes through its Tool Gate, with no Action endpoint; code tools keep working.

  - `@nylorun/core`: `ToolManifest` gains `http` (`url`, `method` `POST`/`PUT`/`PATCH`, `credential`, `timeoutMs` up to 300000) and `approval` (`never`/`always`, HTTP tools only); a tool is never both an agent and an HTTP request, and `fn` and `command` are refused ("Functions are not available yet"). Remote MCP servers take `approval`. `http()` builds an HTTP tool, `httpToolOf()` reads one; `SESSION_ID_HEADER`, `TURN_ID_HEADER` and `AGENT_ID_HEADER` name the headers it sends. `Agent.from` rebuilds HTTP tools without an implementation; an HTTP tool is refused as a flow stage.
  - `@nylorun/harness`: hosted HTTP tools keep their target, and `approval: "always"` (an HTTP tool's, or `DurableSessionTool.approval` for a remote MCP server's tools) pauses each call for approval. **Breaking:** `HarnessExecutors.recovers.remoteMcp` is renamed `recovers.tool`.
  - `@nylorun/agents`: exports `http` and the identity header constants.
  - `@nylorun/runtime`: the Tool Gate runs HTTP tool calls (`POST /nylorun/v1/http-calls` at the gates service, or in process): the input as JSON under the Host's address policy, the session's vault credential bound to the URL, `Nylorun-Session-Id`/`-Turn-Id`/`-Agent-Id` and the effect id as `Idempotency-Key`. A keyed call runs once (`tool_crossings`), so a re-send after a takeover joins it and one lost with the gateway is `uncertain`. Non-2xx answers, timeouts, refused addresses, missing credentials and output mismatches are tool errors the model sees. The credential resolver is asked with `target.kind: "http"` and the tool's `credential` name.
  - `@nylorun/studio`: the Agent Manifest tab lists HTTP tools with their method and URL, and marks tools and MCP servers that wait for approval.

- c135267: **Action endpoints are removed (manifest-only agents).** The Runtime runs no code of yours during a session: an agent's tools are HTTP tools, remote MCP servers, agents used as tools and the Runtime's built-ins. Protocol stays 8; the `action-endpoints` feature is gone, so a client that requires it is refused. See MIGRATION.md, "Action endpoints are removed".

  - **Breaking (`@nylorun/core`):** the `Action`, endpoint (`PutEndpointsRequest`, `Endpoint`, `EndpointHealth`, …) and delivery schemas, `SIGNATURE_HEADER`, `OUTCOME_HEADER`, `DELIVERY_TOKEN_TYPE` and the `action.*` events (`action.pending`, `.delivered`, `.delivery_failed`, `.completed`, `.uncertain`) are removed, and `ToolDefinition.background` with them. `ActionOutcome` is renamed `EffectOutcome`. Tenant status loses `checks.endpoints`, `agents[].registered` and `agents[].endpoint`, and `counts.pendingActions`; the session view loses `actions`. A `turn.paused` interaction carries the tool call's `callId`. New `codeToolsOf` and `codeToolRefusal` name a definition's tools that would run your code. The Harness API is v2 (`HARNESS_API_VERSION = 2`): `TurnStart.options.holdMs` and `effect.resolved` are removed.
  - **Breaking (`@nylorun/harness`):** held runs are gone: `createHarness` loses `holdMs`, and `apiHost` its `hold` option.
  - **Breaking (`@nylorun/agents`):** `createActionHandler`, `executeAction`, `createActionSandbox`, `definitionDeclaresSandbox`, `isActionSandboxTool` and the `Action`, `ActionOutcome`, `ActionHandler`, `ActionHandlerOptions`, `RegisterOptions`, `ExecuteActionOptions` and `ExecutableDefinition` types are removed. `saveAgent` refuses a code tool (`tool({ run })`) or a flow tool stage before sending; its `implementationVersion` is optional (`NYLORUN_IMPLEMENTATION_VERSION`, else `dev`).
  - **Breaking (`@nylorun/runtime`):** `/v1/endpoints` and `/v1/actions/*` answer `404`; delivery tokens, the deliverer, background tools, held runs (`TenantConfig.actionHoldMs`), `DurableExecution.deliver`, the Restate `NylorunAction` object, the `action_result` wake and the gates service's `/nylorun/v1/deliveries` are removed, and a migration drops the `actions` and `endpoints` tables. `PUT /v1/agents/:id` refuses a definition with a code tool or a flow tool stage (`400`); a tool the Runtime cannot run fails with `tool.unavailable`. The fixture model answers in text when the agent offers no `lookup_order` tool.
  - **Breaking (`@nylorun/cli`):** `nylo endpoints` is removed (a usage error that says why); `nylo status` shows uncertain effects instead of pending Actions.
  - **Breaking (`@nylorun/create-agent`):** the starter saves its agent with `saveAgent` and runs no server: no Action endpoint, `PORT` or `NYLORUN_ACTIONS_URL`. Its assistant has no tools, with a commented `http()` tool to start from.
  - `nylorun`: the local stack's comments speak of MCP servers and HTTP tools on this machine, not Action endpoints.
  - `@nylorun/studio`: the `action.*` event views and delivery status are removed; the chat shows `tool.completed`, and the Agent Manifest tab lists tools without a target as code tools.

- d36f0d9: **Hooks are removed; manifests are v5 (manifest-only agents).** The Runtime no longer calls the developer's code before or after a turn or a model call. See MIGRATION.md for what replaces each use.

  - **Breaking (`@nylorun/core`, `@nylorun/agents`):** `.beforeTurn()`, `.beforeModel()`, `.afterModel()`, `.afterTurn()`, the deprecated `.before()` / `.after()`, a capability's `before` / `after`, and the `Patch`, `Decision`, `TurnDecision`, `BeforeHook`, `AfterHook`, `HookScope` types and `runHookPoint` / `hooksFrom` helpers are removed. A capability that still passes `before` or `after` is refused with `hooks were removed: …`.
  - **Breaking (`@nylorun/core`):** `manifestSchemaVersion` is 5. `capabilities[].hooks` is gone; a manifest that names it, or a v3/v4 manifest, is refused with a message naming the change. The `hook` Action and the `hook` effect kind of the Harness API are removed.
  - **Breaking (`@nylorun/harness`):** the turn loop runs no hooks; the turn state a checkpoint carries is `{ turnId }`, and the engine version is `hosted-4`, so checkpoints of earlier engines are refused.
  - `@nylorun/runtime`: no `hook` Actions are offered or delivered.
  - `@nylorun/studio`: the Agent Manifest tab drops the Hooks count and the turn lifecycle.

### Patch Changes

- a64aaca: **HTTP in flows (manifest-only agents).** An `http()` tool is a flow stage, and `http({ url })` is a Loop's HTTP verifier; the Runtime makes both requests through its Tool Gate, with no Action endpoint.

  - `@nylorun/core`: an HTTP tool may be a stage in `.pipe()`, a switch case, a Map item or a Loop body; its tool node carries its `http` target and binds nothing. The build refuses an HTTP stage whose input is known to be the wrong type (`flow.input-mismatch`, e.g. after an agent with no `.output()`) and `approval: "always"` on one (`flow.approval-unsupported`). `http()` without a name and an input returns an `HttpTarget`, an HTTP verifier: `.loop(body, { verify: http({ url, method?, credential?, timeoutMs? }), max })`, in the manifest `loop.verify: { http }`. `fn` and `command` verify targets are refused ("Functions are not available yet"). New `flowHttpTarget()` finds an HTTP stage or verifier by stage key; `isHttpTarget()`, `WorkflowHttpVerify` and `WorkflowLoopVerify` are exported.
  - `@nylorun/harness`: the flow engine checks an HTTP stage's input against its schema (`tool.invalid-input`), runs it as a `tool` effect and fails the stage on a failed outcome (`http.status`, `http.timeout`, `tool.invalid-output`, …). An HTTP verifier is a `tool` effect with `{ input, output, iteration }` and `context.role: "verify-http"`; a non-verdict or a failed request is `loop.verify-failed`. A Loop body that starts with an HTTP stage is retried with the Loop's input.
  - `@nylorun/agents`: `http()` builds HTTP verifiers too.
  - `@nylorun/runtime`: a flow's HTTP stages and verifiers are executed like an agent's HTTP tool: address policy, the flow session's vault credential, `Nylorun-Session-Id`/`-Turn-Id`/`-Agent-Id` (the flow agent's id) and the flow effect id as `Idempotency-Key`, run once at the gates service (`POST /nylorun/v1/http-calls` takes `tool: { sessionId?, stage }`) and `uncertain` when the answer is lost. An HTTP verifier's verdict is recorded as `loop.verified`.
  - `@nylorun/studio`: the workflow tree shows HTTP stages and HTTP verifiers with their method and URL.

- 107b07d: **Skills are files the Runtime holds and serves itself.** Breaking: a skill's manifest names every file of its folder, and the skill tools no longer run in the developer's process. The protocol stays at 8 until the track ships.

  - `@nylorun/core`: `SkillManifest` gains `files`, each path of the skill's folder (`SKILL.md` required, `/`-separated, no `..`, at most 500 files) mapped to `sha256:<hex>`, so the manifest hash pins them. `skillRecords` and `SkillRecord` are gone; a declaration's `skillFiles` holds the bytes to upload (`SkillFileSource`). `load_skill` and `read_skill_resource` keep their names and input schemas but fail with `skills.runtime-only` outside a Runtime. New `DefinitionFileViewSchema`, error code `definition_files_missing`, Harness API request `definition.file`, and `definitionFilesOf`, `isSkillTool` and the definition-file limits. A top-level `functions` key is reserved and refused ("Functions are not available yet").
  - `@nylorun/runtime`: `PUT /v1/files/sha256:<hex>` stores a definition file (application key; at most 10 MiB; a body of another hash is `400`; `201` stored, `200` held already) in the Object store at `definitions/sha256/<hex>`, and `HEAD` says whether the Tenant holds one. New tables `definition_files` and `definition_file_uses` (migration `0013_definition_files`). `PUT /v1/agents/{id}` refuses a definition, nested agents and flow agents included, that names a file the Tenant lacks (`400 definition_files_missing`). Core serves `load_skill` (the `SKILL.md` body, the other files' paths, and `sandboxPath` with a sandbox) and `read_skill_resource` (text files only) from those files, with no Action. A session's sandbox gets each skill's files read-only under `/skills/<name>/` before the first call that opens it, and the sandbox's instructions name them; pod sandboxes mount an `emptyDir` at `/skills`. Unused files are not deleted yet.
  - `@nylorun/agents`: `.skills()`, `skills()` and `.plugin()` read every file of a skill's folder, binary included (not `.git/`, `node_modules/`, OS files or `.env` files), and hash it; a file over 10 MiB or more than 500 files fail the build. `saveAgent` uploads the files the Runtime lacks before the definition; `client.files` (`has`, `upload`, `ensure`) does it by hand.
  - `@nylorun/harness`: tests only.
  - `@nylorun/studio`: the agent's manifest lists each skill's files.

- Pin agents to the tested release.
- Updated dependencies [4bd2a0b]
- Updated dependencies [a64aaca]
- Updated dependencies [40b7648]
- Updated dependencies [713e676]
- Updated dependencies [c135267]
- Updated dependencies [d36f0d9]
- Updated dependencies [107b07d]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.16.0-beta
  - @nylorun/admin@0.11.1-beta

## 0.21.0-beta

### Minor Changes

- 3b3bdc6: **The clients use management keys (Runtime and Management APIs).** The protocol stays at 7; every client keeps working against a protocol 7 Runtime's routes.

  - `nylorun`: `nylorun start` keeps an application key (`project`) and a management key (`project-management`) for a Project, in `<Host root>/project-credentials.json` and the Project's `.nylorun/credentials.json` (still format 1, with new `managementKey` and `managementPrincipalId` fields). A credentials file holding only an application key gains a management key at the next start. Commands outside a project keep `cli` and `cli-management`. Keys are issued through `nylorun-operate` in the runtime container instead of the Admin API, and `nylorun key put <id> --management` puts a management key. Seeding the Tenant and `nylorun mcp connect` use the management key (`/v1/tenant/vaults`). Studio reaches the Runtime's public listener.
  - `@nylorun/cli`: `status`, `reset`, `configure`, `doctor` and `access signing-keys` use the Management API through `@nylorun/admin` with the Project's management key, or `NYLORUN_MANAGEMENT_KEY`.
  - `@nylorun/studio`: local Studio needs no login. A request on the published loopback address (`localhost` or `127.0.0.1` at Studio's port) acts as signed in; hosts behind a sign-in proxy and embedding keep their login, and state-changing requests still need Studio's own `Origin`. Studio learns its Tenant from `GET /v1/tenant` with its key instead of the Admin API, and its Connections page manages vaults through `@nylorun/admin/client` at `/v1/tenant/vaults`.
  - **Breaking (`@nylorun/admin`, `@nylorun/runtime`): Studio's key is derived from the admin key alone.** `deriveStudioToken(adminKey)` takes no Tenant id (HMAC-SHA256 over `nylorun/studio/v2`). The Host registers the new key's hash at its next start, replacing the old one; an app that embeds Studio and derives its key must update.
  - `@nylorun/core`: `ProjectCredentialsFileSchema` gains optional `managementKey` and `managementPrincipalId`.

- b270017: **Agent Manifest tab.** The tab now explains an agent at a glance. A header names the agent, its kind and its manifest version, with the description below. Overview cards count its tools, subagents, skills, hooks and MCP servers and say whether the session has a sandbox. A turn lifecycle strip places each hook point (`beforeTurn`, `beforeModel`, the model call, `afterModel`, `afterTurn`) with the capabilities registered on it. Capabilities are an accordion, in the order they apply, each showing its type (plugins are marked), description, instructions (long text folds after four lines), tools, skills and MCP servers. Tools are grouped by where they run (your Action endpoint, subagents with flow subagents marked, the skill tools the engine adds, and the session's sandbox) and each shows its input and output fields from its schemas in a small code block, one TypeScript-like member per line (`orderId: string`, `note?: string`). An icon switch (layout or JSON, named in its tooltip) shows the manifest exactly as the Runtime returned it, with a Copy button that selects the text when the clipboard is refused. The tab shows the manifest the session is pinned to, read from the Runtime's `GET /v1/sessions/{id}/manifest` when the Host offers `session-reads`, and says when a newer manifest is registered; on a Runtime without session reads it shows the registered manifest and says it cannot confirm the session's version. The Studio proxy now forwards that one read.

### Patch Changes

- b28bdd7: **Local MCP servers work on a local Tenant, and a server that does not connect shows.** Additive; the protocol stays at 7.

  - `@nylorun/runtime`: remote MCP servers (`streamable-http`, `sse`) are reached under the Host's address policy, as Action endpoints are (`NYLORUN_ENDPOINT_*`, `tenant/outbound.ts`). In the local Docker stack `localhost`, `127.0.0.1` and `[::1]` now mean the machine that runs Docker (`host.docker.internal`), so `.mcp({ x: { type: "streamable-http", url: "http://localhost:3002/x" } })` connects where it used to fail with `fetch failed`. With `NYLORUN_ENDPOINT_PRIVATE=refuse` a server on a private address is refused; with `NYLORUN_ENDPOINT_HTTP=refuse` an `http` server is refused. Redirects are still not followed. A connection failure now names its cause (`connect ECONNREFUSED …`) instead of `fetch failed`. This applies in the gateway, a harness process and an in-process Tenant. `guardedFetch` takes `stream: true`: the answer streams, unbounded, with no timeout but the caller's signal.
  - `@nylorun/core`: new session event `mcp.discovered`, recorded once on the session's first turn with the MCP snapshot: one entry per declared server with `outcome` (`connected`, `refused`, `failed`), `message` and the number of `tools` it added (`McpDiscoveredPayloadSchema`, `McpServerOutcomeSchema`). A server that does not connect adds no tools for the session's life; this is where that shows in the event log, beside `mcpDiagnostics`.
  - `@nylorun/agents`: `.plugin()` and `plugin()` emit a process warning (`NylorunPluginWarning`, the diagnostic's code) for each part of the package they skip, so building or registering the agent says when a plugin's MCP server was dropped. The `plugin.mcp-server-skipped` message now says why: for example, plain `http` is accepted only for `localhost`, `127.0.0.1` or `[::1]`.
  - `@nylorun/studio`: the event list labels `mcp.discovered` and summarizes each server's outcome.

- 6b7b8b5: **Studio opens every session it lists.** Opening a session no longer sends `PUT /v1/sessions/:id`: Studio reads the session, so one an application created with another `ownerUserId`, a `sandbox` or `info` shows its history instead of `Runtime HTTP 409 … different creation parameters`. Only **New session** (the agent page and the sidebar) creates a session, as before for `local-developer`; any other unknown session id shows "Session not found" and is not created. A flow's child session opens from the Workflow tree through `/sessions/:id`, also when its agent is embedded in the flow and not registered: Studio shows the agent from the flow's manifest, or by its id, instead of the home page.
- 5d60e4c: Show tenant details and a documentation link when no agents are registered. The welcome screen explains that developers can use the SDK, CLI or any Runtime API client instead of requiring a generated project.

  Group Overview, Models and Credentials under Tenant settings. Manage installation vaults explicitly without legacy owner filters, show credential expiry and rotation metadata, and explain SDK session attachment and CLI OAuth connections. Existing settings and vault links redirect to their new sections.

- Pin agents to the tested release.
- Updated dependencies [3b3bdc6]
- Updated dependencies [a6108f4]
- Updated dependencies [b28bdd7]
- Updated dependencies [7f763c3]
- Updated dependencies [98b0d37]
- Updated dependencies [c66d8ed]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.15.0-beta
  - @nylorun/admin@0.11.0-beta

## 0.20.0-beta

### Minor Changes

- 8773586: **Installation vaults and a credential resolver.** A session's MCP credential now comes from its attached vaults, then from the operator's own credential resolver; nothing changes for existing vaults, and the protocol stays at 6.

  - Installation vaults: `POST /v1/vaults` takes `scope: "installation"` (no `ownerUserId`) from an application key acting for no one; a request acting for a subject gets `403`. The vault is owned by `installation`, now a reserved subject like `host`. Any session may attach one and select its credentials. `GET /v1/vaults` from an application key lists them after the named person's vaults, and lists only them without `ownerUserId`; a request acting for a subject never sees one (the opaque `404`). The host model vault stays hidden and unattachable. Migration 0008 adds the scope.
  - The credential resolver: `NYLORUN_RESOLVER_URL` and `NYLORUN_RESOLVER_TOKEN` on the gateway (`TenantConfig.resolver` and `startEphemeralRuntime({ resolver })` in process). When the session's vaults hold nothing for a remote MCP server's URL, the Runtime POSTs `{ owner, session, turn, target: { kind: "mcp", server, agent, url } }` with the resolver's bearer: `200 { headers, expiresAt? }` is used, `404` goes without a credential, and anything else or no answer within 5 s refuses the server with `credential_unavailable`. Owner and turn come from the session row. Answers are cached per owner and URL until `expiresAt`, at most 5 minutes (60 s without one), and concurrent misses share one request. See DEPLOYMENT.md, Credentials.
  - `nylorun`: the gateway's Compose service passes `NYLORUN_RESOLVER_URL` and `NYLORUN_RESOLVER_TOKEN` from the shell that runs `nylorun start` (unset by default).
  - Studio: the Vault page is now **Connections**, and creates installation vaults.

- bd478ee: **Subject tokens, browser keys and derived principals leave open source (protocol 7).** Upgrade these with the Runtime: they speak protocol 7, which this Runtime serves beside 4, 5 and 6; protocol 6 clients keep working on every route that remains. Browsers and apps present a trusted issuer's token, servers an operator key, and a person's own credentials come from the operator's credential resolver. See MIGRATION.md.

  - **Breaking (`@nylorun/runtime`, `@nylorun/core`): subject tokens are gone.** `POST /v1/tokens`, `POST /v1/access/revocations`, subject-token verification, revocation epochs and the `subject.revoked` stream signal are removed; the routes answer `404`, and a JWT no trusted issuer signed is the opaque `404`. A stream opened with a token now ends only at its expiry (`event: nylorun.closed`, reason `token_expired`; `StreamClosedFrame` loses `revoked`). Migration `0010_oss_auth_removals` drops the `subject_epochs`, `subject_usage` and `publishable_keys` tables. The `token` caller is a trusted issuer's token only: it loses `role`, `limits` and `epoch`, and `issuer` is always set; `GET /v1/me` no longer reports `via: token`. Core drops `SUBJECT_TOKEN_TYPE`, `SUBJECT_TOKEN_AUDIENCE`, `subjectTokenIssuer` (the Runtime's own tokens use `tenantTokenIssuer`, same value), `CreateTokenRequest`/`Response`, `RevokeSubject*`, `SubjectTokenClaims`, `TOKEN_TTL_MIN_SECONDS` and `TOKEN_TTL_DEFAULT_SECONDS`; `TOKEN_SCOPES` is `agents:read`, `sessions:own`, `sandboxes:write`.
  - **Breaking (`@nylorun/runtime`, `@nylorun/core`): the access policy and role limits are gone.** `GET`/`PUT /v1/access/policy` answer `404`, a turn is never refused with `429 limit_exceeded` for a role (limit requests at your proxy), and an existing `access.policy` setting is ignored. Core drops `AccessPolicy*`, `AccessRole*`, `RoleLimits*`, `DEFAULT_ACCESS_POLICY`, `PutAccessPolicyRequest` and `ROLE_NAME_PATTERN`.
  - **Breaking (`@nylorun/runtime`, `@nylorun/core`): publishable keys and the Runtime's CORS are gone.** `/v1/access/publishable-keys*` answer `404`, `Nylorun-Key` is ignored, `NYLORUN_BROWSER_ACCESS` and `browserAccess` (host.json, `createHost`, `startEphemeralRuntime`) are removed, and the Runtime sends no CORS headers. A request with `Origin` reaches the Tenant routes of the public listener with no toggle: a trusted issuer's token is served, an application key or delivery token is `403 origin_rejected`; admin routes, `/health`, `/ready` and the operator listener still refuse `Origin`. Any `OPTIONS` request is `204` with `Allow` and no CORS header: the operator's proxy answers preflights. Route declarations lose `browser` (`x-nylorun-browser` leaves the OpenAPI document) and the `publishable` credential; the token security scheme is `issuerToken`. Core drops `PUBLISHABLE_KEY_HEADER`, `PUBLISHABLE_KEY_PATTERN`, `PUBLISHABLE_KEY_ID_PATTERN`, `tenantOfPublishableKey`, `newPublishableKey`, `newPublishableKeyId`, `PublishableKey*`, `OriginEntrySchema`, `originAllowed` and `LOOPBACK_ORIGIN_WILDCARDS`.
  - **Breaking (`@nylorun/runtime`, `@nylorun/core`, `@nylorun/agents`): vault routes are application-only, and `vaults:own` is retired.** Every `/v1/vaults` route takes an application key acting for no one (operator keys, Studio); a request acting for a subject or a trusted issuer's token gets `403 scope_required`. `vaults:own` leaves `SUBJECT_SCOPES`, `TOKEN_SCOPES` and the issuer scopes; `Nylorun-Scopes` may still name it and it grants nothing. Existing user vaults stay attachable to their own owner's sessions. `client.createVault` takes `{ scope: "installation" }` or `ownerUserId`, and `client.listVaults()` takes an optional owner.
  - **Breaking (`@nylorun/runtime`, `@nylorun/core`, `@nylorun/admin`, `nylorun`): derived principals are gone.** Only Studio's key is derived from the admin key. `NYLORUN_DERIVED_PRINCIPALS` is ignored and no longer written, `hostPrincipals` takes no `derived`, `startEphemeralRuntime` no `derivedPrincipals`, and `@nylorun/admin` drops `deriveTenantKey`, `PROJECT_PRINCIPAL_ID` and `admin.deriveTenantKey`. Keys an earlier Host derived stay in the database and keep working as ordinary keys; replace them with operator keys. Core renames `DERIVED_PRINCIPAL_ID_PATTERN` to `APPLICATION_KEY_ID_PATTERN`.
  - **Breaking (`@nylorun/agents`):** `createTokenEndpoint`, `createBrowserClient` and the `@nylorun/agents/browser` entry, `client.tokens`, `TokensClient`, `PublishableKeysClient`, `client.access.getPolicy`/`putPolicy`/`revokeSubject`/`publishableKeys` and `Destination.publishableKey` are removed. `client.access.signingKeys` and `client.access.jwks()` stay, and `Destination.token` takes a trusted issuer's tokens.
  - **Breaking (`@nylorun/cli`):** `nylo access policy|keys|revoke|token` are removed and name what replaces them; `nylo access signing-keys list|rotate|revoke` stays.
  - **Breaking (`@nylorun/core`, `@nylorun/agents`, `@nylorun/studio`): the Studio embed message `open.babai` is now `open.session`** (`{ sessionId }`): it asks the embedding app to open that session in its own UI. Studio sends no such message itself.
  - **Breaking (`nylorun`): Studio embedding is opt-in.** No origin may frame Studio by default; list your app's origins with `nylorun start --studio-embed-origin <origin>`. A Tenant's `.env` from an earlier nylorun keeps the origins it had until `--studio-embed-origin-reset`.
  - `PROTOCOL_VERSION` is 7 and `HOST_PROTOCOL` 4–7; the Host features `subject-tokens`, `browser-access` and `derived-principals` are removed. `@nylorun/studio` and `@nylorun/create-agent` speak protocol 7.

- b906050: **Studio for a team.** Studio can sit behind a sign-in proxy such as oauth2-proxy. A request with no Studio session that carries a JWT, in `X-Forwarded-Access-Token` or as an `Authorization` bearer that is not a Studio session, signs in when the Runtime's `GET /v1/me` verifies it and reports the `studio` scope: Studio sets its usual signed session cookie, which records the subject for its write log and ends no later than the token (at most the usual 30 days), and serves the request. Studio never trusts the header unverified and keeps nothing else. A token without the scope gets `403` naming `studio`; a token the Runtime refuses, or one that is not a JWT, gets `401`. Admitted people get Studio's Tenant-wide view; the CLI sign-in and embedding are unchanged, and a valid embed bearer session still wins. New `NYLORUN_STUDIO_ALLOWED_HOSTS`: extra `Host` values Studio serves, comma-separated (`studio.acme.dev`); its state changes accept that host's `https` and `http` origins, and the cookie is `Secure` when the proxy sends `X-Forwarded-Proto: https`. The default is unchanged: only `localhost` and `127.0.0.1` on the published port. `nylorun start` passes `NYLORUN_STUDIO_ALLOWED_HOSTS` from its environment to the Studio container.

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [5cfaed9]
- Updated dependencies [bd478ee]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.14.0-beta
  - @nylorun/admin@0.10.0-beta

## 0.19.0-beta

### Minor Changes

- b352feb: **File artifacts, message parts and capability links (protocol 6).** Upgrade these with the Runtime: they speak protocol 6, which this Runtime serves beside 4 and 5. See MIGRATION.md.

  - **`@nylorun/runtime`: file artifacts.** A file is an artifact: an `af_` id, a name and numbered immutable versions, with rows in the new `artifacts` and `artifact_versions` tables (migration `0004_artifacts`) and bytes in the Object store (`BlobStore`). `POST /v1/artifacts?name=&sessionId=` uploads a file in one streamed request and `POST /v1/artifacts/{id}/versions` adds a version, within the Tenant's limits (`GET`/`PUT /v1/tenant/artifacts`: 100 MiB per file and 10 GiB in all by default); a body past either is `413 limit_exceeded`, refused mid-stream with nothing stored. `GET /v1/artifacts` lists them (by session), `GET /v1/artifacts/{id}` reads one with its versions, `GET /v1/artifacts/{id}/versions/{n|latest}/content` downloads through the Runtime with HTTP Range (`206`, `Content-Range`, `416`), and `DELETE /v1/artifacts/{id}` deletes it with its bytes. A session's artifacts go with it on a sessions reset, and appear in its history as `artifact.created`, `artifact.version.created` and `artifact.deleted` (new in the event catalog). A subject reaches only the artifacts of their own sessions.
  - **`@nylorun/runtime`: capability links.** `POST /v1/artifacts/{id}/links` mints a short-lived path, `/v1/artifact-links/<token>`, that downloads one version (with Range) with no credential and no `Nylorun-Protocol`: an ES256 JWT (`typ: nylorun-artifact+jwt`) signed with the Tenant's signing key, at most 15 minutes, and dead once the artifact is deleted. The Host logs its path without the token.
  - **Breaking (`@nylorun/core`, `@nylorun/runtime`): message `parts`.** A user message may carry `parts`: `text`, and `file` by `artifactId` (and `version`, else the latest, pinned when the message is accepted). Model-gate reads the file from the Object store: an image goes to the model as image input, a text file as text, and any other file fails the call (`invalid_request`). The record and the transcript hold only the reference. The gateway builds its `BlobStore` from `NYLORUN_OBJECT_STORE_*` (the Tenant's `fs` store without it). `PROTOCOL_VERSION` is 6; `HOST_PROTOCOL` is 4–6 and protocol 6 clients require the feature `artifacts`.
  - **`@nylorun/runtime`: `save_artifact`.** A session with a sandbox gets the `nylorun.artifacts` capability, whose `save_artifact` tool saves a sandbox file (`path`) or text (`content`) as an artifact of the session, carrying the turn and tool call on its event.
  - **Breaking (`@nylorun/runtime`): `MediaStore` is removed.** `MediaStore` and `localMedia` leave `@nylorun/runtime/node`, and `piModel` takes `files` (a resolver from an artifact reference to its bytes) instead of `media`; images are file artifacts. The image checks (`decodeImageBase64`, `validateImageBytes`, `IMAGE_MEDIA_TYPES`, `MAX_IMAGE_BYTES`) stay.
  - **`@nylorun/agents`:** `client.artifacts` (`upload`, `uploadVersion`, `list`, `get`, `download` with a range, `link`, `delete`), also on `BrowserClient`, and `session.inputParts(parts)`. A request with a body of its own type keeps it.
  - `@nylorun/admin`, `@nylorun/cli`, `nylorun`, `@nylorun/studio`: speak protocol 6.

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [b352feb]
- Updated dependencies [6077272]
- Updated dependencies [926711b]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.13.0-beta
  - @nylorun/admin@0.9.0-beta

## 0.18.0-beta

### Minor Changes

- 9af30d8: **The Studio proxy is removed, and Restate runs with its own memory defaults.** Each Tenant's Studio is at `http://localhost:<port>` again (`nylorun studio --tenant <name>` opens it signed in): its own session cookie already keeps it apart from other Studios, so the proxy only added a container and a second address. The 256 MiB RocksDB cap did not lower Restate's memory, so it is gone. The first command of this release removes the proxy that 0.6 started (`nylorun-proxy` and `~/.nylorun/proxy/`); `NYLORUN_PROXY_PORT`, `NYLORUN_PROXY_DISABLED`, `studio.proxyUrl` and Studio's `NYLORUN_STUDIO_PUBLIC_ORIGINS` are gone.

## 0.17.0-beta

### Minor Changes

- 0cbd5c9: **Breaking (`nylorun`): readable Docker names, several Tenants on one machine, and Studio at `http://<name>.localhost:4160`.** See MIGRATION.md.

  - **Breaking (`nylorun`): names.** Every container, the network and every volume carries the Tenant's Compose project: containers `nylorun-<name>-postgres`, `-restate`, `-s2-lite`, `-gateway`, `-runtime`, `-studio` (were `…-1`), network `nylorun-<name>` (was `nylorun-<name>_default`), volumes `nylorun-<name>-postgres`, `-restate`, `-s2-lite`, `-workspaces` (were `nylorun-<name>_postgres`, …), each labelled `dev.nylorun.tenant: <name>`. The Compose service `s2` is now `s2-lite` (`nylorun logs s2-lite`).
  - **Breaking (`nylorun`): Tenants created by 0.5 start fresh.** `start` on a Tenant whose data is in the old volumes exits 3 without starting it and names them; `nylorun reset --tenant <name>` starts it anew. `reset` and `delete` also remove the old volumes and the old network.
  - **Studio proxy.** One Caddy container per machine (`nylorun-proxy`, files in `~/.nylorun/proxy/`) gives each Tenant's Studio the address `http://<name>.localhost:<port>` (`NYLORUN_PROXY_PORT`, 4160 or a free port chosen once), on `127.0.0.1` and `[::1]` (IPv4 only, saying so, when Docker refuses `::1`). It holds no Tenant data and routes browsers only. `start` brings it up when Studio starts, prints Studio's proxy URL and signs in there (on Studio's own port when the proxy does not answer); a proxy failure never fails `start`. `status` shows both URLs, `ls` and `nylorun studio` the proxy's. `NYLORUN_PROXY_DISABLED=1` turns it off; a Tenant under `NYLORUN_HOME` or `NYLORUN_COMPOSE_PROJECT` does not use it. `doctor` has a `proxy` row.
  - **Several Tenants.** Restate's RocksDB memory is capped at 256 MiB, so a Tenant uses about 600–700 MB (was about 1.3 GB). `nylorun ls` has a `MEMORY` column (`memoryBytes` in `--json`). `start` names the other running Tenants and their memory. `nylorun stop --all` stops every running Tenant and the proxy, keeping their volumes.
  - **`@nylorun/studio`.** `NYLORUN_STUDIO_PUBLIC_ORIGINS` lists exact `http:` origins Studio also serves (Host and `Origin` checks); a login token's URL is on the origin it was minted on; `NYLORUN_STUDIO_SESSION_COOKIE` names the session cookie (default `nylorun_studio_session`; `nylorun` sets `nylorun_studio_<name>`, so Studios on one host keep their own sessions); the `421` answer lists the served origins.

## 0.16.0-beta

### Minor Changes

- f96fe32: **Studio reports anonymous page views, unless you opt out.** Studio sends page views to Google Analytics with every Tenant, agent and session id replaced by `:id` and the query dropped; nothing sent to agents is collected. `nylorun start` says so once, and passes the measurement id to the Studio container as `NYLORUN_STUDIO_ANALYTICS_ID`. Turn it off with `nylorun telemetry disable`, `NYLORUN_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1`; it is always off in CI, inside an embedding app, and when the browser sends Do Not Track or Global Privacy Control.
- 4b9906f: **Breaking: "Tenant" replaces "stack", and `nylorun start` works anywhere.** Each local installation holds one Tenant, and its name is the Tenant's name, so help, output, errors and docs say Tenant. See MIGRATION.md.

  - **Breaking (`nylorun`): selection.** Every command acts on the Tenant `--tenant <name>` names (replaces `--name`, which is removed), else `NYLORUN_TENANT` (replaces `NYLORUN_STACK`), else the Project link's `tenant`; `start` in a project names a new one after the project directory. Outside a project, or with `start --no-link`, commands act on the Tenant `default`. In a project without a link, commands other than `start` exit 2 and list the machine's Tenants. A name starting with `tn_` (a Tenant id) is refused.
  - **Breaking (`nylorun`): files.** Host roots are under `~/.nylorun/tenants/<name>/` (was `~/.nylorun/stacks/<name>/`) with `tenant.json` (was `stack.json`); the `.env` key is `NYLORUN_TENANT_NAME` (was `NYLORUN_STACK_NAME`); `NYLORUN_COMPOSE_PROJECT` replaces `NYLORUN_STACK_PROJECT`. Compose projects stay `nylorun-<name>`. Every command first moves 0.4 Host roots from `~/.nylorun/stacks/` to `~/.nylorun/tenants/` (renaming `stack.json` and the `.env` key), so they keep their volumes and keys. `nylorun ls` lists only directories with `tenant.json`.
  - **Breaking (`nylorun`): removed.** `nylorun legacy` and all handling of the single stack of releases before 0.4; the hidden `nylorun stack <cmd>` alias; `nylorun doctor stack|runtime`. Output says Tenant: `ls` prints `TENANT` and JSON `{ "tenants": [...] }`, `status` prints the Tenant id on its own line, and `doctor`'s row is `tenant`.
  - **Breaking: Project link format 3.** `.nylorun/link.json` is `{ "format": 3, "tenant", "tenantId", "hostUrl", "hostId" }`; `tenant` replaces `stack`. `@nylorun/agents`, `@nylorun/cli` and `@nylorun/admin` refuse an older link and name `npx nylorun start`, which rewrites it. `@nylorun/core`'s `ProjectLinkFileSchema` parses formats 0–3 with `tenant`.
  - **Breaking (`@nylorun/admin`):** `createAdmin({ tenant })` replaces `{ stack }`, `tenantHostRoot(name)` replaces `stackHostRoot(name)`, and local resolution reads `NYLORUN_TENANT` and the link's `tenant`.
  - `@nylorun/cli`: `status` and `endpoints` drop the `stack` line and JSON key; messages say Tenant. `@nylorun/agents`: a Runtime too old for the client says "update the Runtime (npx nylorun@latest start)". `@nylorun/studio`: setup hints say Tenant. `@nylorun/create-agent`: the next steps describe `npx nylorun@beta start` as this project's Tenant and its link.

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [4b9906f]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.12.0-beta
  - @nylorun/admin@0.8.0-beta

## 0.15.0-beta

### Major Changes

- 5ca1923: **Clients for one Tenant per installation: a stack per project, nothing selects a Tenant.** Upgrade these with the Runtime; they speak protocol 5. Existing stacks are left as they are: see MIGRATION.md.

  - **Breaking (`nylorun`): one stack per project.** `nylorun start` in a project creates the project's stack (named after the project directory, or `--name`; Host root `~/.nylorun/stacks/<name>/`, Compose project `nylorun-<name>`, its own free ports and volumes), waits for its Runtime to create the stack's Tenant, writes the Project link (`.nylorun/link.json` format 2: `stack`, `hostUrl`, `hostId`, `tenantId`) and `.nylorun/credentials.json` (the key of the derived principal `project`, derived from the stack's admin key), and seeds the model provider from the project's `.env`. `nylorun ls` lists the machine's stacks and `nylorun delete <name>` removes one with its volumes and Host root. `nylorun status` shows the stack's Tenant; `nylorun studio` opens it. The old single stack under `~/.nylorun` is never touched: `start` notes it, and `nylorun legacy stop|delete` handles it. Every stack command takes `--name <stack>` (or `NYLORUN_STACK`, or the Project link's stack); `start --no-link` starts a stack without linking the directory; `nylorun reset` resets the selected stack only. The runtime container's healthcheck is now `/health`, so a Tenant that cannot open is reported by `start` from the Admin status at once instead of after a 300 s wait. `NYLORUN_HOME` still overrides the Host root. Stacks start and stop only when you say so.
  - **Breaking (`@nylorun/cli`): no Tenant commands.** `nylo tenant create|use|list|current|delete` are removed; `nylo status`, `nylo reset` and `nylo endpoints` replace `nylo tenant status|reset|endpoints` on the linked installation. `nylo env` prints `NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY` only. `nylo` no longer writes Project links.
  - **Breaking (`@nylorun/agents`): no Tenant to name.** The `tenant` option (`createClient`, `Transport`, `resolveConnection`, `createActionHandler({ runtime })`, `JwksCache`) and `NYLORUN_TENANT` are gone, and no request sends `Nylorun-Tenant`; a connection is a URL and a key. A Project link of format 0 or 1 is refused with `connection_missing`, naming `npx nylorun start`. `verifyDeliveryToken`'s `tenantId` is optional: without it any Tenant issuer is accepted, since the installation's keys bind it. `TENANT_HEADER` is no longer re-exported.
  - **Breaking (`@nylorun/admin`): status only.** `createTenant`, `listTenants`, `getTenant` and `deleteTenant` are removed; `status().tenant` names the Host's Tenant, and `deriveTenantKey` / `deriveStudioToken` derive its keys. Local Host resolution reads the stack's Host root (`stack` option, `NYLORUN_STACK`, or the Project link's `stack`); `NYLORUN_HOME` and `home` still override it. `stackHostRoot(name)` is exported.
  - **Breaking (`@nylorun/studio`): Studio serves its installation's Tenant.** The Tenant picker, list and create are gone, with `/_studio/tenants`; `/` opens `/tenants/<id>`. The `/tenants/:tenant` routes and the login token's `tenant` claim stay for embedders and must name that Tenant. The proxy sends no `Nylorun-Tenant`.
  - **`@nylorun/create-agent`:** the next steps are `npx nylorun start`, then `npm run dev`.
  - `@nylorun/core`: `ProjectLinkFileSchema` accepts format 2 with `stack`, and `tenantId` is optional; `ERROR_CODES` loses `tenant_conflict` and `active_work`.

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [5ca1923]
- Updated dependencies [5ca1923]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.11.0-beta
  - @nylorun/admin@0.7.0-beta

## 0.14.0-beta

### Minor Changes

- 82d95ef: **Action endpoints: background tools, CLI and Studio.**

  - **Background tools (core, agents).** `tool({ …, background: true })` marks a tool that runs longer than an endpoint's timeout. The option is code-only and never serialized into the manifest. `createActionHandler` answers its delivery at once with `202`, runs the tool, heartbeats on the deadline the Runtime returns (each time with the newest delivery token), and posts the outcome. A heartbeat answered `409` (cancelled, lost or sent again) aborts the tool's `ctx.signal`, and nothing is posted. The new `waitUntil` option hands the background work to platforms that end a request's work with its response.
  - **CLI.** `nylo tenant endpoints [--json]` lists each agent's Action endpoint and how it is doing, and `nylo tenant endpoints ping <agent>` pings one through the Runtime.
  - **Studio.** Shows `action.delivered` ("Action delivered") and `action.delivery_failed` ("Delivery failed", with the endpoint's error and when it retries).

- 6ab4c59: **Long sessions on any model: compaction.** A session whose history outgrows the model's context window keeps going, on a 16k local model as on a 1M hosted one.

  - **Compaction.**
    - **When.** Before each model call the engine estimates the prompt: the last reported usage, plus about four characters per token for what came after. If the estimate would not leave room for the reply, the engine first compacts: it asks the model to summarize the older history, then keeps about the newest 20,000 tokens (at most 30% of the window) verbatim.
    - **What it keeps.** The cut never separates a tool call from its result. The current turn's request is always kept. A later compaction merges with the earlier summary.
    - **Overflow.** If a provider still reports a context overflow, the engine compacts once and asks again.
    - **Storage.** The summary is a `compaction` transcript entry that replaces the older entries in the session state; the event log keeps the full history. The summary call is a journaled model effect, so replays are deterministic.
    - **New event.** `context.compacted` (`trigger`, `tokensBefore`, `tokensAfter`).
  - **Custom endpoints.**
    - **Settings.** Model Settings take `settings: { contextWindow, maxTokens, reasoning, compat }` for a custom OpenAI-compatible provider (vLLM, SGLang, llama.cpp, Ollama, LM Studio). `compat` is passed to pi-ai: `thinkingFormat`, `thinkingTokenBudgetField`, `chatTemplateKwargs` and the rest.
    - **Defaults.** Without settings, a custom endpoint is assumed to have a 32k window and an 8k output limit. They used to be 128k and 16k.
    - **Where to set them.** `nylo configure` asks for the window and output limit. Studio's Model Settings shows all four fields.
  - **Storage.**
    - Model effects no longer journal the model request next to the call, so each call's prompt is stored once.
    - When a turn ends, its model effects are slimmed to their identity and status; the transcript holds the answers.
    - Session storage now grows with the window, not with the square of the session's length.
  - **Core.**
    - `TranscriptEntry` adds `compaction` (`TranscriptCompactionEntry`).
    - `ModelAdapterContext.compaction` marks a summary call.
    - `CustomModelSettings` / `CustomModelSettingsSchema` describe the custom endpoint settings.

- 9d52189: **Embedding Studio in a desktop app.** Studio can be shown inside a desktop app such as Babai Desktop, in an iframe loaded from its URL and signed in by `postMessage` with a token limited to one Tenant.

  - **`nylorun`.** The local stack lets Babai's origins frame Studio: `NYLORUN_STUDIO_FRAME_ANCESTORS` in `stack/.env` defaults to `nylorun://localhost http://nylorun.localhost` and is passed to the Studio container. `nylorun start --studio-embed-origin <origin>` (repeatable) adds an exact origin, such as a desktop app's dev server, and keeps it across starts until `--studio-embed-origin-reset`. Wildcards are refused. `nylorun status` lists the origins under `Embeds`, and `status --json` as `studio.embedOrigins`.
  - **`@nylorun/admin`.** `mintStudioLoginToken({ studioUrl, adminKey, tenant?, subject? })` mints a single-use Studio login token from an app's backend. With `tenant`, the session it leads to reaches only that Tenant.
  - **Studio.** `POST /_studio/sessions` exchanges such a token for a one-hour bearer session kept in the frame's memory; dashboard pages send `frame-ancestors` from the allowlist instead of `X-Frame-Options: DENY`; `?embed=1` hides Studio's branding, follows the app's theme and routes, and reports its own; `/tenants/:tenant/sessions/:session` opens a session by id. The cookie login of `nylorun studio` is unchanged.

    The dashboard routes `/tenants/:tenant`, `/tenants/:tenant/agents/:agent`, `/tenants/:tenant/agents/:agent/sessions/:session`, `/tenants/:tenant/sessions/:session`, `/tenants/:tenant/vault` and `/tenants/:tenant/settings` are now a public contract for embedders: removing or changing one is a breaking change.

### Patch Changes

- 9546ac7: **Protocol 4: every session event is typed, on the `nylorun.event/2` envelope.**

  - **The catalog.** `EVENT_CATALOG` in `@nylorun/core/contracts` lists every event type the Runtime writes, with its payload schema, its schema version and its source. `SessionEventSchema` is their union, discriminated on `type`; `parseSessionEvent` types a known event and returns an unknown one as the bare envelope.
  - **The envelope.** Events carry `schema`, `seq`, `epoch`, `runId`, `incarnation`, `schemaVersion`, `source`, `evidence`, `visibility`, `retention` and an optional `trace`. `createdAt` is renamed `time`. The envelope is no longer strict, so later fields never break a client.
  - **Validated writes.** `Tx.event` is typed by the catalog, and both Session Stores check each event against it before it commits (`InvalidEventError`). Workflow `action.pending` payloads may carry `path` and `key`.
  - **OpenAPI.** Each event type is a component (`MessageAssistantEvent`, …), `SessionEvent` is their union, and the session SSE and history responses refer to them.
  - **Clients.** `@nylorun/agents` reads events with `parseSessionEvent`, so a newer Runtime's event types reach your code instead of failing the stream. Studio reads `time`.

  See `MIGRATION.md`.

- Pin agents to the tested release.
- Updated dependencies [c7614a4]
- Updated dependencies [5f23047]
- Updated dependencies [4282d5f]
- Updated dependencies [82d95ef]
- Updated dependencies [e28b8a9]
- Updated dependencies [50d0fb5]
- Updated dependencies [50d0fb5]
- Updated dependencies [c121144]
- Updated dependencies [50d0fb5]
- Updated dependencies [c121144]
- Updated dependencies [9546ac7]
- Updated dependencies [9d52189]
- Updated dependencies [9d52189]
- Updated dependencies [50d0fb5]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.10.0-beta
  - @nylorun/admin@0.6.0-beta

## 0.13.0-beta

### Minor Changes

- db956bc: Studio creates Tenants. While the Host has none, Studio asks for a name and creates the first one. A Tenant with no agents shows **Connect your code**: its model provider, the `npx @nylorun/cli tenant use <id>` command, and `npm run dev`. It switches to the agent list when the first agent registers.

  Every Tenant Studio creates registers the derived principal `project` (`PROJECT_PRINCIPAL_ID` in `@nylorun/admin`). `nylo tenant use` now falls back to that key, derived from the local admin key, so a Project links a Studio-created Tenant with no stored key. When it replaces a one-time application key, it keeps that key as `.nylorun/credentials.<tenantId>.json`, and `nylo tenant use <that id>` switches back. `nylorun up` again offers Studio for creating the first Tenant.

### Patch Changes

- Updated dependencies [db956bc]
  - @nylorun/admin@0.5.0-beta

## 0.12.0-beta

### Minor Changes

- c82aa6f: `nylorun up` prints Studio as `http://localhost:<port>`, with no login token in it, and in a terminal opens Studio in the browser already signed in (`--no-open` keeps the browser closed). The Studio sign-in lasts 30 days and survives Studio restarts: the session cookie is signed with a key derived from the admin key instead of being held in memory. `nylorun studio` prints the plain URL when it opens the browser; `nylorun studio --no-open` still prints the single-use login URL.

## 0.11.0-beta

### Minor Changes

- 5278b4e: **Flow agents on workflow manifest v2.** A flow agent compiles to `workflowSchemaVersion: 2` and runs on the new `flow-2` engine; v1 workflows (`Chain`, `Switch`, `Parallel`, `Map`, `Loop`) keep running on `flow-1`, so in-flight runs finish as they began.

  - **Manifest (core).** Any node may carry `id` and `input`; there are no slots. `chain` and `parallel` are bare collections, a Map is `{ map: { each } }` over its input, and a Loop has `max?` and `decide?`. The header adds `name`, `description`, `metadata`, `inputSchema` and `outputSchema`, and `agents` embeds every agent the flow runs, so one manifest hash covers the whole flow. `Agent.from(json, { nodes, agents })` rebuilds a flow agent. Path and key helpers (`leafPath`, `stageKey`, `forEachFlowNode`, `embeddedAgent`, …) are exported from `@nylorun/core/define`.
  - **Paths (harness).** Linked agent sessions are named by the agent: its id, `[i]` per Map item, and a nested flow agent's id in front. Control stages add nothing, so wrapping a step in a Loop keeps its session. Functions are bound under stage keys (`route:on`, `@1.default.1:input`) and all receive `{ input, results, flowInput }`; `flowInput` works inside nested `flow()`. A Loop without `decide` retries with the verifier's feedback up to `max` and then fails with `loop.exhausted`. Nested flow agents run inline.
  - **Runtime.** Leaves of a v2 workflow resolve from its embedded `agents` (with the workflow's plugin roots, keyed `<agent>/<capability>`) instead of the registry. `loop.iteration` is emitted only for a Loop's own agent turns.
  - **Agents SDK.** `saveAgent(flowAgent)` PUTs one document; application mode registers the flow's executor with its manifest hash. An executor leaves `fn`, `verify` and tool actions of a v2 flow unclaimed when they belong to another manifest hash, because stage keys can shift between deploys; it reports each skipped action once through `onError`.
  - **Studio.** Draws v2 manifests: agents and tools at their session paths, control stages at their stage keys, nested flow agents inline, and lights a Map's agent from its item sessions.
  - Build diagnostics: `flow.duplicate-leaf`, `flow.duplicate-id`, `flow.agent-conflict`, `flow.v1-workflow`, `loop.invalid-verify`, `workflow.flow-agent-child`. Also fixes v1 flows passing an agent step's output to the next step still wrapped in the runtime's turn marker.

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [e537a82]
- Updated dependencies [5278b4e]
- Updated dependencies [426fd27]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.9.0-beta
  - @nylorun/admin@0.4.1-beta

## 0.10.1-beta

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [a322696]
- Updated dependencies [42272f8]
- Updated dependencies [a322696]
- Updated dependencies [844bff3]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.8.0-beta
  - @nylorun/admin@0.4.0-beta

## 0.10.0-beta

### Minor Changes

- bf1c2da: **The local Runtime and Studio run as a Docker Compose stack that the CLI manages; Studio ships only as its image (breaking beta).**

  - `nylorun start` writes `<Host root>/stack/compose.yaml` and `.env` (mode 0600) and starts Postgres, Restate, s2-lite, the Runtime and Studio on loopback ports, with the Runtime and Studio images this CLI pins (`nylorun.runtime`, `nylorun.studio`; `NYLORUN_RUNTIME_IMAGE` and `NYLORUN_STUDIO_IMAGE` override them). `nylorun stop` keeps the volumes; `nylorun status [--json] [--env]` reports services and health; `nylorun reset [--yes]` deletes the volumes and every Tenant.
  - `nylorun dev` starts the stack if it is not running, creates the Project's Tenant on first run, opens Studio on that Tenant through a single-use login URL (`next=/tenants/<id>`), and runs the application with `NYLORUN_RUNTIME_URL=http://localhost:<port>`. `--no-open` prints the URL only; `--no-studio` skips Studio. `--local-ui` is removed (exit 2).
  - `nylorun logs` and `nylorun studio` are the stack commands (`nylorun stack <command>` still works). `nylorun studio` lands on the linked Project's Tenant.
  - `nylorun runtime up|down|restart|run|status|logs` and the `up`/`down` aliases are removed; they exit 2 and name `nylorun start|stop|status|logs`. `nylorun runtime status --env` is now `nylorun status --env`.
  - `nylorun doctor` checks Node 24+, Docker, Compose v2 and the stack's health; `doctor runtime` is an alias of it.
  - `@nylorun/studio` is private and ships only as `ghcr.io/nylorun/studio`: `startStudio`, the hosted (`local.nylorun.studio`) and local UI modes, pairing, the `nylorun-studio` bin and the UI bundle download are removed.
  - `npm create @nylorun/agent` no longer adds `@nylorun/studio` or a `studio` script, checks for Docker with Compose v2 instead of a global `@nylorun/runtime`, and accepts `--no-studio` only as a deprecated no-op.

- bf1c2da: **Tenants can register a Studio principal.** `CreateTenantRequest` gains optional `studioCredentialHash` behind the new protocol feature `studio-principal`; the Runtime stores it as application principal `studio`, and idempotent create compares it too. `@nylorun/admin` exports `deriveStudioToken(adminKey, tenantId)` (HMAC-SHA256 over `nylorun/studio/v1`, NUL, Tenant id) and `createTenant` sends the hash of that key, so Studio can reach any Tenant's API with a key derived from the admin key. Clients require the new feature, so upgrade the Runtime with them.

### Patch Changes

- ba1b239: **`nylorun` sets up the local stack; `@nylorun/cli` becomes the Runtime client `nylo` (breaking beta).**

  - New unscoped package **`nylorun`**: `npx nylorun up` sets up the Docker stack on the first run and starts it after that, from any directory; `npx nylorun down` stops it (volumes are kept). `up` and `down` are aliases of `start` and `stop`. It also owns `status`, `logs`, `studio`, `reset` and `doctor`, pins the Runtime and Studio images (`package.json` `nylorun.runtime` / `nylorun.studio`), depends on `@nylorun/core` only, and never creates Tenants.
  - **`@nylorun/cli`** is the Runtime client with the command **`nylo`**: `nylo tenant create [name]` (creates the Tenant; in a project, writes the Project link and seeds the model provider and sandbox from `.env`), `nylo tenant current|list|use|status|reset|delete`, `nylo configure`, `nylo env` (was `nylorun status --env`) and `nylo doctor sandbox`. It no longer provides the `nylorun` command or the stack commands.
  - **Removed:** `nylorun dev` and `nylorun dev --ephemeral`. Link once with `nylo tenant create`, then run the project's own `npm run dev`. Moved commands exit 2 and name their replacement.
  - **Starter:** the generated project depends on `@nylorun/agents` only (no Nylorun devDependency); `dev` is `tsx watch --env-file-if-exists=.env src/main.ts`. `npm create @nylorun/agent` installs the project and prints the next steps (`npx nylorun up`, `npx @nylorun/cli tenant create`, `npm run dev`) instead of starting development; `--no-open` is accepted and ignored.
  - `connectAgents` names those steps when it finds no Runtime connection. Runtime repair hints, model errors and core's sandbox message name `nylo` and `nylorun up`.

- Pin agents to the tested release.
- Updated dependencies [ba1b239]
- Updated dependencies [bf1c2da]
- Updated dependencies [bf1c2da]
- Updated dependencies
- Updated dependencies
  - @nylorun/agents@0.7.0-beta
  - @nylorun/admin@0.3.0-beta

## 0.9.0-beta

### Minor Changes

- c49efed: **Runtime Clients and Admin API (supporting packages).**

  - **core:** `AdminStatusSchema`, Project-link schemas, `ERROR_CODES` (launcher codes include `platform_unsupported`, `launcher_failed`, `downgrade_refused`), `admin-status` feature, `newPrincipalId`, `compareVersions`.
  - **runtime:** `/v1/admin/status` (alias `/v1/admin/host`), loopback/`Origin`/content-type checks; the launcher ships as this package's `nylorun-runtime` bin (source under `src/launcher/`, not in `exports`) and runs the Host on the Node it runs on.
  - **studio:** `nylorun-studio` binary; connects via `resolveConnection`; waits for `dev`; never calls Admin API or writes `.nylorun/`.

  **Prerequisites:** developers install Node 24+ and `@nylorun/runtime` (`npm install --global @nylorun/runtime`) themselves; no package downloads Node or the Runtime, and there are no per-platform Runtime packages. Launcher commands: `version`, `up`, `down`, `restart`, `run`, `status`, `logs` (launcher protocol 1).

- c49efed: **Breaking (pre-1.0 minor):** Replace a single SQLite Runtime per Project or home directory with a **Runtime Host** that serves isolated **Tenants**, selected by `Nylorun-Tenant` and negotiated with `Nylorun-Protocol` (protocol `2`, feature `runtime-tenants`). Vocabulary: Host root + Tenant + Project link.

  - **core:** `PROTOCOL_VERSION = 2`, `HOST_PROTOCOL`, `TENANT_HEADER`, `PROTOCOL_HEADER`, `newTenantId` / `isTenantId`, `checkCompatibility`; health schema gains `hostId` + `protocol` (`service: "nylorun-runtime"`); Tenant/admin wire schemas; Tenant model routes under `/v1/tenant/*`.
  - **runtime:** Host process + Tenant module; Tenant model routes under `/v1/tenant/*`; `startEphemeralRuntime` for tests/embeds; executors via `PUT /v1/executors`; sandbox prefix `nylorun-<tenant-id>-`.
  - **agents:** `createClient({ url, key, tenant })`; Transport sends Tenant + protocol headers; `/health` compatibility cache; `IncompatibleRuntimeError` with upgrade remedies.
  - **cli:** Host root lifecycle (`runtime up|down|status|logs|restart|run`); Project link (`.nylorun/link.json` + `credentials.json`); `tenant` commands; `runtime status --env` exports `NYLORUN_RUNTIME_URL`, `NYLORUN_SERVER_KEY`, `NYLORUN_TENANT`; removed Project/home SQLite selectors.
  - **studio:** `startStudio({ …, tenant: { id, name } })`; proxy forwards Tenant + protocol headers; UI shows Tenant name/short id.

- fd9fd87: Add workflows: compose agents and `tool()` with `Chain`, `Switch`, `Parallel`, `Map`, and `Loop`. A workflow is a registered runnable (`kind: "workflow"`) with the same session API as an agent — `export const agents`, `saveAgent` (saves referenced agents first), `createSession`, `input` (`content` or `data`), `observe({ follow })`, `pending`, `approve`, `cancel`. Slots (`{ run, id?, input? }`) reshape data between nodes. The flow engine (`runFlowDurable`) returns effects only; `harness/src/loop/` and `runDurable` are unchanged.

  HostEffect gains flow kinds `agent`, `tool` (node), `fn`, and `verify`, each with `path`, `key`, and `iterations`. The Runtime drives agent nodes through the public session contract (linked sessions, shared sandbox via `PutSession.sandbox`), offers `fn` / `verify` again on lease expiry, and routes executor Actions by `(workflowId, key)` with claim-scoped `ctx.sandbox`. Optional `message.manifest` is a turn-only variant of the session pin (turn manifests). Studio shows the manifest tree, live node status, and session links. Examples under `examples/agents/{chain,switch,parallel,map,loop,ship-feature}/`.

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [c49efed]
- Updated dependencies [c49efed]
- Updated dependencies [fd9fd87]
- Updated dependencies
  - @nylorun/agents@0.6.0-beta

## 0.8.0-beta

### Minor Changes

- 1cd7dc7: Add subagents: put an agent in another agent's `tools` (`Agent({ tools: [lookupOrder, researcher] })` or `.use({ tools: [researcher] })`) and the model can delegate to it. The tool is named after the agent's id, takes `{ task: string }`, and its description is the agent's `description`, which is now required for an agent used as a tool. The engine runs the child inside the parent's turn as a durable branch: fresh context, its own tools and hooks served by the root agent's executor, its own MCP servers, the session's sandbox, and only its final output (or `outputSchema` result) returned. Empty output, failures (with partial output marked as evidence), and requests for input or approval inside a child reach the parent as failed tool results. Parallel delegation calls run concurrently, completed child work is never re-run on replay, and cancelling the session cancels every child.

  v1 is one level deep and non-interactive. Nested delegation, child tools that declare `approval`, and differing sandboxes across the tree fail the build with a named diagnostic. The manifest adds an optional `agent` body on a tool (schema version unchanged), actions and effects carry `agent: { id, path, delegationId }`, tool context gains `ctx.agent`, the durable host resolves a new `delegation` effect kind, and the Runtime emits `delegation.started` / `delegation.completed` events and filters history with `?agent=` (`session.history({ agent })`). Studio shows delegations, labels child actions with their agent, and filters events by agent.

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [1cd7dc7]
- Updated dependencies
  - @nylorun/agents@0.5.0-beta

## 0.7.0-beta

### Minor Changes

- b8d822a: Studio session chat includes a searchable model+provider selector backed by connected Runtime vault providers.
- b8d822a: Studio Model Settings lists multiple vault-stored providers, adds credentials through a sheet, and switches the active provider/model via Runtime host vault APIs.
- b8d822a: Studio Vault module lists, adds, updates, and deletes Runtime user-vault credentials through the agents SDK proxy; secrets stay in Runtime.
- b8d822a: Breaking beta: replace `beforeModelCall` / `afterModelCall` with scoped hooks. Register `before("turn" | "step", fn)` and `after("step" | "turn", fn)` on the agent, or `before: { turn, step }` / `after: { step, turn }` on a capability. `before("turn")` runs once per turn and its `Patch` applies to every model call in the turn; the new `after("turn")` returns a `TurnDecision` for the final answer. `after` hooks take one argument and receive `attempt`, and `retry` now retries instead of failing the run. The manifest moves to `manifestSchemaVersion: 4` with `capabilities[].hooks`, and `BeforeModelCallFn`, `AfterModelCallFn` and the `beforeModelCall` / `afterModelCall` action kinds are removed. Every capability registered at a hook point now runs in one `hook` executor action, an expired hook claim is offered again instead of becoming uncertain, and the durable engine version is `hosted-2`. Hook toggles now hide a capability's tools, or one tool of a multi-tool capability, instead of having no effect or failing. Studio lists each capability's hooks with how often they run and labels hook actions. See MIGRATION.md.

### Patch Changes

- Pin agents to the tested release.
- Updated dependencies [b8d822a]
- Updated dependencies [b8d822a]
- Updated dependencies [b8d822a]
- Updated dependencies [b8d822a]
- Updated dependencies
  - @nylorun/agents@0.4.0-beta

## 0.6.1-beta

### Patch Changes

- 3a88f51: Ship Agent-Plugins (`plugin()` / `loadPlugin`), Skills (`load_skill` / skill resources), Runtime MCP pool + vault credentials, and manifest v3 capability fields. Validate completed tool `output` against the tool output schema so ordinary tools with `outputSchema` no longer false-fail as `tool.invalid-output`.
- Pin agents to the tested release.
- Updated dependencies [3a88f51]
- Updated dependencies
  - @nylorun/agents@0.3.0-beta

## 0.6.0-beta

### Minor Changes

- 41e613c: Ship the local SDK registry workflow with an independent SQLite Runtime, connected tool executor, authenticated Studio proxy, and a text-and-tool starter. Replace the legacy Hono starter and AG-UI transport. Require Node 24 and include the SDK in exact release compatibility pins.

  Break the Harness execution import from `/engine` to `/run` and rename hosted execution APIs to durable execution APIs, including RunBinding, BoundRunOptions, and createRunState. Update all consumers without compatibility aliases; retain persisted checkpoint fields and version pins.

### Patch Changes

- 2898d02: Extract shared definitions and contracts into core and local orchestration into
  CLI. Harness becomes execution-only; the SDK no longer installs the engine and
  Runtime no longer depends on the SDK. Author applications through agents and
  install cli for the unchanged nylorun commands. See the package architecture and
  migration guide. Cloud installs published packages from npm independently.
- Pin agents to the tested release.
- Updated dependencies [41e613c]
- Updated dependencies [2898d02]
- Updated dependencies
  - @nylorun/agents@0.2.0-beta

## 0.5.0-beta

### Minor Changes

- Breaking: Studio reads `manifest.capabilities` (capability id, `kind`, `hasMiddleware`, tool
  schemas). `manifestCapabilities()` still accepts legacy `middleware` / `harness.manifest`
  documents. `StudioMiddlewareManifest` is now `StudioCapabilityManifest`.
- c5bbb1a: Breaking beta: make Harness `run()` a direct async state-in/state-out executor with
  serializable pauses, application `info`, cancellation signals, awaited recording, and
  agent-level output schemas. Runtime owns session scheduling with memory-default or exclusive
  local storage and imports Harness contracts. Isolate Node adapters under `runtime/node`, stream
  observations incrementally, and add opt-in bounded token previews with Studio reconciliation.
  Migrate consumers and deployment guidance together; legacy event records remain archived, not
  automatically replayed.

## 0.4.2-beta

### Patch Changes

- 4badb5b: Move model execution to session startup, provide Runtime as a mountable Hono router, and generate Hono-first projects with supervised application and Studio development. Studio now resolves root-relative Runtime endpoints correctly for custom mount paths.

## 0.4.1-beta

### Patch Changes

- d27242c: Show stopped guardrail and failed model requests as errors in Studio. Runtime now emits a terminal AG-UI error instead of marking failed requests successful, and Studio displays the reported message. The guardrails example also checks text content parts sent by Studio, including mixed media input, before invoking the model.

## 0.4.0-beta

### Minor Changes

- 54ab304: Support portable Runtime protocol version 2 while retaining legacy Studio
  manifest support. Move the Studio CLI into Runtime: use `nylorun studio
--agent-url <url>` instead of `nylo studio`. Applications should install Runtime
  directly and keep Studio as a development dependency.

  Retain session lists and media across development reloads, and recognize agent
  file changes on Windows. Validate noninteractive creator startup during release
  verification with deferred provider configuration.

  Include Harness in this release so the creator does not rely on an unpublished
  compatibility pin. Ship and verify all four packages together.

Release notes are maintained with Changesets.
