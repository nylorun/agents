/**
 * Tools that would run the developer's code: an agent's own tool with no `agent`. A tool with `http`, from a manifest saved before HTTP tools were
 * removed, is not one: `httpToolRefusal` names it. The tools in a pinned
 * manifest's `runtime` block are the Runtime's own. The
 * Runtime runs agents from their manifests alone, so `PUT /v1/agents/:id` refuses a definition
 * with one, and the SDK refuses it before sending. The local engine (`@nylorun/harness/run`)
 * still runs `tool({ run })`.
 */
import type { AgentManifest } from "../types/manifest.js";
import type { WorkflowManifest } from "../types/workflow.js";
import { isWorkflowManifest } from "./flow-removed.js";

/** One tool that would run the developer's code, and the definition that declares it. */
export interface CodeTool {
  /** The tool's name. */
  readonly name: string;
  /** The agent that declares it. */
  readonly owner: string;
}

/** Every code tool of a definition document, the agents it embeds or uses as tools included. */
export function codeToolsOf(
  manifest: AgentManifest | WorkflowManifest,
  into: CodeTool[] = []
): CodeTool[] {
  if (isWorkflowManifest(manifest)) return into; // `flowRefusal` refuses it whole
  for (const tool of manifest.tools ?? []) {
    if (tool.agent !== undefined) codeToolsOf(tool.agent, into);
    else if (tool.http === undefined) into.push({ name: tool.name, owner: manifest.id });
  }
  return into;
}

/** Why a definition with code tools is refused, naming the first; undefined when it has none. */
export function codeToolRefusal(manifest: AgentManifest | WorkflowManifest): string | undefined {
  const [first, ...rest] = codeToolsOf(manifest);
  if (!first) return undefined;
  const more = rest.length === 0 ? "" : ` (and ${rest.length} more)`;
  return `Tool '${first.name}' of agent '${first.owner}'${more} runs your code, but the Runtime runs agents from their manifests alone. Serve it from a remote MCP server (see MIGRATION.md).`;
}
