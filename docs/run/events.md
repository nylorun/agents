# Events

Read a session's history, follow its live events, and read what happened to its sandbox.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = client.session("support-u_7c41");

const page = await session.history();
for (const item of page.items) console.log(item.type, item.payload);

for await (const event of session.observe({ cursor: page.cursor ?? undefined })) {
  console.log(event.type, event.payload);
}
```

A session's events are its record: every message, model call, tool call and turn, in order.
Each record includes `eventId`, `sessionId`, `turnId`, `cursor`, `time`, `type`, `payload`,
`source` and `evidence`. Clients ignore event types they do not know. `session.inspect()`
returns the session's status and waits: a snapshot, not a stream.

A session's [sandbox](sandboxes.md) has its own stream of `sandbox.*` events: its life and
every connection it opens. See [Sandbox events](#sandbox-events).

## Cursors

The `cursor` is an opaque position. Pass it to `history({ cursor })` or `observe({ cursor })` to
continue after that event.

| Call                                                     | HTTP                                         | Does                                                                                                                                                        |
| -------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.history({ cursor?, agent?, limit? })`           | `GET /v1/sessions/{id}/items`                | A page of events up to now. `agent` keeps the events of one agent the session's agent uses as a tool (its `delegationId` or `path`).                        |
| `session.observe({ cursor?, follow?, idleTimeoutMs? })`  | `GET /v1/sessions/{id}/events` (SSE)         | Live events from the cursor on. `follow: true` adds the sessions of flows the agent calls.                                                                 |

The SSE stream names each event's type as `event` and its cursor as `id`, and resumes from
`?cursor=` or the `Last-Event-ID` header (`?cursor=` wins). It sends a `: keepalive` comment
every 15 seconds, and a trusted issuer's token's stream ends with `event: nylorun.closed` when
the token expires. `observe` skips frames named `heartbeat` or `ready`; a connection that sends
nothing, keepalives included, for `idleTimeoutMs` (45 seconds by default; `0` never) is dropped
and reopened from the last event's id. From a terminal,
`nylorun sessions watch <id> [--follow] [--cursor <c>]` prints the events as JSON lines, and
`nylorun sessions history <id>` pages them.

## Families

Each family is a noun of the product, and each type is `family.past_tense`: what happened, once
it happened. Every lifecycle has a start and an end event.

