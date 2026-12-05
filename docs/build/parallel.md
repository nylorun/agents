# Parallel

Run a fixed set of named branches at once on the same input.

`.parallel()` sends the same input to a fixed object of named branches and runs
them concurrently. Its output is an object keyed by branch name. Like every
[flow](flows.md), it runs as a tool an agent calls:

<!-- doc-test: typescript -->
```ts
import { Agent, createClient } from "@nylorun/agents";

const securityReviewer = Agent({ id: "security", description: "Reviews a change for security issues." })
  .instructions("List the security issues in the change, most serious first.");
const styleReviewer = Agent({ id: "style", description: "Reviews a change for style." })
  .instructions("List what in the change departs from the codebase's style.");
const testAuditor = Agent({ id: "tests", description: "Reviews a change's tests." })
  .instructions("List what the change's tests miss.");
const summarizer = Agent({ id: "summarizer", description: "Summarizes three reviews." })
  .instructions("You get one review per key: security, style and tests. Merge them into one short review.");

const reviewChange = Agent({
  id: "review-change",
  description: "Reviews a change for security, style and tests. Give it the diff as the task.",
})
  .parallel({ security: securityReviewer, style: styleReviewer, tests: testAuditor }, { id: "checks" })
  .pipe(summarizer);

const reviewer = Agent({ id: "reviewer", description: "Reviews code changes." })
  .instructions("Pass the diff to review-change as the task, then reply with the review it returns.")
  .subagents(reviewChange);

const client = await createClient();
await client.agents.publish({ agent: reviewer });
```

Use `.parallel()` when the number and names of branches are known while you
write the flow. Each branch can be an agent, a nested flow or a `flow()`. The
example's `checks` stage produces:

```ts
{
  security: securityResult,
  style: styleResult,
  tests: testResult,
}
```

The next stage receives the whole object. Tell its agent, in its instructions,
that it gets one result per branch.

Branch names key the output; each agent keeps the session named by its own id.
The same agent in two branches needs a second id:
`{ a: reviewer, b: reviewer.withId("reviewer-b") }`.

If one branch fails, the others are cancelled and the stage fails with the
failing agent's path. All branches run in the calling session's workspace.
Cancelling the flow cancels active branches; completed work stays
checkpointed.

## As a folder

In a flow's `flow.json`, a parallel stage is an object of branches:

```json title="agents/review-change/flow.json"
{
  "chain": [
    { "id": "checks", "parallel": { "security": { "agent": "security" }, "style": { "agent": "style" }, "tests": { "agent": "tests" } } },
    { "agent": "summarizer" }
  ]
}
```

See [Flows](flows.md#as-a-folder).

See the shipped [`parallel` example](https://github.com/nylorun/agents/tree/main/examples/agents/parallel).
Use [Map](map.md) instead when the branch count comes from input data.
