# Pauses and control

Approve held tool calls, answer the agent's questions, cancel a turn, and know what a lost tool call does.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = client.session("support-u_7c41");

type Wait = { toolName: string; interaction: { id: string; kind: string; prompt?: string } };
for (const wait of (await session.pending()) as Wait[])
  if (wait.interaction.kind === "approval") await session.approve(wait.interaction.id, true);

await session.cancel({ idempotencyKey: crypto.randomUUID(), reason: "user stopped" });
```

## Commands

Everything a client tells a session is a command, sent with
`POST /v1/sessions/{id}/commands`. Each carries a `requestId` and an `idempotencyKey`: the same
command with the same key answers the same result, and changed content under the same key is
`409`.

| `type`    | Fields                                                                                    | SDK                                          | Does                                                                                     |
| --------- | ----------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `message` | One of `content` (text), `data` (JSON) or `parts`; and `delivery`, `removeTools`, `context`, `skill` | `session.input()`, `session.inputParts()` | Starts a turn, or waits in the queue while one runs. See [Sessions](sessions.md#input). |
| `approve` | `interactionId`, `approved`                                                               | `session.approve(id, approved)`              | Resolves a held tool call.                                                               |
| `respond` | `interactionId`, `value` (any JSON)                                                       | `session.respond(id, value)`                 | Answers a question or a connection request.                                              |
| `cancel`  | `reason?`                                                                                 | `session.cancel({ idempotencyKey, reason })` | Cancels the running turn.                                                                |

`session.command(command)` sends one as it is. A message answers
`{ status: "accepted", turnId }` or `{ status: "queued", queuedMessageId, position }`. A busy
session answers a `delivery: "reject"` message with `409 session_busy`, and a full queue is
`429 queue_full`. Request and response shapes are on
[Send a command to a session](../reference/runtime-api.md#send-a-command-to-a-session).

## Resolve a pause

A turn pauses with `turn.paused`, and the session's status is `paused`, when it waits on a
person:

* **An approval.** The [tool policy](tool-policy.md) holds a tool call (`effect: "ask"`), one
  `approval` interaction per held call.
* **A question.** The agent called `ask` (the Runtime's `nylorun-interactions` plugin), a
  `response` interaction whose `metadata` is `{ kind: "question", choices?, why? }` and whose
  `prompt` is the question.
* **A connection.** The agent called `request_connection`, a `response` interaction whose
  `metadata` is `{ kind: "connection", app, reason }`.

While it waits, new messages queue. `session.pending()` lists the session's `waits`, one per
call, each with its `toolName` and `interaction` (`id`, `kind`, `prompt`, `metadata`). Answer
each one by its interaction id from your backend:

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = client.session("support-u_7c41");

await session.approve("int_approval", true);
await session.respond("int_question", "Ship it on Friday");
await session.respond("int_connection", { connected: true });
```

| Interaction                     | Answer                                                                                                                                                                 |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approval`                      | `session.approve(interactionId, approved, { idempotencyKey? })`. Approved, the held call is sent as the person saw it. Denied, it fails to the model as `tool.denied`. |
| `response`, kind `question`     | `session.respond(interactionId, value)`. The model reads `Answer: <value>`.                                                                                            |
| `response`, kind `connection`   | `session.respond(interactionId, true)` or `{ connected: true }` once the app is connected; any other value tells the model it is not.                                  |

The options are optional: without an `idempotencyKey`, each call makes its own. Pass one to
retry an answer safely, such as after a network error. From a terminal:

```sh
npx nylorun sessions approve <id> <interaction> [--deny]
npx nylorun sessions respond <id> <interaction> '"Ship it on Friday"'
```

An approval for an MCP call names the tool by `server` and `tool`, the server's own name for
it, and its prompt reads `Approve <server> / <tool>?`; `toolName` stays the name the model
called it by. Studio's approval card shows `server / tool`, with "as `<toolName>`" when the two
differ, with **Approve** and **Deny**.

An answer for an interaction the session is not waiting on is `409`. A held call waits without
holding a process, so an answer can come after a Runtime restart. Which calls are held, and how
to write the rules, is on [Tool policy](tool-policy.md#approve-a-held-call). Over A2A, a
question puts the task in `INPUT_REQUIRED`; see [interactions/v1](../a2a/interactions/v1.md).

A flow an agent calls runs in sessions of its own. `session.pending()` on the calling session
lists the held calls of the flow's agents too, each with the `sessionId` that owns it. Answer
on that session: `client.session(sessionId).approve(…)`.

## Cancel a turn

`session.cancel({ idempotencyKey, reason })` (`nylorun sessions cancel <id>`) ends the running
turn. Cancellation is cooperative. A tool call already sent may have taken effect: each call
still running, or held for approval, ends with a `tool.completed` whose `status` is
`cancelled`. A later message starts another turn from the state before the cancelled turn.
Cancelling a turn that runs a flow cancels the flow's agents and branches.
When no turn runs, a cancel changes nothing: it answers `accepted` with no `turnId` or
`cursor`, writes no event and leaves the session's status as it was, so a cleanup may cancel
any session it opened.

A cancel ends the turn, not the session's queue: messages sent while the turn ran stay queued
and start the next turn. See [Messages while a turn runs](sessions.md#messages-while-a-turn-runs).

## Tool call delivery

The Runtime delivers each MCP tool call at least once. When a crash, a shutdown, or a lost hop
inside the Runtime interrupts a call, the Runtime sends it again with the same key, up to 3
sends in all. An MCP server sees the key as `_meta["nylorun/idempotency-key"]` on
`tools/call`. A tool that honors the key acts once.

What the model sees when a call does not end with an answer:

| Call                                                                                   | Result the model sees                                                                          |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| MCP call interrupted inside the Runtime                                                | Sent again with the same key. After 3 sends, `tool.interrupted`: the call may have run.        |
| Sandbox tool, or a tool the harness or the Runtime runs itself, interrupted by a crash | `tool.interrupted` at once. It is never run twice; the model decides whether to call it again. |
| MCP tool sent, then the connection to the server lost                                  | `mcp.lost`: the call may have run.                                                             |
| Refused by the [tool policy](tool-policy.md), or denied by a person                    | `tool.denied`, never sent.                                                                     |

Each is a failed tool result with its code, and the turn goes on. A tool call never leaves the
session waiting on an unknown outcome. `attempts` above 1 on `tool.completed`, or in
[`session.toolCalls()`](../reference/runtime-api.md#page-a-sessions-tool-calls), marks a call
that may have acted twice if the tool ignored the key. Other MCP failures are coded tool errors
too; see [MCP](../build/mcp.md#errors).

A model call is different. When a crash loses a model call's outcome and the gateway cannot
recover it, the session is `uncertain`, with an `turn.uncertain` event, and starts no new
turn. A message sent meanwhile is queued (`{ status: "queued" }`). Cancel the turn to go on;
the queued messages then start the next one.

## Next step

- [Tool policy](tool-policy.md): Choose which tool calls wait for a person.
- [Events](events.md): Follow a turn as it pauses and resumes.
