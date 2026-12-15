/**
 * What one agent gets of our engine's features, from what it declares and the facts of
 * its session. The files tools are core (protocol 22): every agent reads its session's records
 * and inputs and shares files with the user, with or without a computer. The six sandbox tools
 * come with a computer: all of them for an agent that declares nothing (`agent-folder/1`, an
 * SDK-built agent), those it names in `engine.sandbox` for one that declares its engine. Tool search is a
 * default for an agent that declares nothing, and only what it names for one that declares
 * `engine`. `engine.artifacts` and `engine.outputs` are still read in stored manifests, and change
 * nothing: there is no outputs folder since protocol 22.
 */
import { SANDBOX_TOOL_NAMES, type SandboxToolName } from "../utils/sandbox.js";
import type { HarnessEngine } from "../types/manifest.js";

/** Whether an agent declares its engine features (`agent-folder/2`): then nothing is a default. */
export function declaresEngine(engine: HarnessEngine | undefined): engine is HarnessEngine {
  return engine !== undefined;
}

/** The engine features one agent gets in a session. */
export interface EngineFeatures {
  /** The agent declares them (`agent-folder/2`). */
  readonly declared: boolean;
  /** The sandbox tools offered, in our order. */
  readonly sandbox: readonly SandboxToolName[];
  /** `read_result`, and `read_input` without a computer: always. */
  readonly artifactsRead: boolean;
  /** `share_file`: always; paths with a computer, content always. */
  readonly artifactsSave: boolean;
  /** MCP tools may be deferred behind `tool_search` past the threshold. */
  readonly toolSearch: boolean;
}

/** What an agent with `engine` gets in a session with (`computer`) or without a computer. */
export function engineFeaturesOf(engine: HarnessEngine | undefined, facts: { readonly computer: boolean }): EngineFeatures {
  const { computer } = facts;
  if (!declaresEngine(engine))
    return { declared: false, sandbox: computer ? SANDBOX_TOOL_NAMES : [], artifactsRead: true, artifactsSave: true, toolSearch: true };
  // agent-folder/2 lists its sandbox tools; an agent plugin's come with nylorun-sandbox, a core
  // plugin (projection.ts).
  const wanted = new Set(engine.sandbox ?? []);
  return {
    declared: true,
    sandbox: computer ? SANDBOX_TOOL_NAMES.filter((name) => wanted.has(name)) : [],
    artifactsRead: true,
    artifactsSave: true,
    toolSearch: engine.toolSearch === true,
  };
}
