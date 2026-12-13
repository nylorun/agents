# Traces

Read a turn as an OpenTelemetry trace, follow turns as they change, and join a turn to your app's
trace.

<!-- doc-test: typescript -->

```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = client.session("support-42");
const turnId = "<turn id>";
const trace = await session.trace(turnId);

for (const { scopeSpans } of trace.resourceSpans)
  for (const { spans } of scopeSpans)
    for (const span of spans) console.log(span.name, span.startTimeUnixNano, span.endTimeUnixNano);
```

A turn is one run of the agent in a session: it starts with a message and ends `completed`,
`failed`, or `cancelled`, perhaps pausing for a person on the way. Each turn is one OpenTelemetry
trace, built from the session's log. The Runtime exports it to an OTLP collector when the
operator sets one up; see [Docker Compose](../deploy/vm.md#traces). You can read any turn's
trace from the Runtime without a collector.

## Read a turn's trace

`session.trace(turnId)` calls `GET /v1/sessions/{id}/turns/{turnId}/trace` and returns the turn's
spans as OTLP/HTTP JSON (`resourceSpans`), the same spans the exporter posts. It needs the Host
feature `traces`. Post the answer to a collector's `/v1/traces` to backfill a turn it missed: the
ids are the same on every read and export.

| Span                                                | What it covers                                                                                                                                                                                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `invoke_agent <agent>`                              | The turn, from its start to its end, named after the session's agent. The root of every other span. `gen_ai.agent.name` is the agent's name, `gen_ai.agent.id` the id of the session's sandbox, and `nylorun.manifest.version` the agent version the turn ran. |
| `chat <model>`                                      | One model call, with the Model Gate's own start, end, usage, and cost.                                                                                                                                                                                 |
| `execute_tool <tool>`                               | One tool call. `gen_ai.tool.name` is the name the model called it by, `nylorun.tool.server` and `nylorun.tool.identity` the MCP server and the tool's own name. An MCP call has the Tool Gate's own start and end.                                     |
| `turn.paused`, `interaction.answered`               | A marker with no length, for each pause and answer.                                                                                                                                                                                                    |

A turn still running has no root span yet, and a turn the session never had has no spans.
Attribute names follow the OpenTelemetry GenAI semantic conventions; the rest are `nylorun.*`.
When the harness reported other usage than the gate measured, the span carries
`nylorun.usage.mismatch`.

A trace holds no egress: the connections a sandbox opens are `sandbox.egress` events on the
sandbox's stream, each naming the turns that were running. To see a turn's, read them around
the turn:

<!-- doc-test: typescript -->

```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const egress = await client.sandboxes.events("ses_123", {
  types: ["sandbox.egress"],
  since: "2026-12-01T10:00:00Z",
  until: "2026-12-01T10:05:00Z",
});
for (const event of egress) console.log(event.type, event.payload);
```

See [Sandboxes](sandboxes.md#events).

### Content

By default a span carries references, not content: `nylorun.event.cursor` points at the log
event it came from, which [`history()`](events.md) reads. What a person said, the model's output,
tool arguments and results, and error messages are left out unless the operator sets
`OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT=SPAN_ONLY` on the runtime; see
[Monitor, Content](../deploy/monitor.md#content). Then the spans carry `gen_ai.input.messages`,
`gen_ai.output.messages`, `gen_ai.tool.call.arguments`, and `gen_ai.tool.call.result` as
structured values, each text cut at the Runtime limit `traceContentBytes` (8 KiB by default). A
span never carries a credential value, a prompt, a person's id, an identity header, or an
idempotency key, whatever the switch says.

## Follow turns

`GET /v1/turns` is the Tenant's turn change feed (Host feature `turns`): each turn's status, times,
totals, and A2A context and task, in the order the turns changed, a turn again each time it
changes. `listTurnChanges` in `@nylorun/agents` calls it.

<!-- doc-test: typescript -->

```ts
import { listTurnChanges } from "@nylorun/agents";

let cursor: string | undefined;
const page = await listTurnChanges({
  baseUrl: process.env.NYLORUN_RUNTIME_URL!,
  key: process.env.NYLORUN_SERVER_KEY!,
  ...(cursor === undefined ? {} : { changedAfter: cursor }),
});
for (const turn of page.turns)
  console.log(turn.sessionId, turn.turnId, turn.status, turn.totals?.costUsd);
cursor = page.cursor;
```

| Parameter      | Meaning                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------- |
| `changedAfter` | The `cursor` a previous page returned: read the changes after it. Absent: from the first turn. |
| `sessionId`    | Only this session's turns, oldest first.                                                       |
| `limit`        | At most this many turns, up to 500. Default 100.                                               |

Each turn has `turnId`, `sessionId`, `agent` (the name of the session's agent), `status` (`running`,
`paused`, `completed`, `failed`, or `cancelled`), `startedAt`, `endedAt`, `changedAt`, `totals`
(`steps`, `tokens`, `costUsd`, null until the turn ends), and `a2a` (`contextId` and `taskId`,
when the session is an A2A context). The page's `cursor` is returned even when no turn changed,
and `hasMore` says another page is ready now. Call it on an interval with the last `cursor` to
catch what a lost push would have said. An application key reads the whole Tenant; acting for a
person, only that person's sessions.

## Trace context

Send a W3C `traceparent` header, and `tracestate` if you have one, and the turn joins your trace:
its root span becomes a child of your span. The Runtime reads the header on:

| Request           | Endpoint                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------- |
| A message command | [`POST /v1/sessions/{id}/commands`](../reference/runtime-api.md#send-a-command-to-a-session) |
| An AG-UI run      | [`POST /v1/ag-ui/agents/{name}`](../reference/runtime-api.md#run-an-agent)                   |
| An A2A message    | [`POST /v1/a2a/agents/{name}`](../reference/runtime-api.md#call-an-agent-over-a2a)           |

`@nylorun/agents` has no trace option, and `createAgUiHandler()` and `createA2aHandler()` do not
pass the browser's headers on. Give the client a `fetch` that adds the header from your tracer,
for example with `@opentelemetry/api`:

<!-- doc-test: typescript -->

```ts
import { createClient } from "@nylorun/agents";
import { context, propagation } from "@opentelemetry/api";

const client = createClient({
  url: process.env.NYLORUN_RUNTIME_URL!,
  key: process.env.NYLORUN_SERVER_KEY!,
  fetch: (input, init) => {
    const headers = new Headers(init?.headers);
    const carrier: Record<string, string> = {};
    propagation.inject(context.active(), carrier);
    for (const [name, value] of Object.entries(carrier)) headers.set(name, value);
    return fetch(input, { ...init, headers });
  },
});
```

Pass that client to `createAgUiHandler({ client })` or `createA2aHandler({ client })` and their
runs join the trace active in your server. The Runtime reads the header only on the requests in
the table; other requests ignore it.

The turn hands its own context on, so your services see the calls as part of the same trace:

| Receiver                                | How                                            |
| --------------------------------------- | ---------------------------------------------- |
| [MCP servers](../build/mcp.md)          | A `traceparent` header on the call's requests. |
| Sandbox commands                        | The `TRACEPARENT` environment variable.        |
| A custom [harness](../build/harness.md) | `trace` on the turn's start.                   |

## Per-call reads

For one session's calls without spans, page the call records:

<!-- doc-test: typescript -->

```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = client.session("support-42");
const turnId = "<turn id>";

const tools = await session.toolCalls({ turnId });
for (const call of tools.calls)
  console.log(call.toolName, call.status, call.attempts, call.durationMs);

const models = await session.modelCalls({ turnId });
for (const call of models.calls) console.log(call.model, call.outcome, call.usage?.costUsd);
```

| Call                                                                              | Each entry                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`session.toolCalls()`](../reference/runtime-api.md#page-a-sessions-tool-calls)   | `effectId`, `toolName`, `kind`, `server`, `tool` (the tool's identity), `skill`, `plugin`, `input`, `status` (`invoking`, `held`, `completed`, `failed`, or `cancelled`), `attempts`, `error`, and timing, in the order the calls were first sent. Host feature `tool-calls`. |
| [`session.modelCalls()`](../reference/runtime-api.md#page-a-sessions-model-calls) | `effectId`, `provider`, `model`, `outcome`, `startedAt`, `endedAt`, and `usage` with its cost by token kind (`costSplit`), as the Model Gate metered them.                                                                                                                    |

Both take `turnId`, `limit` (default 50, at most the Runtime limit `pageItems`, 200 by default),
and `cursor`; pass the answer's `nextCursor` to read on. The `effectId` joins a call to its span
and to its row in the [session log](events.md).

| Call                    | Endpoint                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `session.trace(turnId)` | [Read a turn's trace](../reference/runtime-api.md#read-a-turns-trace)                   |
| `listTurnChanges()`     | [Follow turns as they change](../reference/runtime-api.md#follow-turns-as-they-change)  |
| `session.toolCalls()`   | [Page a session's tool calls](../reference/runtime-api.md#page-a-sessions-tool-calls)   |
| `session.modelCalls()`  | [Page a session's model calls](../reference/runtime-api.md#page-a-sessions-model-calls) |

## Next step

- [Monitor](../deploy/monitor.md): Send the Runtime's metrics and every turn's trace to your own tools.
