import type { DefinitionPart } from "./bound.js";
import type {
  AgentManifest,
  AgentRequirements,
  EffortLevel,
  HarnessEngine,
  McpServerManifest,
  PluginManifest,
  SkillManifest,
  ToolManifest,
} from "../types/manifest.js";
import type { JsonObject } from "../types/shared.js";
import type { ToolSchemaSource } from "../types/tool.js";
import { bindOutputContract } from "./output-contract.js";
import { normalizedSchemasFor } from "./schema.js";
import { storedHttpTargetOf } from "./http-target.js";
import { delegateOf } from "./delegate.js";

import { copyJsonObject, deepFreeze } from "../utils/immutable.js";

/**
 * The id of the part an agent rebuilt from its manifest gets for what one run adds to it: the
 * session's tools and the text that goes with them (`agentFrom` `sessionTools`). Not hashed.
 */
export const SESSION_PART_ID = "session";

/**
 * The agent's manifest (v7): its parts merged in order, the instructions and tools concatenated,
 * the skills and servers keyed by name. The session part is not projected.
 */
export function createManifest(input: {
  id: string;
  name?: string;
  description?: string;
  metadata?: JsonObject;
  outputSchema?: ToolSchemaSource;
  requires?: AgentRequirements;
  engine?: HarnessEngine;
  effort?: EffortLevel;
  model?: string;
  parts: readonly DefinitionPart[];
}): AgentManifest {
  const authored = input.parts.filter((part) => part.id !== SESSION_PART_ID);
  const instructions = authored.flatMap((part) => part.instructions ?? []);
  const tools = authored.flatMap((part) => (part.tools ?? []).map((tool) => projectTool(tool)));
  const skills: Record<string, SkillManifest> = {};
  const mcpServers: Record<string, McpServerManifest> = {};
  const plugins = new Map<string, PluginManifest>();
  for (const part of authored) {
    Object.assign(skills, part.skills ?? {});
    Object.assign(mcpServers, part.mcpServers ?? {});
    for (const plugin of part.plugins ?? []) plugins.set(plugin.name, plugin);
  }
  return deepFreeze({
    manifestSchemaVersion: 7,
    id: input.id,
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.description === undefined
      ? {}
      : { description: input.description }),
    ...(input.metadata === undefined
      ? {}
      : { metadata: copyJsonObject(input.metadata, "metadata") }),
    ...(input.outputSchema === undefined
      ? {}
      : {
          outputSchema: bindOutputContract(input.outputSchema).schema
            .jsonSchema,
        }),
    ...(instructions.length === 0 ? {} : { instructions }),
    ...(tools.length === 0 ? {} : { tools }),
    ...(Object.keys(skills).length === 0 ? {} : { skills }),
    ...(Object.keys(mcpServers).length === 0 ? {} : { mcpServers }),
    ...(plugins.size === 0 ? {} : { plugins: [...plugins.values()].sort((a, b) => a.name.localeCompare(b.name)) }),
    ...(input.requires === undefined ? {} : { requires: copyRequirements(input.requires) }),
    ...(input.engine === undefined ? {} : { engine: JSON.parse(JSON.stringify(input.engine)) as HarnessEngine }),
    ...(input.effort === undefined ? {} : { effort: input.effort }),
    ...(input.model === undefined ? {} : { model: input.model }),
  });
}

/** `requires` as plain data, its secret names sorted and each once. */
function copyRequirements(requires: AgentRequirements): AgentRequirements {
  return {
    ...(requires.sandbox === undefined ? {} : { sandbox: requires.sandbox }),
    ...(requires.secrets === undefined ? {} : { secrets: [...new Set(requires.secrets)].sort() }),
  };
}

function projectTool(
  tool: NonNullable<DefinitionPart["tools"]>[number]
): ToolManifest {
  const schemas = normalizedSchemasFor(tool);
  const delegate = delegateOf(tool);
  // A tool of a manifest saved before keeps its HTTP target and approval: identity only.
  const stored = storedHttpTargetOf(tool);
  return {
    name: tool.name,
    ...(tool.description === undefined
      ? {}
      : { description: tool.description }),
    inputSchema: schemas.inputSchema.jsonSchema,
    ...(schemas.outputSchema === undefined
      ? {}
      : { outputSchema: schemas.outputSchema.jsonSchema }),
    ...(delegate === undefined ? {} : { agent: delegate.manifest }),
    ...(stored === undefined ? {} : { http: { ...stored.http } }),
    ...(stored?.approval === undefined ? {} : { approval: stored.approval }),
    // The Agent Plugin an agent used as a tool came from: identity only.
    ...(delegate?.plugin === undefined ? {} : { plugin: delegate.plugin }),
  };
}
