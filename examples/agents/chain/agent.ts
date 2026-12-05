import { Agent } from "@nylorun/agents/define";
import { z } from "zod";

/**
 * A sequence: stages in order. Each stage gets the previous stage's output, so each agent's
 * output schema is what the next stage takes: the researcher returns the `{ findings }` the
 * analyst summarizes, and the analyst's `{ summary }` is the flow's output.
 *
 * A flow is a tool an agent calls: `report` is an agent whose subagent is the flow. Its model
 * passes the topic to `research-report` as the task, the Runtime runs the flow in a session of
 * its own, and the flow's output comes back as the tool's result.
 */
const researcher = Agent({
  id: "researcher",
  name: "Researcher",
  description: "Gathers findings for a topic. Returns a short findings string.",
})
  .instructions("Research the given topic. Reply with concise findings only.")
  .output(z.object({ findings: z.string() }));

const analyst = Agent({
  id: "analyst",
  name: "Analyst",
  description: "Summarizes research findings.",
})
  .instructions("Turn the findings into a one-paragraph summary.")
  .output(z.object({ summary: z.string() }));

/** The flow: research, then summarize. */
export const researchReport = Agent({
  id: "research-report",
  name: "Research report",
  description: "Researches a topic and summarizes the findings. Give it the topic as the task.",
}).pipe(researcher, analyst);

export const report = Agent({
  id: "report",
  name: "Report",
  description: "Researches a topic and summarizes the findings.",
})
  .instructions(
    "Pass the topic the person asks about to research-report as the task, then reply with the summary it returns.",
  )
  .subagents(researchReport);
