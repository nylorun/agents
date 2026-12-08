# Flows

Compose agents into fixed stages, and let an agent call the whole flow as a tool.

A flow runs stages, not a model loop: its stages decide what runs next. Stages
run agents and nested flows. A flow is data, so it runs no code of yours.

In the Runtime, a flow runs only as a tool an agent calls. Add the flow to an
agent with `.subagents()`, as you add any [subagent](subagents.md): the agent's
model calls it with `{ task }`, the Runtime runs the flow in a session of its
own, linked to the call, and the flow's output is the tool's result. An agent
whose own body is a flow is refused at publish (`400 manifest_is_flow`).

<!-- doc-test: typescript -->
```ts
import { Agent, createClient } from "@nylorun/agents";
import { z } from "zod";

const researcher = Agent({ id: "researcher", description: "Gathers concise findings." })
  .instructions("Research the topic you are given. Return { findings }.")
  .output(z.object({ findings: z.string() }));

const analyst = Agent({ id: "analyst", description: "Summarizes findings." })
  .instructions("Turn the findings into one paragraph. Return { summary }.")
  .output(z.object({ summary: z.string() }));

// The flow: research, then summarize.
const researchReport = Agent({
  id: "research-report",
  description: "Researches a topic and summarizes the findings. Give it the topic as the task.",
}).pipe(researcher, analyst);

// The agent that calls it.
export const report = Agent({ id: "report", description: "Writes short research reports." })
  .instructions("Pass the topic the person asks about to research-report as the task, then reply with the summary it returns.")
  .subagents(researchReport);

const client = await createClient();
await client.agents.publish({ agent: report });
const session = await client.createSession({ agent: "report", message: "Solid-state batteries" });
```

The flow is part of the calling agent's manifest, so one publish of the agent
publishes the flow and every agent in it. Give the flow a `description`: the
agent's model reads it to decide when to call the flow.

## Stages

| Stage                                          | Behavior                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [`.pipe(a, b, …)`](pipe.md)                    | Runs agents, nested flows or `flow()`s in order; each output is the next input            |
| [`.switch({ ...cases, default? })`](switch.md) | Runs the case the previous output names: a string, or its `route` field                   |
| [`.parallel(branches)`](parallel.md)           | Runs named branches at once on the same input; output is keyed by branch                  |
| [`.map(each)`](map.md)                         | Runs `each` once per item of the previous output: an array, or its `items`                |
| [`.loop(body, { verify, max })`](loop.md)      | Runs, asks a verifier agent, and retries with the feedback until it passes, at most `max` times |

Every stage but `.pipe()` takes `{ id }` to name it; `.loop()` takes it beside
`verify` and `max`. In `.pipe()`, rename a child with `.withId()`.

A flow runs no model loop, so methods such as `.instructions()` and `.tools()`
are not on it (`flow.no-model`). An agent is driven by a model loop or by a
flow, never both; mixing them fails the build (`agent.mixed-body`). Put the
model loop in an agent and add it as a stage.

## Data between stages

The first stage gets the flow's input: the `task` the calling agent passed, a
string. Every later stage gets the previous stage's output. Nothing reshapes
data between stages, so each agent returns, through its `.output()` schema,
what the next stage needs. An agent after the first stage also sees the flow's
input, as the original request, before its own input.

Types flow from each stage's `.output()` schema to the next stage and to the
flow's output.

## HTTP stages

A flow has no HTTP stages: HTTP tools are no longer supported
(`400 http_tools_removed`). Make the stage an agent whose
[MCP server](mcp.md) has the tool, tell it to call the tool with its input,
and give it an `.output()` schema for what the next stage needs.

## Sequences with `flow()`

A case, branch, map item or loop body is often more than one stage. Build it
with `flow()`, which has the same stage methods and no id:

```ts
import { Agent, flow } from "@nylorun/agents";

const handleTicket = Agent({ id: "handle-ticket", description: "Triages a ticket and handles it. Give it the ticket as the task." })
  .pipe(triage)
  .switch({
    bug: flow().pipe(fixer, tester),
    default: general,
  });
```

## Sessions and ids

The flow runs in a session of its own, a fresh one for each call, in the
calling session's [workspace](../run/workspaces.md). Each agent in the flow
runs in its own session too, linked from the flow's session, in the same
workspace, and named by the agent:

* its id, or the id you give it: `.pipe(writer.withId("final-writer"))`
* with `[i]` for each Map item it runs in: `implementer[0]`, `implementer[1]`
* under a nested flow's id: `review/reader`

Control stages add nothing, so wrapping a stage in a Loop or moving it out of a
Switch keeps its session and transcript. An agent may appear once per flow,
even in different Switch cases; use it again under a new id
(`flow.duplicate-leaf`): `.parallel({ a: reviewer, b: reviewer.withId("reviewer-b") })`.

## Nest flows

A flow can be a stage of another flow:

```ts
const review = Agent({ id: "review", description: "Reads the change, then checks it." }).pipe(reader, checker);

const ship = Agent({ id: "ship", description: "Writes, reviews and describes a change. Give it the change as the task." })
  .pipe(coder, review, prWriter);
```

A nested flow runs in the parent flow's session. Its input is what its stage
received.

## Input and output

```ts
const issueDesk = Agent({ id: "issue-desk", description: "Handles one GitHub issue. Give it the issue's URL as the task." })
  .input(z.string())
  .output(z.object({ url: z.string() }))
  .pipe(triage);
```

