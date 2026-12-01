import { Agent, VerdictSchema } from "@nylorun/agents/define";
import { z } from "zod";

/**
 * Loop: run, ask a verifier agent, and run again with its feedback until it passes or `max`
 * is reached. The verifier gets `{ task, response, iteration }` and returns a verdict.
 *
 * A flow is a tool an agent calls: `polish` is an agent whose subagent is the flow. Its model
 * passes the task to `checked-answer` as the task, and answers with the answer that passed.
 */
const coder = Agent({
  id: "coder",
  name: "Coder",
  description: "Produces a short answer that should satisfy a check.",
})
  .instructions("Answer the task. Prefer one clear sentence.")
  .output(z.object({ answer: z.string() }));

const checker = Agent({
  id: "checker",
  name: "Checker",
  description: "Checks that an answer is a complete sentence.",
})
  .instructions(
    "Check the response's answer: it must be a complete sentence of at least eight characters. Return pass, and feedback when it fails.",
  )
  .output(VerdictSchema);

/** The flow: the coder answers until the checker passes it, at most three times. */
export const checkedAnswer = Agent({
  id: "checked-answer",
  name: "Checked answer",
  description: "Asks the coder again until the checker passes the answer. Give it the question as the task.",
}).loop(coder, { verify: checker, max: 3 });

export const polish = Agent({
  id: "polish",
  name: "Polish",
  description: "Asks the coder again until the checker passes the answer.",
})
  .instructions("Pass the person's question to checked-answer as the task, then reply with the answer it returns.")
  .subagents(checkedAnswer);
