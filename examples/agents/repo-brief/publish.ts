import { tool } from "@nylorun/agents/define";
import { z } from "zod";

export const Brief = z.object({ title: z.string(), markdown: z.string() });
export const Published = z.object({ id: z.string(), title: z.string(), words: z.number() });

/** What the tools service has published, oldest first. It stands in for your CMS. */
export const publishedBriefs: (z.infer<typeof Brief> & { id: string })[] = [];

/**
 * The publish step's code, which the tools service serves as the MCP server `briefs`
 * (`<TOOLS_URL>/briefs/mcp`): the brief's publisher calls it with the writer's brief.
 */
export const publishBriefCode = tool({
  name: "publish_brief",
  description: "Publish a checked repo brief.",
  input: Brief,
  output: Published,
  async run(brief) {
    const id = `brief-${publishedBriefs.length + 1}`;
    publishedBriefs.push({ id, ...brief });
    return { id, title: brief.title, words: brief.markdown.split(/\s+/).filter(Boolean).length };
  },
});