* `.input(schema)` types the flow's input, which the first stage receives. A
  flow is called with a string task, so its input schema must accept a string
  (`delegation.input` otherwise).
* `.output(schema)` types the flow's output, the tool result the calling agent
  gets.

## Where a flow runs

* A flow's agents share the calling session's workspace: its sandbox, its
  `/workspace` disk and its vault's secrets.
* A flow whose agents carry skills needs a sandbox: publish the calling agent
  with a runtime of kind `pod`.
* The Runtime runs a flow itself, in its own process, never in a harness. Each
  agent stage runs in a session of its own, as above.
* How many items a Map fans out to, how many iterations a Loop runs, and how
  many effects one flow turn runs at once are the Tenant's Runtime limits
  `flowMapItems` (1,000), `flowLoopIterations` (100) and `flowConcurrency` (8).
  See [Runtime limits](../run/limits.md).

## Watch and approve

The calling session records a `flow.stage_session_opened` event with the flow session's id,
and the flow's session records each stage (`node.*` events) and each loop
attempt (`loop.*`). `session.observe({ follow: true })` on the flow's session
merges the linked agent sessions' events. In Studio, the flow session's
**Events** tab adds a **Progress** view, the flow's tree with each stage's
live status, and an **Iterations** view of its loops. See
[Studio](../run/studio.md).

When the Tenant's [tool policy](../run/tool-policy.md) holds a call of one of
the flow's agents, that agent's session pauses, and so does the flow's turn.
`session.pending()` on the flow's session lists the held call with the
`sessionId` that owns it, and the approval goes to that session. See
[Pauses and control](../run/control.md).

A failed flow is a failed tool result for the calling agent. Cancelling the
calling turn cancels the flow.

## As a folder

In an agent's files, a flow is one of its subagents: the folder
`agents/<id>/`, with a `flow.json` and the flow's own `agents/`. The flow's
`AGENT.md` has frontmatter only (no body, `flow_body`), and may set
`inputSchema`. A folder with `flow.json` at its root publishes as a flow, which
the Runtime refuses (`manifest_is_flow`).

```text
desk/
  AGENT.md                          the agent that calls the flow
  agents/brief/AGENT.md             the flow: name and description, no body
  agents/brief/flow.json
  agents/brief/agents/researcher/AGENT.md
  agents/brief/agents/writer/AGENT.md
```

<!-- doc-test: folder desk AGENT.md -->
```markdown title="desk/AGENT.md"
---
name: desk
description: Briefs the team on a topic.
---
Pass the topic the person asks about to brief as the task, then reply with the brief it returns.
```

<!-- doc-test: folder desk agents/brief/AGENT.md -->
```markdown title="desk/agents/brief/AGENT.md"
---
name: brief
description: Researches a topic, then writes a short brief on it. Give it the topic as the task.
---
```

<!-- doc-test: folder desk agents/brief/flow.json -->
```json title="desk/agents/brief/flow.json"
{ "chain": [{ "agent": "researcher" }, { "agent": "writer" }] }
```

<!-- doc-test: folder desk agents/brief/agents/researcher/AGENT.md -->
```markdown title="desk/agents/brief/agents/researcher/AGENT.md"
---
name: researcher
description: Lists what matters about the topic.
---
List the five facts about the topic a newcomer most needs, each with one sentence of context.
```

<!-- doc-test: folder desk agents/brief/agents/writer/AGENT.md -->
```markdown title="desk/agents/brief/agents/writer/AGENT.md"
---
name: writer
description: Writes the brief.
---
Write a brief of at most 200 words from the facts you are given, for a reader new to the topic.
```

```text
$ npx nylorun@beta check desk
desk: ok, agent manifest desk (5 files, agent-folder/1)
```

`flow.json` holds one node, written as the manifest's: `chain` (the folder form
of `.pipe()`), `switch`, `parallel`, `map`, `loop` or `agent`, with an optional
`id`. `{ "agent": "<id>" }` names a folder of the flow's `agents/`. An
`agents/<id>/` there with a `flow.json` of its own is a nested flow over the
same `agents/`. A `{ "tool": "<name>" }` node, or a loop's `verify` that names
one, is the error `http_tool_removed`. The rules are on
[Agent manifests](agent-manifests.md#flows).

Under `format: agent-folder/4`, a subagent is a file, so the flow is
`agents/<id>.md` with `flow: ./<id>.flow.json` and no body, and its stages are
the sibling `agents/<stage>.md` files:

```text
desk/
  AGENT.md                 format: agent-folder/4
  agents/brief.md          flow: ./brief.flow.json
  agents/brief.flow.json
  agents/researcher.md
  agents/writer.md
```

In that format every `agents/*.md` is also a subagent of the root agent, the
flow's stages included. Keep the folder layout above when only the flow should
run its stages.

[`repo-brief-folder`](https://github.com/nylorun/agents/tree/main/examples/agents/repo-brief-folder)
is an agent and the whole flow it calls as a folder: a switch, a map, a
parallel stage and a loop, with remote MCP servers its agents call.

## Examples

See the shipped [`chain`, `switch`, `parallel`, `map`, `loop`, and
`ship-feature`](examples.md#flow-examples) examples: each is a flow and the
agent that calls it.

## Next step

Start with [Pipe](pipe.md), or open [Sessions](../run/sessions.md)
to run the agent that calls a flow and [Studio](../run/studio.md) to watch its
progress.
