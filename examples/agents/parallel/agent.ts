import { Agent } from "@nylorun/agents/define";
import { z } from "zod";

/**
 * Parallel: a fixed set of named branches at the same time, same input. Its output is keyed
 * by branch, and the next stage gets all of it.
 *
 * A flow is a tool an agent calls: `prReview` is an agent whose subagent is the flow. Its model
 * passes the change to `review-change` as the task, and answers with the flow's summary.
 */
const Finding = z.object({ finding: z.string() });

const securityReviewer = Agent({
  id: "security-reviewer",
  name: "Security reviewer",
  description: "Reviews a change for security issues.",
})
  .instructions("Review for security. Return a short finding.")
  .output(Finding);

const styleReviewer = Agent({
  id: "style-reviewer",
  name: "Style reviewer",
  description: "Reviews a change for style.",
})
  .instructions("Review for style. Return a short finding.")
  .output(Finding);

const testAuditor = Agent({
  id: "test-auditor",
  name: "Test auditor",
  description: "Reviews a change for test coverage.",
})
  .instructions("Review tests. Return a short finding.")
  .output(Finding);

const summarizer = Agent({
  id: "summarizer",
  name: "Summarizer",
  description: "Merges parallel review findings.",
}).instructions("You get one finding per review. Combine them into one short summary.");

/** The flow: three reviews at once, then one summary of their findings. */
export const reviewChange = Agent({
  id: "review-change",
  name: "Review change",
  description: "Reviews a change for security, style and tests at once, then summarizes. Give it the change as the task.",
})
  .parallel(
    { security: securityReviewer, style: styleReviewer, tests: testAuditor },
    { id: "review" },
  )
  .pipe(summarizer);

export const prReview = Agent({
  id: "pr-review",
  name: "PR review",
  description: "Reviews a change for security, style and tests at once, then summarizes.",
})
  .instructions("Pass the change the person shares to review-change as the task, then reply with its summary.")
  .subagents(reviewChange);
