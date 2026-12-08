# Loop

Run, verify, and retry with the feedback until the output passes.

`.loop()` runs its body, asks a verifier agent to judge the output, and either
returns the output or runs the body again with the feedback. Like every
[flow](flows.md), it runs as a tool an agent calls:

<!-- doc-test: typescript -->
```ts
import { Agent, VerdictSchema, createClient } from "@nylorun/agents";
import { z } from "zod";

const coder = Agent({ id: "coder", description: "Answers in one sentence." })
  .instructions("Answer the task. Prefer one clear sentence.")
  .output(z.object({ answer: z.string() }));

const checker = Agent({ id: "checker", description: "Checks that an answer is a complete sentence." })
  .instructions("Check the response's answer: it must be a complete sentence. Return pass, and feedback when it fails.")
  .output(VerdictSchema);

const checkedAnswer = Agent({
  id: "checked-answer",
  description: "Asks the coder again until the checker passes the answer. Give it the question as the task.",
}).loop(coder, { verify: checker, max: 3 });

const polish = Agent({ id: "polish", description: "Answers questions in one checked sentence." })
  .instructions("Pass the person's question to checked-answer as the task, then reply with the answer it returns.")
  .subagents(checkedAnswer);

const client = await createClient();
await client.agents.publish({ agent: polish });
```

`verify` and `max` are required. A pass returns the output. A fail runs the body
again with the feedback as its input. After `max` failed attempts the flow fails
with `loop.exhausted`, and the calling agent gets a failed tool result. A loop
never runs more iterations than the Tenant's Runtime limit `flowLoopIterations`
(100 by default): the iteration past it fails with `loop.too-many-iterations`,
so a `max` above the limit is never reached.

## Verifier agent

The verifier is an agent. It gets `{ task, response, iteration }` in a fresh
session for each attempt, so it never sees an earlier verdict. It returns a
verdict:

```ts
{ pass: true }
{ pass: false, feedback: "What to improve" }
```

Give it `.output(VerdictSchema)` from `@nylorun/agents`. Feedback is required
when `pass` is false. Any other answer fails the loop with
`loop.verify-failed`.

When your own service should judge the output, serve the check as a tool of a
remote [MCP server](mcp.md) and give the verifier agent that server: it calls
the check and returns the verdict. A loop has no HTTP verifier: HTTP tools are
no longer supported (`400 http_tools_removed`).

## Attempts

Each verdict is recorded as a `flow.loop_verified` event. The body keeps its session
across attempts, so it sees its earlier tries; wrapping an existing stage in a
Loop keeps that session. The body can be an agent, a nested flow or a `flow()`:
`.loop(flow().pipe(coder, tester), { verify: checker, max: 5 })` repeats the
whole sequence. The Runtime checkpoints each iteration. In Studio, the
**Progress** and **Iterations** views of the flow session's **Events** tab show
its status and history.

## As a folder

In a flow's `flow.json`, a loop is `{ "loop": { "run", "verify", "max" } }`,
and `verify` is `{ "agent": "<id>" }`:

```json title="agents/checked-answer/flow.json"
{ "loop": { "run": { "agent": "coder" }, "verify": { "agent": "checker" }, "max": 3 } }
```

`coder` and `checker` are folders of the flow's own `agents/`. Give the
verifier agent an `outputSchema` with a boolean `pass` and a string
`feedback`, as `VerdictSchema` is; the `editor` of
[`repo-brief-folder`](https://github.com/nylorun/agents/tree/main/examples/agents/repo-brief-folder)
names `schemas/verdict.json`. A `verify` that names a tool
(`{ "tool": "<name>" }`) is the error `http_tool_removed`.

See the shipped [`loop` example](https://github.com/nylorun/agents/tree/main/examples/agents/loop)
or return to [Flows](flows.md).
