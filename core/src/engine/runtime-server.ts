/**
 * The `nylorun` server: the Runtime's own tools, which it serves itself, listed in a turn's MCP
 * facts (`turn.start.mcp`) like any server's, so every harness that speaks the Harness API can
 * offer them. A harness calls one as an MCP tool (`{kind: "mcp", server: "nylorun", tool}`), and
 * the Runtime answers the call in the transaction that journals it, as it answers the `runtime`
 * operation of the same name. Our harness keeps its own wording and order of these tools and
 * takes their definitions from the facts (`withRuntimeServerFacts`).
 *
 * The Runtime lists a tool for an agent of the turn's tree that declares the Runtime's plugins
 * (`engine.plugins`), on the same conditions our engine's projection offers it, from the same
 * definitions, so both read the same bytes: `memory` when the session's Agent has a memory (its
 * writes for the root agent with read-write access, `view` otherwise), and `triggers` for the root
 * agent when the version declares them.
 */
import type { AgentManifest } from "../types/manifest.js";
import type { EffectTarget } from "../harness-api/messages.js";
import type { McpFacts, McpServerFact } from "../harness-api/mcp.js";
import { delegatesOf } from "../definition/delegate.js";
import { MEMORY_TOOL, TRIGGERS_TOOL, memoryToolOf, triggersToolOf, type EngineTool } from "./tools.js";
import { RUNTIME_SERVER, pluginOf, type PluginName } from "../plugins/index.js";

/** An operation the Runtime serves itself (`EffectTarget`'s `runtime` kind). */
export type RuntimeOperation = Extract<EffectTarget, { kind: "runtime" }>["operation"];

/** The tools the `nylorun` server lists: those the Runtime serves through it. */
const SERVED: readonly RuntimeOperation[] = [TRIGGERS_TOOL, MEMORY_TOOL];

/** What the Runtime knows of a turn that decides the `nylorun` server's tools. */
export interface RuntimeServerTurn {
  /** The session's Agent has a memory, with this access (`turn.start.memory`). */
  readonly memory?: { readonly access: "read_write" | "read_only" };
  /** The version declares the triggers the agent sets up itself (`turn.start.agent.triggers`). */
  readonly triggers: boolean;
}

/** The first line of the `nylorun` server's text. */
const SERVER_HEADING = "The Runtime's own tools, from the plugins this agent declares.";

/**
 * The `nylorun` server for each agent of `manifest`'s tree that declares the Runtime's plugins and
 * is served one of its tools: none for an agent that declares no plugins (our engine offers its
 * tools by their own names) or is served none.
 */
export function runtimeServerFacts(manifest: AgentManifest, turn: RuntimeServerTurn): McpServerFact[] {
  const agents: { manifest: AgentManifest; agentId?: string }[] = [
    { manifest },
    ...delegatesOf(manifest).map(({ manifest: child }) => ({ manifest: child, agentId: child.id })),
  ];
  return agents.flatMap(({ manifest: agent, agentId }) => {
    const server = serverOf(agent, agentId === undefined, turn);
    return server === undefined ? [] : [{ ...(agentId === undefined ? {} : { agentId }), ...server }];
  });
}

function serverOf(
  agent: AgentManifest,
  root: boolean,
  turn: RuntimeServerTurn,
): Omit<McpServerFact, "agentId"> | undefined {
  const declared = agent.engine?.plugins;
  if (declared === undefined) return undefined;
  const on = (plugin: PluginName, tool: string) =>
    declared.some((item) => item.name === plugin && item.tools.includes(tool));
  const own = (name: string) => (agent.tools ?? []).some((tool) => tool.name === name);
  const tools: { tool: EngineTool; text: string }[] = [];
  // In the order our engine offers them: triggers, then memory.
  if (root && turn.triggers && on("nylorun-triggers", TRIGGERS_TOOL) && !own(TRIGGERS_TOOL))
    tools.push({ tool: triggersToolOf(), text: pluginOf("nylorun-triggers").instructions.triggers! });
  // An agent used as a tool reads the memory whatever it declares, as our engine offers it.
  if (turn.memory !== undefined && (!root || on("nylorun-memory", MEMORY_TOOL))) {
    const writes = root && turn.memory.access === "read_write";
    tools.push({
      tool: memoryToolOf(writes),
      text: pluginOf("nylorun-memory").instructions[writes ? "memory" : "memory.view"]!,
    });
  }
  if (tools.length === 0) return undefined;
  return {
    name: RUNTIME_SERVER,
    instructions: [SERVER_HEADING, ...tools.map((item) => item.text)].join("\n\n"),
    tools: tools.map(({ tool }) => ({
      name: tool.effectName ?? tool.name,
      ...(tool.description === undefined ? {} : { description: tool.description }),
      inputSchema: tool.inputSchema,
      ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
      enabled: true,
      // The Runtime's tools are never deferred behind tool_search.
      deferred: false,
    })),
  };
}

/**
 * The operation the Runtime serves for a call's target: a `runtime` operation, or a tool of the
 * `nylorun` server it lists (`memory`, `triggers`), which a harness calls as an MCP tool.
 * `undefined` for any other target.
 */
export function runtimeOperationOf(target: EffectTarget | undefined): RuntimeOperation | undefined {
  if (target?.kind === "runtime") return target.operation;
  if (target?.kind === "mcp" && target.server === RUNTIME_SERVER)
    return (SERVED as readonly string[]).includes(target.tool) ? (target.tool as RuntimeOperation) : undefined;
  return undefined;
}

/** True when `target` names the `nylorun` server, whether or not it lists the tool. */
export function isRuntimeServerTarget(target: EffectTarget | undefined): boolean {
  return target?.kind === "mcp" && target.server === RUNTIME_SERVER;
}

/**
 * Our engine's tools for an agent, with each Runtime-served tool's definition (description,
 * input and output schemas) as the turn's `nylorun` server lists it, so the Runtime decides what
 * the model reads of its own tools. The tools keep our engine's names, order, targets and effect
 * names, so a turn's effects are the same whichever Runtime listed them. A tool the facts don't
 * list keeps our engine's own definition.
 */
export function withRuntimeServerFacts(
  tools: readonly EngineTool[],
  facts: McpFacts | undefined,
  agentId: string | undefined,
): EngineTool[] {
  const server = facts?.servers.find((item) => item.name === RUNTIME_SERVER && item.agentId === agentId);
  if (server === undefined) return [...tools];
  return tools.map((tool) => {
    const operation = runtimeOperationOf(tool.target);
    if (operation === undefined) return tool;
    const fact = server.tools.find((item) => item.name === (tool.effectName ?? tool.name));
    if (fact === undefined) return tool;
    const { description: _description, outputSchema: _outputSchema, ...rest } = tool;
    return {
      ...rest,
      ...(fact.description === undefined ? {} : { description: fact.description }),
      inputSchema: fact.inputSchema as EngineTool["inputSchema"],
      ...(fact.outputSchema === undefined ? {} : { outputSchema: fact.outputSchema as EngineTool["outputSchema"] }),
    };
  });
}