| Family                                                    | When                                                                                                                                                                                                  |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `message.user`                                            | A person's message was accepted.                                                                                                                                                                       |
| `interaction.*`                                           | A call waits on a person (`interaction.requested`, one per waiting call), and their answer was accepted (`interaction.answered`, with `kind`: `approval` or `response`).                              |
| `message.queued`, `queue.taken`                           | A message arrived while a turn ran and waits in the session's queue (`queuedMessageId`, `position`), or a turn started with the queued messages. See [Messages while a turn runs](sessions.md#messages-while-a-turn-runs). |
| `queue.failed`, `queue.cancelled`                         | Queued messages no turn will take (`queuedMessageIds`): their turn's start was refused past `queuedStartMs` or for good (`error`), or a client removed them (A2A `CancelTask`).                        |
| `turn.*`                                                  | A turn started (`turn.started`), paused for a person and resumed (`turn.paused`, `turn.resumed`), lost a model call's outcome (`turn.uncertain`), or ended: completed, failed, or cancelled.         |
| `message.assistant`, `model.failed`, `context.compacted`  | A model call ended.                                                                                                                                                                                   |
| `tool.*`                                                  | A tool call started (`tool.started`) and ended (`tool.completed`), one of each per call.                                                                                                             |
| `mcp.*`                                                   | A turn readied the agent's MCP servers (`mcp.discovered`).                                                                                                                                           |
| `subagent.*`                                              | A subagent started or settled. `subagent.started` and `subagent.completed` of a subagent that names its own model carry `model`: `source: "subagent"`, or `source: "inherit"` with the `reason` and the model `requested` when it runs on the agent's. `subagent.completed` also carries `durationMs`, how long the subagent ran. |
| `flow.*`                                                  | A flow the agent called: its stages (`flow.stage_started`, `flow.stage_completed`, and `flow.stage_session_opened` when an agent stage opens its session), a Loop's iterations and its verifier's verdicts (`flow.loop_started`, `flow.loop_verified`). |
| `plan.updated`                                            | The agent's `update_plan` tool recorded its whole plan: up to 20 steps, each a `label`, a `state`, and an optional `note`. See [Loop settings](../build/agent-manifests.md#loop-settings).           |
| `session.model_changed`, `engine.diagnostic`              | The session's model changed, or the engine met something the agent's declarations decide. See below.                                                                                                 |
| `session.agent_changed`                                   | The session moved to another version of its agent at a turn's start (`from`, `to`). See [Move to another version](sessions.md#move-to-another-version). |
| `sandbox.attached`, `sandbox.*`                           | The session's sandbox: the session started running on it, its sandbox starting, running and stopped, each sandbox tool run (`sandbox.command_completed`), and its setup when it runs (`sandbox.setup_completed`). See [Sandbox payloads](#sandbox-payloads).     |
| `egress.request`                                          | A model call, or an outbound request that carried a credential: its host, status, credential source and TLS. See [Egress payloads](#egress-payloads).                                                |
| `credential.missing`                                      | A sandbox command's request needed a variable the session has no value for, and was refused or went without it. See [Egress payloads](#egress-payloads).                                 |
| `credential.used`                                         | A sandbox command's request on Agent Substrate got a variable's value: the variable, host and header. See [Egress payloads](#egress-payloads).                                              |
| `file.*`                                                  | File uploads, versions, exports, and tool results the harness stored.                                                                                                                                 |

Assistant text arrives whole. There is no token streaming. Payload schemas are in the
[Runtime API](../reference/runtime-api.md) contract.

### Names before protocol 20

Protocol 20 renamed 19 types. Events recorded before it are read under their new names, so a
session's history reads the same whichever Runtime wrote it. A protocol 19 client (one that
sends `Nylorun-Protocol: 19`) still reads the old names, and the types new in protocol 20 as
they are.

| Before protocol 20                                         | Now                                                         |
| ---------------------------------------------------------- | ----------------------------------------------------------- |
| `command.message`                                          | `message.user`                                              |
| `command.approve`, `command.respond`                       | `interaction.answered` (`kind`: `approval`, `response`)     |
| `effect.uncertain`                                         | `turn.uncertain`                                            |
| `agent.attached`, `workspace.attached`                     | `sandbox.attached` (`sandboxOf`)                            |
| `session.model`                                            | `session.model_changed`                                     |
| `delegation.started`, `delegation.completed`               | `subagent.started`, `subagent.completed`                    |
| `node.started`, `node.completed`, `node.agent`             | `flow.stage_started`, `flow.stage_completed`, `flow.stage_session_opened` |
| `loop.iteration`, `loop.verified`                          | `flow.loop_started`, `flow.loop_verified`                   |
| `environment.state`                                        | `sandbox.starting`, `sandbox.running`, `sandbox.stopped`, by its `state` |
| `environment.exec`                                         | `sandbox.command_completed`                                 |
| `artifact.created`, `artifact.version.created`, `artifact.deleted` | `file.created`, `file.version_created`, `file.deleted` |
| `artifact.export.skipped`, `artifact.export.failed`        | `file.export_skipped`, `file.export_failed`                 |

New in protocol 20: `turn.started`, `turn.resumed`, `tool.started` and `interaction.requested`.

## The agent's record and the Runtime's

Each event type has a layer in the event catalog, so the envelope does not carry it.
**`agent`** events are what the agent saw and did: its inputs (`message.user`,
`interaction.*`), model calls, tool calls, the harness's own work (`context.compacted`,
`subagent.*`, `plan.updated`), turns, and a flow's stages. **`runtime`** events are what the
Runtime did to the session: the queue, the model setting, its sandbox
(`sandbox.attached`, `sandbox.*`), MCP discovery, files, and diagnostics.

<!-- doc-test: typescript -->
```ts
import { createClient, eventLayer } from "@nylorun/agents";

const client = await createClient();
const page = await client.session("support-u_7c41").history();
const agentOnly = page.items.filter((item) => eventLayer(item.type) === "agent");
```

`eventLayer` returns `undefined` for a type your package version does not know. Studio's
session **Events** tab opens on the **Log**, with **Agent**, **Runtime** and **All** views.

## Who wrote an event

`source.kind` says who wrote an event, and `evidence` how far to trust it. The most common
writers:

| `source.kind` | Writer                                                                                                                       | `evidence` |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `client`      | A command over the Runtime API. `principal` names who sent it, from its credential.                                          | `observed` |
| `harness`     | What the harness reported: assistant messages, tool results it ran, its turn's end. `source.id` is the harness id.           | `claimed`  |
| `core`        | The Runtime's own logic, such as a held or refused call, or a tool the Runtime serves.                                       | `observed` |

