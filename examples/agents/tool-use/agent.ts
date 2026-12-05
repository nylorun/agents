import { Agent } from "@nylorun/agents/define";
import { toolsServer } from "../shared/tools/service.js";
import {
  exampleInstructions,
  type AgentDependencies,
  type ExampleAgent,
} from "../shared/types.js";

/**
 * A tool loop over the tools catalog, served by the examples' tools service as the remote MCP
 * server `catalog`, with no policy or human approval.
 */
export async function createToolUse(
  deps: AgentDependencies,
): Promise<ExampleAgent> {
  const agent = Agent({
    id: "tool-use",
    name: "Tool Use",
    description: "Calculates, reports the current time, and converts units with tools. Returns the result.",
  })
    .instructions(exampleInstructions)
    .mcp({ catalog: toolsServer("catalog") })
    .build();
  return agent;
}
