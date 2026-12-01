import type { AgentBinding } from "../definition/binding.js";
import type { AgentManifest } from "./manifest.js";
import type { WorkflowManifest } from "./workflow.js";

/** An agent definition built with Agent(...). Optional `.build()` is a no-op facade. */
export interface BuiltAgent<Info = unknown, Output = string> {
  readonly id: string;
  readonly name?: string;
  readonly manifest: AgentManifest;
  toJSON(): AgentManifest;
  getBinding(): AgentBinding;
}

/**
 * An agent placed in another agent's `tools`: a built agent or an `Agent(...)` builder.
 * It becomes a tool named after the agent's id that takes `{ task: string }`.
 */
export type AgentTool = Pick<BuiltAgent<any, any>, "id" | "manifest" | "getBinding">;

/**
 * A flow placed in an agent's `.subagents()`: a built flow or a flow builder
 * (`Agent(...).pipe(...)`). The agent calls it as a tool named after the flow's id that takes
 * `{ task: string }`; the Runtime runs the flow in a session of its own, linked to the call. A
 * flow runs only so: it is never an Agent's own manifest.
 */
export interface FlowTool {
  readonly id: string;
  readonly manifest: WorkflowManifest;
  getBinding(): unknown;
}
