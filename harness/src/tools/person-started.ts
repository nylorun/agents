/**
 * Skills only a person starts (Host feature `person-started-skills`): a skill with
 * `disableModelInvocation: true` is kept out of the system instructions and `load_skill`'s schema
 * so prompt prefixes stay stable across turns, served only when the turn's input names it in
 * `metadata.skill` via a turn-local context block and runtime argument check.
 */
import type { AgentManifest } from "@nylorun/core/define";
import {
  formatSkillCatalog,
  LOAD_SKILL_TOOL,
  READ_SKILL_RESOURCE_TOOL,
  skillTools,
} from "@nylorun/core/engine";
import type { DurableSessionTool } from "../run/durable.js";

const NONE: ReadonlySet<string> = new Set();

/** True when `agent` declares at least one skill that only a person starts. */
export function hasPersonStartedSkills(agent: Pick<AgentManifest, "skills">): boolean {
  return Object.values(agent.skills ?? {}).some((skill) => skill.disableModelInvocation === true);
}

/** The skills a person started for a turn: `metadata.skill` of its input, or of each queued message. */
export function startedSkillsOf(input: unknown): ReadonlySet<string> {
  const names = new Set<string>();
  const read = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    const item = value as { kind?: unknown; messages?: unknown; metadata?: { skill?: unknown } };
    if (item.kind === "messages" && Array.isArray(item.messages)) {
      for (const message of item.messages) read(message);
      return;
    }
    if (typeof item.metadata?.skill === "string") names.add(item.metadata.skill);
  };
  read(input);
  return names.size === 0 ? NONE : names;
}

/** The agent as its model sees it: each skill only a person starts left out unless `started` names it. */
export function withPersonStartedSkills<T extends Pick<AgentManifest, "skills">>(
  agent: T,
  started: ReadonlySet<string> = NONE,
): T {
  const skills = agent.skills;
  if (!skills) return agent;
  const shown = (skill: NonNullable<AgentManifest["skills"]>[string]) =>
    skill.disableModelInvocation !== true || started.has(skill.name);
  if (Object.values(skills).every(shown)) return agent;
  const kept = Object.fromEntries(Object.entries(skills).filter(([, skill]) => shown(skill)));
  const { skills: _, ...rest } = agent;
  return (Object.keys(kept).length === 0 ? rest : { ...rest, skills: kept }) as T;
}

/** Turn-local catalog block for person-started skills activated on the current turn. */
export function startedSkillsCatalogBlock(
  agent: Pick<AgentManifest, "skills">,
  started: ReadonlySet<string>,
): string | undefined {
  if (started.size === 0 || !agent.skills) return undefined;
  const matched = Object.values(agent.skills).filter(
    (skill) => skill.disableModelInvocation === true && started.has(skill.name),
  );
  if (matched.length === 0) return undefined;
  return [
    "Skills started by the person for this turn:",
    "",
    formatSkillCatalog(matched.map(({ name, description }) => ({ name, description }))),
  ].join("\n");
}

/**
 * Replaces `name`'s enum/const in `load_skill` and `read_skill_resource` with a generic string
 * schema (and ensures the skill tools exist) so tool definitions remain identical across turns
 * without advertising person-started skill names before they are started.
 */
export function stableSkillTools(
  agent: Pick<AgentManifest, "skills">,
  tools: readonly DurableSessionTool[],
): DurableSessionTool[] {
  const allSkills = Object.values(agent.skills ?? {});
  const baseline = skillTools(allSkills);
  const relax = (tool: DurableSessionTool): DurableSessionTool => {
    if (tool.name !== LOAD_SKILL_TOOL && tool.name !== READ_SKILL_RESOURCE_TOOL) return tool;
    const props = tool.inputSchema.properties;
    if (!props || typeof props !== "object") return tool;
    return {
      ...tool,
      inputSchema: {
        ...tool.inputSchema,
        properties: { ...props, name: { type: "string", minLength: 1 } },
      },
    };
  };
  const next = tools.map(relax);
  const existing = new Set(next.map((tool) => tool.name));
  for (const candidate of baseline) {
    if (!existing.has(candidate.name)) next.push(relax(candidate));
  }
  return next;
}
