# Sessions

Open a session on an agent, send it messages, and find, reattach to, or delete sessions later.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = await client.createSession({
  agent: "assistant",
  ownerUserId: "u_7c41",
  metadata: { ticket: "T-1042" },
});

await session.input("Look up order demo-123", { idempotencyKey: crypto.randomUUID() });
```

A session is one conversation: it runs one version of an [agent](agents.md), in a
[workspace](workspaces.md), for one owner. Messages and answers go to it as commands, and its
history is its [events](events.md).

`createClient()` resolves a connection in this order:

1. Explicit `{ url, key }`
2. `NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY` (both must be set)
3. The project link that `nylorun start` wrote

There is no `tenant` option. Failure is `ConnectionError` (`connection_missing`). A deployed
backend passes the destination explicitly:

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = createClient({
  url: process.env.NYLORUN_RUNTIME_URL!,
  key: process.env.NYLORUN_SERVER_KEY!,
});
```

| Name    | Type                                                                                  | Required | Description                                  |
| ------- | ------------------------------------------------------------------------------------- | -------- | -------------------------------------------- |
| `url`   | `string \| undefined`                                                                 | No       | Runtime URL.                                 |
| `key`   | `string \| undefined`                                                                 | No       | Application key.                             |
| `fetch` | `((input: RequestInfo \| URL, init?: RequestInit) => Promise<Response>) \| undefined` | No       | Custom fetch implementation.                 |
| `token` | `TokenSource \| undefined`                                                            | No       | A trusted issuer's tokens, instead of `key`. |

## Open a session

`client.createSession(options)` sends `PUT /v1/sessions/{id}` and answers the session's
client. The same `PUT` with the same body answers the session already open; another body under
that id is `409`.

| Option        | Description                                                                                                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent`       | Required. The agent it runs: `"name"` (its latest version now) or `"name@n"`. See [Pinned version](#pinned-version).                                                                           |
| `workspace`   | Where it runs: a workspace id, or a session id meaning that session's workspace. Left out, the session gets a workspace of its own. See [Workspace](#workspace).                               |
| `metadata`    | Your own key-value pairs to filter and delete by. See [Metadata and filters](#metadata-and-filters).                                                                                           |
| `ownerUserId` | Whose session it is, from your own sign-in. Default: the person a request acts for, else `application`. Acting for a person, it must be that person.                                           |
| `info`        | Application data stored with the session.                                                                                                                                                      |
| `role`        | The model role it runs on: the model its version names for that role (Host feature `model-roles`). See [Roles](models.md#roles).                                                              |
| `id`          | The session's id, which your app chooses. Default: a new UUID. To keep one conversation going, reuse an id you choose.                                                                         |
| `message`     | A first message, sent once the session exists: it starts the first turn.                                                                                                                       |
| `requestId`   | Request id sent with the `PUT`. Generated when omitted.                                                                                                                                        |

`agent`, `workspace` and `role` are fixed once the session exists. From a terminal:

```sh
npx nylorun sessions create --agent triage --workspace users/alice/triage --metadata ticket=T-1042 --message "Sort issue 117"
npx nylorun chat triage                    # a new session; send each line, print each reply
```

`sessions create` prints the new session's id. `nylorun chat <agent>[@<n>]` opens a session
(or reuses `--session <id>`) and talks to it. Request and response shapes are on
[Open a session](../reference/runtime-api.md#open-a-session).

### Pinned version

A session pins the agent version it opened on, both its harness section and its runtime
section, and keeps it until it is asked to move: no publish moves it. `"triage@3"` pins version
3; `"triage"` pins the latest when the session opens.

The session's `agent` is `{ name, version, hash }`. `session.manifest()`
(`GET /v1/sessions/{id}/manifest`) answers the version's harness section as the harness runs it.

### Move to another version

`PUT /v1/sessions/{id}/agent` with `{ "agent": "triage@4" }` asks the session to move to another
version of its agent (Host feature `session-agent`). The move waits for the session's next turn
to start, never a turn in progress, and the session's `nextAgent` names it meanwhile. That turn
runs the new version: our harness first summarizes the history before it
(`context.compacted`, `trigger: "agent_changed"`), so the new version starts from a summary
rather than the old version's steps, and `session.agent_changed` records the move. Its current
version clears a move asked before. When another session's turn holds the workspace's sandbox on
other settings, or the message asks for a turn manifest the new version doesn't allow, that turn
keeps the old version (`turn.version_kept`) and a later turn moves. Only the application asks,
for itself or for a subject; a trusted issuer's token is refused.

### Workspace

| `workspace`       | The session runs in                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| Left out          | A workspace of its own (`ws_…`, `keep: false`), deleted with the session.                                           |
| A workspace id    | That workspace, shared with the other sessions in it.                                                               |
| A session id      | That session's workspace (a workspace with that id wins).                                                           |

Sessions running at the same time in one workspace need the same sandbox settings, or the
second is `409 workspace_sandbox_mismatch`. With no other turn running, the workspace is
repointed to the new session's version and keeps `/workspace`. See
[Sessions that share a workspace](workspaces.md#sessions-that-share-a-workspace). A session's
`workspace` field names the workspace it runs in.

## Metadata and filters

`metadata` holds your own string pairs, such as a ticket or a tenant of your app. The Runtime
stores and filters on them and never reads them. Find sessions by agent, workspace, status and
metadata:

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const { sessions } = await client.listSessions({ agent: "triage", metadata: { ticket: "T-1042" } });

const page = await client.sessions.page({ workspace: "users/alice/triage", status: "paused", limit: 20 });
console.log(sessions.length, page.sessions, page.nextCursor);
```