## Turn payloads

`turn.completed`, `turn.failed`, and `turn.cancelled` carry:

| Field        | Meaning                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `durationMs` | From the turn's start to its end, time waiting for a person included.                                                    |
| `pausedMs`   | How much of that the turn waited paused.                                                                                 |
| `manifest`   | `{ name, version }`: the agent version the turn ran, the one the session pinned.                                         |
| `totals`     | `{ steps, tokens, costUsd }`: the model calls the Model Gate metered, as `GET /v1/tenant/usage?scope=turn` reports them. |

`turn.paused` lists `interactions`: one per call that waits on a person, each with its
`interaction` (`id`, `kind`, `prompt`, `metadata`) and `toolName`: an `approval` the
[tool policy](tool-policy.md) holds, or a `response` the agent's `ask` or `request_connection`
asked. See [Pauses and control](control.md).

`turn.started` is written when a turn starts, after its `message.user` (or the messages it took
from the queue, `queuedMessageIds`); `cause.kind` says what started it when no message did.
`turn.resumed` (`interactionId`) is written when an answer lets a paused turn go on.
`interaction.requested` is written once per waiting call, just before `turn.paused`, with the
same `interaction`, `toolName` and `callId`.

`message.user` carries the message as sent and its `delivery`, plus `removeTools` (see
[Leave tools out of a turn](sessions.md#leave-tools-out-of-a-turn)) and `queuedMessageId` when
the message waited in the session's queue.

`turn.started` names the agent version the turn runs (`agent`: `{ name, version }`).

`session.model_changed` is written when the session opens, when it chooses or clears its own model, and
at a turn's start when the model its turns call changed: the session's
[model record](models.md#a-sessions-model), with `previous`.

`engine.diagnostic` is something the engine met that the agent's declarations decide, and says
instead of choosing: `mcp_tools_inline` for an agent that doesn't declare `engine.toolSearch`
and whose MCP tools pass the deferral threshold. See
[Engine features](../build/agent-manifests.md#engine-features).

## Model call payloads

Each model call ends in one row, `message.assistant` or `model.failed`, and each compaction in
one `context.compacted` with its last summary call's facts. Each carries:

| Field          | Meaning                                                                                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `effectId`     | The model call's effect id; the same as in [`session.modelCalls()`](../reference/runtime-api.md#page-a-sessions-model-calls).                                   |
| `durationMs`   | From the call's start to its outcome.                                                                                                                           |
| `gate`         | `{ startedAt, endedAt }`: the Model Gate's own times, when it metered the call.                                                                                 |
| `firstTokenMs` | From the gate's start to the provider's first stream event.                                                                                                     |
| `meteredUsage` | `inputTokens`, `outputTokens`, `totalTokens`, and `cachedTokens` and `costUsd` when not zero: what the Runtime counts, beside the `usage` the harness reported. |

A model step that said nothing (no text and no tool calls) writes `message.assistant` with
`text: ""`; it is in the log for its timing. A structured answer's `message.assistant` carries
the answer's JSON text. `context.compacted` also carries `trigger` (`threshold` or `overflow`),
`tokensBefore`, and `tokensAfter`. The AG-UI and A2A histories skip empty steps; when you render
raw events, skip them with `isEmptyAssistantMessage`:

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";
import { isEmptyAssistantMessage } from "@nylorun/core/contracts";

const client = await createClient();
const page = await client.session("support-u_7c41").history();
const shown = page.items.filter(
  (item) => !(item.type === "message.assistant" && isEmptyAssistantMessage(item.payload as { text?: unknown })),
);
```

## Tool payloads

A tool call that runs starts with one `tool.started`, when the call is sent (or held for a
person): its `callId`, `toolName`, `kind`, `server`, `tool`, `skill` and `plugin`, as below, and
its `effectId`. A tool our harness runs itself, and a flow, write none.

Every tool call ends in one `tool.completed`, whether it ran, failed, was refused, or was
cancelled. It carries the call's `callId`, `toolName` (the name the model called it by), and
`output`, or an `error`, and:

| Field             | Meaning                                                                                                                                                                                                                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`          | `completed`: the tool answered, with its output or its own error. `failed`: the Runtime ended the call (`tool.denied`, `tool.interrupted`, `tool.disabled`, `tool.unavailable`). `cancelled`: the turn was cancelled while the call ran or was held; it may have run.                           |
| `kind`            | `mcp`, `sandbox`, `harness` (a tool the turn's harness runs itself: our harness's `share_file`, `read_result`, `read_input`, `load_skill`, `read_skill_resource`, and `tool_search`; see [Bring your own harness](../build/harness.md#tools-of-your-own)), or `runtime` (a tool the Runtime serves, such as `update_plan` and `ask`). |
| `caller`          | Set on a call a command's code made ([programmatic tool calling](../build/programmatic-tools.md)): `{kind: "code", callId}`, the `bash` call whose program made it. Absent for the model's calls.                                                                                              |
| `server`          | The MCP server.                                                                                                                                                                                                                                                                                 |
| `tool`            | The tool's identity: an MCP tool's own name on `server`. The [tool policy](tool-policy.md) and approvals key on it.                                                                                                                                                                            |
| `skill`           | The skill the call ran: the one `load_skill` or `read_skill_resource` names, or the one whose folder (`/skills/<name>@<hash>/`) a sandbox tool's input names. See [Skills](../build/skills.md).                                                                                                 |
| `plugin`          | `{ name, version? }`: the Agent Plugin that brought the call's MCP server or skill. See [Plugins](../build/plugins.md).                                                                                                                                                                         |
| `attempts`        | How many times the call was sent: `0` when it was never sent, above `1` when the Runtime sent it again with the same key.                                                                                                                                                                       |
| `durationMs`      | From the first send to the outcome; absent when the call never ran.                                                                                                                                                                             |
| `effectId`        | The call's effect id, as in [`session.toolCalls()`](../reference/runtime-api.md#page-a-sessions-tool-calls).                                                                                                                                                                                    |
| `gate`            | `{ startedAt, endedAt }`: the Tool Gate's own times of the last send, for an MCP call.                                                                                                                                                                                                         |
| `policy`          | `{ decision, reason, approvedBy? }` when the [tool policy](tool-policy.md) held (`ask`) or refused (`deny`) the call.                                                                                                                                                                          |
| `error.code`      | The code the model saw, such as `tool.denied`, `tool.interrupted`, `mcp.lost`, or `credential_rejected`.                                                                                                                                                                                       |
| `error.message`   | What went wrong, without credential values.                                                                                                                                                                                                                                                     |
| `error.retryable` | Whether calling again may succeed, when known.                                                                                                                                                                                                                                                  |
| `error.server`    | With `credential_rejected`: the MCP server whose server answered `401`, or whose gateway at `via` reported that the server behind it did.                                                                                                                                                      |
| `error.gateway`   | With `credential_rejected` of a [`workload` credential](credentials.md#the-workload-credential): the origin of the gateway that refused the Runtime's workload token, such as an expired one.                                                                                                    |
| `error.credential` | With `credential_rejected`: `{ kind: "mcp", url, sent, reason?, vault? }`, the credential the call needed. `url` is the server's URL without its query string or fragment; `sent` is `false` when no credential was held for it. `reason` (`none`, `needs_sign_in`, or `needs_value`) and `vault` are the Host's credential provider's, when it had none and said why. Never a value. A server that answers `401` at discovery offers no tools, so no call is made: its `mcp.discovered` entry carries the same `credential`. |
| `redacted`        | How many credential values in the result or error were replaced with `[redacted]`.                                                                                                                                                                                                              |

| Code               | Meaning                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------- |
| `tool.denied`      | The tool policy refused the call, or a person denied it. It was never sent.                             |
| `tool.interrupted` | A crash interrupted the call. It may have run. See [Pauses and control](control.md#tool-call-delivery). |
| `mcp.lost`         | An MCP call was sent and its answer lost. It may have run.                                              |

`mcp.discovered` has one entry in `servers` per declared MCP server, with its `serverName`,
`outcome` (`connected`, `failed`, or `refused`), `message`, and `tools`, the number of its tools
the server's `tools` settings leave enabled, and:

| Field          | Meaning                                                                                |
| -------------- | -------------------------------------------------------------------------------------- |
| `agentId`      | The agent used as a tool that declares the server; absent for the session's own agent. |
| `plugin`       | `{ name, version? }`: the Agent Plugin that brought the server, when one did.          |
| `disabled`     | How many tools the server's `tools` settings disabled.                                 |
| `unknownTools` | Keys in the server's `tools` settings that match no tool the server lists.             |
| `credential`   | With `failed`, for a server that answered `401` at discovery: `{ kind: "mcp", url, sent, reason?, vault? }`, the credential it needed, as a call's [`error.credential`](#tool-payloads) names it. `sent` is `false` when no credential was held for it, and `reason` and `vault` say why when the Host's credential provider gave them. Never a value. |

A session readies its servers on its first turn. A server that failed then is tried again at
each later turn's start; once it answers, its tools join the session from that turn on, and a
second `mcp.discovered` names it with `rejoined: true`. See [MCP](../build/mcp.md). Through a gateway
whose credential sets a [`toolPrefix`](credentials.md#gateway-tool-prefix), the server's tools
are counted and named without the prefix; a tool the gateway listed without the prefix keeps its
name, and the server's `message` names it.

A tool result our harness stores as an artifact raises `file.created` with
`source: "engine"` and the tool call's `callId`; see [Files](files.md#large-tool-results).

## Sandbox payloads

| Event                                                  | Payload                                                                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `sandbox.attached`                                     | `sandboxOf`: the session whose sandbox it runs on, its own or, for a subagent's or a flow's session, the one that opened it. |
| `sandbox.starting`, `sandbox.running`, `sandbox.stopped` | `state` (`creating`, `running`, or `stopped`), `backend`, and, when known, `image`, `network`, and `error`. |
| `sandbox.command_completed`                            | One sandbox tool call: `tool`, `command`, `outcome`, `code`, and `durationMs`.                              |
| `sandbox.setup_completed`                              | The sandbox's setup ran: see below.                                                                         |

`sandbox.setup_completed` is a `runtime` event on the session that owns the sandbox, in the turn
that was waiting for it, when the agent's [`setup` and `files`](../build/agent-manifests.md#runtimejson)
ran on its disk: a new disk, a changed setup, or a fork onto other setup. A disk that already holds
the setup (a resume) runs nothing and records nothing. Setup commands get the session's vault
variables as their stand-in `nylorun_managed`, as a turn's commands do. The session's own
[setup steps](sandboxes.md#setup-steps) are part of the same run, and steps added to a running
computer are a run of their own (reason `added`).

| Field        | Value                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `status`     | `ok` or `failed`. A failure also fails the sandbox, as before (`sandbox.failed` on its own stream), except in a run of added steps.    |
| `reason`     | `new_disk`, `setup_changed`, `forked`, or `added` (only session setup steps ran).                                                     |
| `durationMs` | How long the whole setup took.                                                                                                         |
| `steps`      | Each step that ran, in order, the failed one last: `{ kind: "file", path, durationMs }` or `{ kind: "command", command, cwd, exitCode, durationMs }`, with `id` for a session setup step. A command is cut to the Tenant's `setupCommandExcerptChars`. |
| `failedStep` | On a failure, the failed step's index in `steps`.                                                                                      |
| `output`     | On a failure, the end of the failed command's output (the Tenant's `setupOutputChars`), or why a file could not be copied.            |

An engine from before this event reports no steps: its failure is recorded with `status` and
`output` only, and its success is not recorded.

## Egress payloads

`egress.request` is a `runtime` event, one per model call and one per outbound request that
carried a credential: an MCP server's, or one egress-gate set on a sandbox command's request. It
never holds a header value, a path, or a body. `source.kind` is the gate that sent it
(`model-gate`, `tool-gate`, or `egress-gate`).

| Field        | Value                                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `kind`       | `model`, `mcp`, or `shell`.                                                                                                          |
| `host`       | The host the request went to.                                                                                                        |
| `method`     | The HTTP method, when known.                                                                                                         |
| `status`     | The answer's HTTP status, when there was one.                                                                                        |
| `durationMs` | How long the request took.                                                                                                           |
| `credential` | `source` (`session` for the session's vault or the Tenant's model key, `provider` for the outside credential provider), the credential's `name`, and the `header` it went in, when one was sent. |
| `tls`        | `version` (`TLSv1.3`), and, when the gate could read them, the key exchange `group` (`X25519MLKEM768`) and the `cipher`.             |

`credential.missing` is a `runtime` event egress-gate writes when a sandbox command's request to a
host one of the session's variables from the Host's credential provider may be set on goes without
its value. Either the provider says the session can't use the variable (no vault it reads for the
session holds it, or the one that does has no value) and the request sent its stand-in
`nylorun_managed`, which egress-gate refuses with `credential_unavailable`; or the provider had no
value when asked. It is written once per turn, variable, and host, and never holds a value.

| Field             | Value                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| `kind`            | `variable`.                                                                                                 |
| `name`            | The environment variable, such as `GH_TOKEN`.                                                               |
| `host`            | The host the request went to.                                                                               |
| `reason`          | The provider's: `none` (no vault it reads for the session has it), `needs_sign_in`, or `needs_value`.        |
| `vault`           | The vault the provider named, whose credential is not ready.                                                |
| `plugin`, `skill` | The Agent Plugin and skill that use the variable, when the Runtime knows them.                              |

`credential.used` is a `runtime` event for a sandbox command's request whose credential went out
where the Runtime can't see the request itself: on Agent Substrate, whose egress fills the header
and asks the Runtime only for the value. It names the variable, the host, and the header the
command put the stand-in in, once per turn, variable, host, and header. It has no method or status;
the command's own output has the answer. With egress-gate, the same request is an
`egress.request` with `credential.header`.

| Field    | Value                                                                                      |
| -------- | ------------------------------------------------------------------------------------------ |
| `name`   | The environment variable, such as `GEMINI_API_KEY`.                                        |
| `host`   | The host the request went to.                                                              |
| `header` | The request header the value went in, lowercase, such as `x-goog-api-key`.                 |
| `source` | `session` for the sandbox's vault, `provider` for the Host's credential provider.          |

A Host operator's credential provider is in
[Self-hosting](../self-hosting/docker-compose.md#a-sessions-credentials).

## Sandbox events

A sandbox's own events are on its stream, not a session's. Read one session's sandbox's with
`client.sandboxes.events(sessionId, { from, types, since, until })`
(`GET /v1/sessions/{id}/sandbox/events`, `nylorun sessions sandbox events <session>`); each event
has `eventId`, `sessionId` (the session that owns the sandbox), `seq` (from 0), `time`, `type`
and `payload`, and `from` reads on from a `seq`. The types:

| Event                                                                                    | Payload                                                                                                                                                         |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sandbox.created`                                                                        | `keep`.                                                                                                                                                         |
| `sandbox.attached`, `sandbox.detached`                                                   | `sessionId`: a session started running on it, or left it (`reason`: `reset` or `delete`).                                                                      |
| `sandbox.deleted`                                                                        | `reason`: `session` (deleted with its session) or `deleteAfter` (the Tenant's retention).                                                                     |
| `sandbox.running`, `.resumed`, `.suspended`, `.relaunched`, `.lost`, `.reset`, `.failed` | Its pod's life. `.suspended` has `reason` (`stop`, `idle` or `drain`). A failed setup command is a `.failed` with its exit code and the end of its output.     |
| `sandbox.repointed`                                                                      | Its session moved it to another agent version: `from` (`null` for its first), `to`, each `{ name, version }`, and `kept: true` (the disk).                    |
| `sandbox.egress`                                                                         | One connection its pod opened: `host`, `port`, `outcome` (`allowed` or `refused`), `reason` and `status` for a refusal, `mode` (`tunnel`, or `credential` for a host a secret is bound to), `credentialBound`, `bytesUp`, `bytesDown`, `startedAt`, `durationMs`, and `runningTurns` (`{ sessionId, turnId }`, at most 16). Never a header value, a URL path, or a body. |

A session's subagents and flows run turns on its sandbox at the same time, so a connection
belongs to the sandbox, not to one turn. To see what a turn reached, read `sandbox.egress` with
`since` and `until` around the turn and match `runningTurns`. See
[Sandboxes](sandboxes.md#events).

### Every sandbox's events

`GET /v1/tenant/sandbox-events` (the Management API, with a management key) reads every
sandbox's events in the order their transactions committed: a reader that keeps each page's
`next` misses none and repeats none. `types` keeps only those types, and `next` is bound to them.
A sandbox's awake time starts at `sandbox.resumed` and ends at the same sandbox's next
`sandbox.suspended`, `.failed`, `.lost`, `.reset`, `.deleted` or `.resumed`.

<!-- doc-test: typescript -->
```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();
for await (const page of admin.tenant.exportSandboxEvents({ types: ["sandbox.resumed", "sandbox.suspended"] })) {
  for (const event of page.events) console.log(event.time, event.sessionId, event.type);
  // Keep page.next with what you derived, and pass it as `after` to resume.
}
```

See [Export every sandbox's events](../reference/management-api.md#export-every-sandboxs-events-in-safe-transaction-order).

## Next step

- [Traces](traces.md): Read a turn as an OpenTelemetry trace.
- [Pauses and control](control.md): Cancel a turn and resolve pauses.
