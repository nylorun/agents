/**
 * The `nylorun` server the Runtime lists in a turn's MCP facts: the tools it serves itself, for
 * the agents that declare its plugins, with the same definitions our engine offers, and the
 * operation a call of one names, whichever way a harness calls it.
 */
import { describe, expect, it } from "vitest";
import {
  ASK_LIMITS,
  DEFAULT_ENGINE_TOOL_LIMITS,
  PLUGIN_NAMES,
  connectedIn,
  connectionAnswerOf,
  connectionOf,
  cut,
  engineProjection,
  invalidPlan,
  isInteractionOperation,
  isInvalidRequest,
  isRuntimeServerTarget,
  memoryToolOf,
  planAnswerOf,
  planOf,
  pluginOf,
  pluginTools,
  questionAnswerOf,
  questionOf,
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

describe("the person's interactions the Runtime serves", () => {
  const all = { plan: true, ask: true, connections: true };
  const agent = manifest(declared("nylorun-memory", "nylorun-triggers", "nylorun-plan", "nylorun-interactions"));

  it("lists update_plan, ask and request_connection for the root agent of a turn that started here", () => {
    const [server] = runtimeServerFacts(agent, { memory: { access: "read_write" }, triggers: true, loop: all, interactions: true });
    expect(server!.tools.map((tool) => tool.name)).toEqual(["triggers", "memory", "update_plan", "ask", "request_connection"]);
    // The same bytes our engine offers as nylorun__<tool>, and the plugins' text.
    const projection = engineProjection(agent, undefined, DEFAULT_ENGINE_TOOL_LIMITS, { access: "read_write", root: true }, true, true, true, true);
    for (const fact of server!.tools) {
      const offered = projection.tools.find((tool) => tool.effectName === fact.name)!;
      expect(fact.description).toBe(offered.description);
      expect(fact.inputSchema).toEqual(offered.inputSchema);
    }
    expect(server!.instructions).toContain(pluginOf("nylorun-plan").instructions.update_plan);
    const interactions = pluginOf("nylorun-interactions").instructions;
    expect(server!.instructions).toContain([interactions._, interactions.ask, interactions.request_connection].join("\n"));
  });

  it("lists them only as the loop settings, the plugins and the turn say", () => {
    const tools = (turn: Parameters<typeof runtimeServerFacts>[1], of = agent) =>
      runtimeServerFacts(of, turn)[0]?.tools.map((tool) => tool.name) ?? [];
    // A turn that started before the Runtime served them keeps them in its harness.
    expect(tools({ triggers: false, loop: all })).toEqual([]);
    expect(tools({ triggers: false, loop: all, interactions: false })).toEqual([]);
    expect(tools({ triggers: false, interactions: true })).toEqual([]);
    expect(tools({ triggers: false, loop: { ask: true }, interactions: true })).toEqual(["ask"]);
    expect(tools({ triggers: false, loop: { plan: true, connections: true }, interactions: true })).toEqual([
      "update_plan",
      "request_connection",
    ]);
    // A plugin tool turned off, and a tool the agent defines itself, are left out.
    const off = manifest([{ name: "nylorun-interactions", tools: ["ask"], sha256: pluginOf("nylorun-interactions").sha256 }]);
    expect(tools({ triggers: false, loop: all, interactions: true }, off)).toEqual(["ask"]);
    const own = manifest(declared("nylorun-plan"), [{ name: "update_plan", description: "Mine.", inputSchema: { type: "object" } } as never]);
    expect(tools({ triggers: false, loop: all, interactions: true }, own)).toEqual([]);
    // An agent used as a tool is never listed them.
    const parent = manifest(declared("nylorun-plan"), [scout(declared("nylorun-plan", "nylorun-interactions")) as never]);
    expect(runtimeServerFacts(parent, { triggers: false, loop: all, interactions: true }).map((server) => server.agentId)).toEqual([
      undefined,
    ]);
  });

  it("names the operation of a call however a harness names it", () => {
    for (const tool of ["update_plan", "ask", "request_connection"] as const) {
      expect(runtimeOperationOf({ kind: "mcp", server: "nylorun", tool })).toBe(tool);
      expect(runtimeOperationOf({ kind: "runtime", operation: tool })).toBe(tool);
      expect(isInteractionOperation(tool)).toBe(true);
    }
    expect(isInteractionOperation("memory")).toBe(false);
    expect(isInteractionOperation(undefined)).toBe(false);
  });

  it("moves our engine's harness tools to the Runtime only when the facts list them", () => {
    const projection = engineProjection(agent, undefined, DEFAULT_ENGINE_TOOL_LIMITS, undefined, true, true, false, true);
    const listed = { servers: runtimeServerFacts(agent, { triggers: false, loop: all, interactions: true }) };
    const moved = withRuntimeServerFacts(projection.tools, listed, undefined);
    const of = (tools: readonly EngineTool[], name: string) => tools.find((tool) => tool.effectName === name)!;
    expect(moved.map((tool) => tool.name)).toEqual(projection.tools.map((tool) => tool.name));
    expect(of(moved, "update_plan").target).toEqual({ kind: "runtime", operation: "update_plan" });
    expect(of(moved, "ask").target).toEqual({ kind: "runtime", operation: "ask" });
    expect(of(moved, "request_connection").target).toEqual({ kind: "runtime", operation: "request_connection" });
    expect(of(moved, "update_plan").name).toBe("nylorun__update_plan");
    // A turn whose facts don't list them keeps them in the harness, as before.
    const before = {
      servers: runtimeServerFacts(agent, { memory: { access: "read_write" }, triggers: false, loop: all }),
    };
    const kept = withRuntimeServerFacts(projection.tools, before, undefined);
    for (const name of ["update_plan", "ask", "request_connection"]) expect(of(kept, name).target).toEqual({ kind: "harness" });
    expect(withRuntimeServerFacts(projection.tools, undefined, undefined)).toEqual(projection.tools);
  });
});

describe("what the Runtime and our harness both say", () => {
  it("cuts a plan and words its answer", () => {
    expect(planOf({ steps: [{ label: " Read ", state: "done", note: "" }] })).toEqual({
      steps: [{ label: "Read", state: "done" }],
      dropped: 0,
    });
    expect(planAnswerOf({ dropped: 0 })).toBe("Plan updated");
    expect(planAnswerOf({ dropped: 2 })).toBe("Plan updated: only the first 20 steps were kept.");
    expect(planOf({})).toMatch(/Give steps/);
    expect(invalidPlan("No.")).toEqual({ kind: "failed", code: "plan.invalid_input", message: "No." });
    expect(cut("abcdef", 4)).toBe("abc…");
  });

  it("asks a question and words the answer", () => {
    expect(questionOf({ question: " Which? ", choices: ["a", " ", "b"], why: "To pick." })).toEqual({
      prompt: "Which?",
      metadata: { kind: "question", choices: ["a", "b"], why: "To pick." },
    });
    expect(questionOf({ question: "Why?" })).toEqual({ prompt: "Why?", metadata: { kind: "question" } });
    const invalid = questionOf({});
    expect(isInvalidRequest(invalid)).toBe(true);
    expect(invalid).toMatchObject({ kind: "failed", code: "ask.invalid_input" });
    expect(questionOf({ question: "x".repeat(ASK_LIMITS.questionChars + 5) })).toMatchObject({
      prompt: expect.stringMatching(/…$/),
    });
    expect(questionAnswerOf("Blue")).toBe("Answer: Blue");
    expect(questionAnswerOf({ answer: "Red" })).toBe("Answer: Red");
    expect(questionAnswerOf({ pick: 2 })).toBe('Answer: {"pick":2}');
    expect(questionAnswerOf(undefined)).toBe("Answer: null");
  });

  it("asks for a connection and words the answer", () => {
    expect(connectionOf({ app: "GitHub", reason: "To read the repo." })).toEqual({
      app: "GitHub",
      prompt: "Connect GitHub: To read the repo.",
      metadata: { kind: "connection", app: "GitHub", reason: "To read the repo." },
    });
    expect(connectionOf({ app: "GitHub" })).toMatchObject({ kind: "failed", code: "connection.invalid_input" });
    expect(connectedIn(true)).toBe(true);
    expect(connectedIn({ connected: true })).toBe(true);
    expect(connectedIn("yes")).toBe(false);
    expect(connectionAnswerOf("GitHub", { connected: true })).toBe("Connected: GitHub");
    expect(connectionAnswerOf("GitHub", false)).toBe("Not connected: GitHub");
  });
});
