# The Harness API

A harness runs an agent's loop: it calls the model, runs tools, and reports what happened. The
Runtime keeps everything else: the session's record, its lease and ownership, the gates that
hold every credential, and the settle that ends a turn. The Harness API is the contract between
the two. Our harness (`@nylorun/harness`, harness id `nylorun`) is one implementation; you can
write another, in any language, from this page alone.

This page is the reference, section by section, and then a guide to building one.
[`examples/harness-minimal`](../../examples/harness-minimal/README.md) is a complete harness of about
800 lines that depends only on `ws` and `@nylorun/core/harness-api`.

The Harness API is southbound: from the Runtime down to a loop. It is not a northbound API for
calling vendor agents, and it is not the Runtime API your app uses.

## §0 Where the contract lives

Every message, body and document below has a zod schema in `@nylorun/core/harness-api`, and the
Runtime validates with the same schemas. The package also ships them as one JSON Schema document,
`@nylorun/core/harness-api/schema.json`, with `$defs` for each schema by name and for each
request's `<method>.params` and `<method>.result`. A harness in Python or Go validates against
that file.

## §1 Transport

- A WebSocket to core's harness listener (port 4200 by default), path `/nylorun/harness/v1`.
- Upgrade headers: `Authorization: Bearer <token>` and `Nylorun-Harness-Api: 1`. A wrong path
  is `404`, a missing or unknown token `401`, a missing header `426`, a closed Tenant `503`.
- One JSON text message per frame, at most 64 MiB (`HARNESS_MAX_PAYLOAD`). Frames
  (`FrameSchema`): `{t: "req", id, m, p}`, `{t: "res", id, ok: true, r}`,
  `{t: "res", id, ok: false, e: {code, message}}`, `{t: "msg", m, p}`, `{t: "abort", id}` and
  `{t: "ping"}`. Either end may send requests; ids are per sender.
