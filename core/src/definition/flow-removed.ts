/**
 * Flows: a definition whose body was a tree of steps (`kind: "workflow"`) instead of a model loop.
 * No longer supported: the agent decides what runs next, with subagents, skills and scripts.
 * `PUT /v1/agent-manifests/{name}` refuses a definition with one (`400 flows_removed`), the SDK
 * refuses it before sending, and a folder's `flow.json` is an error.
 *
 * A manifest saved before still reads: the schemas parse it as they did, so a pinned version, an
 * Agent made from it and its sessions keep their identity. A call of its flow fails to the model
 * with `tool.unavailable`, saying why.
 */
import type { AgentManifest } from "../types/manifest.js";
import type { WorkflowManifest } from "../types/workflow.js";

/** What a person does instead of a flow. */
export const FLOW_REMOVED =
  "flows are no longer supported: write the steps as the instructions of an agent with subagents, or as a script in a skill (see MIGRATION.md)";

/** True for a manifest whose body is a flow: a workflow manifest v3. */
export function isWorkflowManifest(manifest: unknown): manifest is WorkflowManifest {
  return manifest !== null && typeof manifest === "object" && (manifest as { kind?: unknown }).kind === "workflow";
}

/** The ids of a definition's flows: its own, or those of the subagents it uses as tools. */
export function flowsOf(manifest: AgentManifest | WorkflowManifest): string[] {
  if (isWorkflowManifest(manifest)) return [manifest.id];
  return (manifest.tools ?? []).flatMap((tool) => (tool.agent === undefined ? [] : flowsOf(tool.agent)));
}

/** Why a definition with a flow is refused, naming the first; undefined when it has none. */
export function flowRefusal(manifest: AgentManifest | WorkflowManifest): string | undefined {
  const [first] = flowsOf(manifest);
  return first === undefined ? undefined : `'${first}' is a flow, and ${FLOW_REMOVED}`;
}

/** Why a call of the flow `name` fails, as the model and a person read it. */
export function flowToolRemoved(name: string): string {
  return `'${name}' is a flow, and flows are no longer supported`;
}
