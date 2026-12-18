# Runtime API endpoints

Every operation of the Runtime API, by tag. The contract is [`runtime/server/openapi/openapi.json`](../../runtime/server/openapi/openapi.json); the [Agents SDK](agents-sdk.md) wraps it.

Generated from the snapshot; regenerate it when the snapshot changes. Each operation has its summary and the start of its description: request and response shapes, and the full description, are in the contract.

| Tag | Operations |
| --- | --- |
| [Agents](#tag-agents) | 9 |
| [Definition files](#tag-definition-files) | 2 |
| [Agent webhooks](#tag-agent-webhooks) | 5 |
| [Sessions API](#tag-sessions-api) | 20 |
| [Session sandboxes](#tag-session-sandboxes) | 14 |
| [AG-UI](#tag-ag-ui) | 4 |
| [MCP](#tag-mcp) | 1 |
| [A2A](#tag-a2a) | 3 |
| [Files](#tag-files) | 12 |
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
| [Upload a definition file](#upload-a-definition-file) | `PUT /v1/definition-files/{file}` |
| [Whether the Runtime holds a definition file](#whether-the-runtime-holds-a-definition-file) | `HEAD /v1/definition-files/{file}` |

<a id="upload-a-definition-file"></a>

### Upload a definition file

```http
PUT /v1/definition-files/{file}
```

Streams the body, at most the Tenant's skill limit (`/v1/tenant/skills`, default 2 GiB: one file may be as large as a whole skill), to the SHA-256 the path names; a body with another hash stores nothing (`400`).

<a id="whether-the-runtime-holds-a-definition-file"></a>

### Whether the Runtime holds a definition file

```http
HEAD /v1/definition-files/{file}
```

`200` when the Tenant holds the file, `404` when it does not: upload it.

<a id="tag-agent-webhooks"></a>

## Agent webhooks

Where an agent's sessions' lifecycle events go: each webhook gets `turn.started`, `turn.paused` (a person is needed), `turn.completed`, `turn.failed` and `turn.cancelled`, or the ones it lists, POSTed at least once with Standard Webhooks signatures and its own secret, retried for up to a day, and kept in a delivery log. Kept per agent, outside its versions.

| Operation | Method and path |
| --- | --- |
| [List an agent's webhooks](#list-an-agents-webhooks) | `GET /v1/agents/{name}/webhooks` |
| [Add a webhook to an agent](#add-a-webhook-to-an-agent) | `POST /v1/agents/{name}/webhooks` |
| [Delete an agent's webhook](#delete-an-agents-webhook) | `DELETE /v1/agents/{name}/webhooks/{webhookId}` |
| [Send a webhook a test event](#send-a-webhook-a-test-event) | `POST /v1/agents/{name}/webhooks/{webhookId}/test` |
| [List an agent's webhook deliveries](#list-an-agents-webhook-deliveries) | `GET /v1/agents/{name}/webhooks/deliveries` |
| [Get one webhook delivery](#get-one-webhook-delivery) | `GET /v1/agents/{name}/webhooks/deliveries/{deliveryId}` |

<a id="list-an-agents-webhooks"></a>

### List an agent's webhooks

```http
GET /v1/agents/{name}/webhooks
```

The webhooks the agent's sessions' lifecycle events go to, oldest first.

<a id="add-a-webhook-to-an-agent"></a>

### Add a webhook to an agent

```http
POST /v1/agents/{name}/webhooks
```

Every session of the agent POSTs the lifecycle events the webhook lists (turn.started, turn.paused, turn.completed, turn.failed, turn.cancelled; all of them when `events` is empty) to `url`, at least once, with Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`).

<a id="delete-an-agents-webhook"></a>

### Delete an agent's webhook

```http
DELETE /v1/agents/{name}/webhooks/{webhookId}
```

No event is sent to it again; its deliveries stay in the delivery log until they age out.

<a id="send-a-webhook-a-test-event"></a>

### Send a webhook a test event

```http
POST /v1/agents/{name}/webhooks/{webhookId}/test
```

Sends a `webhook.test` event (`data`: the agent and webhook) like any other delivery, signed and retried; its outcome is in the delivery log.

<a id="list-an-agents-webhook-deliveries"></a>

### List an agent's webhook deliveries

```http
GET /v1/agents/{name}/webhooks/deliveries
```

The delivery log, newest first: each event sent to one of the agent's webhooks, with its status (`pending` while it is retried, `delivered`, or `failed` once given up), attempts and the last answer.

<a id="get-one-webhook-delivery"></a>

### Get one webhook delivery

```http
GET /v1/agents/{name}/webhooks/deliveries/{deliveryId}
```

One delivery of the agent's log, as listed, with the exact JSON body it sends.


<a id="tag-sessions-api"></a>

## Sessions API

A conversation with an Agent: open a session on it, send commands, follow its events, read its history. No session is special: an app that keeps one conversation going reuses its id. In `@nylorun/agents`.

| Operation | Method and path |
| --- | --- |
| [Get a session](#get-a-session) | `GET /v1/sessions/{sessionId}` |
| [Open a session](#open-a-session) | `PUT /v1/sessions/{sessionId}` |
| [Change a session](#change-a-session) | `PATCH /v1/sessions/{sessionId}` |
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
| [Move a session to another version of its agent](#move-a-session-to-another-version-of-its-agent) | `PUT /v1/sessions/{sessionId}/agent` |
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

<a id="change-a-session"></a>

### Change a session

```http
PATCH /v1/sessions/{sessionId}
```

Replaces the session's `metadata` (the whole map), or sets `keep`, which keeps the session and its sandbox past the Tenant's retention.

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

The sessions on `agent`, in `status` and with every `metadata.<key>=<value>` asked for. Acting for a person, only theirs.

<a id="delete-sessions-by-metadata"></a>

### Delete sessions by metadata

```http
DELETE /v1/sessions
```

Deletes every session you reach with all the `metadata.<key>=<value>` asked for (at least one), each as `DELETE /v1/sessions/{id}` would, with their sandboxes.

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

Server-sent events, each with its type as `event` and its cursor as `id`, from the cursor on. Events are on the `nylorun.event/2` envelope, typed by `SessionEvent`; a client ignores a type it does not know.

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

Clears the session's own model (feature `session-model`): its next turns use the Tenant's model. Refused while a turn runs or waits (`409 session_busy`).

<a id="move-a-session-to-another-version-of-its-agent"></a>

### Move a session to another version of its agent

```http
PUT /v1/sessions/{sessionId}/agent
```

Asks the session to move to another version of the agent it runs (`agent`: `name@n`, feature `session-agent`).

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

The turn's spans as OTLP/HTTP JSON (`resourceSpans`), as the Runtime posts them to an OTLP collector: a root span for the turn (`invoke_agent`), a span for each model call (`chat`), tool call (`execute_tool`) and subagent run (`invoke_agent <subagent>`), and markers for pauses and answers, ids derived so every read agrees.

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

<a id="tag-session-sandboxes"></a>

## Session sandboxes

Each session's own computer: a sandbox with its `/workspace` disk, its disk versions and its secrets for the shell and MCP servers. Its subagents and the flows it opens run on it too. Read and change its settings, follow its lifecycle events, stop, reset, snapshot and restore it, and set its secrets. A session opened `from` another starts on a copy of that session's disk.

| Operation | Method and path |
| --- | --- |
| [Get a session's sandbox](#get-a-sessions-sandbox) | `GET /v1/sessions/{sessionId}/sandbox` |
| [Change a session's computer settings](#change-a-sessions-computer-settings) | `PATCH /v1/sessions/{sessionId}/sandbox` |
| [Add setup steps to a session's sandbox](#add-setup-steps-to-a-sessions-sandbox) | `POST /v1/sessions/{sessionId}/sandbox/steps` |
| [Read a session's sandbox events](#read-a-sessions-sandbox-events) | `GET /v1/sessions/{sessionId}/sandbox/events` |
| [Stop a session's sandbox](#stop-a-sessions-sandbox) | `POST /v1/sessions/{sessionId}/sandbox/stop` |
| [Reset a session's sandbox](#reset-a-sessions-sandbox) | `POST /v1/sessions/{sessionId}/sandbox/reset` |
| [Snapshot a session's disk](#snapshot-a-sessions-disk) | `POST /v1/sessions/{sessionId}/sandbox/snapshot` |
| [Restore a version of a session's disk](#restore-a-version-of-a-sessions-disk) | `POST /v1/sessions/{sessionId}/sandbox/restore` |
| [List a session's disk versions](#list-a-sessions-disk-versions) | `GET /v1/sessions/{sessionId}/sandbox/versions` |
| [Delete a session's disk version](#delete-a-sessions-disk-version) | `DELETE /v1/sessions/{sessionId}/sandbox/versions/{version}` |
| [List a session's secrets](#list-a-sessions-secrets) | `GET /v1/sessions/{sessionId}/secrets` |
| [Get a session's secret](#get-a-sessions-secret) | `GET /v1/sessions/{sessionId}/secrets/{name}` |
| [Write a session's secret](#write-a-sessions-secret) | `PUT /v1/sessions/{sessionId}/secrets/{name}` |
| [Delete a session's secret](#delete-a-sessions-secret) | `DELETE /v1/sessions/{sessionId}/secrets/{name}` |

<a id="get-a-sessions-sandbox"></a>

### Get a session's sandbox

```http
GET /v1/sessions/{sessionId}/sandbox
```

The session's computer and `/workspace` disk: its kind and the agent version it was last pointed at (`agent`), derived state with the sessions behind it (`attention`), compute, disk versions, `keep` and when it is deleted if it stays unused (`deleteAt`), and the sessions that run on it (the session, and the subagents and flows it opened).

<a id="change-a-sessions-computer-settings"></a>

### Change a session's computer settings

```http
PATCH /v1/sessions/{sessionId}/sandbox
```

Sets the session's own computer settings (`computer`: image, network, setup, variables), each replacing the agent version's, from the computer's next start; `null` clears them.

<a id="add-setup-steps-to-a-sessions-sandbox"></a>

### Add setup steps to a session's sandbox

```http
POST /v1/sessions/{sessionId}/sandbox/steps
```

Adds setup steps (Host feature `session-setup-steps`): commands, or input files by hash, after the session's own steps (`steps`).

<a id="read-a-sessions-sandbox-events"></a>

### Read a session's sandbox events

```http
GET /v1/sessions/{sessionId}/sandbox/events
```

`sandbox.created`, `.attached`, `.detached`, `.deleted`, its pod's `.running`, `.resumed`, `.suspended`, `.relaunched`, `.lost`, `.reset` and `.failed`, `.repointed` when it was pointed at another agent version, and `sandbox.egress` for every connection it opens through egress-gate, naming the turns that were running, in order, numbered from 0, at most the Tenant's Runtime limit `environmentEventItems` (default 1000) per call: `from` reads on.

<a id="stop-a-sessions-sandbox"></a>

### Stop a session's sandbox

```http
POST /v1/sessions/{sessionId}/sandbox/stop
```

Suspends its pod: its volume is kept, and the session's next turn starts it again. Refused during a turn (`sandbox_busy`).

<a id="reset-a-sessions-sandbox"></a>

### Reset a session's sandbox

```http
POST /v1/sessions/{sessionId}/sandbox/reset
```

A new pod on a new, empty volume with the recipe applied; the old pod and volume are deleted. The way out of `sandbox_lost`.

<a id="snapshot-a-sessions-disk"></a>

### Snapshot a session's disk

```http
POST /v1/sessions/{sessionId}/sandbox/snapshot
```

Between turns, a new version of the sandbox's disk (`/workspace`, and a pod's `/harness` but the engine's own files): files with their modes and modification times, links and empty directories, as a version of the folder artifact the sandbox owns.

<a id="restore-a-version-of-a-sessions-disk"></a>

### Restore a version of a session's disk

```http
POST /v1/sessions/{sessionId}/sandbox/restore
```

Puts disk version `version` (or `latest`) back. The pod gets a new volume seeded from the version before any turn (`pending`, with `disk.operation` in the view until it ends).

<a id="list-a-sessions-disk-versions"></a>

### List a session's disk versions

```http
GET /v1/sessions/{sessionId}/sandbox/versions
```

Newest first. Read a version's tree, files, diff and zip through `/v1/files/{file}/versions/{version}/…`, or start a new session's disk from one (`PUT /v1/sessions/{id}` with `from`).

<a id="delete-a-sessions-disk-version"></a>

### Delete a session's disk version

```http
DELETE /v1/sessions/{sessionId}/sandbox/versions/{version}
```

Deletes the version, and the stored files no other version names. Refused while a seed reads it.

<a id="list-a-sessions-secrets"></a>

### List a session's secrets

```http
GET /v1/sessions/{sessionId}/secrets
```

Each secret's name, type and binding (its URL, or its hosts and header). Never a value.

<a id="get-a-sessions-secret"></a>

### Get a session's secret

```http
GET /v1/sessions/{sessionId}/secrets/{name}
```

Its name, type and binding. Never its value.

<a id="write-a-sessions-secret"></a>

### Write a session's secret

```http
PUT /v1/sessions/{sessionId}/secrets/{name}
```

Creates or replaces one credential of the session's vault, which the subagents and flows it opens use too: an `environment_secret` (the variable `name` reads the sentinel `nylorun_managed` in the sandbox, and egress-gate sets the value as a header on requests to `allowedHosts`), an `environment_variable` (a plain variable), or a `bearer` token or `headers` map for the MCP servers at `url`.

<a id="delete-a-sessions-secret"></a>

### Delete a session's secret

```http
DELETE /v1/sessions/{sessionId}/secrets/{name}
```

The next request that would have used it gets none.

<a id="tag-ag-ui"></a>

## AG-UI

The same sessions through AG-UI: a thread is one session per person, Agent and thread, and each run is a turn.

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

<a id="tag-mcp"></a>

## MCP

The same sessions through MCP: an agent as a Streamable HTTP MCP server with four tools (`run_agent`, `check_run`, `answer`, `cancel_run`), for clients that cannot run a shell or speak A2A. A conversation is an A2A context and a run an A2A task.

| Operation | Method and path |
| --- | --- |
| [Use an agent as an MCP server](#use-an-agent-as-an-mcp-server) | `POST /v1/mcp/agents/{agentId}` |

<a id="use-an-agent-as-an-mcp-server"></a>

### Use an agent as an MCP server

```http
POST /v1/mcp/agents/{agentId}
```

Streamable HTTP (MCP 2025-06-18), stateless, for a subject (`GET` and `DELETE` return `405` with `Allow: POST`).


<a id="tag-a2a"></a>

## A2A

The same sessions through Agent2Agent (A2A 1.0, JSON-RPC) under the Nylorun profile v2: a context is one session per subject, Agent and `contextId`, and a task is one turn; every caller's session runs on the Agent's disk and vault, so an app that serves several audiences makes an Agent for each. The card is how an A2A client finds the Agent; push notifications carry a task's updates to the caller, and the files a task writes are downloaded from `/v1/a2a/files/…` by the same subject.

| Operation | Method and path |
| --- | --- |
| [Get an agent's A2A card](#get-an-agents-a2a-card) | `GET /v1/a2a/agents/{agentId}/card`, `GET /v1/a2a/agents/{agentId}/.well-known/agent-card.json` |
| [Call an agent over A2A](#call-an-agent-over-a2a) | `POST /v1/a2a/agents/{agentId}` |
| [Download a file an A2A task wrote](#download-a-file-an-a2a-task-wrote) | `GET /v1/a2a/files/{artifactId}/versions/{version}` |

<a id="get-an-agents-a2a-card"></a>

### Get an agent's A2A card

```http
GET /v1/a2a/agents/{agentId}/card
GET /v1/a2a/agents/{agentId}/.well-known/agent-card.json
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

<a id="tag-files"></a>

## Files

A session's files: its inputs (files given to it) and its outputs (files the agent shared with `share_file`), versioned, with short-lived capability links to share them.

| Operation | Method and path |
| --- | --- |
| [Get a file](#get-a-file) | `GET /v1/files/{file}` |
| [Delete a file](#delete-a-file) | `DELETE /v1/files/{file}` |
| [List files](#list-files) | `GET /v1/files` |
| [Upload a file](#upload-a-file) | `POST /v1/files` |
| [Upload a new version of a file](#upload-a-new-version-of-a-file) | `POST /v1/files/{file}/versions` |
| [Download a version of a file](#download-a-version-of-a-file) | `GET /v1/files/{file}/versions/{version}/content` |
| [List a folder version's files](#list-a-folder-versions-files) | `GET /v1/files/{file}/versions/{version}/tree` |
| [Download one file of a folder version](#download-one-file-of-a-folder-version) | `GET /v1/files/{file}/versions/{version}/files/{path}` |
| [Compare two folder versions](#compare-two-folder-versions) | `GET /v1/files/{file}/versions/{version}/diff` |
| [Download a folder version as a zip](#download-a-folder-version-as-a-zip) | `GET /v1/files/{file}/versions/{version}/zip` |
| [Mint a capability link](#mint-a-capability-link) | `POST /v1/files/{file}/links` |
| [Open a capability link](#open-a-capability-link) | `GET /v1/file-links/{token}` |

<a id="get-a-file"></a>

### Get a file

```http
GET /v1/files/{file}
```

Its metadata and every version, oldest first.

<a id="delete-a-file"></a>

### Delete a file

```http
DELETE /v1/files/{file}
```

Deletes every version and its bytes; its links stop working.

<a id="list-files"></a>

### List files

```http
GET /v1/files
```

Inputs and outputs, newest first by their last version.

<a id="upload-a-file"></a>

### Upload a file

```http
POST /v1/files
```

Streams the body to the Object store in one request, up to the Tenant's per-file limit and within its total; a body past either stores nothing (`413 limit_exceeded`).

<a id="upload-a-new-version-of-a-file"></a>

### Upload a new version of a file

```http
POST /v1/files/{file}/versions
```

Streams the body as the artifact's next version, with the same limits as a new artifact.

<a id="download-a-version-of-a-file"></a>

### Download a version of a file

```http
GET /v1/files/{file}/versions/{version}/content
```

Streams the bytes through the Runtime.

<a id="list-a-folder-versions-files"></a>

### List a folder version's files

```http
GET /v1/files/{file}/versions/{version}/tree
```

The folder version's manifest: every file's path, size, SHA-256 and media type, sorted by path.

<a id="download-one-file-of-a-folder-version"></a>

### Download one file of a folder version

```http
GET /v1/files/{file}/versions/{version}/files/{path}
```

Streams the file at `path` (its path in the folder, with `/` percent-encoded as `%2F`) through the Runtime, with Range as for a file artifact.

<a id="compare-two-folder-versions"></a>

### Compare two folder versions

```http
GET /v1/files/{file}/versions/{version}/diff
```

The files added, removed and changed from version `from` (default: the one before) to this one.

<a id="download-a-folder-version-as-a-zip"></a>

### Download a folder version as a zip

```http
GET /v1/files/{file}/versions/{version}/zip
```

Streams the folder's files as one zip archive (deflated, UTF-8 names), read from the Object store as it goes.

<a id="mint-a-capability-link"></a>

### Mint a capability link

```http
POST /v1/files/{file}/links
```

A short-lived path that downloads one version, with Range, with no other credential: for `<img>` tags, UIs and sharing.

<a id="open-a-capability-link"></a>

### Open a capability link

```http
GET /v1/file-links/{token}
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

The subject, scopes and grants of the credential that sends it: the agents it may open sessions on (`agents`: `*` or names); a subject reaches only its own sessions and their sandboxes.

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
