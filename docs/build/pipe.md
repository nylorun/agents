# Pipe

Run agents and flows in order, each one's output the next one's input.

`.pipe()` adds one stage per child, in order. A child is an agent, a nested
flow or a `flow()`. The first stage gets the flow's input, the task the calling
agent passed, and each later stage gets the previous stage's output. Like every
[flow](flows.md), it runs as a tool an agent calls:

<!-- doc-test: typescript -->
```ts
import { Agent, createClient } from "@nylorun/agents";
import { z } from "zod";

const researcher = Agent({ id: "researcher", description: "Gathers findings on a topic." })
  .instructions("Research the topic. Return { findings }.")
  .output(z.object({ findings: z.string() }));
const analyst = Agent({ id: "analyst", description: "Summarizes findings." })
  .instructions("Summarize the findings. Return { summary }.")
  .output(z.object({ summary: z.string() }));
const editor = Agent({ id: "editor", description: "Edits a summary for a general reader." })
  .instructions("Edit the summary for a reader new to the topic. Return { summary }.")
  .output(z.object({ summary: z.string() }));

const researchReport = Agent({
  id: "research-report",
  description: "Researches a topic and writes an edited summary. Give it the topic as the task.",
}).pipe(researcher, analyst, editor);

const report = Agent({ id: "report", description: "Writes short research reports." })
  .instructions("Pass the topic to research-report as the task, then reply with the summary it returns.")
  .subagents(researchReport);

const client = await createClient();
await client.agents.publish({ agent: report });
```

Repeated calls add more stages: `.pipe(researcher).pipe(analyst, editor)` is
the same flow.

## Shape the data in the output

Nothing runs between stages, so each stage's output is exactly what the next
one receives. Give each agent an `.output()` schema with the fields the next
stage needs, and say in its instructions what to return.

An agent after the first stage also sees the flow's input, as the original
request, before its own input.

## Ids

A stage's id is the agent's id. Rename a child with `.withId()` when the same
agent appears more than once:

```ts
.pipe(writer, editor, writer.withId("final-writer"))
```

The renamed stage runs in its own session (`final-writer`), with the same
instructions and tools.

A flow's output is its last stage's output, and the calling agent gets it as
the tool's result. The Runtime checkpoints every stage, so a resumed flow does
not repeat completed work.

## As a folder

In a flow's `flow.json`, a pipe is `chain`:

```json title="agents/research-report/flow.json"
{ "chain": [{ "agent": "researcher" }, { "agent": "analyst" }, { "agent": "editor" }] }
```

Each name is a folder of the flow's own `agents/`. See
[Flows](flows.md#as-a-folder).

See the shipped [`chain` example](https://github.com/nylorun/agents/tree/main/examples/agents/chain),
then learn how to [route with Switch](switch.md).
