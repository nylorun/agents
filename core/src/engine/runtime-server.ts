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
 * agent when the version declares them. For the root agent of a turn the Runtime serves the
 * person's interactions in (`RuntimeServerTurn.interactions`), it also lists `update_plan`,
 * `ask` and `request_connection` when the version's loop settings turn them on.
 */
import type { AgentManifest } from "../types/manifest.js";
import type { EffectTarget } from "../harness-api/messages.js";
import type { McpFacts, McpServerFact } from "../harness-api/mcp.js";
import { delegatesOf } from "../definition/delegate.js";
import {
  ASK_TOOL,
  MEMORY_TOOL,
  REQUEST_CONNECTION_TOOL,
  TRIGGERS_TOOL,
  UPDATE_PLAN_TOOL,
  askToolOf,
  connectionToolOf,
  memoryToolOf,
  planToolOf,
  triggersToolOf,
  type EngineTool,
} from "./tools.js";
import { RUNTIME_SERVER, pluginOf, type PluginName } from "../plugins/index.js";

/** An operation the Runtime serves itself (`EffectTarget`'s `runtime` kind). */
export type RuntimeOperation = Extract<EffectTarget, { kind: "runtime" }>["operation"];

/**
 * The tools our engine once ran itself (`harness` calls) that the Runtime now serves: a turn that
 * started before it served them keeps them in the harness, as their target is in each call's
 * request hash.
 */
const INTERACTIONS: readonly RuntimeOperation[] = [UPDATE_PLAN_TOOL, ASK_TOOL, REQUEST_CONNECTION_TOOL];

/** The tools the `nylorun` server lists: those the Runtime serves through it. */
const SERVED: readonly RuntimeOperation[] = [TRIGGERS_TOOL, MEMORY_TOOL, ...INTERACTIONS];

/** What the Runtime knows of a turn that decides the `nylorun` server's tools. */
export interface RuntimeServerTurn {
  /** The session's Agent has a memory, with this access (`turn.start.memory`). */
  readonly memory?: { readonly access: "read_write" | "read_only" };
  /** The version declares the triggers the agent sets up itself (`turn.start.agent.triggers`). */
  readonly triggers: boolean;
  /**
   * The version's loop settings (`turn.start.loop`): `plan: true` turns on `update_plan`,
   * `ask: true` turns on `ask`, and `connections: true` turns on `request_connection`, for the
   * root agent.
   */
  readonly loop?: { readonly plan?: unknown; readonly ask?: unknown; readonly connections?: unknown };
  /**
   * The turn's first segment started on a Runtime that serves `update_plan`, `ask` and
   * `request_connection`: only then are they listed, as a turn never changes a tool's target.
   * Absent: false.
   */
  readonly interactions?: boolean;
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
  const text = (plugin: PluginName, section: string) => pluginOf(plugin).instructions[section]!;
  const tools: EngineTool[] = [];
  const sections: string[] = [];
  // In the order our engine offers them: triggers, memory, update_plan, ask, request_connection.
  if (root && turn.triggers && on("nylorun-triggers", TRIGGERS_TOOL) && !own(TRIGGERS_TOOL)) {
    tools.push(triggersToolOf());
    sections.push(text("nylorun-triggers", "triggers"));
  }
  // An agent used as a tool reads the memory whatever it declares, as our engine offers it.
  if (turn.memory !== undefined && (!root || on("nylorun-memory", MEMORY_TOOL))) {
    const writes = root && turn.memory.access === "read_write";
    tools.push(memoryToolOf(writes));
    sections.push(text("nylorun-memory", writes ? "memory" : "memory.view"));
  }
  const interactions = root && turn.interactions === true;
  if (interactions && turn.loop?.plan === true && on("nylorun-plan", UPDATE_PLAN_TOOL) && !own(UPDATE_PLAN_TOOL)) {
    tools.push(planToolOf());
    sections.push(text("nylorun-plan", UPDATE_PLAN_TOOL));
  }
  const asking = interactions && turn.loop?.ask === true && on("nylorun-interactions", ASK_TOOL) && !own(ASK_TOOL);
  const connecting =
    interactions &&
    turn.loop?.connections === true &&
    on("nylorun-interactions", REQUEST_CONNECTION_TOOL) &&
    !own(REQUEST_CONNECTION_TOOL);
  if (asking) tools.push(askToolOf());
  if (connecting) tools.push(connectionToolOf());
  // One section for the plugin, as our engine writes it: its heading, then each tool's text.
  if (asking || connecting)
    sections.push(
      [
        text("nylorun-interactions", "_"),
        ...(asking ? [text("nylorun-interactions", ASK_TOOL)] : []),
        ...(connecting ? [text("nylorun-interactions", REQUEST_CONNECTION_TOOL)] : []),
      ].join("\n"),
    );
  if (tools.length === 0) return undefined;
  return {
    name: RUNTIME_SERVER,
    instructions: [SERVER_HEADING, ...sections].join("\n\n"),
    tools: tools.map((tool) => ({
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
 * `nylorun` server it lists (`memory`, `triggers`, `update_plan`, `ask`, `request_connection`),
 * which a harness calls as an MCP tool. `undefined` for any other target.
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
 * True for an operation the Runtime serves only in a turn whose first segment started on a
 * Runtime that serves it (`RuntimeServerTurn.interactions`): `update_plan`, `ask` and
 * `request_connection`.
 */
export function isInteractionOperation(operation: RuntimeOperation | undefined): boolean {
  return operation !== undefined && INTERACTIONS.includes(operation);
}

/**
 * Our engine's tools for an agent, with each Runtime-served tool's definition (description,
 * input and output schemas) as the turn's `nylorun` server lists it, so the Runtime decides what
 * the model reads of its own tools. The tools keep our engine's names, order and effect names.
 * `update_plan`, `ask` and `request_connection`, which our engine runs itself (`harness`), become
 * the Runtime's (`{kind: "runtime", operation}`) when the facts list them: in a turn that started
 * on a Runtime that serves them, and only then, so a turn never changes a call's target. A tool
 * the facts don't list keeps our engine's own definition and target.
 */
export function withRuntimeServerFacts(
  tools: readonly EngineTool[],
  facts: McpFacts | undefined,
  agentId: string | undefined,
): EngineTool[] {
  const server = facts?.servers.find((item) => item.name === RUNTIME_SERVER && item.agentId === agentId);
  if (server === undefined) return [...tools];
  return tools.map((tool) => {
    const effectName = tool.effectName ?? tool.name;
    const moved =
      tool.target?.kind === "harness" && (INTERACTIONS as readonly string[]).includes(effectName)
        ? (effectName as RuntimeOperation)
        : undefined;
    const operation = runtimeOperationOf(tool.target) ?? moved;
    if (operation === undefined) return tool;
    const fact = server.tools.find((item) => item.name === effectName);
    if (fact === undefined) return tool;
    const { description: _description, outputSchema: _outputSchema, ...rest } = tool;
    return {
      ...rest,
      ...(moved === undefined ? {} : { target: { kind: "runtime" as const, operation: moved } }),
      ...(fact.description === undefined ? {} : { description: fact.description }),
      inputSchema: fact.inputSchema as EngineTool["inputSchema"],
      ...(fact.outputSchema === undefined ? {} : { outputSchema: fact.outputSchema as EngineTool["outputSchema"] }),
    };
  });
}
