/**
 * The Runtime runs agents from their manifests alone. A definition whose tools would run
 * the developer's code (no `agent`, not a built-in) is refused at save. A tool with `http`, read from a manifest saved before, is
 * `httpToolRefusal`'s, not a code tool.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  Agent,
  codeToolRefusal,
  codeToolsOf,
  tool,
} from "../src/define.js";
import type { AgentManifest } from "../src/types/manifest.js";

const lookup = tool({
  name: "lookup",
  input: z.object({ id: z.string() }),
  run: async () => "found",
});
const http = { url: "https://billing.example.com/refunds" };

describe("code tools", () => {
  it("names an agent's code tools and leaves agents used as tools and HTTP tools", () => {
    const helper = Agent({ id: "helper", description: "Helps." }).instructions("Help.").tools(lookup);
    const support = Agent({ id: "support" }).instructions("Help.").subagents(helper);
    expect(codeToolsOf(support.build().manifest)).toEqual([
      { name: "lookup", owner: "helper" },
    ]);
    expect(codeToolRefusal(support.build().manifest)).toBe(
      "Tool 'lookup' of agent 'helper' runs your code, but the Runtime runs agents from their manifests alone. Serve it from a remote MCP server (see MIGRATION.md).",
    );
    const billing: AgentManifest = {
      manifestSchemaVersion: 7,
      id: "billing",
      tools: [{ name: "refund", inputSchema: { type: "object" }, http }],
    };
    expect(codeToolRefusal(billing)).toBeUndefined();
  });

  it("finds none in an agent with skills: the harness adds the skill and sandbox tools", () => {
    const skills = { review: { name: "review", description: "Review.", files: { "SKILL.md": "sha256:00" } } };
    const manifest: AgentManifest = { manifestSchemaVersion: 7, id: "worker", skills };
    expect(codeToolsOf(manifest)).toEqual([]);
  });
});
