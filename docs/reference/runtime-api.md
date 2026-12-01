# Runtime API endpoints

Every operation of the Runtime API, by tag. The contract is [`runtime/server/openapi/openapi.json`](../../runtime/server/openapi/openapi.json); the [Agents SDK](agents-sdk.md) wraps it.

Generated from the snapshot; regenerate it when the snapshot changes. Request and response shapes are in the contract.

| Tag | Operations |
| --- | --- |
| [Agent manifests](#tag-agent-manifests) | 9 |
| [Definition files](#tag-definition-files) | 2 |
| [Agents](#tag-agents) | 17 |
| [Triggers](#tag-triggers) | 10 |
| [Memory](#tag-memory) | 6 |
| [Sessions API](#tag-sessions-api) | 16 |
| [AG-UI](#tag-ag-ui) | 4 |
| [A2A](#tag-a2a) | 3 |
| [Artifacts](#tag-artifacts) | 12 |
| [Service](#tag-service) | 6 |

<a id="tag-agent-manifests"></a>

## Agent manifests

Named, versioned agent manifests (protocol 16): one document with what runs inside an agent's loop (`harness`) and what the Runtime provides around it (`runtime`), checked against each other when it is saved. Save one with a plan first (`?dryRun=true`) and `If-Match`; an Agent runs one version at a time, and a save moves every Agent that tracks the manifest to the new version, while a pinned one stays. `client.agentManifests` in `@nylorun/agents`, and `nylorun apply`.

<a id="get-an-agent-manifest"></a>

### Get an agent manifest

```http
GET /v1/agent-manifests/{name}
```

Its latest version.

<a id="save-an-agent-manifest"></a>

### Save an agent manifest

```http
PUT /v1/agent-manifests/{name}
```

Saves the manifest as its next version, or answers the latest unchanged when nothing differs. Every Agent that tracks the manifest moves to the new version: at once, at its pod's next start for a runtime change a pod applies only when it starts, or once a required secret the version adds is set; a pinned one stays, and so does one whose kind, harness or storage the version changes (`agents_behind`). The Runtime checks the harness and runtime sections against each other: a custom harness needs a pod with an image, every credential the harness names is a declared slot of the right type, and the runtime's kind gives the loop the sandbox it needs; every gap is named in one `422 manifest_inconsistent` (`details.gaps`). `If-Match: <version>` refuses the save with `412 manifest_changed` when the latest version is no longer the one you read (`0` for a manifest that does not exist yet). With `?dryRun=true` the answer is the plan: the changes by section, every reason a save would be refused (`errors`, the gaps first), warnings, the Agents it would move (`moves`) and how many stay on older versions (`behind`); nothing is saved. Clients compose the authoring files and drop their `$schema` before they send one document. With `Content-Type: application/vnd.nylorun.folder+json` the body is an agent folder by hash instead (feature `agent-folders`): every file uploaded first with `PUT /v1/files/sha256:<hex>`, the Runtime compiles it with `@nylorun/core/folder`, a folder that does not compile is `422 folder_invalid` (`details.diagnostics`, each with its file, line and column), and the version keeps the folder as its source; the plan adds the compiled `manifest`, the compiler's `diagnostics` and `compiler`.

<a id="delete-an-agent-manifest"></a>

### Delete an agent manifest

```http
DELETE /v1/agent-manifests/{name}
```

Deletes every version. Refused while any Agent was made from one (`409 manifest_in_use`).

<a id="list-agent-manifests"></a>

### List agent manifests

```http
GET /v1/agent-manifests
```

Each manifest's latest version, by name, with how many Agents were made from it.

<a id="list-an-agent-manifests-versions"></a>

### List an agent manifest's versions

```http
GET /v1/agent-manifests/{name}/versions
```

Every version, newest first, with who saved it and how many Agents were made from it.

<a id="get-one-version-of-an-agent-manifest"></a>

### Get one version of an agent manifest

```http
GET /v1/agent-manifests/{name}/versions/{version}
```

<a id="get-the-folder-a-version-was-compiled-from"></a>

### Get the folder a version was compiled from

```http
GET /v1/agent-manifests/{name}/versions/{version}/source
```

The agent folder the version was saved from (feature `agent-folders`): its compiler, size and every file, sorted by path. A version saved as JSON has none (`404`).

<a id="download-one-file-of-a-versions-folder"></a>

### Download one file of a version's folder

```http
GET /v1/agent-manifests/{name}/versions/{version}/source/files/{path}
```

Streams the file at `path` (its path in the folder, with `/` percent-encoded as `%2F`) as it was saved.

<a id="compare-two-versions-folders"></a>

### Compare two versions' folders

```http
GET /v1/agent-manifests/{name}/source/diff
```

The files added, removed and changed from version `from`'s source to version `to`'s, by path, a file changed when its SHA-256 differs (feature `agent-folders`). Each list is sorted by path. A version saved as JSON has no source (`404`).

<a id="tag-definition-files"></a>

## Definition files

The files an agent manifest names by the SHA-256 of their bytes (each skill's folder, a runtime section's input files): upload each once before saving the manifest, which is refused while it names one the Runtime does not hold (`definition_files_missing`) or a skill whose files hold more than its skill limit together (`limit_exceeded`; `/v1/tenant/skills`, default 2 GiB). No file and no count of files has a limit of its own. `client.agentManifests.save` in `@nylorun/agents` does both.

<a id="upload-a-definition-file"></a>

### Upload a definition file

```http
PUT /v1/files/{file}
```

Streams the body, at most the Tenant's skill limit (`/v1/tenant/skills`, default 2 GiB: one file may be as large as a whole skill), to the SHA-256 the path names; a body with another hash stores nothing (`400`). A file the Tenant holds already is kept as it is (`200`).

<a id="whether-the-runtime-holds-a-definition-file"></a>

### Whether the Runtime holds a definition file

```http
HEAD /v1/files/{file}
```

`200` when the Tenant holds the file, `404` when it does not: upload it.

<a id="tag-agents"></a>

## Agents

The live instances of agent manifests: an Agent has a stable id, its manifest version, one sandbox (a virtual workspace, a pod with its own volume, or none), one vault of secrets for its shell, MCP servers and HTTP tools, its disk versions, and its sessions. Its `state` says whether it is working, sleeping, needs a person (`input_required`), is failing or paused. Create or find one from a saved manifest, watch its lifecycle, stop, reset, fork or delete it, and write its secrets. In `@nylorun/agents`.

<a id="get-an-agent"></a>

### Get an Agent

```http
GET /v1/agents/{agentId}
```

Its manifest version, what its environment runs, labels, owner guard, derived state with the sessions behind it (`attention`), compute, secret slots, disk, and its sessions (acting for a person, only theirs).

<a id="create-find-or-move-an-agent"></a>

### Create, find or move an Agent

```http
PUT /v1/agents/{agentId}
```

Creates the Agent, its vault and its compute from a saved agent manifest, within the Tenant's limits, or answers the one with this id, so get-or-create is one call. `manifest: "name"` records that it tracks the manifest (its latest version, and each version saved later) and `"name@n"` that it is pinned; the version it runs is `resolvedVersion`. On an existing one, labels replace, `owner` sets or (with `null`) clears the owner guard, and `manifest` moves it with its id, disk, vault and sessions: a harness-only change applies at once (each session's next turn runs it), a runtime change of a pod at its next start (`targetVersion`, `waitingFor: start`), and a version that adds a required secret once a value is set (`waitingFor: secrets`). Its manifest's name, kind, harness and storage are fixed (`409 agent_fixed_field`): fork it to change them. One kind change is not: on a Runtime whose pods are computers, a `PUT` that moves a `virtual` Agent to a `pod` version makes it a computer in place, keeping its id, sessions, memory, vault, triggers, events and labels; `from` then seeds its new volume from a disk version of another Agent with the same owner, its virtual workspace is deleted, and `agent.version_changed` records `kindFrom` and `kindTo`. A manifest save never does: a tracking Agent stays on its version. `?dryRun=true` answers the move's plan and changes nothing. Creating an Agent opens no session. Kind `pod` needs sandbox pods (`nylorun local sandbox enable`) and is created at once.

<a id="delete-an-agent"></a>

### Delete an Agent

```http
DELETE /v1/agents/{agentId}
```

Deletes the Agent, its vault with every secret, and its disk. Its sessions keep its id; their next turn is refused (`agent_unavailable`) until an Agent with this id exists again.

<a id="list-agents"></a>

### List Agents

```http
GET /v1/agents
```

Every Agent with all the labels asked for, in `state`, made from `manifest` and `outdated` (moving to another version) when given, by id. A token caller sees only the Agents its grants reach, and a caller acting for a person only that person's sessions on each. `limit` opts into pages.

<a id="read-an-agents-events"></a>

### Read an Agent's events

```http
GET /v1/agents/{agentId}/events
```

`agent.created`, `.attached`, `.detached`, `.deleted`, a pod's `.running`, `.suspended`, `.relaunched`, `.lost`, `.reset` and `.failed`, `.forked`, a move's `.outdated`, `.version_changed` and `.start_failed`, and `agent.egress` for every connection its sandbox opens through egress-gate, naming the turns that were running, in order, numbered from 0, at most the Tenant's Runtime limit `environmentEventItems` (default 1000) per call: `from` reads on.

<a id="stop-a-pod-agent"></a>

### Stop a pod Agent

```http
POST /v1/agents/{agentId}/stop
```

Suspends the pod: its volume is kept, and the next turn of one of its sessions starts it again. Refused during a turn (`agent_busy`).

<a id="reset-a-pod-agent"></a>

### Reset a pod Agent

```http
POST /v1/agents/{agentId}/reset
```

A new pod on a new, empty volume with the recipe applied; the old pod and volume are deleted. The way out of `agent_lost`. Refused during a turn (`agent_busy`).

<a id="restart-an-agent-on-its-pending-version"></a>

### Restart an Agent on its pending version

```http
POST /v1/agents/{agentId}/restart
```

Applies a version the Agent waits to apply: a running pod stops, so the next turn starts it on the version, on the same volume; a stopped or failed one is asked to run at once. `retry: true` first moves it to the version that failed to start (`failedVersion`) again. Kinds `virtual` and `none` apply a version at once, so there is nothing to wait for. Refused during a turn (`agent_busy`). The body is optional.

<a id="list-an-agents-secrets"></a>

### List an Agent's secrets

```http
GET /v1/agents/{agentId}/secrets
```

Each secret's name, type and binding (its URL, or its hosts and header). Never a value.

<a id="get-an-agents-secret"></a>

### Get an Agent's secret

```http
GET /v1/agents/{agentId}/secrets/{name}
```

Its name, type and binding. Never its value.

<a id="write-an-agents-secret"></a>

### Write an Agent's secret

```http
PUT /v1/agents/{agentId}/secrets/{name}
```

Creates or replaces one credential of the Agent's vault: an `environment_secret` (the variable `name` reads the sentinel `nylorun_managed` in the sandbox, and egress-gate sets the value as a header on requests to `allowedHosts`), an `environment_variable` (a plain variable), or a `bearer` token or `headers` map for the MCP servers and HTTP tools at `url`. The same name and type re-seals the value and binding; another type replaces it. A rotated value is used from the next request. A second credential for a host or a URL is `409 credential_conflict`. When the Agent's manifest declares secret slots (while it moves to another version, that version's), send only the value (`{ value }`, or `{ headers }` for a `headers` slot): the type and binding come from the slot, and a name it does not declare is `409 secret_not_in_manifest`. A `bearer` or `headers` slot's write may add `via`, where this installation sends the credential's requests (it wins over the slot's `via`; the slot's `url` still picks the credential), and the gateway's `toolPrefix`, which needs a `via` and gives way to the slot's.

<a id="delete-an-agents-secret"></a>

### Delete an Agent's secret

```http
DELETE /v1/agents/{agentId}/secrets/{name}
```

The next request that would have used it gets none.

<a id="snapshot-an-agents-disk"></a>

### Snapshot an Agent's disk

```http
POST /v1/agents/{agentId}/snapshot
```

Between turns, a new version of the Agent's disk (`/workspace`, and a pod's `/harness` but the engine's own files): files with their modes and modification times, links and empty directories, as a version of the folder artifact the Agent owns. Unchanged files are stored once; an unchanged disk makes no version (`unchanged`). A stopped pod is started first. Refused during a turn or another copy (`agent_busy`).

<a id="restore-a-version-of-an-agents-disk"></a>

### Restore a version of an Agent's disk

```http
POST /v1/agents/{agentId}/restore
```

Puts disk version `version` (or `latest`) back. A virtual Agent's workspace is rewritten at once (`done`); a pod gets a new volume seeded from the version before any turn (`pending`, with `disk.operation` in the view until it ends). The Agent keeps its id, vault and sessions. Refused during a turn or another copy (`agent_busy`).

<a id="fork-an-agent"></a>

### Fork an Agent

```http
POST /v1/agents/{agentId}/fork
```

Copies the Agent into a new one, which is how an Agent changes what is fixed for its life: a new Agent `id`, made from `manifest` (default the source's manifest name, tracking, at its latest version), its disk started from a version of this one's (`disk`: `latest`, the default, takes a snapshot first; a version number; or `empty`) and its secrets copied inside the Runtime (`secrets`: `copy`, the default, copies those the new manifest declares; `none`). On a fork onto other setup the new manifest's setup runs on the copied disk before its first turn. This Agent keeps what it runs, its disk and its sessions. `dryRun` answers the plan and makes nothing. To move an Agent to another version of the same manifest, with the same kind, harness and storage, `PUT` it instead.

<a id="list-an-agents-disk-versions"></a>

### List an Agent's disk versions

```http
GET /v1/agents/{agentId}/versions
```

Newest first. Read a version's tree, files, diff and zip through `/v1/artifacts/{artifactId}/versions/{version}/…`.

<a id="delete-an-agents-disk-version"></a>

### Delete an Agent's disk version

```http
DELETE /v1/agents/{agentId}/versions/{version}
```

Deletes the version, and the stored files no other version names. Refused while a seed reads it.

<a id="tag-triggers"></a>

## Triggers

What starts an Agent's turns with no client connected: the schedules, one-shot times and webhook endpoints its manifest's `runtime.triggers` declare, and the schedules and follow-ups its agents set up with the `triggers` tool (`engine.triggers`). Each trigger's status is the Agent's: pause and resume it, run it now, delete one an agent made, make a webhook trigger's signing secret, and read its runs (`started`, `queued`, `skipped` or `failed`, with a reason), an Agent's or the whole Tenant's as a stream. In `@nylorun/agents` and `nylorun agents triggers`.

<a id="list-an-agents-triggers"></a>

### List an Agent's triggers

```http
GET /v1/agents/{agentId}/triggers
```

Each trigger its manifest declares, each its agents made with the `triggers` tool (`origin: agent`, with the title and the session that made it), and each a client put over the API (`origin: api`, with the title and the `principal` that put it), with what the Agent holds of it: its status (`active`, `paused` with a reason, `completed` for an `at` that ran), its prompt, when it runs next and last ran. A session's booked wake is not listed.

<a id="put-a-trigger-on-an-agent"></a>

### Put a trigger on an Agent

```http
PUT /v1/agents/{agentId}/triggers/{triggerId}
```

Creates or replaces the Agent's trigger `triggerId` of origin `api`: a `Trigger` exactly as a definition's `runtime.triggers` entry holds it (one of `schedule` with `timezone`, `at` or `webhook`; `session`; `prompt`), and an optional `title`. A new one is active with its next time; a replaced one gets its next time again and keeps its status, so a paused one stays paused. The same body again changes nothing and records no event. The checks and limits are a definition's; `runtime.limits.triggers.count` covers the triggers the Agent's agents made and those put here. Upgrades never touch it; `DELETE` removes it. Records `agent.trigger_created` or `agent.trigger_updated` (with `changed`) on the Agent's events. Host feature `api-triggers`.

<a id="delete-a-trigger-an-agent-made-or-a-client-put"></a>

### Delete a trigger an agent made or a client put

```http
DELETE /v1/agents/{agentId}/triggers/{triggerId}
```

Deletes a trigger one of the Agent's agents made with the `triggers` tool (`origin: agent`) or a client put (`origin: api`), with `agent.trigger_deleted` on the Agent's events; its runs stay. A trigger its manifest declares is refused (`trigger_from_manifest`): save a version without it, or pause it.

<a id="pause-a-trigger"></a>

### Pause a trigger

```http
POST /v1/agents/{agentId}/triggers/{triggerId}/pause
```

It stops firing until it is resumed; a run already started or queued goes on.

<a id="resume-a-trigger"></a>

### Resume a trigger

```http
POST /v1/agents/{agentId}/triggers/{triggerId}/resume
```

It fires again from its next time after now; missed times are not run. An `at` whose time has passed is refused (`trigger_expired`).

<a id="run-a-trigger-now"></a>

### Run a trigger now

```http
POST /v1/agents/{agentId}/triggers/{triggerId}/run
```

Runs it once now, paused or not, as if it had fired: a turn on its session, or a queued message when a turn runs there. A retried request with the same `Idempotency-Key` answers the same run.

<a id="list-an-agents-runs"></a>

### List an Agent's runs

```http
GET /v1/agents/{agentId}/runs
```

Each time one of its triggers fired or was run by hand, newest first: when it was due, whether it was late, and what came of it (`started`, `queued`, `skipped` or `failed`, with a reason), with the session and turn.

<a id="follow-the-tenants-runs"></a>

### Follow the Tenant's runs

```http
GET /v1/runs/stream
```

Server-sent events, one `event: run` per run of any Agent's triggers, with its cursor as `id`, from the cursor on (`?cursor=` or `Last-Event-ID`; none reads from the oldest run the stream keeps, 7 days). The data is `{cursor, run}`: the run as the Agent's runs list it, with its Agent and its trigger's origin and title. A run may arrive twice: drop a `runId` you have seen. A cursor from before the Tenant's reset is refused (`cursor_expired`): read again without one. A `: keepalive` comment every 15 seconds.

<a id="make-a-webhook-triggers-signing-secret"></a>

### Make a webhook trigger's signing secret

```http
POST /v1/agents/{agentId}/triggers/{triggerId}/secret
```

A new Standard Webhooks secret (`whsec_…`) for a webhook trigger, shown this once; the one before stops working at once. Give it to the sender with the trigger's `webhookUrl`.

<a id="deliver-to-a-webhook-trigger"></a>

### Deliver to a webhook trigger

```http
POST /v1/webhooks/{endpointId}
```

A sender's delivery, signed with Standard Webhooks (`webhook-id`, `webhook-timestamp` within 5 minutes by default, `webhook-signature`): no credential (an `Authorization` header is ignored) and no `Nylorun-Protocol`. The body, any media type, at most the Runtime limit `webhookBodyBytes`, is read as bytes and verified before anything else. It runs the trigger once per `webhook-id`: a retry answers the first run. The body reaches the model as data under the trigger's prompt. Other senders (GitHub, Stripe, Slack) are relayed by an app.

<a id="tag-memory"></a>

## Memory

An Agent's memories: Markdown files under `/memories` it keeps across sessions, wakes and upgrades, shaped like Anthropic's memory stores. List and read them, write one whole (with a `content_sha256` precondition), delete one or a folder, and read the version every change leaves, with who made it. In `@nylorun/agents` and `nylorun agents memories`.

<a id="list-an-agents-memories"></a>

### List an Agent's memories

```http
GET /v1/agents/{agentId}/memories
```

Its memories by path, each with its size, `content_sha256`, frontmatter `description` and version. `pathPrefix` keeps one folder's (`conventions` for `/memories/conventions/…`).

<a id="read-a-memory"></a>

### Read a memory

```http
GET /v1/agents/{agentId}/memories/{path}
```

The memory's content, with its size, `content_sha256`, description and version.

<a id="write-a-memory"></a>

### Write a memory

```http
PUT /v1/agents/{agentId}/memories/{path}
```

Creates the memory or replaces its content, as the `memory` tool's `create` does, and records a version with the caller as its actor. This is how an app seeds an Agent's memory. With `contentSha256` the write applies only while the memory still has that content (`""`: only while no memory has the path); otherwise `409 memory_conflict` with the current memory. The path ends in `.md`; the Runtime limits `memoryBytes` (`413`) and `memoriesPerAgent` (`409 limit_exceeded`) hold.

<a id="delete-a-memory-or-a-folder"></a>

### Delete a memory or a folder

```http
DELETE /v1/agents/{agentId}/memories/{path}
```

Deletes the memory, or every memory in the folder the path names, each with a version that records the delete. Versions stay with the Agent.

<a id="list-an-agents-memory-versions"></a>

### List an Agent's memory versions

```http
GET /v1/agents/{agentId}/memory_versions
```

Every change to its memories, newest first: the operation, the path (a rename's names its old one), and who made it: `agent:<manifest>@<version>` with the session, turn and trigger run of a turn's write, or the API caller. `path` keeps one memory's.

<a id="read-a-memory-version"></a>

### Read a memory version

```http
GET /v1/agents/{agentId}/memory_versions/{versionId}
```

One version with the content it left (`null` for a delete). To roll a memory back, write this content again.

<a id="tag-sessions-api"></a>

## Sessions API

A conversation with an Agent: open a session on it, send commands, follow its events, read its history. No session is special: an app that keeps one conversation going reuses its id. In `@nylorun/agents`.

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

Creates the session on an Agent, or answers the one already opened with the same Agent, owner, info and role. Its Agent (its sandbox and vault) is fixed for its life, and it pins the manifest version the Agent runs. `role` (Host feature `model-roles`) runs it on the model the version names for that role in `harness.roles`, checked as `harness.model` is; a role the version does not declare is `400 unknown_role`. No session is special: an app that keeps one conversation going reuses its id.

<a id="list-sessions"></a>

### List sessions

```http
GET /v1/sessions
```

Acting for a person, only theirs.

<a id="send-a-command-to-a-session"></a>

### Send a command to a session

```http
POST /v1/sessions/{sessionId}/commands
```

A message starts a turn, or waits in the session's queue while a turn runs or waits (protocol 17; `delivery: "reject"` is refused with `409 session_busy` instead); the others answer what the session waits on, or cancel. Idempotent on the command's `idempotencyKey`.

<a id="follow-a-sessions-events"></a>

### Follow a session's events

```http
GET /v1/sessions/{sessionId}/events
```

Server-sent events, each with its type as `event` and its cursor as `id`, from the cursor on. Events are on the `nylorun.event/2` envelope, typed by `SessionEvent`; a client ignores a type it does not know. A trusted issuer's token's stream ends with `event: nylorun.closed` when the token expires. A `: keepalive` comment every 15 seconds.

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

The model the session's next turn uses (feature `session-model`): its own (`source: "session"`) while its provider is connected, else the Tenant's (`source: "tenant"`). `choice` is the session's own model, kept while its provider is disconnected.

<a id="choose-a-sessions-model"></a>

### Choose a session's model

```http
PUT /v1/sessions/{sessionId}/model
```

Chooses one of a connected provider's models for the session's turns (feature `session-model`), in place of the Tenant's model. The Tenant's model and every other session's stay as they are. Only the application sets it, for itself or for a subject: a trusted issuer's token is refused. A turn calls one model, so the choice changes only while no turn runs or waits (`409 session_busy`). A provider that is not connected, or a model its catalog does not list, is `422 request_rejected`.

<a id="clear-a-sessions-model"></a>

### Clear a session's model

```http
DELETE /v1/sessions/{sessionId}/model
```

Clears the session's own model (feature `session-model`): its next turns use the Tenant's model. Refused while a turn runs or waits (`409 session_busy`).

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

The turn's spans as OTLP/HTTP JSON (`resourceSpans`), as the Runtime posts them to an OTLP collector: a root span for the turn (`invoke_agent`), a span for each model call (`chat`) and tool call (`execute_tool`), and markers for pauses and answers, ids derived so every read agrees. Egress has no span: a connection is the Environment's, read from its events. Content (`gen_ai.*.messages`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`) is there only when the installation sets `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT=SPAN_ONLY`, as structured values. Post it to a collector's `/v1/traces` to backfill. A turn still running has no root span yet; a turn the session never had has no spans.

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

The turn index's change feed (Host feature `turns`): each turn's status, times, totals and A2A context and task, in the order the turns changed, a turn again each time it changes. Pass the page's `cursor` as `changedAfter` to read on; it is returned even when no turn changed. With `sessionId`, one session's turns, oldest first. An application key reads the whole Tenant; acting for a person, only theirs.

<a id="tag-ag-ui"></a>

## AG-UI

The same sessions through AG-UI: a thread is one session per person, Agent and thread, and each run is a turn.

<a id="run-an-agent"></a>

### Run an agent

```http
POST /v1/ag-ui/agents/{agentId}
```

For a person, named by a trusted issuer's token or by `Nylorun-Subject`. The thread is one session per person, agent and thread, created on its first run with `forwardedProps.nylorun.session`. The trailing user message starts a turn (its id is the idempotency key); its media parts are files: bytes sent inline (`data`, at most 20 MiB each) are stored as artifacts of the session, a `file` source with provider `nylorun` names an artifact, and a URL is refused. `resume` answers interrupts. A busy session is a `RUN_ERROR` in the stream; any file type is accepted, and the agent's harness decides how its model sees it.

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

The same sessions through Agent2Agent (A2A 1.0, JSON-RPC) under the Nylorun profile v2: a context is one session per subject, Agent and `contextId`, and a task is one turn; every caller's session runs on the Agent's disk and vault, so an app that serves several audiences makes an Agent for each. The card is how an A2A client finds the Agent; push notifications carry a task's updates to the caller, and the files a task writes are downloaded from `/v1/a2a/files/…` by the same subject.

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

A2A 1.0 JSON-RPC, for a subject, under the Nylorun profile v2 (Host feature `a2a-profile-v2`). `SendMessage` blocks up to the Runtime limit `a2aWaitMs` (5 minutes by default; then the task is answered still `WORKING`) unless `returnImmediately`; `GetTask` (with `historyLength`), `CancelTask` and `ListTasks`; and the four push notification config methods, plus `configuration.taskPushNotificationConfig` in `SendMessage`: each update is POSTed as one `StreamResponse`, signed with Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature` with the Runtime's `a2a.push.secret`) and `X-A2A-Notification-Token`, at least once, retried for up to 24 hours, to hosts the Runtime allows (`a2a.push.allowHosts` for private ones). A message to a busy context is queued and answered with the task that will take it (`TASK_STATE_SUBMITTED`); `message.metadata.delivery: "reject"` asks for `UnsupportedOperationError` (reason `CONTEXT_BUSY`) instead, and `"steer"` (Host feature `a2a-steer`) steers it into the running turn, as a session message's `delivery: "steer"`: the turn takes it before its next step and the task is that turn's; to an idle context, a workflow's, or a turn past its last step it is an ordinary message. The task answered to a steer carries `metadata.delivery`: `steered`, or `queued` when it started a turn or waits as a queued message. A queued task never waits for good (Host feature `queue-recovery`): when its Agent refuses its turn's start (a disk copy, a lost pod), the start is tried again until the Runtime limit `queuedStartMs` (15 minutes by default), and then, or at once for a refusal no retry changes, the task is `TASK_STATE_FAILED` with a status message saying why; `CancelTask` on a queued task takes it out of the queue, a task running in the context or not, and answers `TASK_STATE_CANCELED`. Both are pushed. `message.metadata.removeTools` (Host feature `remove-tools`) names the tools a new message's turn may not use, as a session message's `removeTools`. `message.metadata.role` (Host feature `model-roles`) opens a new context's session on that model role, as `PUT /v1/sessions/{id}`'s `role`; a role the Agent's version does not declare is `InvalidParams`. A message is text, one data part, or text with `raw` files (stored as artifacts of the context's session) and `url` files (fetched by the Runtime), each at most the Runtime limit `inlineFileBytes` (20 MiB by default). An approval, question or connection the task waits for (`AUTH_REQUIRED` or `INPUT_REQUIRED`) is shown under `interactions/v1` and answered on the same task with `{ interactionId, approved }` or `{ interactionId, value }` under that URI in the message's `metadata`; text never approves. Artifacts carry the turn's output and the files it wrote, as `url` parts at `/v1/a2a/files/…` with `files/v1`; the task's metadata carries `progress/v1`, `telemetry/v1` and `effects/v1`. Extension data is answered only for the extensions activated with `A2A-Extensions`. A context is one session per subject, agent and `contextId`; a task is one turn. JSON-RPC errors are answered with 200; limits, scopes and unavailable streams stay HTTP errors. Not served: streaming, `GetExtendedAgentCard`.

<a id="download-a-file-an-a2a-task-wrote"></a>

### Download a file an A2A task wrote

```http
GET /v1/a2a/files/{artifactId}/versions/{version}
```

Where the `url` parts of an A2A task's file artifacts point (Host feature `a2a-profile-v2`, `files/v1`): a file version's bytes, with Range, or a folder version as a zip. Served only to the subject whose session wrote it, as the A2A endpoint is: send the same credential, `Nylorun-Subject` and `Nylorun-Scopes`. Another subject's artifact is a `404`.

<a id="tag-artifacts"></a>

## Artifacts

Files and folders agents and people produce, versioned, with short-lived capability links to share them. In `@nylorun/agents`.

<a id="list-artifacts"></a>

### List artifacts

```http
GET /v1/artifacts
```

Without limit, the existing metadata list, oldest first. Explicit limit (1–200) opts into metadata pages ordered by creation time and artifact ID descending, with an opaque nextCursor bound to the Tenant and filters. sessionId selects only that session's artifacts, excluding Tenant-owned artifacts. Paged reads support kind and repeated label=key=value equality filters. An application key as itself sees all artifacts, including Tenant-owned; a caller acting for a person sees only their sessions' artifacts of allowed agents. Authorization is checked on every page. Newer inserts appear on a fresh traversal, not in pages already passed.

<a id="upload-a-file-as-a-new-artifact"></a>

### Upload a file as a new artifact

```http
POST /v1/artifacts
```

Streams the body to the Object store in one request, up to the Tenant's per-file limit and within its total; a body past either stores nothing (`413 limit_exceeded`). Its `Content-Type` is the file's media type (default: from the name). Acting for a person, the artifact belongs to one of their sessions. A session's artifact appears in its history as `artifact.created`.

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

Deletes every version and its bytes; its links stop working. A session's artifact gets `artifact.deleted` in its history. An Agent's disk versions are deleted through `/v1/agents/{agentId}/versions/{version}` (`409` here).

<a id="upload-a-new-version-of-an-artifact"></a>

### Upload a new version of an artifact

```http
POST /v1/artifacts/{artifactId}/versions
```

Streams the body as the artifact's next version, with the same limits as a new artifact. A session's artifact gets `artifact.version.created` in its history.

<a id="download-a-version-of-an-artifact"></a>

### Download a version of an artifact

```http
GET /v1/artifacts/{artifactId}/versions/{version}/content
```

Streams the bytes through the Runtime. One `Range: bytes=…` gives `206` with `Content-Range`; several ranges give the whole file. A folder is a `400`: read its tree, its files or its zip.

<a id="list-a-folder-versions-files"></a>

### List a folder version's files

```http
GET /v1/artifacts/{artifactId}/versions/{version}/tree
```

The folder version's manifest: every file's path, size, SHA-256 and media type, sorted by path. A file artifact is a `400`.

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

The files added, removed and changed from version `from` (default: the one before) to this one. Version 1 without `from` lists every file as added.

<a id="download-a-folder-version-as-a-zip"></a>

### Download a folder version as a zip

```http
GET /v1/artifacts/{artifactId}/versions/{version}/zip
```

Streams the folder's files as one zip archive (deflated, UTF-8 names), read from the Object store as it goes. A file artifact is a `400`.

<a id="mint-a-capability-link"></a>

### Mint a capability link

```http
POST /v1/artifacts/{artifactId}/links
```

A short-lived path that downloads one version, with Range, with no other credential: for `<img>` tags, UIs and sharing. Signed by the Runtime with the Tenant's signing key; at most 15 minutes; it opens nothing once the artifact is deleted. A folder's link opens its zip, or with `file` that one file.

<a id="open-a-capability-link"></a>

### Open a capability link

```http
GET /v1/artifact-links/{token}
```

Downloads the version the link names, with Range, until it expires (`401 token_expired`): a file, a folder's file, or a folder's zip. Needs no credential and no `Nylorun-Protocol`.

<a id="tag-service"></a>

## Service

Check a Runtime is up and speaks your protocol, ask who your credential is, find the identity providers it takes tokens from, and read the public keys of the tokens it signs. `/health`, `/ready`, the protected resource metadata, the JWKS and the documents need no key.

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

The subject, scopes and Agent grants of the credential that sends it: an application key (alone or acting for a subject), a management key (`via: management:<principalId>`, no scopes, no agents), or a trusted issuer's token (`via: issuer:<name>`).

<a id="get-the-protected-resource-metadata"></a>

### Get the protected resource metadata

```http
GET /.well-known/oauth-protected-resource
```

OAuth 2.0 Protected Resource Metadata (RFC 9728): the identity providers whose access tokens the Runtime API accepts (the identity file's trusted issuers) and their scopes. Nylorun is never the authorization server: a client signs in at one of `authorization_servers` and presents its token as `Authorization: Bearer`. A `401` from the Runtime API names this document in `WWW-Authenticate` (`resource_metadata`). Needs no key or `Nylorun-Protocol`, and accepts an `Origin`.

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
