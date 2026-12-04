# Runtime API endpoints

Every operation of the Runtime API, by tag. The contract is [`runtime/server/openapi/openapi.json`](../../runtime/server/openapi/openapi.json); the [Agents SDK](agents-sdk.md) wraps it.

Generated from the snapshot; regenerate it when the snapshot changes. Each operation has its summary and the start of its description: request and response shapes, and the full description, are in the contract.

| Tag | Operations |
| --- | --- |
| [Agents](#tag-agents) | 9 |
| [Definition files](#tag-definition-files) | 2 |
| [Workspaces](#tag-workspaces) | 17 |
| [Sessions API](#tag-sessions-api) | 18 |
| [AG-UI](#tag-ag-ui) | 4 |
| [A2A](#tag-a2a) | 3 |
| [Artifacts](#tag-artifacts) | 12 |
| [Service](#tag-service) | 6 |

<a id="tag-agents"></a>

## Agents

Agents: named, versioned definitions, each one document with what runs inside an agent's loop (`harness`) and what the Runtime provides around it (`runtime`), checked against each other when it is published. Publish one with a plan first (`?dryRun=true`) and `If-Match`. A session pins the version it opens on and keeps it: a publish moves no session.

| Operation | Method and path |
| --- | --- |
| [Get an agent manifest](#get-an-agent-manifest) | `GET /v1/agents/{name}` |
| [Publish an agent](#publish-an-agent) | `PUT /v1/agents/{name}` |
| [Delete an agent](#delete-an-agent) | `DELETE /v1/agents/{name}` |
| [List agent manifests](#list-agent-manifests) | `GET /v1/agents` |
| [List an agent manifest's versions](#list-an-agent-manifests-versions) | `GET /v1/agents/{name}/versions` |
| [Get one version of an agent manifest](#get-one-version-of-an-agent-manifest) | `GET /v1/agents/{name}/versions/{version}` |
| [Get the folder a version was compiled from](#get-the-folder-a-version-was-compiled-from) | `GET /v1/agents/{name}/versions/{version}/source` |
| [Download one file of a version's folder](#download-one-file-of-a-versions-folder) | `GET /v1/agents/{name}/versions/{version}/source/files/{path}` |
| [Compare two versions' folders](#compare-two-versions-folders) | `GET /v1/agents/{name}/source/diff` |

<a id="get-an-agent-manifest"></a>

### Get an agent manifest

```http
GET /v1/agents/{name}
```

Its latest version.

<a id="publish-an-agent"></a>

### Publish an agent

```http
PUT /v1/agents/{name}
```

Publishes the definition as the agent's next version, or answers the latest unchanged when nothing differs.

<a id="delete-an-agent"></a>

### Delete an agent

```http
DELETE /v1/agents/{name}
```

Deletes every version. Refused while a session runs one of them (`409 agent_in_use`, with `fix`): delete those sessions first.

<a id="list-agent-manifests"></a>

### List agent manifests

```http
GET /v1/agents
```

Each agent's latest version, by name, with how many sessions run it (`agents`).

<a id="list-an-agent-manifests-versions"></a>

### List an agent manifest's versions

```http
GET /v1/agents/{name}/versions
```

Every version, newest first, with who published it.

<a id="get-one-version-of-an-agent-manifest"></a>

### Get one version of an agent manifest

```http
GET /v1/agents/{name}/versions/{version}
```

<a id="get-the-folder-a-version-was-compiled-from"></a>

### Get the folder a version was compiled from

```http
GET /v1/agents/{name}/versions/{version}/source
```

The agent folder the version was saved from (feature `agent-folders`): its compiler, size and every file, sorted by path.

<a id="download-one-file-of-a-versions-folder"></a>

### Download one file of a version's folder

```http
GET /v1/agents/{name}/versions/{version}/source/files/{path}
```

Streams the file at `path` (its path in the folder, with `/` percent-encoded as `%2F`) as it was saved.

<a id="compare-two-versions-folders"></a>

### Compare two versions' folders

```http
GET /v1/agents/{name}/source/diff
```

The files added, removed and changed from version `from`'s source to version `to`'s, by path, a file changed when its SHA-256 differs (feature `agent-folders`).

<a id="tag-definition-files"></a>

## Definition files

The files an agent manifest names by the SHA-256 of their bytes (each skill's folder, a runtime section's input files): upload each once before publishing the agent, which is refused while it names one the Runtime does not hold (`definition_files_missing`) or a skill whose files hold more than its skill limit together (`limit_exceeded`; `/v1/tenant/skills`, default 2 GiB). `client.agents.publish` in `@nylorun/agents` does both.

| Operation | Method and path |
| --- | --- |
| [Upload a definition file](#upload-a-definition-file) | `PUT /v1/files/{file}` |
| [Whether the Runtime holds a definition file](#whether-the-runtime-holds-a-definition-file) | `HEAD /v1/files/{file}` |

<a id="upload-a-definition-file"></a>

### Upload a definition file

```http
PUT /v1/files/{file}
```

Streams the body, at most the Tenant's skill limit (`/v1/tenant/skills`, default 2 GiB: one file may be as large as a whole skill), to the SHA-256 the path names; a body with another hash stores nothing (`400`).

<a id="whether-the-runtime-holds-a-definition-file"></a>

### Whether the Runtime holds a definition file

```http
HEAD /v1/files/{file}
```

`200` when the Tenant holds the file, `404` when it does not: upload it.

<a id="tag-workspaces"></a>

## Workspaces

Where sessions run: an id, the developer's `metadata`, a vault of secrets for its shell and MCP servers, a sandbox with its `/workspace` disk and its disk versions, and `keep`. A workspace names no agent: its sandbox follows the versions of the sessions in it. Create one, or let a session make its own (`keep: false`); list, change and delete it with every session in it, and stop, reset, snapshot and restore its sandbox.

| Operation | Method and path |
| --- | --- |
| [List workspaces](#list-workspaces) | `GET /v1/workspaces` |
| [Create a workspace](#create-a-workspace) | `POST /v1/workspaces` |
| [Get a workspace](#get-a-workspace) | `GET /v1/workspaces/{workspaceId}` |
| [Create or find a workspace](#create-or-find-a-workspace) | `PUT /v1/workspaces/{workspaceId}` |
| [Change a workspace](#change-a-workspace) | `PATCH /v1/workspaces/{workspaceId}` |
| [Delete a workspace](#delete-a-workspace) | `DELETE /v1/workspaces/{workspaceId}` |
| [Read a workspace's events](#read-a-workspaces-events) | `GET /v1/workspaces/{workspaceId}/events` |
| [Stop a pod workspace](#stop-a-pod-workspace) | `POST /v1/workspaces/{workspaceId}/stop` |
| [Reset a pod workspace](#reset-a-pod-workspace) | `POST /v1/workspaces/{workspaceId}/reset` |
| [List a workspace's secrets](#list-a-workspaces-secrets) | `GET /v1/workspaces/{workspaceId}/secrets` |
| [Get a workspace's secret](#get-a-workspaces-secret) | `GET /v1/workspaces/{workspaceId}/secrets/{name}` |
| [Write a workspace's secret](#write-a-workspaces-secret) | `PUT /v1/workspaces/{workspaceId}/secrets/{name}` |
| [Delete a workspace's secret](#delete-a-workspaces-secret) | `DELETE /v1/workspaces/{workspaceId}/secrets/{name}` |
| [Snapshot a workspace's disk](#snapshot-a-workspaces-disk) | `POST /v1/workspaces/{workspaceId}/snapshot` |
| [Restore a version of a workspace's disk](#restore-a-version-of-a-workspaces-disk) | `POST /v1/workspaces/{workspaceId}/restore` |
| [List a workspace's disk versions](#list-a-workspaces-disk-versions) | `GET /v1/workspaces/{workspaceId}/versions` |
| [Delete a workspace's disk version](#delete-a-workspaces-disk-version) | `DELETE /v1/workspaces/{workspaceId}/versions/{version}` |

<a id="list-workspaces"></a>

### List workspaces

```http
GET /v1/workspaces
```

Every workspace with all the `metadata.<key>=<value>` asked for, `keep` and in `state` when given, by id.

<a id="create-a-workspace"></a>

### Create a workspace

```http
POST /v1/workspaces
```

Creates a workspace with a new id (`ws_…`), its vault, and, once a session needs one, its sandbox: `keep` defaults to `true`.

<a id="get-a-workspace"></a>

### Get a workspace

```http
GET /v1/workspaces/{workspaceId}
```

Its metadata, `keep` and when it is deleted if it stays unused (`deleteAt`), owner guard, the sandbox it runs and the agent version that pointed it there (`sandboxAgent`), derived state with the sessions behind it (`attention`), compute, disk, and its sessions (acting for a person, only theirs).

<a id="create-or-find-a-workspace"></a>

### Create or find a workspace

```http
PUT /v1/workspaces/{workspaceId}
```

Creates the workspace with this id, its vault and, once a session needs one, its sandbox (`keep` defaults to `true`), or answers the one with this id, so get-or-create is one call.

<a id="change-a-workspace"></a>

### Change a workspace

```http
PATCH /v1/workspaces/{workspaceId}
```

`metadata` replaces its metadata; `keep` and `owner` set theirs (`owner: null` clears the owner guard).

<a id="delete-a-workspace"></a>

### Delete a workspace

```http
DELETE /v1/workspaces/{workspaceId}
```

Deletes the workspace, every session in it with its history (`sessions`, how many), its vault with every secret, its disk and its disk versions.

<a id="read-a-workspaces-events"></a>

### Read a workspace's events

```http
GET /v1/workspaces/{workspaceId}/events
```

`workspace.created`, `.attached`, `.detached`, `.deleted`, its sandbox's `.running`, `.resumed`, `.suspended`, `.relaunched`, `.lost`, `.reset` and `.failed`, `.repointed` when a session pointed its sandbox at another agent version, and `workspace.egress` for every connection its sandbox opens through egress-gate, naming the turns that were running, in order, numbered from 0, at most the Tenant's Runtime limit `environmentEventItems` (default 1000) per call: `from` reads on.

<a id="stop-a-pod-workspace"></a>

### Stop a pod workspace

```http
POST /v1/workspaces/{workspaceId}/stop
```

Suspends the pod: its volume is kept, and the next turn of one of its sessions starts it again.

<a id="reset-a-pod-workspace"></a>

### Reset a pod workspace

```http
POST /v1/workspaces/{workspaceId}/reset
```

A new pod on a new, empty volume with the recipe applied; the old pod and volume are deleted.

<a id="list-a-workspaces-secrets"></a>

### List a workspace's secrets

```http
GET /v1/workspaces/{workspaceId}/secrets
```

Each secret's name, type and binding (its URL, or its hosts and header). Never a value.

<a id="get-a-workspaces-secret"></a>

### Get a workspace's secret

```http
GET /v1/workspaces/{workspaceId}/secrets/{name}
```

Its name, type and binding. Never its value.

<a id="write-a-workspaces-secret"></a>

### Write a workspace's secret

```http
PUT /v1/workspaces/{workspaceId}/secrets/{name}
```

Creates or replaces one credential of the workspace's vault: an `environment_secret` (the variable `name` reads the sentinel `nylorun_managed` in the sandbox, and egress-gate sets the value as a header on requests to `allowedHosts`), an `environment_variable` (a plain variable), or a `bearer` token or `headers` map for the MCP servers at `url`.

<a id="delete-a-workspaces-secret"></a>

### Delete a workspace's secret

```http
DELETE /v1/workspaces/{workspaceId}/secrets/{name}
```

The next request that would have used it gets none.

<a id="snapshot-a-workspaces-disk"></a>

### Snapshot a workspace's disk

```http
POST /v1/workspaces/{workspaceId}/snapshot
```

Between turns, a new version of the workspace's disk (`/workspace`, and a pod's `/harness` but the engine's own files): files with their modes and modification times, links and empty directories, as a version of the folder artifact the workspace owns.

<a id="restore-a-version-of-a-workspaces-disk"></a>

### Restore a version of a workspace's disk

```http
POST /v1/workspaces/{workspaceId}/restore
```

Puts disk version `version` (or `latest`) back. The pod gets a new volume seeded from the version before any turn (`pending`, with `disk.operation` in the view until it ends).

<a id="list-a-workspaces-disk-versions"></a>

### List a workspace's disk versions

```http
GET /v1/workspaces/{workspaceId}/versions
```

Newest first. Read a version's tree, files, diff and zip through `/v1/artifacts/{artifactId}/versions/{version}/…`.

<a id="delete-a-workspaces-disk-version"></a>

### Delete a workspace's disk version

```http
DELETE /v1/workspaces/{workspaceId}/versions/{version}
```

Deletes the version, and the stored files no other version names. Refused while a seed reads it.

<a id="tag-sessions-api"></a>

## Sessions API

A conversation with an Agent: open a session on it, send commands, follow its events, read its history. No session is special: an app that keeps one conversation going reuses its id. In `@nylorun/agents`.

| Operation | Method and path |
| --- | --- |
| [Get a session](#get-a-session) | `GET /v1/sessions/{sessionId}` |
| [Open a session](#open-a-session) | `PUT /v1/sessions/{sessionId}` |
| [Delete a session](#delete-a-session) | `DELETE /v1/sessions/{sessionId}` |
| [List sessions](#list-sessions) | `GET /v1/sessions` |
| [Delete sessions by metadata](#delete-sessions-by-metadata) | `DELETE /v1/sessions` |
| [Send a command to a session](#send-a-command-to-a-session) | `POST /v1/sessions/{sessionId}/commands` |
| [Follow a session's events](#follow-a-sessions-events) | `GET /v1/sessions/{sessionId}/events` |
| [Read a session's history](#read-a-sessions-history) | `GET /v1/sessions/{sessionId}/items` |
| [Read the session's pinned manifest](#read-the-sessions-pinned-manifest) | `GET /v1/sessions/{sessionId}/manifest` |
| [Get a session's model](#get-a-sessions-model) | `GET /v1/sessions/{sessionId}/model` |
| [Choose a session's model](#choose-a-sessions-model) | `PUT /v1/sessions/{sessionId}/model` |
| [Clear a session's model](#clear-a-sessions-model) | `DELETE /v1/sessions/{sessionId}/model` |
| [Read a session's recorded model usage](#read-a-sessions-recorded-model-usage) | `GET /v1/sessions/{sessionId}/usage` |
| [Page a session's model calls](#page-a-sessions-model-calls) | `GET /v1/sessions/{sessionId}/calls/model` |
| [Page a session's tool calls](#page-a-sessions-tool-calls) | `GET /v1/sessions/{sessionId}/calls/tool` |
| [Read a turn's trace](#read-a-turns-trace) | `GET /v1/sessions/{sessionId}/turns/{turnId}/trace` |
| [Run a sandbox tool in a session](#run-a-sandbox-tool-in-a-session) | `POST /v1/sessions/{sessionId}/sandbox/{tool}` |
| [Follow turns as they change](#follow-turns-as-they-change) | `GET /v1/turns` |

<a id="get-a-session"></a>

### Get a session

```http
GET /v1/sessions/{sessionId}
```

<a id="open-a-session"></a>

### Open a session

```http
PUT /v1/sessions/{sessionId}
```

Creates the session on an agent (`name`, its latest version now, or `name@n`), or answers the one already opened with the same body.

<a id="delete-a-session"></a>

### Delete a session

```http
DELETE /v1/sessions/{sessionId}
```

Deletes the session and its history: its events and items, turns, queued messages, commands and artifacts, and the sessions of flows it opened.

<a id="list-sessions"></a>

### List sessions

```http
GET /v1/sessions
```

The sessions on `agent`, in `workspace`, in `status` and with every `metadata.<key>=<value>` asked for.

<a id="delete-sessions-by-metadata"></a>

### Delete sessions by metadata

```http
DELETE /v1/sessions
```

Deletes every session you reach with all the `metadata.<key>=<value>` asked for (at least one), each as `DELETE /v1/sessions/{id}` would, with the workspaces they made for themselves.

<a id="send-a-command-to-a-session"></a>

### Send a command to a session

```http
POST /v1/sessions/{sessionId}/commands
```

A message starts a turn, or waits in the session's queue while a turn runs or waits (protocol 17; `delivery: "reject"` is refused with `409 session_busy` instead); the others answer what the session waits on, or cancel.

<a id="follow-a-sessions-events"></a>

### Follow a session's events

```http
GET /v1/sessions/{sessionId}/events
```

Server-sent events, each with its type as `event` and its cursor as `id`, from the cursor on.

<a id="read-a-sessions-history"></a>

### Read a session's history

```http
GET /v1/sessions/{sessionId}/items
```

<a id="read-the-sessions-pinned-manifest"></a>

### Read the session's pinned manifest

```http
GET /v1/sessions/{sessionId}/manifest
```

<a id="get-a-sessions-model"></a>

### Get a session's model

```http
GET /v1/sessions/{sessionId}/model
```

The model the session's next turn uses (feature `session-model`): its own (`source: "session"`) while its provider is connected, else the Tenant's (`source: "tenant"`).

<a id="choose-a-sessions-model"></a>

### Choose a session's model

```http
PUT /v1/sessions/{sessionId}/model
```

Chooses one of a connected provider's models for the session's turns (feature `session-model`), in place of the Tenant's model.

<a id="clear-a-sessions-model"></a>

### Clear a session's model

```http
DELETE /v1/sessions/{sessionId}/model
```

Clears the session's own model (feature `session-model`): its next turns use the Tenant's model.

<a id="read-a-sessions-recorded-model-usage"></a>

### Read a session's recorded model usage

```http
GET /v1/sessions/{sessionId}/usage
```

<a id="page-a-sessions-model-calls"></a>

### Page a session's model calls

```http
GET /v1/sessions/{sessionId}/calls/model
```

<a id="page-a-sessions-tool-calls"></a>

### Page a session's tool calls

```http
GET /v1/sessions/{sessionId}/calls/tool
```

<a id="read-a-turns-trace"></a>

### Read a turn's trace

```http
GET /v1/sessions/{sessionId}/turns/{turnId}/trace
```

The turn's spans as OTLP/HTTP JSON (`resourceSpans`), as the Runtime posts them to an OTLP collector: a root span for the turn (`invoke_agent`), a span for each model call (`chat`) and tool call (`execute_tool`), and markers for pauses and answers.

<a id="run-a-sandbox-tool-in-a-session"></a>

### Run a sandbox tool in a session

```http
POST /v1/sessions/{sessionId}/sandbox/{tool}
```

For an app's own tools; not while a turn is running.

<a id="follow-turns-as-they-change"></a>

### Follow turns as they change

```http
GET /v1/turns
```

The turn index's change feed (Host feature `turns`): each turn's status, times, totals and A2A context and task, in the order the turns changed, a turn again each time it changes.

<a id="tag-ag-ui"></a>

## AG-UI

The same sessions through AG-UI: a thread is one session per person, agent and thread, in a workspace of its own unless `forwardedProps.nylorun.session.workspace` names one, and each run is a turn.

| Operation | Method and path |
| --- | --- |
| [Run an agent](#run-an-agent) | `POST /v1/ag-ui/agents/{agentId}` |
| [Reattach to a run](#reattach-to-a-run) | `GET /v1/ag-ui/agents/{agentId}/threads/{threadId}/events` |
| [Get a thread's messages](#get-a-threads-messages) | `GET /v1/ag-ui/agents/{agentId}/threads/{threadId}/messages` |
| [Cancel a thread's running turn](#cancel-a-threads-running-turn) | `POST /v1/ag-ui/agents/{agentId}/threads/{threadId}/cancel` |

<a id="run-an-agent"></a>

### Run an agent

```http
POST /v1/ag-ui/agents/{agentId}
```

For a person, named by a trusted issuer's token or by `Nylorun-Subject`. The thread is one session per person, agent and thread, created on its first run with `forwardedProps.nylorun.session`.

<a id="reattach-to-a-run"></a>

### Reattach to a run

```http
GET /v1/ag-ui/agents/{agentId}/threads/{threadId}/events
```

The rest of a run after a dropped connection, from `Last-Event-ID` or `cursor`.

<a id="get-a-threads-messages"></a>

### Get a thread's messages

```http
GET /v1/ag-ui/agents/{agentId}/threads/{threadId}/messages
```

<a id="cancel-a-threads-running-turn"></a>

### Cancel a thread's running turn

```http
POST /v1/ag-ui/agents/{agentId}/threads/{threadId}/cancel
```

<a id="tag-a2a"></a>

## A2A

The same sessions through Agent2Agent (A2A 1.0, JSON-RPC) under the Nylorun profile v2: a context is one session per subject, agent and `contextId`, in a workspace of its own unless its first message names one (`message.metadata.workspace`), and a task is one turn. The card is how an A2A client finds the agent; push notifications carry a task's updates to the caller, and the files a task writes are downloaded from `/v1/a2a/files/…` by the same subject.

| Operation | Method and path |
| --- | --- |
| [Get an agent's A2A card](#get-an-agents-a2a-card) | `GET /v1/a2a/agents/{agentId}/card` |
| [Call an agent over A2A](#call-an-agent-over-a2a) | `POST /v1/a2a/agents/{agentId}` |
| [Download a file an A2A task wrote](#download-a-file-an-a2a-task-wrote) | `GET /v1/a2a/files/{artifactId}/versions/{version}` |

<a id="get-an-agents-a2a-card"></a>

### Get an agent's A2A card

```http
GET /v1/a2a/agents/{agentId}/card
```

<a id="call-an-agent-over-a2a"></a>

### Call an agent over A2A

```http
POST /v1/a2a/agents/{agentId}
```

A2A 1.0 JSON-RPC, for a subject, under the Nylorun profile v2 (Host feature `a2a-profile-v2`).

<a id="download-a-file-an-a2a-task-wrote"></a>

### Download a file an A2A task wrote

```http
GET /v1/a2a/files/{artifactId}/versions/{version}
```

Where the `url` parts of an A2A task's file artifacts point (Host feature `a2a-profile-v2`, `files/v1`): a file version's bytes, with Range, or a folder version as a zip.

<a id="tag-artifacts"></a>

## Artifacts

Files and folders agents and people produce, versioned, with short-lived capability links to share them. In `@nylorun/agents`.

| Operation | Method and path |
| --- | --- |
| [List artifacts](#list-artifacts) | `GET /v1/artifacts` |
| [Upload a file as a new artifact](#upload-a-file-as-a-new-artifact) | `POST /v1/artifacts` |
| [Get an artifact](#get-an-artifact) | `GET /v1/artifacts/{artifactId}` |
| [Delete an artifact](#delete-an-artifact) | `DELETE /v1/artifacts/{artifactId}` |
| [Upload a new version of an artifact](#upload-a-new-version-of-an-artifact) | `POST /v1/artifacts/{artifactId}/versions` |
| [Download a version of an artifact](#download-a-version-of-an-artifact) | `GET /v1/artifacts/{artifactId}/versions/{version}/content` |
| [List a folder version's files](#list-a-folder-versions-files) | `GET /v1/artifacts/{artifactId}/versions/{version}/tree` |
| [Download one file of a folder version](#download-one-file-of-a-folder-version) | `GET /v1/artifacts/{artifactId}/versions/{version}/files/{path}` |
| [Compare two folder versions](#compare-two-folder-versions) | `GET /v1/artifacts/{artifactId}/versions/{version}/diff` |
| [Download a folder version as a zip](#download-a-folder-version-as-a-zip) | `GET /v1/artifacts/{artifactId}/versions/{version}/zip` |
| [Mint a capability link](#mint-a-capability-link) | `POST /v1/artifacts/{artifactId}/links` |
| [Open a capability link](#open-a-capability-link) | `GET /v1/artifact-links/{token}` |

<a id="list-artifacts"></a>

### List artifacts

```http
GET /v1/artifacts
```

Without limit, the existing metadata list, oldest first. Explicit limit (1–200) opts into metadata pages ordered by creation time and artifact ID descending, with an opaque nextCursor bound to the Tenant and filters. sessionId selects only that session's artifacts, excluding Tenant-owned artifacts.

<a id="upload-a-file-as-a-new-artifact"></a>

### Upload a file as a new artifact

```http
POST /v1/artifacts
```

Streams the body to the Object store in one request, up to the Tenant's per-file limit and within its total; a body past either stores nothing (`413 limit_exceeded`).

<a id="get-an-artifact"></a>

### Get an artifact

```http
GET /v1/artifacts/{artifactId}
```

Its metadata and every version, oldest first.

<a id="delete-an-artifact"></a>

### Delete an artifact

```http
DELETE /v1/artifacts/{artifactId}
```

Deletes every version and its bytes; its links stop working. A workspace's disk versions are deleted through `/v1/workspaces/{workspaceId}/versions/{version}` (`409` here).

<a id="upload-a-new-version-of-an-artifact"></a>

### Upload a new version of an artifact

```http
POST /v1/artifacts/{artifactId}/versions
```

Streams the body as the artifact's next version, with the same limits as a new artifact.

<a id="download-a-version-of-an-artifact"></a>

### Download a version of an artifact

```http
GET /v1/artifacts/{artifactId}/versions/{version}/content
```

Streams the bytes through the Runtime. One `Range: bytes=…` gives `206` with `Content-Range`; several ranges give the whole file.

<a id="list-a-folder-versions-files"></a>

### List a folder version's files

```http
GET /v1/artifacts/{artifactId}/versions/{version}/tree
```

The folder version's manifest: every file's path, size, SHA-256 and media type, sorted by path.

<a id="download-one-file-of-a-folder-version"></a>

### Download one file of a folder version

```http
GET /v1/artifacts/{artifactId}/versions/{version}/files/{path}
```

Streams the file at `path` (its path in the folder, with `/` percent-encoded as `%2F`) through the Runtime, with Range as for a file artifact.

<a id="compare-two-folder-versions"></a>

### Compare two folder versions

```http
GET /v1/artifacts/{artifactId}/versions/{version}/diff
```

The files added, removed and changed from version `from` (default: the one before) to this one.

<a id="download-a-folder-version-as-a-zip"></a>

### Download a folder version as a zip

```http
GET /v1/artifacts/{artifactId}/versions/{version}/zip
```

Streams the folder's files as one zip archive (deflated, UTF-8 names), read from the Object store as it goes.

<a id="mint-a-capability-link"></a>

### Mint a capability link

```http
POST /v1/artifacts/{artifactId}/links
```

A short-lived path that downloads one version, with Range, with no other credential: for `<img>` tags, UIs and sharing.

<a id="open-a-capability-link"></a>

### Open a capability link

```http
GET /v1/artifact-links/{token}
```

Downloads the version the link names, with Range, until it expires (`401 token_expired`): a file, a folder's file, or a folder's zip.

<a id="tag-service"></a>

## Service

Check a Runtime is up and speaks your protocol, ask who your credential is, find the identity providers it takes tokens from, and read the public keys of the tokens it signs. `/health`, `/ready`, the protected resource metadata, the JWKS and the documents need no key.

| Operation | Method and path |
| --- | --- |
| [Check the Runtime](#check-the-runtime) | `GET /health` |
| [Check the Runtime is ready](#check-the-runtime-is-ready) | `GET /ready` |
| [Get who the caller is](#get-who-the-caller-is) | `GET /v1/me` |
| [Get the protected resource metadata](#get-the-protected-resource-metadata) | `GET /.well-known/oauth-protected-resource` |
| [Get the public keys the Runtime's tokens are signed with](#get-the-public-keys-the-runtimes-tokens-are-signed-with) | `GET /v1/access/jwks` |
| [Get the Runtime API's document](#get-the-runtime-apis-document) | `GET /openapi/runtime.json` |

<a id="check-the-runtime"></a>

### Check the Runtime

```http
GET /health
```

The protocol range and features a client checks first. Refuses an `Origin`.

<a id="check-the-runtime-is-ready"></a>

### Check the Runtime is ready

```http
GET /ready
```

The listener, the Tenant (open), Postgres, Restate and S2, and the open Tenant's harnesses.

<a id="get-who-the-caller-is"></a>

### Get who the caller is

```http
GET /v1/me
```

The subject, scopes and grants of the credential that sends it: the agents it may open sessions on (`agents`: `*` or names) and the workspaces it reaches (`workspaces`: `*`, ids or `p/*` prefixes; a token caller also reaches every workspace whose owner guard is its subject).

<a id="get-the-protected-resource-metadata"></a>

### Get the protected resource metadata

```http
GET /.well-known/oauth-protected-resource
```

OAuth 2.0 Protected Resource Metadata (RFC 9728): the identity providers whose access tokens the Runtime API accepts (the identity file's trusted issuers) and their scopes.

<a id="get-the-public-keys-the-runtimes-tokens-are-signed-with"></a>

### Get the public keys the Runtime's tokens are signed with

```http
GET /v1/access/jwks
```

A JSON Web Key Set, to verify a token the Runtime signed without calling it. No credential is needed.

<a id="get-the-runtime-apis-document"></a>

### Get the Runtime API's document

```http
GET /openapi/runtime.json
```

This document. `/openapi.json` is the same.
