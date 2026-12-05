import { Agent, VerdictSchema } from "@nylorun/agents/define";
import { z } from "zod";

/**
 * A flow that uses a map, a loop and agents: plan, implement each task, write the PR. Each
 * stage gets the previous output, so each agent returns what the next stage needs: the
 * planner `{ items }` for the map; the PR writer's `{ summaries }` is the flow's output.
 *
 * A flow is a tool an agent calls: `shipFeature` is an agent whose subagent is the flow. Its
 * model passes the feature request to `implement-feature` as the task, and answers with the
 * summaries the flow returns.
 */
const planner = Agent({
  id: "planner",
  name: "Feature planner",
  description: "Breaks a feature request into implementable tasks.",
})
  .instructions("Plan the feature as a list of short tasks. Return { items: string[] }.")
  .output(z.object({ items: z.array(z.string()) }));

const coder = Agent({
  id: "coder",
  name: "Feature coder",
  description: "Implements one task and returns a summary.",
})
  .instructions("Implement the given task. Return a one-line summary of what you did.")
  .output(z.object({ summary: z.string() }));

const reviewer = Agent({
  id: "reviewer",
  name: "Change reviewer",
  description: "Checks that a change summary says what changed.",
})
  .instructions("Pass the response when its summary says what changed; otherwise say what is missing.")
  .output(VerdictSchema);

const prWriter = Agent({
  id: "pr-writer",
  name: "PR writer",
  description: "Collects implementation summaries for a pull request.",
})
  .instructions("You get one { summary } per task. Return their summaries, in order.")
  .output(z.object({ summaries: z.array(z.string()) }));

/** The flow: plan, implement each task until its review passes, collect the summaries. */
export const implementFeature = Agent({
  id: "implement-feature",
  name: "Implement feature",
  description:
    "Plans a feature, implements each task, and collects the pull request summaries. Give it the feature request as the task.",
})
  .pipe(planner)
  .map(Agent({ id: "code" }).loop(coder, { verify: reviewer, max: 2 }), { id: "implement" })
  .pipe(prWriter);

export const shipFeature = Agent({
  id: "ship-feature",
  name: "Ship feature",
  description: "Plans a feature, implements each task, and collects the pull request summaries.",
})
  .instructions(
    "Pass the feature the person asks for to implement-feature as the task, then reply with the pull request summaries it returns.",
  )
  .subagents(implementFeature);