| Call                                                                                     | Does                                                                                               |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `client.listSessions({ agent?, workspace?, status?, metadata? })`                        | Every session that holds all the filters given.                                                    |
| `client.sessions.page({ agent?, workspace?, status?, ownerUserId?, metadata?, limit?, cursor? })` | A page of them, newest first. `limit` defaults to 50.                                       |

The HTTP call is `GET /v1/sessions?agent=…&workspace=…&status=…&metadata.<key>=<value>`, with
`limit` and `cursor` for pages. `agent` is the agent's name. Acting for a person, only that
person's sessions. From a terminal, `nylorun sessions list --agent triage --metadata ticket=T-1042`.

## Statuses

A session's `status` says where its latest turn is. A session takes new messages in every
status; a message that arrives while a turn runs or waits is [queued](#messages-while-a-turn-runs).

| `status`                  | Meaning                                                                                                                                |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `idle`                    | No turn yet.                                                                                                                           |
| `runnable`, `running`     | A turn is about to run, or runs.                                                                                                       |
| `waiting`                 | The turn waits on calls in flight, such as an agent it called as a tool.                                                               |
| `paused`                  | The turn waits on a person: an approval or a question. See [Pauses and control](control.md).                                           |
| `uncertain`               | A model call's outcome was lost; cancel the turn to go on. See [Pauses and control](control.md#tool-call-delivery).                    |
| `completed`, `failed`, `cancelled` | How its latest turn ended.                                                                                                    |

Accept statuses you do not know.

## Input

Strings become text. Other JSON becomes structured input. File parts are
`{ type: "file", artifactId }`; see [Files](files.md#files-in-a-message). Any file may be sent,
within the Tenant's artifact limits: the session's harness decides how its model sees each one.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = client.session("support-u_7c41");

await session.input({ repository: "acme/app", pullRequest: 117 }, { idempotencyKey: crypto.randomUUID() });
```

Every message takes an `idempotencyKey`. Retry the same message with the same key; changed
content under the same key answers `409`. A message also takes:

| Option        | Does                                                                                                                                                  |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `delivery`    | What a message to a busy session does: `queue` (the default), `reject` or `steer`. See [Messages while a turn runs](#messages-while-a-turn-runs).     |
| `removeTools` | The tools the message's turn may not use. See [Leave tools out of a turn](#leave-tools-out-of-a-turn).                                                |
| `context`     | Facts for this message's turn only (Host feature `message-context`): the model reads them after the history on every call of that turn, and later turns leave them out. |
| `skill`       | A skill of the agent a person starts with this message (Host feature `person-started-skills`); an unknown name is `400 unknown_skill`.               |

### Leave tools out of a turn

`removeTools` names the tools a message's turn may not use (Host feature `remove-tools`):

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
await client.session("support-u_7c41").input("Summarise the open issues", {
  idempotencyKey: crypto.randomUUID(),
  removeTools: ["deploy", "github__delete_repo", "billing"],
});
```

| Name                  | Removes                                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `deploy`              | The agent used as a tool of that name, in the agent and in the agents it uses as tools.                    |
| `github__delete_repo` | One MCP server's tool: the server's name and the tool's own name on it.                                    |
| `billing`             | Every tool of the MCP server `billing`.                                                                    |
| `nylorun__ask` or `ask` | A [Runtime plugin's](../build/agent-manifests.md#the-runtimes-plugins) tool, by the name the model reads or by its own name, the one events show. |

It applies to the version the session pinned; a name that version does not have is ignored. It
only narrows, so any caller may send it, a token caller included. The `message.user` event
records it. The SDK checks the Host feature first and throws `IncompatibleRuntimeError` without
sending when the Runtime lacks it. Over A2A, a new message carries the same list as
`metadata.removeTools`; [`createA2aClient`](../a2a/client.md)'s `send()` takes `removeTools`.

## Messages while a turn runs

A message sent while the session's turn runs, or while it waits on an approval, an answer, or an
uncertain call, waits in the session's queue. `input()` answers
`{ status: "queued", queuedMessageId, position }` instead of `{ status: "accepted", turnId }`,
and the session writes `message.queued`.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const answer = await client.session("support-u_7c41").input("And the second order?", {
  idempotencyKey: crypto.randomUUID(),
});
if (answer.status === "queued") console.log(`Queued at ${answer.position}: ${answer.queuedMessageId}`);
```

When the turn ends, completed, failed, or cancelled, the next turn takes every queued message in
order, each as its own user message, and the session writes `queue.taken`. A cancel ends the
turn, not the queue. `session.inspect()` counts the waiting messages in `queuedMessages`.

A session holds at most the Runtime limit `sessionQueuedMessages` (100 by default; see
[Runtime limits](limits.md)). One more message is `429 queue_full`.

Queued messages never wait for good (Host feature `queue-recovery`). When the next turn's start
is refused with `workspace_busy`, `workspace_unavailable` or `workspace_lost` (a disk copy holds
the workspace, it was deleted, or its pod was lost), the Runtime tries the start again. Messages
that have waited past the Runtime limit `queuedStartMs` (15 minutes by default) are removed with
`queue.failed` (`error.code` `queue.start_expired`, and the refusal's own code as
`error.reason`). A refusal no retry changes, such as `workspace_sandbox_mismatch`, fails them at
once (`queue.start_refused`), and the messages behind them are tried next.

To be refused instead of queued, send `delivery: "reject"`. A busy session then answers
`409 session_busy` and queues nothing. The CLI does the same with
`nylorun sessions send <id> <text> --reject-if-busy`.

### Steer a running turn

To have the running turn read a message before its next step, instead of after the turn ends,
send `delivery: "steer"` (Host feature `steer`). The message waits in the queue marked `steer`,
and the answer says so: `{ status: "queued", delivery: "steer", queuedMessageId, position }`.

Before each step after the first, the agent takes the steered messages. The model reads them
after the tool results it is about to see. The session writes each one's `message.user`
under the running turn, then `queue.taken` with the `step`. A tool call that is already running
finishes first. A steer the turn doesn't take, because the model had already started its final
answer, starts the next turn like any queued message, so none is lost. On an idle session, a
steered message starts a turn as any message does.

AG-UI runs on a busy session are refused (`session_busy`). An A2A message to a busy context is
queued; see [Profile v2](../a2a/profile/v2.md#the-rules). Studio's message box is read-only
while a turn runs.

## Delete sessions

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
await client.session("support-u_7c41").delete();

const { deleted, skipped } = await client.deleteSessions({ metadata: { ticket: "T-1042" } });
```

`session.delete()` (`DELETE /v1/sessions/{id}`, Host feature `session-delete`) deletes the
session and its history: its events and items, turns, queued messages, commands and artifacts,
and the sessions of flows it opened. The usage ledger keeps its model calls. Its workspace stays,
unless the session made it for itself and no other session is left in it (`workspaceDeleted`).
While a turn runs it is refused with `409 session_busy`: cancel the turn first. A session that
is gone answers `deleted: false`.

`client.deleteSessions({ metadata })` (`DELETE /v1/sessions?metadata.<key>=<value>`) deletes
every session you reach with all those entries, at least one, each the same way. A session whose
turn runs is left and named in `skipped`. From a terminal, `nylorun sessions rm <id>` or
`nylorun sessions rm --metadata ticket=T-1042`.

Deleting a [workspace](workspaces.md#delete-a-workspace) deletes every session in it.

## Errors

| Code                         | Status | When                                                                                                                                              |
| ---------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_not_found`            | `404`  | Open: no agent has that name, or a token's grants do not name it.                                                                                 |
| `agent_version_not_found`    | `404`  | Open: the agent has no such version.                                                                                                              |
| `workspace_not_found`        | `404`  | Open: no workspace or session you reach has that id. Acting for a person, also when the workspace's owner guard names someone else.             |
| `unknown_role`               | `400`  | Open: the version declares no such role.                                                                                                          |
| `workspace_owner_mismatch`   | `403`  | Open or turn start: the workspace's owner guard names another owner. See [Owner guard](workspaces.md#owner-guard).                               |
| `workspace_not_granted`      | `403`  | Turn start: a trusted issuer's token no longer reaches the workspace.                                                                             |
| `workspace_sandbox_mismatch` | `409`  | Open or turn start: another session's turn holds the workspace's sandbox with other settings.                                                     |
| `builtin_unavailable`        | `409`  | Open or turn start: the version uses memory, triggers or `selfWake`, which are [not in this release](memory.md). Publish a version without them and open a new session. |
| `agent_is_flow`              | `409`  | Open: the version is a flow, which runs only as a tool an agent calls.                                                                            |
| `workspace_busy`             | `409`  | Turn start: a snapshot or restore is copying the workspace's disk. Retry after `Retry-After`.                                                     |
| `workspace_unavailable`      | `409`  | Turn start: the workspace was deleted, or it runs a pod and the Runtime has no sandbox pods.                                                      |
| `workspace_lost`             | `409`  | Turn start: the workspace's pod volume or node is gone. Reset the workspace.                                                                      |
| `placement_refused`          | `409`  | Open: the Tenant's placement keeps the session's harness off the host its sandbox needs.                                                          |
| `limit_exceeded`             | `413`  | Open: a skill of the version holds more bytes than its skill limit allows.                                                                        |
| `session_busy`               | `409`  | A message sent with `delivery: "reject"` while a turn runs or waits, or a delete while a turn runs.                                               |
| `queue_full`                 | `429`  | A message to a session whose queue holds `sessionQueuedMessages` messages.                                                                        |

## Continue and inspect

| Helper                                                                       | Purpose                                                                                                                                                       |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client.session(id)`                                                         | Reattach to an existing session.                                                                                                                              |
| `session.input(value, { idempotencyKey, delivery?, removeTools?, context?, skill? })` | Start a turn, or queue or steer a message while one runs.                                                                                             |
| `session.inputParts(parts, { idempotencyKey, ... })`                         | Send text and file parts.                                                                                                                                     |
| `session.approve(id, approved, { idempotencyKey? })`                         | Resolve an approval. See [Pauses and control](control.md).                                                                                                    |
| `session.respond(id, value, { idempotencyKey? })`                            | Answer a question.                                                                                                                                            |
| `session.cancel({ idempotencyKey, reason? })`                                | Cancel the active turn.                                                                                                                                       |
| `session.history({ cursor?, agent?, limit? })`                               | Page canonical history. See [Events](events.md).                                                                                                              |
| `session.observe({ cursor?, follow?, idleTimeoutMs? })`                      | Live events, reconnecting after `idleTimeoutMs` (45 s) without bytes.                                                                                         |
| `session.inspect()`                                                          | Snapshot: `agent`, `workspace`, `metadata`, `ownerUserId`, `status`, `activeTurnId`, `waits`, `harness`, `manifestHash`, `queuedMessages`, `model`.          |
| `session.pending()`                                                          | Open interactions.                                                                                                                                            |
| `session.usage({ turnId? })`                                                 | The session's recorded model usage. See [Models](models.md#a-sessions-usage-by-token-kind).                                                                   |
| `session.toolCalls({ turnId?, limit?, cursor? })`                            | The session's tool calls: tool, input, status, sends, and timing.                                                                                             |
| `session.modelCalls({ turnId?, limit?, cursor? })`                           | The session's model calls and their usage.                                                                                                                    |
| `session.trace(turnId)`                                                      | One turn as OpenTelemetry spans. See [Traces](traces.md).                                                                                                     |
| `session.manifest()`                                                         | The harness section of the version the session pinned.                                                                                                        |
| `session.model()`, `setModel()`, `clearModel()`                              | The session's own model. See [A session's model](models.md#a-sessions-model).                                                                                 |
| `session.delete()`                                                           | Delete it. See [Delete sessions](#delete-sessions).                                                                                                           |
| `session.command(command)`                                                   | Send a raw [session command](control.md#commands).                                                                                                            |

`harness` is the harness the session runs on (its version's `harness.id`, else `nylorun`), and
`manifestHash` hashes the harness section it pinned.

## Next step

- [Events](events.md): Read history and stream live progress.
- [Workspaces](workspaces.md): Give sessions a shared sandbox, disk and secrets.
