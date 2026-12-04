# Switch

Run exactly one case, named by the previous stage's output.

`.switch()` takes its cases, `default` among them. The previous stage's output
names the case: a string, or an object with a string `route` field. Exactly one
case runs. Like every [flow](flows.md), it runs as a tool an agent calls:

<!-- doc-test: typescript -->
```ts
import { Agent, createClient } from "@nylorun/agents";
import { z } from "zod";

const triager = Agent({ id: "triager", description: "Classifies a support ticket." })
  .instructions("Classify the ticket. Return its route and a short summary.")
  .output(z.object({ route: z.enum(["bug", "billing", "other"]), summary: z.string() }));
const bugAgent = Agent({ id: "bug-agent", description: "Handles bug tickets." })
  .instructions("Help with the bug. Be concrete.");
const billingAgent = Agent({ id: "billing-agent", description: "Handles billing tickets." })
  .instructions("Help with billing. Be precise about amounts and dates.");
const generalAgent = Agent({ id: "general-agent", description: "Handles other tickets." })
  .instructions("Help with the ticket.");

const routeTicket = Agent({
  id: "route-ticket",
  description: "Triages a support ticket and has the agent for its kind answer it. Give it the ticket as the task.",
})
  .pipe(triager)
  .switch({ bug: bugAgent, billing: billingAgent, default: generalAgent }, { id: "route" });

const support = Agent({ id: "support", description: "Answers support tickets." })
  .instructions("Pass the person's ticket to route-ticket as the task, then reply with its answer.")
  .subagents(routeTicket);

const client = await createClient();
await client.agents.publish({ agent: support });
```

A name that matches no case runs `default`. Without a `default` case, the stage
fails with `switch.no-match`. Use an enum in the previous agent's `.output()`
schema so the model can only return a case name. Case names are part of the
stage key, so use stable names.

The chosen case receives the same input the Switch did. Each case may be an
agent, a nested flow or a `flow()`:

```ts
.switch({
  bug: flow().pipe(fixer, tester),
  docs: docsWriter,
  default: general,
})
```

An agent may appear in only one case; reuse it under another id with
`.withId()`. The switch output is the chosen case's output. The **Progress**
view of the flow session's **Events** tab in Studio shows the chosen case and
leaves the others inactive.

## As a folder

In a flow's `flow.json`, a switch is `{ "switch": { "cases", "default" } }`:

```json title="agents/route-ticket/flow.json"
{
  "chain": [
    { "agent": "triager" },
    { "id": "route", "switch": { "cases": { "bug": { "agent": "bugs" }, "billing": { "agent": "billing" } }, "default": { "agent": "general" } } }
  ]
}
```

Each case names a folder of the flow's own `agents/`. Give the agent before the
switch an `outputSchema` whose `route` is an enum of the case names. See
[Flows](flows.md#as-a-folder).

See the shipped [`switch` example](https://github.com/nylorun/agents/tree/main/examples/agents/switch),
then learn how to [run fixed branches in Parallel](parallel.md).
