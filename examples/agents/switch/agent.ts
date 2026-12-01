import { Agent } from "@nylorun/agents/define";
import { z } from "zod";

/**
 * Switch: run one case, picked by the previous output. The triager returns `{ route }`, the
 * name of a case; any other route goes to `default`.
 *
 * A flow is a tool an agent calls: `support` is an agent whose subagent is the flow. Its model
 * passes the ticket to `route-ticket` as the task, and answers with what the flow returns.
 */
const triager = Agent({
  id: "triager",
  name: "Triager",
  description: "Classifies a support ticket.",
})
  .instructions("Classify the ticket. Return its route and a short summary.")
  .output(
    z.object({
      route: z.enum(["bug", "billing", "other"]),
      summary: z.string(),
    }),
  );

const bugAgent = Agent({
  id: "bug-agent",
  name: "Bug agent",
  description: "Handles bug tickets.",
}).instructions("Help with the bug. Be concrete.");

const billingAgent = Agent({
  id: "billing-agent",
  name: "Billing agent",
  description: "Handles billing tickets.",
}).instructions("Help with billing. Be precise about amounts and dates.");

const generalAgent = Agent({
  id: "general-agent",
  name: "General agent",
  description: "Handles other tickets.",
}).instructions("Help with the ticket.");

/** The flow: triage the ticket, then run the case its route names. */
export const routeTicket = Agent({
  id: "route-ticket",
  name: "Route ticket",
  description: "Triages a support ticket and has the agent for its kind answer it. Give it the ticket as the task.",
})
  .pipe(triager)
  .switch({ bug: bugAgent, billing: billingAgent, default: generalAgent }, { id: "route" });

export const support = Agent({
  id: "support",
  name: "Support",
  description: "Triages a ticket and routes it to the agent for its kind.",
})
  .instructions("Pass the person's ticket to route-ticket as the task, then reply with its answer.")
  .subagents(routeTicket);
