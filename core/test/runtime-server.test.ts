/**
 * The `nylorun` server the Runtime lists in a turn's MCP facts: the tools it serves itself, for
 * the agents that declare its plugins, with the same definitions our engine offers, and the
 * operation a call of one names, whichever way a harness calls it.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINE_TOOL_LIMITS,
  PLUGIN_NAMES,
  engineProjection,
  isRuntimeServerTarget,
  memoryToolOf,
  pluginOf,
  pluginTools,
  runtimeOperationOf,
  runtimeServerFacts,
  withRuntimeServerFacts,
  type EngineTool,
} from "../src/engine/index.js";
import type { AgentManifest, HarnessEnginePlugin } from "../src/types/manifest.js";

const declared = (...names: (typeof PLUGIN_NAMES)[number][]): HarnessEnginePlugin[] =>
  names.map((name) => ({ name, tools: pluginTools(name), sha256: pluginOf(name).sha256 }));

function manifest(plugins: HarnessEnginePlugin[] | undefined, tools: AgentManifest["tools"] = []): AgentManifest {
  return {
    manifestSchemaVersion: 7,
    id: "helper",
    instructions: ["Help."],
    ...(tools.length > 0 ? { tools } : {}),
    ...(plugins === undefined ? {} : { engine: { plugins } }),
  } as AgentManifest;
}

const scout = (plugins: HarnessEnginePlugin[] | undefined) => ({
  name: "scout",
  description: "Looks.",
  inputSchema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
  agent: { ...manifest(plugins), id: "scout", description: "Looks." },
});

describe("the nylorun server's facts", () => {
  it("lists triggers and memory for the root agent, as our engine defines them", () => {
    const agent = manifest(declared("nylorun-memory", "nylorun-triggers", "nylorun-plan"));
    const [server, ...rest] = runtimeServerFacts(agent, { memory: { access: "read_write" }, triggers: true });
    expect(rest).toEqual([]);
    expect(server!.name).toBe("nylorun");
    expect(server!.agentId).toBeUndefined();
    expect(server!.tools.map((tool) => tool.name)).toEqual(["triggers", "memory"]);
    for (const tool of server!.tools) {
      expect(tool.enabled).toBe(true);
      expect(tool.deferred).toBe(false);
    }
    // The same bytes our engine offers as nylorun__memory and nylorun__triggers.
    const projection = engineProjection(agent, undefined, DEFAULT_ENGINE_TOOL_LIMITS, { access: "read_write", root: true }, false, false, true, false);
    for (const fact of server!.tools) {
      const offered = projection.tools.find((tool) => tool.effectName === fact.name)!;
      expect(offered.name).toBe(`nylorun__${fact.name}`);
      expect(fact.description).toBe(offered.description);
      expect(fact.inputSchema).toEqual(offered.inputSchema);
    }
    expect(server!.instructions).toContain(pluginOf("nylorun-memory").instructions.memory);
    expect(server!.instructions).toContain(pluginOf("nylorun-triggers").instructions.triggers);
  });

  it("lists nothing the version or the Agent doesn't give the agent", () => {
    const agent = manifest(declared("nylorun-memory", "nylorun-triggers"));
    expect(runtimeServerFacts(agent, { triggers: false })).toEqual([]);
    expect(runtimeServerFacts(agent, { triggers: true })[0]!.tools.map((tool) => tool.name)).toEqual(["triggers"]);
    // An agent that declares no plugins is offered its tools by their own names.
    expect(runtimeServerFacts(manifest(undefined), { memory: { access: "read_write" }, triggers: true })).toEqual([]);
    // A plugin whose tool the agent turned off, and a tool the agent defines itself, are left out.
    const off = manifest([{ name: "nylorun-memory", tools: [], sha256: pluginOf("nylorun-memory").sha256 }]);
    expect(runtimeServerFacts(off, { memory: { access: "read_write" }, triggers: false })).toEqual([]);
    const own = manifest(declared("nylorun-triggers"), [{ name: "triggers", description: "Mine.", inputSchema: { type: "object" } } as never]);
    expect(runtimeServerFacts(own, { triggers: true })).toEqual([]);
  });

  it("gives read-only access and agents used as tools the view only", () => {
    const [readOnly] = runtimeServerFacts(manifest(declared("nylorun-memory")), { memory: { access: "read_only" }, triggers: true });
    expect(readOnly!.tools[0]!.inputSchema).toEqual(memoryToolOf(false).inputSchema);
    const parent = manifest(declared("nylorun-memory"), [scout(declared("nylorun-plan")) as never]);
    const servers = runtimeServerFacts(parent, { memory: { access: "read_write" }, triggers: true });
    expect(servers.map((server) => server.agentId)).toEqual([undefined, "scout"]);
    expect(servers[0]!.tools[0]!.inputSchema).toEqual(memoryToolOf(true).inputSchema);
    expect(servers[1]!.tools.map((tool) => tool.name)).toEqual(["memory"]);
    expect(servers[1]!.tools[0]!.inputSchema).toEqual(memoryToolOf(false).inputSchema);
    expect(servers[1]!.instructions).toContain(pluginOf("nylorun-memory").instructions["memory.view"]);
  });
});

describe("a call of the Runtime's tools", () => {
  it("names the same operation as an MCP call of the nylorun server or a runtime effect", () => {
    expect(runtimeOperationOf({ kind: "mcp", server: "nylorun", tool: "memory" })).toBe("memory");
    expect(runtimeOperationOf({ kind: "mcp", server: "nylorun", tool: "triggers" })).toBe("triggers");
    expect(runtimeOperationOf({ kind: "runtime", operation: "memory" })).toBe("memory");
    expect(runtimeOperationOf({ kind: "runtime", operation: "schedule_wake" })).toBe("schedule_wake");
    // schedule_wake is no tool of the server, and another server's memory is its own.
    expect(runtimeOperationOf({ kind: "mcp", server: "nylorun", tool: "schedule_wake" })).toBeUndefined();
    expect(runtimeOperationOf({ kind: "mcp", server: "notes", tool: "memory" })).toBeUndefined();
    expect(runtimeOperationOf({ kind: "harness" })).toBeUndefined();
    expect(runtimeOperationOf(undefined)).toBeUndefined();
    expect(isRuntimeServerTarget({ kind: "mcp", server: "nylorun", tool: "nope" })).toBe(true);
    expect(isRuntimeServerTarget({ kind: "mcp", server: "notes", tool: "memory" })).toBe(false);
  });
});

describe("our engine's tools with the server's definitions", () => {
  const ours: EngineTool[] = [
    { name: "load_skill", inputSchema: { type: "object" }, target: { kind: "harness" } },
    { ...memoryToolOf(true), name: "nylorun__memory", effectName: "memory" },
  ];

  it("keeps names, order, targets and effect names, and takes the Runtime's definition", () => {
    const facts = {
      servers: [
        {
          name: "nylorun",
          tools: [{ name: "memory", description: "The Runtime's words.", inputSchema: { type: "object", properties: { command: { type: "string" } } }, enabled: true }],
        },
      ],
    };
    const tools = withRuntimeServerFacts(ours, facts, undefined);
    expect(tools.map((tool) => tool.name)).toEqual(["load_skill", "nylorun__memory"]);
    expect(tools[0]).toBe(ours[0]);
    expect(tools[1]).toMatchObject({
      name: "nylorun__memory",
      effectName: "memory",
      target: { kind: "runtime", operation: "memory" },
      description: "The Runtime's words.",
      inputSchema: { type: "object", properties: { command: { type: "string" } } },
    });
  });

  it("keeps our engine's definitions when the facts list no server for the agent", () => {
    expect(withRuntimeServerFacts(ours, undefined, undefined)).toEqual(ours);
    const other = { servers: [{ agentId: "scout", name: "nylorun", tools: [] }] };
    expect(withRuntimeServerFacts(ours, other, undefined)).toEqual(ours);
  });
});