- Core pings every 30 s and drops a harness it has not heard from for 90 s (the operator's
  `harness.pingMs` and `harness.silenceMs`, [Host tuning](../self-hosting/docker-compose.md#host-tuning)). Its runs
  then end as `connection.lost`, and the next advance offers them again.
- Error codes (`HARNESS_ERROR_CODES`): `run_not_held`, `turn_cancelled`, `ownership_lost`,
  `effect_drift`, `invalid`, `unavailable`, `internal`, `not_found` (an artifact that is not
  there for your run, §4b) and `limit_exceeded` (what you sent passes a Runtime limit of
  `turn.start.limits`, or an artifact limit; the message names the limit and its value).

Which token:

- Our harness uses `NYLORUN_HARNESS_TOKEN`, bound to `nylorun`.
- A harness in a pod sandbox holds no token: it joins (§9). A custom harness runs only this way:
  an agent manifest names it only with a pod runtime and its `image` ([Build your own harness](#build-your-own-harness)).
- `nylorun-operate harness token put <id>` still makes a token bound to another harness id, but
  since protocol 16 a connection with one takes no runs: a custom harness's sessions run in their
  sandbox's pod, and only its host takes them (§2, §9).

## §2 Work: hello, lease, renew, release

- `hello {api: 6, name, version, features}` is the first request.
  - `name` is the harness id: `^[a-z][a-z0-9-]{1,62}$`, and the one the credential is for.
  - `features.sandbox` declares that it serves session sandboxes (§10, optional). A harness declares
    no tools: each tool call names what runs it (§4).
  - The answer is `{api: 6, tenantId, sandbox: {backend}, renewEveryMs}`.
  - Core refuses another `api` and a name that is not the credential's harness.
- `lease {}` waits until core offers a run, then answers `{run: RunGrant, input: TurnStart}`.
  - Core offers a session's runs only to connections of the harness the session pinned when it
    opened: its agent version's `harness.id`, else `nylorun`; a session whose sandbox is a pod has
    its runs offered only to its pod's host.
  - `RunGrant` is `{runId, sessionId, turnId, epoch, token, tokenExpiresAt}`; `token` is the
    run token for the gates (§5).
  - Keep one `lease` waiting for each run you can take.
- `lease.renew {runId}` every `renewEveryMs`. It answers `{ok: true, token?, tokenExpiresAt?}`
  (switch to a new token when one comes) or `{ok: false}` (the run is over: stop it).
- `lease.release {runId, reason}` gives a run back without an output. Reasons: `shutdown`,
  `ownership.lost`, `connection.lost`.

## §3 Input: TurnStart

`TurnStart` (`TurnStartSchema`) carries:

- `type` and `engine`: `turn.start` or `approval.answer`; `agent`. No harness gets a flow's turn:
  the Runtime runs flows itself, in its own process, as tools agents call. The schema still allows
  `engine: "flow"`, which no Runtime of this version sends, and our harness fails one.
- `manifest`: the turn's loop manifest: the `harness` section of the agent manifest version the
  session pinned, in agent manifest v7's shape, with the manifest's `name` as its `id` (or a
  variant a message named). It is flat: the agent's own `instructions`, `tools`, `skills` and
  `mcpServers`. A skill or a server that came from an Agent Plugin carries
  `plugin: {name, version?}`. It carries nothing of the Runtime's: what the model reads and which
  tools it is offered are yours to write, from the facts below. Our engine's helpers are in
  `@nylorun/harness`: `engineToolsFor` (all of it, in our order), `sandboxTools` and
  `sandboxInstructions`, `skillCatalogText`, `skillFolderNote` and `skillTools`, and
  `runSkillTool`.
  - Skills: each skill's `name`, `description` and `files` (path to `sha256:<hex>`). Read a
    file's bytes with `definition.file {runId, sha256, offset?, length?}`, at most
    `limits.chunkBytes` a range. Putting a skill's files in the sandbox is yours too: our engine
    mounts each skill version of the tree read-only at `/skills/<name>@<hash>/` (`skillFolderOf`)
    before each sandbox call (`mountSkills`, `sandboxSkillsOf` and `definitionFileChunks` in
    `@nylorun/harness`); the Runtime mounts nothing, its operator sandbox route included.
  - Inputs and outputs: core writes nothing into the sandbox. Our engine mounts the session's
    inputs (`turn.start.inputs`) read-only at `/workspace/inputs` before a sandbox call
    (`mountInputs`), and its `share_file` writes outputs over the artifact seam (§4b). Since
    protocol 22 it saves no `outputs` folder.
  - Artifacts: reading and saving them is yours to offer, over the artifact seam (§4b).
- `definition` (optional): `{name, version}`, the agent manifest version the session pinned, for
  your records.
- `loop` (optional): the harness section's `loop`, your own settings, which the Runtime passes on
  without reading. Ours reads `plan`, `ask` and `connections`. For an agent that declares the
  Runtime's plugins, in a turn whose `nylorun` server lists them (below), the tools they turn on
  are the Runtime's, `runtime` effects core serves (§4), and ours runs none of them. Otherwise
  ours runs them itself: `plan`: `true` offers the root agent `update_plan`, whose calls it
  claims as `plan.updated` (§4b); and `connections`: `true` offers it `request_connection`
  (`{app, reason}`), a `harness` tool whose first call's outcome is `interaction-required` with
  `interaction: {kind: "response", prompt: "Connect <app>: <reason>", metadata: {kind:
  "connection", app, reason}}`, so the turn pauses on it like any interaction (§7); answered
  with `respond`, the call runs again in the next segment and reads the value
  (`true` or `{connected: true}`: `Connected: <app>`; anything else `Not connected: <app>`).
  Ours also reads `compaction`: `threshold` and `keepTokens`, and `roles.<role>` over
  them for a session opened with that role.
- `role` (optional): the role the session was opened with. The Runtime sends it only to our
  own harness, which picks `loop.compaction.roles.<role>` with it.
- `memory` (`TurnMemorySchema`, optional): present when the version the session runs
  sets `harness.memory`, which the Runtime refuses to publish and to run, so it never sends it.
  `access` (`read_write` or `read_only`, the same in every turn),
  `instructions` (the agent's own, after yours), and `index`: one line per memory, newest first,
  `- <path>` with ` — <description>` from its frontmatter, within the Runtime limits
  `memoryIndexLines` and `memoryIndexBytes` (`truncated` when some were left out). Pin the index
  where the prompt prefix stays cacheable (ours: a user-role entry at the head of the session,
  fresh after a compaction, and again when `refresh` is set: at a turn's first segment, never
  mid-turn, when another session of the Agent or the API wrote its memory since the session's
  last turn started; core sends `refresh` only to ours), and offer a `memory` tool whose calls are `runtime` effects
  (below); offer only `view` for `read_only` and to sub-agents. Ours words it with `memoryTool`
  and `memoryIndexBlock` (`@nylorun/harness/api`), checks each command's parameters before it
  sends a call (`checkMemoryCall`, `@nylorun/core/contracts`; core checks again), and takes a
  call named `memory.<command>` or `memory/<command>` as `memory` with that command.
- `checkpoint` (`HarnessCheckpointSchema`): `sessionId`, `turnId`, `segment`, `manifestHash`,
  `input` and `state`.
  - `input` is the turn's message: a string, `{text, metadata?}`, `{content, metadata?}`, or
    `{kind: "continue"}` for the next segment of a yielded turn.
  - A turn that takes more than one message that waited in the session's queue (protocol 17)
    starts from `{kind: "messages", messages: [...]}`, each one of the shapes a single message
    has, in order. Write each as its own `input` transcript entry (§6).
  - `state` is yours, as your last output left it (§7).
- `outcomes`: the completed outcomes of this segment, with their request hashes. Replay them
  without asking core again.
- `transcript: {cursor}`: read the transcript with `transcript.read {runId}`, which answers
  `{cursor, entries}`. Entries are `TranscriptEntrySchema` (§6).
- `mcp` (`McpFactsSchema`, optional): the session's MCP discovery as this turn sees it, once a
  run recorded it. It is facts, not tools: naming them for the model, and deciding which to
  defer, is yours.
  - `servers`: each server of the agent tree that connected, `{agentId?, name, instructions?,
    tools}`. `agentId` names the agent used as a tool that declares it (absent for the root);
    `instructions` are the server's own, scrubbed and uncut.
  - Each tool is as the server listed it: `name` (its raw name on the server, which you call it
    by), `description?`, `inputSchema`, `outputSchema?` and `annotations?`, plus `enabled` (false
    when the turn's manifest disables it: skip it, since core refuses its calls as
    `tool.disabled`) and `deferred?` (the manifest's setting, a hint; absent, you decide).
  - Name each tool within 64 characters, the ceiling every provider accepts. Our engine's names,
    `server__tool` with a hash suffix when needed, are `mcpToolName` and `mcpToolNames` in
    `@nylorun/harness`, and `mcpToolSet` builds our whole MCP tool list.
  - Absent until the session's MCP servers are discovered: connect them through the Tool Gate
    (§5) and record what they listed with `session.mcp {runId, snapshot?, diagnostics}`
    (`McpSnapshotSchema`, `snapshotSchemaVersion: 2`). The first snapshot recorded wins; the
    answer is `{mcp?}`, the facts this turn runs with.
  - **The `nylorun` server.** The Runtime lists its own tools as a server named `nylorun`, after
    the servers the session discovered, for each agent of the tree that declares the Runtime's
    plugins (`harness.engine.plugins`) and is served one of them: `memory` when the session's
    Agent has a memory (its writes for the root agent with `read_write` access, `view` otherwise),
    and `triggers` for the root agent when `turn.start.agent.triggers` is true; a protocol 19
    Host serves neither. For the root
    agent it also lists `update_plan` (when `turn.start.loop.plan` is `true` and the agent
    declares `nylorun-plan`), `ask` (`loop.ask`) and `request_connection` (`loop.connections`,
    both from `nylorun-interactions`), in a turn whose first segment started on a Runtime that
    serves them: a turn that started before keeps them in the harness that runs it, as a call's
    target is in its request hash. An agent whose own tools name one of them is listed none of
    that name. Its tools are never
    deferred, and its `instructions` are the plugins' text for them. You never connect it and it is
    never in a snapshot: call its tools like any MCP tool, `{kind: "mcp", server: "nylorun",
    tool}`, and core serves each call as it journals the intent (§4). A server you discover is
    never named `nylorun`. Present the tools as you like; ours names them `nylorun__memory`,
    `nylorun__triggers`, `nylorun__update_plan`, `nylorun__ask` and `nylorun__request_connection`.
- `routing`: where tool calls go.
  - `rootManifest`: the session's pinned manifest.
  - `sandbox`: the session's sandbox: `ownerId` and `environmentId` (the sandbox's id, `sbx_…`,
    which a subagent's session shares with its root session), `spec`, the sandbox spec the session pinned when it
    opened (absent without a sandbox), and `environment`, the variables every command gets.
- `agent` (`TurnAgentSchema`, optional): where the session runs, `{id, kind, sandbox?:
  {workspace}}`. Since Harness API 6, `id` is the id of the session's sandbox. `sandbox` is there
  when the session has a pod sandbox (kind `pod`), and `workspace` is the directory its commands
  start in
  (`/workspace`). Offer sandbox tools, and write a note on the sandbox, only then. The version's
  runtime section never reaches you. `selfWake` and `triggers` are never set by a Host older
  than protocol 20.
- `options.fixtureModel`: informational. With the Tenant's fixture model on, the Model Gate
  answers model calls itself, so call it as usual.
- `trace`: optional W3C trace context (`{traceparent, tracestate?}`).
  - Send it as `traceparent` on your gate calls, and as `TRACEPARENT` to processes you start.
  - The Runtime never ingests a harness's spans; send them to your own collector.
- `limits` (`HarnessLimitsSchema`): the Tenant's Runtime limits a harness must respect, when the
  segment started (the Runtime's other limits are its own, and a limit a harness does not know is
  dropped when it parses them). The operator sets them (`PUT /v1/tenant/limits`); keep within
  them, or core refuses what passes one with `limit_exceeded`:
  - `recordEntryBytes`: one entry of the record, as JSON: an `effect.outcome` value, a
    transcript update (§6), a claimed event. Default 960 KiB, its ceiling (S2's 1 MiB record
    less room for the event's envelope).
  - `modelCallBytes`: a Model Gate call's body (default 32 MiB; past it, `400`).
  - `modelFileBytes`: one file the Model Gate sends a model, and the largest a harness should
    show it (default 8 MiB).
  - `toolAnswerBytes`: an MCP tool's answer the Tool Gate keeps (default 8 MiB; past it,
    `mcp.too-large`), and the tool bodies it reads.
  - `harnessStateBytes`: your state (§7), as JSON (default 256 KiB).
  - `chunkBytes`: one `definition.file` range, `artifact.read` answer or `artifact.write` chunk
    (§4b): ask for and send at most this many bytes (default 16 MiB).
  - `folderEntries`: the most files one folder version you write may hold (§4b; a count, not
    bytes; default 10,000).
- `model` (`ModelDescriptorSchema`, optional): the model the Model Gate uses for a call that
  names no `model.id`, as the segment started: `{provider, id, inputs, contextWindow,
  maxOutputTokens, reasoning?}`. `inputs` is what it reads (`text` always, and `image`, `pdf`,
  `office`, `audio`, `video` as its catalog and the operator say), and the window and output
  limit are in tokens. The fixture model is `provider: "fixture"` and reads every input. It is
  absent when the Tenant has no model. Decide from it how each file of the turn
  reaches the model (§5): the Runtime accepts any file a message names, within the artifact size
  limits.

## §4 Record: intent, outcome, hash, effect ids

Every effect is journaled before it runs.

- **`effect.intent {runId, effect, requestHash}`** (`EffectIntentSchema`). Core decides the
  Tenant's tool policy here, for MCP tools: a denied call is answered `completed` with a
  `tool.denied` failure, and a call held for a person is answered `pending`. It answers:
  - `{status: "execute"}`: run it.
  - `{status: "execute", rejoin: true}`: a previous owner left this call running at a gate.
    Send it again with the same key and body to join it or collect its outcome.
  - `{status: "completed", outcome}`: it already ran. Use the outcome.
  - `{status: "pending" | "uncertain"}`: stop the segment with `turn.waiting`.
- **`effect.outcome {runId, effectId, value}`**, or `{..., error}` when you could not learn
  what happened. It answers `completed` with the recorded outcome. A tool call whose fate is
  unknown fails to the model; a model call becomes `uncertain`. A `value` larger than
  `limits.recordEntryBytes` as JSON is refused with `limit_exceeded`, and nothing is recorded:
  core shapes no result, so store the rest with `artifact.write` and report a preview (§5b).

Re-sends:

- Tool calls are delivered at least once. When a gate hop is lost, ask the same intent again.
- An intent for a row still `invoking` is a re-send. Core counts it, up to 3 attempts, and
  answers `execute`, or `completed` with a `tool.interrupted` failure.
- A `sandbox` or `harness` call that a crash interrupted gets `tool.interrupted` at once.

What an intent carries:

- **The effect id** is `<turnId>:<segment>:<kind>:<identity>` (`effectIdOf`). `identity` must
  name the effect stably within the segment, never by call order: a run that starts over must
  ask for the same ids. Core replays to a run only outcomes whose id has its segment's prefix.
- **The request hash** is `effectRequestHash(intent)` over the whole request. For a model
  effect, hash the intent with `input` set to its `ModelCall`, and send the intent without
  `input`. A replay that asks for the same id with another hash is `effect_drift`.
- **`context`** carries the ids the record derives its events from:
  - a model effect needs `invocationId` (the step);
  - a tool effect needs `callId` (the model's tool call id) and `invocationId`, or no
    `tool.completed` is written;
  - a tool effect may name its `stepId`.
- **Kinds:**
  - `model`;
  - `tool` with `toolName`, the name the model called it by (for display only), and `target`,
    what runs it, by identity. Core routes a call by its target, never by its name, and no name
    is reserved. The target is in the request hash, so a replay that names another tool is
    `effect_drift`:
    | `target` | Runs when | Who runs it |
    | --- | --- | --- |
    | `{kind: "mcp", server, tool}` | the call's agent declares `server`, the session discovered `tool` (the server's raw name) on it, and the turn's manifest leaves it enabled | you, through the Tool Gate |
    | `{kind: "http", tool}` | never: HTTP tools are no longer supported. The schema still takes it, for an HTTP tool of a manifest saved before, and core answers it `completed` with a `tool.unavailable` failure saying so | no one |
    | `{kind: "sandbox"}` | the session has a sandbox and `toolName` is one of `bash`, `read`, `write`, `edit`, `grep`, `glob` | you, in the session's sandbox |
    | `{kind: "harness"}` | always: your own process, whose egress gate is its only control | you |
    | `{kind: "runtime", operation: "schedule_wake"}` | the session's version sets `runtime.selfWake` (`turn.start.agent.selfWake`; never on a protocol 19 Host); input `{in \| at, note}` or `{cancel: true}` | core, in the intent's own transaction: answered `completed`, never `execute` |
    | `{kind: "runtime", operation: "memory"}` | the session's version sets `harness.memory` (`turn.start.memory`; never on a protocol 19 Host); input is Anthropic's memory tool's: `command` (`view`, `create`, `str_replace`, `insert`, `delete`, `rename`) and its parameters | core, likewise: a view, or a write versioned to the turn; a missing parameter, a path outside `/memories` or a write that is `read_only` or a sub-agent's (`memory.forbidden`) is a failure with text for the model |
    | `{kind: "runtime", operation: "triggers"}` | the session's version declares `harness.engine.triggers` (`turn.start.agent.triggers`; never on a protocol 19 Host), and the call is the root agent's; input `{command: "list"}`, `{command: "create", id, title?, schedule? (with timezone?) \| at? \| in?, session: "this" \| "own", prompt}` or `{command: "delete", id}` (`TriggerToolInputSchema`) | core, likewise, after the Tenant's tool policy: a rule of `kind: "runtime"` may deny it or hold it (`pending`, the turn pauses) and an approved call is answered `completed` when the turn resumes; a version without the capability is `tool.unavailable`, a sub-agent's call `tool.forbidden`, a create from a turn a trigger started `tool.forbidden` |
    | `{kind: "runtime", operation: "update_plan"}` | the turn's `nylorun` server lists `update_plan` for the call's agent (§3); input `{steps: [{label, state, note?}]}`, the whole plan | core, likewise, after the Tenant's tool policy: it cuts the plan to the limits (at most 20 steps, labels of 120 and notes of 280 characters), records `plan.updated` `{steps}` and answers `Plan updated`; a malformed plan is `plan.invalid_input` and records nothing |
    | `{kind: "runtime", operation: "ask"}` | the turn's `nylorun` server lists `ask` for the call's agent; input `{question, choices?, why?}` | core: no tool policy decides it. It answers `pending`, and the turn pauses on an interaction `{id: <effect id>, kind: "response", prompt: <question>, metadata: {kind: "question", choices?, why?}}` once you end the segment `waiting`; `respond` with that id settles the call, `Answer: <value>`, and the next segment's outcomes hold it. No `question` is `ask.invalid_input` |
    | `{kind: "runtime", operation: "request_connection"}` | the turn's `nylorun` server lists `request_connection` for the call's agent; input `{app, reason}` | core, as `ask`: the interaction's prompt is `Connect <app>: <reason>` and its metadata `{kind: "connection", app, reason}`; `respond` with `true` or `{connected: true}` answers `Connected: <app>`, anything else `Not connected: <app>`. No `app` or `reason` is `connection.invalid_input` |
    A tool of the `nylorun` server, `{kind: "mcp", server: "nylorun", tool}`, is the `runtime`
    operation of the same name: served by core in the intent's own transaction, policed and
    recorded as that operation (`kind: "runtime"`), whichever way you name it. A `nylorun` tool
    the turn's facts don't list for the call's agent is `tool.unknown`, and so is a `runtime`
    call of `update_plan`, `ask` or `request_connection` they don't list.
    Each refusal is answered `completed` with a failure and never runs: an MCP tool the session
    did not discover is `tool.unknown`, one the turn disabled `tool.disabled`, and a call with no
    target, an HTTP tool, or a sandbox the session lacks, `tool.unavailable`. Core runs no tool
    itself but `schedule_wake`, `memory`, `triggers`, `update_plan`, `ask` and `request_connection`: `tool_search` over deferred tools is yours (ours is a `harness` call), and the
    deferred tool's call names its own MCP target. A tool of yours may take any name; a name two
    of the model's tools share is yours to refuse. `skill` (optional) names the skill the call
    ran.
  - The tool policy matches the identity too: a rule's `server` and `tool` are the MCP server and
    its raw tool name, or, for a rule of `kind: "runtime"`,
    the operation core serves (`triggers`). The name you gave the model never matches.
  - `delegation` and `agent` belong to our engine's subagents: `agent` is the one effect of a
    subagent whose body is a flow (`<delegationId>:flow`), which the Runtime answers once the flow
    it runs in a linked session ends.
  - `inputs` (`harness-api/v5.4.json`): the messages steered into the running turn
    (`delivery: "steer"`, Host feature `steer`), asked before a step. Input `{step}`, context
    `{turnId, stepNumber}`, an effect id of the segment such as `…:inputs:step:<n>`. Core takes
    the session's steered messages whose turn request is the running turn's, writes each one's
    `message.user` and one `queue.taken {turnId, queuedMessageIds, step}`, and answers
    `completed` with `{value: {events}}` at once: each message's input as it was sent (a string,
    `{text, metadata?}` or `{content, metadata?}`, as `checkpoint.input` has), in order, or none.
    It journals the answer, empty or not, so a replay takes the same. Write each as an `input`
    transcript entry (§6) after the step's tool results, and give it to the model before the next
    call. Ours asks before every step but a turn's first, for the root agent only. A harness that
    never asks gets none: the turn's end takes them, with the rest of the queue.
- **What the log records of a tool call.** Each one ends in one `tool.completed`, and a row at
  `GET /v1/sessions/{id}/calls/tool`:
  - `kind`: the target's kind;
  - `server`: the MCP server (a call made before HTTP tools were removed: the HTTP tool's URL
    host);
  - `tool`: the target's identity, an MCP tool's raw name (before: an HTTP tool's declared name)
    (`toolName` stays the model's name);
  - `skill`: the skill the intent named, when the agent has it. Our engine names a skill tool's
    and a sandbox call's whose input names its folder, `/skills/<name>@<hash>/`;
  - `plugin`: `{name, version?}`, the Agent Plugin that brought its MCP server or skill.

## §4c What the Runtime observes for you

Everything a harness records through the Harness API becomes the session's **agent record**:
the events a developer reads first, marked `evidence: claimed`. The Runtime adds its
own **Runtime record** beside them (the queue, wakes, the computer, artifacts), and builds each
turn's trace from both: `invoke_agent` for the turn, `chat` for each model call through the gate,
`execute_tool` for each tool call. A harness you write gets the same trace as Nylorun's, with no
instrumentation of its own.

So a harness must not instrument its own model or tool calls with an OpenTelemetry library: every
call would be counted twice. Spans for work the Runtime cannot see, such as a retrieval step inside
the harness, are welcome; parent them on the turn's context from `TurnStart.trace`. See
[Observability](../self-hosting/observability.md).

## §4b Artifacts

A harness reads and writes the artifacts of the run it holds over two requests. The client
helpers `readArtifact`, `openArtifactWrite` and `writeArtifactBytes` in
`@nylorun/core/harness-api` do the chunking.

**Scope.** Everything is the run's session's, never one you name. Agents used as tools share it.

- You may read the session's own artifacts, and the Tenant-wide ones its messages named.
  Another session's, a Tenant-wide one never named, a sandbox's disk versions and a
  missing one are all the same `not_found`, so nothing tells you which exist.
- You may write a new file artifact of the session, or a new version of one of its own file
  artifacts.

**`artifact.read {runId, artifactId, version?, offset?, length?}`** (`ArtifactMetaSchema`):

- It answers `{artifact, offset, base64, eof}`:
  - `artifact` is `{artifactId, kind, name, version, contentType, size, sha256, tenantWide}`, for
    `version` (default the latest);
  - `base64` is the bytes from `offset` (default 0), at most `length`;
  - `eof` says no bytes are left past this chunk.
- `length` defaults to `turn.start.limits.chunkBytes`, and is held to it. `length: 0` asks for
  the metadata alone.
- An `offset` past the end is `invalid`; one at the end answers no bytes and `eof: true`.
- A folder answers its metadata, with no bytes.
- Ask for later chunks with the version the first answer named, since a new one may land.

**`artifact.write`** is an upload in steps, each a request with `op`:

| `op` | Params | Answer |
| --- | --- | --- |
| `begin` | `key`, then `name` (a new artifact) or `artifactId` (a new version); optional `contentType` (default: from the name), `size`, `effectId`, `base64`, `audience` | `{status: "open", uploadId, maxBytes, received: 0}`, or `written` |
| `chunk` | `uploadId`, `offset`, `base64` | `{status: "open", uploadId, maxBytes, received}` |
| `commit` | `uploadId` | `{status: "written", artifact, created}` |
| `abort` | `uploadId` | `{status: "aborted"}` |

- **One chunk** carries at most `turn.start.limits.chunkBytes`; a larger one is
  `limit_exceeded`. A `begin` with `base64` sends the whole body at once and commits it.
- **For the model only.** `audience: "model"` on a new artifact's `begin` stores a file
  only so the model can see it, such as a sandbox image our engine's `read` shows it. Core keeps
  it in the session, readable by id, but never lists it and never hands it back over A2A. Only
  our own engine sends it.
- **Offsets.** Each chunk's `offset` must be `received`. A repeat of the last chunk, whose answer
  you lost, is acknowledged and not taken twice; any other offset is `invalid`.
- **Limits.** `maxBytes` is what the upload may hold when it opens: the file limit, or what is
  left of the Tenant's or the Agent's total. A declared `size` past it, or bytes past it,
  are `limit_exceeded`, with `limitBytes` in the message. The totals are checked again at commit.
- **Idempotency.** `key` makes the write idempotent within the session: a `begin` with a key
  already written answers `{status: "written", created: false}` with that version, and sends
  nothing more. Our harness uses a tool call's effect id as its key.
- **Provenance.** `effectId` names a tool effect of the run's turn, journaled first. The
  artifact's `file.created` (or `file.version_created`) event then carries that call's
  `callId`, which core reads from its journal. Any other effect is `invalid`.
- **Ends.** An upload your run leaves open ends with the run, and nothing of it is stored.
  `abort` ends one now, and answers `aborted` for one already gone.

**Folders.** A `begin` with `kind: "folder"` writes a folder version of the session instead, file
by file:

| `op` | Params | Answer |
| --- | --- | --- |
| `begin` | `kind: "folder"`, `key`, `name`; optional `artifactId` (a new version of that folder of the session) or `sameName: true` (of its newest folder named `name`, made when there is none) | `{status: "open", uploadId, maxBytes, maxFileBytes, maxEntries, received: 0}`, or `written` |
| `file` | `uploadId`, `path` (relative, `/`-separated, no `.` or `..`), `size`, `sha256`; optional `contentType`, `base64` (the whole file, when it fits one chunk) | `{status: "open", …, received}`: the file's bytes received |
| `chunk` | `uploadId`, `sha256` (the file in progress), `offset` (within the file), `base64` | as `file` |
| `commit` | `uploadId` | `{status: "written", artifact, created, unchanged?}`, or `{status: "refused", reason, message, limit}` |

- **Every byte.** Core takes every file's bytes, whether the store holds that content already
  or not, so a hash alone never names content. A file whose bytes do not match its `sha256` is
  `invalid`, and the upload ends.
- **Limits.** `maxEntries` is `limits.folderEntries`, `maxFileBytes` the per-file limit and
  `maxBytes` the most the files may hold together; past one, the `file` request is
  `limit_exceeded`. At commit, the version's new content (after dedupe) must fit the Tenant's and
  the Agent's totals: past one the answer is `refused` with `reason` `tenant_total` or
  `environment_total` (the Agent's), and nothing is stored.
- **Unchanged.** A version whose files are the folder's latest is not added: `written` with
  `created: false` and `unchanged: true` names that version.
- Before protocol 22, our engine's outputs folder wrote one at each completed turn's end, keyed
  `outputs:<turnId>`, and claimed `file.export_skipped` (`{name, reason, message, limit?, path?}`)
  or `file.export_failed` (`{name, message}`) with `event` when it stored nothing. Core still
  accepts both claims.
- Our engine's `update_plan` claims `plan.updated` (`{steps: [{label, state, note?}]}`, the whole
  plan, at most 20 steps, labels of 120 and notes of 280 characters) with `event`, for the run's
  turn, in a turn whose `nylorun` server doesn't list it; when it does, core records it as it
  serves the call (§4).

Errors:

| Code | When |
| --- | --- |
| `not_found` | The artifact is not there for the run, or `artifactId` is not one of the session's file artifacts (or, for a folder, folders) |
| `limit_exceeded` | A chunk past `chunkBytes`; a file or total artifact limit |
| `invalid` | A bad name, path or media type, no name, an offset other than `received`, an unknown `uploadId`, an `effectId` not a tool call of the turn, a file's bytes that do not match its hash |
| `run_not_held`, `turn_cancelled`, `ownership_lost` | As for every run request |

## §5 Gates

The gates run on the gateway, at `NYLORUN_GATES_URL`, and hold every model and tool credential.
A harness never sees one.

- Send `Authorization: Bearer <run token>` and `Idempotency-Key: <effect id>` on every call.
  The gate hands a tool the same key: `_meta["nylorun/idempotency-key"]` on an MCP
  `tools/call`. A tool that must act once checks it.
- A tool call must be journaled first (`effect.intent` answered `execute`), or the gate refuses
  it: `400 key_required` or `409 effect_not_journaled`.
- Gate errors are `{error: {code, message}}` with `GATE_ERROR_CODES`. `409 run_stale` means the
  run is over.

The calls:

- **Model.** `POST /nylorun/v1/model-calls` with `ModelCallBodySchema`:
  `{effectId, invocationId, agent?, call: ModelCall}`. A `ModelCall` carries
  `{prompt, tools, model?, executionId}`, where `executionId` is the session id. `agent`
  (`{id, path}`, revision 3) names the subagent a call is for, as its effects carry it; leave it
  out for the session's own agent. The usage ledger records it when the session's version has
  that subagent; the session's agent, its budgets and its caps still come from the run token.
  - A media part's `reference` names an artifact version (`{artifactId, version}`); the gate
    fetches it under the session's read rule (§4b) and sends it in the provider's own format: an
    image as image input, a PDF, Office document, audio or video as the API's native block.
  - The gate decides nothing about files and writes no text of its own. It refuses, before
    anything is sent and never retried: a text file as a media part, or a kind the model or its
    API does not read (`unsupported_input`; inline text yourself, and tell the model about a file
    it cannot read); a reference it cannot fetch (not the session's, missing, a folder, past
    `limits.modelFileBytes`: `invalid_request`).
  - It adds no output-schema instruction and repairs no JSON: for a structured answer, write the
    instruction yourself and parse the model's text.
  - It answers `200 {outcome}`: a `ModelCandidate` (`output` blocks, `finishReason`, `usage`) or
    a failure `{kind: "failed", code, message, retryable}`.
  - The gate meters every call: one `model_usage` row per effect id, readable with its
    `effectId` at `GET /v1/sessions/{id}/calls/model`.
  - `POST /nylorun/v1/model-calls/{key}/cancel` aborts a call.
- **MCP.** `mcp/connect`, `mcp/list`, `tool-calls` (`ToolCallBodySchema`) and `mcp/close` name
  a server the agent declares, never a URL: `server: {agentId?, serverName}`. A `tool-calls`
  body is `{server, effectId, name, arguments}`, with `name` the tool's raw name on the server,
  `target.tool`. The gate runs it only when the journaled row's target names the same agent,
  server and tool.
- **HTTP tools** are no longer supported. `http-calls` (`HttpCallBodySchema`) still takes its
  body and answers `200 {ok: true, result: {kind: "failed", code: "tool.unavailable", message}}`,
  a failed outcome whose message says so; it makes no request.
- **Answers.** MCP calls answer `200 {ok: true, result}` or `{ok: false, error}`; a tool's
  failure is an answer, not a gate error. `tool-calls/{key}/cancel` aborts one. The gate replaces
  the credential values it sent that an answer echoes with `[redacted]`, and refuses an answer
  past `limits.toolAnswerBytes` (`mcp.too-large`). It shapes
  nothing else: the whole result is yours to fit (§5b). A re-send under the same key returns the
  same bytes.

## §5b Tool results

A tool's answer can be far larger than one record entry. Fitting it is the harness's job.

- **What must fit.** Each `effect.outcome` value, and each transcript entry (§6), is at most
  `limits.recordEntryBytes` as JSON. A step's results are one `tool-results` entry, so they
  share it.
- **Spill the rest.** Store what does not fit as file artifacts with `artifact.write` (§4b),
  with the call's `effectId`, so `file.created` names the call. Report a preview the model
  can act on, and let it read the rest (ours: `read_result`). Ours stores them with
  `audience: "model"`: records, never listed.
- **Key each store by the call.** A crash can run a call again, and the gate answers it with
  the same bytes. A key made from the effect id and the bytes' hash writes nothing new then.
- **Binary parts.** An MCP `image`, `audio` or blob `resource` part is base64 in the answer.
  Store it, and send an image to the model as a file only when `turn.start.model` reads images.
- **Our shaping is reusable.** `@nylorun/harness` exports what our engine does:
  - `shapeToolOutcome(value, ctx)`: one outcome, shaped to a cap;
  - `StepBudget`: one step's budget, `stepBudgetBytes` (256 KiB) held under
    `recordEntryBytes` less `entryEnvelopeBytes` (4 KiB). Each MCP result gets at most
    `resultInlineBytes` (32 KiB), and a result once the budget is spent a 512-byte stub naming its
    artifact;
  - `spillKey(effectId, index | "whole", bytes)`: the store's key;
  - `DEFAULT_TOOL_RESULT_CONFIG` and `ToolResultConfig`.
- **What our engine sends the model.** Text or JSON past the cap becomes `{truncated: true,
  artifactId, size, preview}`, the first 4 KiB and the last 1 KiB. A store refusal keeps the
  preview, with `dropped` saying why. A result that still cannot fit fails as
  `tool.result-too-large`.

## §6 Transcript

The session's transcript is shared by every turn. A segment reads it once and reports its edits
as `TranscriptUpdate`s, `{keep, entries, length}`, made with
`transcriptUpdates(before, after, limits.recordEntryBytes)`: an edit fills each event up to the
record entry limit, and an entry larger than it is an event of its own, which core refuses.
Entries are one of five kinds (`TranscriptEntrySchema`):

- `input`: the turn's input event, one per message for a turn that takes several (§3);
- `candidate`: the model's answer, by `stepId`;
- `tool-results`: the step's tool results;
- `final`: the turn's output;
- `compaction`: a summary that replaced the older part. It is always first.

History, `transcript.read` and the next turn's cursor fold these edits, so write these kinds
only.

**Compaction is an edit you mark** (protocol 15). Core never parses your entries to find one:

- send each model call that writes a summary with `purpose: "summary"` on its intent; core
  records no `message.assistant` for it;
- mark the edit that replaced the history `kind: "compaction"`, with `compaction: {trigger,
  tokensBefore, tokensAfter, summaryEffectIds}` (`CompactionFactsSchema`; `transcriptUpdates(before,
  after, recordEntryBytes, compaction)` puts it on the edit's first event). `summaryEffectIds` are the
  completed summary calls of this turn that wrote it, in order;
- core checks those calls (a call that is not one is `invalid`, and the turn fails) and writes one
  `context.compacted` with your facts and the last call's step and timing.

## §7 Output

End each segment with one output request (`TurnOutputSchema`):

| Status | Method | Meaning |
| --- | --- | --- |
| `completed` | `turn.completed` | The turn is done; `output` is its result. |
| `failed` | `turn.failed` | With `error: {code, message}`, or `thrown` for a loop that threw. |
| `cancelled` | `turn.failed` | Report this after a cancel. |
| `waiting` | `turn.waiting` | An effect is `pending`: core waits for it. |
| `uncertain` | `turn.waiting` | An effect is `uncertain`. |
| `yielded` | `checkpoint` | The turn goes on in a new segment: same turn, next segment. |
| `paused` | `turn.paused` | Our engine only, in v5. |

The output also carries:

- `state`: what you want back next segment. It is stored as you send it and never read.
  - A custom harness's state is at most `limits.harnessStateBytes` (256 KiB by default), or the
    turn fails (`limit_exceeded`).
  - Return some state on every segment.
- `transcript`: your edits (§6).
- `effectIds`: the effects a waiting segment waits on. When they are calls the tool policy holds,
  core pauses the turn with one `approval` interaction per call, whose id is the effect id. An
  MCP call's interaction names its `server` and `tool` (`Approve <server> / <tool>?`), and
  `toolName` stays the model's name. Once
  a person answers, a new segment replays: an approved call's intent answers `execute`, a denied
  one's `completed` with `tool.denied`. A harness needs nothing more for approvals.

The answer is `{cursor}`: the transcript's new cursor, for your cache.

## §8 Cancel and abort

- Core sends `cancel {runId, reason, message?}` as a message, with `reason` one of `cancel`,
  `shutdown`, `deadline` and `ownership.lost`.
- On `cancel` and `deadline`: stop, cancel the gate calls you started (their `cancel` routes),
  and report `turn.failed` with status `cancelled`.
- On `shutdown` or `ownership.lost`: send `lease.release`. Another owner replays the segment
  from its journal.
- `{t: "abort", id}` cancels one request in flight.

## §9 Pod host

A harness in a pod sandbox is the pod: a pod sandbox whose session's agent version's `harness.id` is not
ours runs its `runtime.image`'s own entrypoint, with nothing of ours copied in.

The pod's environment:

| Variable | What it is |
| --- | --- |
| `NYLORUN_SANDBOX_ID` | The sandbox to join as |
| `NYLORUN_POD_UID` | The pod's UID |
| `NYLORUN_SANDBOX_JOIN_FILE` | The mounted join token; read it afresh at each join |
| `NYLORUN_HARNESS_URL` | `http://host:port`, without the path |
| `NYLORUN_GATES_URL` | The gates |
| `NYLORUN_EGRESS_PROXY` | The egress proxy every command must use |
| `HOME` | `/harness/home` |

How it joins and stays joined:

1. `POST /nylorun/harness/v1/host/join` with `{sandboxId, podUid, joinToken, volumeId?}`
   (`HostJoinRequestSchema`). Keep `volumeId` on the volume (`/harness/volume-id`), so a volume
   recreated empty is told apart.
2. The answer (`HostJoinAnswerSchema`) is `{hostToken, egressToken, sandboxId, epoch,
   expiresAt, caCertificate}`. On a new disk, a join also carries the sandbox's `setup`:
   its input files and setup commands. Our engine runs them before it takes turns, and a custom
   harness runs them itself or ignores them. `seeded: true` means the disk starts from a disk
   version, so there is no setup to run.
3. Connect with the host token as the WebSocket bearer. Say `hello` with the sandbox's harness id
   (its agent version's `harness.id`); any other is refused.
4. Every 5 minutes, `POST .../host/renew` with the host token as bearer. Join again when a
   renewal is refused.

Every command the harness starts uses the egress proxy, with the egress token as its password
and the CA certificate added to its trust bundle. The workload runs as uid 1000, on a read-only
root, with `/workspace`, `/harness`, `/tmp` and `/skills` writable.

## §9b Computers (Harness API 5.6)

On an Agent Substrate cluster installed with the Runtime's Helm chart (`charts/nylorun-runtime`),
a session's pod sandbox is a **computer**: an actor whose engine runs no loop. Its
sessions' runs go to a harness like any other, with `routing.sandbox.computer: true`, and the
harness drives the computer:

1. `computer.open` with `{runId, environmentId}` (the run's `routing.sandbox.environmentId`).
   Core wakes the computer if it sleeps, waits until it answers, writes a disk version it starts
   from, runs the sandbox's setup on a new disk, and answers `{url, ticket, expiresAt}`: the sandbox
   gateway's URL for this computer, a ticket for it, and when the ticket expires (ms since the
   epoch). Open it again a minute before then, or after a `401`.
2. Every request to the computer carries `x-nylorun-ticket: <ticket>`:

   | Route | |
   | --- | --- |
   | `POST {url}/v1/exec` | `{id, command, cwd, timeoutMs, env?, waitMs?}`: starts command `id`, or joins it while it runs; answers within `waitMs` (at most 50 s) `{state: "running"}`, `{state: "done", result: {exitCode, stdout, stderr, killed, timedOut}}` or `{state: "failed", message}` |
   | `POST {url}/v1/exec/{id}/attach` | `{waitMs?}`: the same answer again; `404` for a command the computer doesn't know (lost with a restart from a snapshot) |
   | `POST {url}/v1/exec/{id}/cancel` | Kills its process group |
   | `GET {url}/v1/files?path=&maxBytes=` | The file's bytes; `404` missing, `413` larger than `maxBytes` |
   | `PUT {url}/v1/files?path=` | Writes the body; the parent directory must exist |
   | `GET {url}/v1/list?dir=&maxEntries=` | `{entries: [{path, size}], truncated}` |
   | `GET {url}/v1/info` | `{workspace, diskRoots}` |
   | `POST {url}/v1/disk` | Core's own (disk versions: snapshot, restore, seed): one operation on the computer's disk, its `/workspace` and `/harness`, by paths `workspace/…` and `harness/…`. `{list: {maxEntries}}`, `{read: {path, offset, length}}`, `{clear: true}` or `{put: [{path, type, mode?, mtimeMs?, base64?, append?, target?}]}`; answers `{kind: "listed", entries, truncated}`, `{kind: "read", base64, eof}`, `{kind: "missing"}` or `{kind: "done"}`. `400 invalid_request` for a path that leaves its root or names the engine's own files |

   Send a dropped request again with the same `id`: after a drain the computer runs on another
   worker, its commands moved with it. A `502 computer_unreachable` from the gateway is worth
   sending again.
3. Before each request, `computer.current` with `{runId, environmentId}` (Harness API 5.7)
   answers `{url}`: the gateway's URL for the computer as it is now, read without waking it. A
   restore, a reset or a lost volume's recovery gives the computer a new volume and a new URL
   (its sandbox name moves from `…-g0` to `…-g1`), while the last one may still answer for a
   while. When the URL is not the one `computer.open` answered, open it again and send the
   request there. A command started on the last computer is unknown to the new one (`404` on its
   attach). A core older than 5.7 answers `invalid` (`Unknown request computer.current`): keep
   the access until its ticket is renewed.

Our engine does this through its `computer` sandbox backend; the tools are unchanged.

## §10 Sandbox (optional)

A harness that declares `features.sandbox` serves session sandboxes: core sends it
`sandbox.read`, `sandbox.write`, `sandbox.exec`, `sandbox.report`, `sandbox.sweep` (answered
`{sandboxes}`) and `sandbox.remove`.

- A pod's host serves its own pod.
- A session's sandbox off a pod is served by its own harness, if that harness declared the
  feature: our harness's sandboxes are never a custom harness's files. Sweeps and removes go
  to ours.
- Without the feature, core answers the session sandbox routes `503 sandbox_unavailable`, and
  turns still run.
- `sandbox.read` carries a sandbox tool call or a disk operation only: core lists and reads no
  sandbox files of its own (no outputs export, protocol 15).

## §11 Versioning

There are three numbers:

- the transport (path and header): 1;
- the messages: `HARNESS_API_VERSION`, 6;
- the Runtime protocol, which only the Runtime and Management APIs carry.

v6's schemas are strict; a change to a message is a new version, or an optional field a v6
harness may ignore (a revision). Core speaks one version: a harness that says `api: 5` is
refused. Its JSON Schema document is `harness-api/v6.3.json`.

Revision 1 (protocol 22, session files) added optional fields only: `turn.start.inputs`, the
session's inputs (each `{artifactId, version, name, path, contentType, size, sha256}`, `path`
under `/workspace/inputs`, unique in the session), and `path` and `title` on `artifact.write`'s
`begin` for a file. A `begin` with neither `audience` nor `artifactId` is a share: it versions the
session's output of the same `path` (or, without one, of the same name). A v6.0 harness that
sends and reads neither is unchanged.

Revision 2 (Host feature `subagent-model`) added `turn.start.agentModels`, sent only to the
Runtime's own harness: the models of the subagents that name their own and that the Tenant can use
now, by path (`<agent id>/<subagent id>`), each a `ModelDescriptorSchema`. A subagent's model calls
name theirs as `model.id` (`<provider>/<model>`); the Model Gate takes such an id only when the
session's version names it for one of its subagents, and otherwise calls the session's model.

What v6 changed (protocol 21, sessions own their sandboxes):

- `hello.features.sandbox` replaced `features.workspace`, and the requests `sandbox.read`,
  `sandbox.write`, `sandbox.exec`, `sandbox.report`, `sandbox.sweep` and `sandbox.remove`
  replaced `workspace.*`; `sandbox.sweep` answers `{sandboxes}` (§10);
- `turn.start.agent.id` and `routing.sandbox.environmentId` carry the id of the session's
  sandbox, which a subagent's or a flow's session shares with its root session (§3).

v5's history follows.

Protocol 17 added one input shape within v5: `checkpoint.input` `{kind: "messages"}` (§3). One
claim came within v5 too: `plan.updated` (§4b), which core accepts and no v5 harness must make;
the JSON Schema document that has it is published as `harness-api/v5.1.json`. Engine features by declaration (`agent-folder/2`) added the
claim `engine.diagnostic` and made `turn.start.memory.index` optional (absent for a version that
sets `harness.memory.index: false`), and one optional field came with it, `turn.start.memory.refresh`
(§3), which core sends only to Nylorun's own harness (`nylorun`, always the Runtime's own version),
so no other v5 harness sees it; all within v5: `harness-api/v5.2.json`. Agent triggers added the `runtime`
operation `triggers` and `turn.start.agent.triggers` (`true` when the session's version declares
`harness.engine.triggers`: offer the root agent a tool whose calls name that target, or none), which
a v5 harness may ignore: it offers no tool, and core receives no such call: `harness-api/v5.3.json`. Steering added the effect kind `inputs` (§4): a v5 harness that never asks for it is unchanged, and its turn's steered messages start the next turn: `harness-api/v5.4.json`. Model-only artifacts added `audience: "model"` to `artifact.write`'s `begin` (§4b), which core accepts and only our own engine sends: `harness-api/v5.5.json`. Computers added `routing.sandbox.computer` and the request `computer.open` (§9b), which a v5 harness never sees unless the Tenant's pod Agents are computers: `harness-api/v5.6.json`. The request `computer.current` (§9b), which only a harness that drives computers sends, came with `harness-api/v5.7.json`. `turn.start.role`, the session's role, which the Runtime sends only to our own harness, came with `harness-api/v5.8.json`. The request `tenants`, which our harness sends to learn the hosted Tenants it connects to as well, and the join's `tenantId`, came with `harness-api/v5.9.json`. The `runtime` operations `update_plan`, `ask` and `request_connection` (§4), which core serves only in a turn whose `nylorun` server lists them, so a v5 harness that calls none of them is unchanged, came with `harness-api/v5.10.json`. Protocol 20 renamed the claims `environment.state` (now `sandbox.starting`, `sandbox.running` or `sandbox.stopped`, by its `state`), `environment.exec` (`sandbox.command_completed`) and `artifact.export.skipped` and `artifact.export.failed` (`file.export_skipped`, `file.export_failed`); core still accepts the old names and records them under the new ones, so a v5 harness that sends them is unchanged: `harness-api/v5.11.json`. Session upgrades added `turn.start.compact` (`agent_changed`), which the Runtime sends only to our own harness on the first turn after a session moved to another version of its agent, and the compaction trigger `agent_changed`: `harness-api/v5.12.json`.
The Runtime's plugins (`agent-folder/3`) changed no message: `turn.start.loop` may carry `ask: true` (offer the root agent a
question tool whose first call is `interaction-required`, kind `response`, metadata
`{kind: "question", choices?, why?}`, shown over A2A as a question), and a manifest's
`harness.engine.plugins` names the Runtime's plugins the agent declares. A v5 harness may ignore
both; one that presents the plugins' tools under other names (`nylorun__<tool>`) sends each call's
effect with the tool's own name as `toolName` and its usual target. The `nylorun` server in
`turn.start.mcp` and the `session.mcp` answer (§3) changed no message either: its facts have the
schema every server's have, and a call of one of its tools is an MCP target core serves itself.
A harness that ignores the server is unchanged.

Protocol 19 (agents and sessions) changed no message of Harness API 5:
`turn.start.agent.id` and `routing.sandbox.environmentId` carried the id of the place the
session's sandbox lived, `turn.start.definition` names the agent version the session pinned when it opened
(it never moves to another), and `turn.start.memory`, `turn.start.agent.selfWake` and
`turn.start.agent.triggers` are never set.

What v5 changed (protocol 16, agents from one manifest):

- `turn.start.agent {id, kind, sandbox?}`, the Agent the session runs on, replaced
  `turn.start.environment` (§3); `routing.sandbox.environmentId` is the Agent's id;
- `turn.start.definition {name, version}` names the agent manifest version the session pinned,
  and `turn.start.loop` carries the harness section's `loop`, unread by the Runtime (§3);
- `manifest` is that version's harness section in v7's shape, with the manifest's name as its
  `id`;
- the harness a session pins is its Agent's manifest's `harness.id`; a custom harness runs from
  its pod's image only (§9).

What v4 changed (protocol 15, the harness boundary):

- the artifact seam: `artifact.read` and `artifact.write` (§4b), and the error code `not_found`;
- the manifest has no `runtime` block: the harness writes the model's instructions and defines
  its tools from the facts in `turn.start` (§3): `environment`, `routing.sandbox.spec` and the
  agent's `skills`. Core runs neither the artifact tools nor the skill tools; ours run in our
  harness, over the artifact seam and `definition.file`;
- a tool call names its `target` and may name its `skill` (§4): core routes by the target's
  kind, and a call without one runs nothing. `hello.features.tools` is gone, and no tool name is
  reserved;
- `turn.start.model` (§3), and files are the harness's to show: the Model Gate only fetches and
  translates, refusing what the provider cannot take (`unsupported_input`), and `ModelCall` has no
  `outputSchema` (§5);
- the MCP surface: `turn.start.mcp` (raw facts, with `enabled` and a `deferred` hint) replaced
  `sessionTools` and `routing.mcpSnapshot`, `session.mcp` answers `{mcp?}`, and the snapshot is
  `snapshotSchemaVersion: 2` with raw names (§3). The harness names, defers and searches MCP
  tools; core runs no `tool_search`, and the target kind `platform` is gone;
- a tool call's target is its identity, `{kind: "mcp", server, tool}` or `{kind: "http", tool}`,
  in the request hash; the record refuses an undiscovered MCP tool as `tool.unknown`; the tool
  policy and approvals key on the identity; tool rows and `tool.completed` carry `tool` (§4);
- tool results are the harness's to fit: core shapes nothing and refuses an outcome past
  `recordEntryBytes`; spill with `artifact.write` (§5b);
- sandbox file conventions are the harness's: core mounts no skill folder and exports no outputs.
  `artifact.write` gained a folder mode (`kind: "folder"`, `file`, `refused`, `unchanged`) and
  `limits.folderEntries`; `file.export_skipped` and `file.export_failed` are claims;
  the sandbox read request's listing and bytes calls are gone (§4b, §10);
- compaction is an explicit transcript edit (`kind: "compaction"`) naming its summary calls,
  which say `purpose: "summary"`; `context.compacted` has no `partial` (§6);
- our in-process harness reaches what a remote one does: the Model Gate for every model call,
  the Tool Gate for every MCP server, `definition.file` for skill bytes.

v3 renamed `hello.capabilities` to `features`, removed `capabilityId` from effects, gate calls and
MCP records, and gave the harness flat manifests (protocol 13); `definition.file`'s
`offset`/`length` and `turn.start.limits` came within it. The next version adds a window of
supported versions (N and N−1).

What a custom harness cannot do in v6:

- pause the turn itself (the tool policy's approvals work without it, §7);
- run flows (the Runtime runs every flow itself, as a tool an agent calls);
- receive another harness's sandbox requests.

## Build your own harness

1. **Start from the example.** Copy
   [`examples/harness-minimal`](../../examples/harness-minimal/README.md). It shows each section
   above in one loop: hello, lease, read the transcript, call the Model Gate, run `bash`, and
   journal every effect before running it.
2. **Ship it as a pod image.** Build the harness into the image your agents' tools need (uid
   1000, read-only root, `HOME=/harness/home`) and push it where the cluster pulls from. Publish
   an agent whose harness section names it, with a pod runtime of that image, and open sessions
   on it:

   ```json
   {
     "manifestSchemaVersion": 8,
     "name": "minimal-box",
     "harness": { "id": "minimal", "instructions": ["Answer briefly."] },
     "runtime": { "kind": "pod", "image": "<your image>" }
   }
   ```

   `PUT /v1/agents/minimal-box`, then `PUT /v1/sessions/{id}` with `{"agent": "minimal-box"}`
   (each session gets its own sandbox, or `from: {session, version}` to start from another's disk).
   A custom harness off a pod, or without an
   `image`, is `422 manifest_inconsistent`. Sessions of other agents keep running ours.
3. **Check it.** On a Tenant for testing, turn on the fixture model
   (`PUT /v1/tenant/config/seed {fixtureModel: true}`, a management key) and send scripted turns:
   `fixture:text` answers `fixture ok`, and `fixture:tool bash {"command":"echo hi"}` calls
   `bash` once. Then read what the Runtime recorded: the turn ends `turn.completed` with
   `source: {kind: "harness", id: "minimal"}`, `GET /v1/sessions/{id}/calls/model` has one
   metered call per model answer, and `GET /v1/sessions/{id}/calls/tool` has one journaled call
   per command.
4. **Move it to a new version.** A session keeps its version, and so its harness, for life: to
   change the harness or its image, publish a new version and open new sessions on it. A subagent's
   session runs on its root session's sandbox, so both need the same harness (`409 sandbox_mismatch`).
5. **Restrict where harnesses run.** The Tenant's placement
   (`PUT /v1/tenant/sandbox {placement}`) maps harness ids to hosts. `"*": {hosts: []}`
   refuses any harness it does not name.

The log marks what a harness reported: its events say `source: {kind: "harness", id}`, its
`runId` and evidence `claimed`. The gate's usage row, keyed by the same effect id, is the
measured record of each model call.
