import { Agent } from "@nylorun/agents/define";
import { z } from "zod";

/**
 * Map: the same stage once per item of a list, concurrently. A map runs over the previous
 * output's `items` (or over the output itself when it is an array); its output is the list
 * of results, in order.
 *
 * A flow is a tool an agent calls: `digest` is an agent whose subagent is the flow. Its model
 * passes the topic to `write-digest` as the task, and answers with the digest the flow returns.
 */
const planner = Agent({
  id: "planner",
  name: "Section planner",
  description: "Plans sections for a digest.",
})
  .instructions("Plan section titles for the topic. Return { items: string[] }.")
  .output(z.object({ items: z.array(z.string()) }));

const sectionWriter = Agent({
  id: "section-writer",
  name: "Section writer",
  description: "Writes one section from a title.",
}).instructions("Write one short section for the given title.");

const editor = Agent({
  id: "editor",
  name: "Editor",
  description: "Joins sections into one digest.",
})
  .instructions("Join the sections you are given into one digest, in order.")
  .output(z.object({ digest: z.string() }));

/** The flow: plan the sections, write each one, join them. */
export const writeDigest = Agent({
  id: "write-digest",
  name: "Write digest",
  description: "Plans sections, writes each one, and joins them into a digest. Give it the topic as the task.",
})
  .pipe(planner)
  .map(sectionWriter, { id: "write" })
  .pipe(editor);

export const digest = Agent({
  id: "digest",
  name: "Digest",
  description: "Plans sections, writes each one, and joins them into a digest.",
})
  .instructions("Pass the topic the person asks about to write-digest as the task, then reply with the digest it returns.")
  .subagents(writeDigest);
