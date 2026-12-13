# Harness API

The contract between the Runtime and a harness, and where each part of it is specified.

A harness runs an agent's loop: it calls the model, runs tools, and reports what happened. The
Runtime keeps everything else: the session's record, its lease and ownership, the gates that hold
every credential, and the settle that ends a turn. The Harness API is the contract between the
two. Our harness (`@nylorun/harness`, harness id `nylorun`) is one implementation; you can write
another, in any language.

The full contract is [The Harness API](../reference/harness-api.md), section by section. This
page is a map of it. [Bring your own harness](harness.md) shows how to ship and check one, and
[`examples/harness-minimal`](https://github.com/nylorun/agents/tree/main/examples/harness-minimal)
is a complete harness in TypeScript that depends only on `ws` and `@nylorun/core/harness-api`.

The Harness API is southbound: from the Runtime down to a loop. It is not the Runtime API your
app uses.

## Versions and schemas

| Number                         | Value                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| Transport (path and header)    | 1: path `/nylorun/harness/v1`, header `Nylorun-Harness-Api: 1`                          |
| Messages (`HARNESS_API_VERSION`) | 5: `hello { api: 5 }`; core refuses any other                                         |
| Runtime protocol               | 21, carried only by the Runtime and Management APIs, never by the Harness API          |

Every message, body and document has a zod schema in `@nylorun/core/harness-api`, and the Runtime
validates with the same schemas. The package also ships them as one JSON Schema document,
`@nylorun/core/harness-api/schema.json`, whose `$id` is
`https://docs.nylorun.com/schemas/harness-api/v6.0.json`. A harness in Python or Go validates
against that file. The package exports the harness id rule too: `HARNESS_ID_PATTERN`
(`/^[a-z][a-z0-9-]{1,62}$/`), `isHarnessId(value)`, and `DEFAULT_HARNESS` (`"nylorun"`, the
harness of a session whose agent version names no other).

## A turn, step by step

1. **Join and connect.** A custom harness runs as the host of a session's sandbox pod: it exchanges the
   join token mounted in the pod for a host token, then opens a WebSocket to core with it. See
   [§9 Pod host](../reference/harness-api.md#9-pod-host) and
   [§1 Transport](../reference/harness-api.md#1-transport).
2. **Say hello and lease.** `hello { api: 6, name, version, features }`, then one `lease` per run
   you can take; renew each lease every `renewEveryMs`. See
   [§2 Work](../reference/harness-api.md#2-work-hello-lease-renew-release).
3. **Read the turn.** The lease answers the run grant and `TurnStart`: the turn's manifest (the
   agent version's harness section), the facts to write the model's prompt and tools from, the
   checkpoint, the MCP facts, the limits and the model. Read the transcript with
   `transcript.read`. See [§3 Input](../reference/harness-api.md#3-input-turnstart).
4. **Journal, then run.** Every model and tool call is an effect: `effect.intent` before it runs,
   `effect.outcome` after. Each tool call names its `target`, what runs it. See
   [§4 Record](../reference/harness-api.md#4-record-intent-outcome-hash-effect-ids).
5. **Call through the gates.** Model calls go to the Model Gate and MCP calls to the Tool Gate,
   with the run token and the effect id as `Idempotency-Key`; the harness never holds a
   credential. See [§5 Gates](../reference/harness-api.md#5-gates).
6. **Fit what you record.** Shape tool results to the record's entry limit and store the rest as
   artifacts. See [§5b Tool results](../reference/harness-api.md#5b-tool-results) and
   [§4b Artifacts](../reference/harness-api.md#4b-artifacts).
7. **End the segment.** Report your transcript edits and end with one output: completed, failed,
   waiting or yielded. See [§6 Transcript](../reference/harness-api.md#6-transcript) and
   [§7 Output](../reference/harness-api.md#7-output).
8. **Stop when told.** On `cancel`, stop and report `cancelled`; on a shutdown, give the run back.
   See [§8 Cancel and abort](../reference/harness-api.md#8-cancel-and-abort).

The Runtime builds each turn's trace from what you journal, so a harness does not instrument its
own model or tool calls ([§4c](../reference/harness-api.md#4c-what-the-runtime-observes-for-you)).
Serving sessions' sandbox files is optional
([§10](../reference/harness-api.md#10-sandbox-optional)).

## Agents, sessions and sandboxes

Each session owns its sandbox (protocol 21). In Harness API 6:

* `turn.start.agent.id` and `routing.sandbox.environmentId` carry the id of the session's
  sandbox (`sbx_…`); a subagent's turn carries the id of the sandbox it runs on, its root
  session's.
* A harness that serves sandboxes declares `features.sandbox` in `hello`, and core sends it
  `sandbox.read`, `sandbox.write`, `sandbox.exec`, `sandbox.report`, `sandbox.sweep` and
  `sandbox.remove`. Harness API 5 named them `workspace`; a `hello` naming `api: 5` is refused.
* `turn.start.definition { name, version }` names the agent version the turn runs. A session moves
  to another version only when asked (`PUT /v1/sessions/{id}/agent`), at its next turn.
* `turn.start.memory`, `turn.start.agent.selfWake` and `turn.start.agent.triggers` are never set:
  memory, triggers and wakes are not in this release.
* No harness gets a flow's turn: the Runtime runs every flow itself, as a tool an agent calls. The
  schema still allows `engine: "flow"`, which no Runtime of this version sends.

## What a custom harness cannot do

* Pause a turn itself. The tool policy's approvals work without it.
* Run flows.
* Receive another harness's sandbox requests.

## Next step

Read [The Harness API](../reference/harness-api.md), then follow
[Bring your own harness](harness.md#tools-of-your-own) to build and check one.
