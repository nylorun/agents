/**
 * Programmatic tool calling: a `bash` call of an agent that declares `engine.programmaticTools`,
 * on a computer, gets a handler for its program's tool calls. Each call is the agent's MCP tool,
 * checked against its schema and resolved as an effect nested in the command's, naming it as
 * `caller`; the program gets the tool's whole result, within the command's limits.
 */
import { describe, expect, it } from "vitest";
import { RUNTIME_LIMIT_DEFAULTS, type HarnessChannel } from "@nylorun/core/harness-api";
import { engineConfig } from "./fixtures.js";
import { apiHost } from "../src/api/host.js";
import type {
  HarnessExecutors,
  HarnessRun,
  ProgramToolAnswer,
  ProgramToolCall,
} from "../src/api/executors.js";
import type { HostEffect } from "../src/run/durable.js";
import type { McpToolSet } from "../src/tools/mcp.js";

const bash = {
  kind: "tool",
  effectId: "t1:0:tool:call-1",
  sessionId: "s1",
  turnId: "t1",
  agentId: "bot",
  manifestHash: "h",
  toolName: "bash",
  target: { kind: "sandbox" },
  input: { command: "python3 run.py" },
  context: { callId: "call-1", invocationId: "inv-1", stepId: "step-1", idempotencyKey: "k1" },
} as unknown as HostEffect;

const mcp = {
  tools: [
    {
      name: "billing__refund",
      agentId: "bot",
      inputSchema: {
        type: "object",
        properties: { charge: { type: "string" } },
        required: ["charge"],
      },
      target: { kind: "mcp", server: "billing", tool: "refund" },
    },
  ],
} as unknown as McpToolSet;

function setup(options: {
  calls: readonly Omit<ProgramToolCall, "seq">[];
  programmatic?: boolean;
  computer?: boolean;
  limits?: { calls: number; concurrentCalls: number };
  held?: boolean;
}) {
  const intents: HostEffect[] = [];
  const answers: ProgramToolAnswer[] = [];
  let offered = false;
  const channel = {
    async request(method: string, params: Record<string, unknown>) {
      if (method === "effect.intent") {
        const effect = params.effect as HostEffect;
        intents.push(effect);
        if (options.held && effect.effectId !== bash.effectId)
          return {
            status: "completed",
            outcome: { value: { kind: "failed", code: "tool.needs_approval", message: "asks" } },
          };
        return { status: "execute" };
      }
      if (method === "effect.outcome")
        return { status: "completed", outcome: { value: params.value } };
      throw new Error(`unexpected ${method}`);
    },
  } as unknown as HarnessChannel;
  const executors: HarnessExecutors = {
    model: async () => ({}),
    async tool(effect, _signal, _run, call) {
      if (effect.target?.kind === "mcp")
        return {
          kind: "completed",
          output: { refunded: (effect.input as { charge: string }).charge },
        };
      offered = call?.toolCalls !== undefined;
      let seq = 0;
      for (const made of options.calls) {
        seq += 1;
        if (call?.toolCalls) answers.push(await call.toolCalls({ seq, ...made }));
      }
      return { kind: "completed", output: { exitCode: 0, stdout: "", stderr: "" } };
    },
    recovers: { model: false, tool: () => false },
  };
  const run: HarnessRun = {
    runId: "r1",
    grant: {} as HarnessRun["grant"],
    start: {
      outcomes: [],
      limits: RUNTIME_LIMIT_DEFAULTS,
      manifest: {
        id: "bot",
        engine: options.programmatic === false ? {} : { programmaticTools: true },
      },
      routing: { sandbox: { computer: options.computer ?? true } },
    } as unknown as HarnessRun["start"],
    signal: new AbortController().signal,
  };
  const host = apiHost(
    channel,
    executors,
    run,
    engineConfig(options.limits ? { programTools: options.limits } : {}),
    mcp,
  );
  return { host, intents, answers, offered: () => offered };
}

describe("tool calls from a command's code", () => {
  it("run as effects nested in the command's, naming it as caller", async () => {
    const h = setup({
      calls: [
        { name: "billing__refund", input: { charge: "ch_1" } },
        { server: "billing", tool: "refund", input: { charge: "ch_2" } },
      ],
    });
    expect(await h.host.resolveEffect(bash)).toMatchObject({ status: "completed" });
    expect(h.answers).toEqual([{ output: { refunded: "ch_1" } }, { output: { refunded: "ch_2" } }]);
    const nested = h.intents.slice(1);
    expect(nested.map((effect) => effect.effectId)).toEqual([
      "t1:0:tool:call-1/c1",
      "t1:0:tool:call-1/c2",
    ]);
    expect(nested[0]).toMatchObject({
      toolName: "billing__refund",
      target: { kind: "mcp", server: "billing", tool: "refund" },
      context: {
        callId: "call-1/c1",
        invocationId: "inv-1",
        idempotencyKey: "k1/c1",
        caller: { kind: "code", callId: "call-1" },
      },
    });
    expect(nested[0]!.context).not.toHaveProperty("stepId");
  });

  it("fail in the program for an unknown tool, bad input, a held call or past the limit", async () => {
    const h = setup({
      calls: [
        { name: "nope__x", input: {} },
        { name: "billing__refund", input: {} },
        { name: "billing__refund", input: { charge: "ch_1" } },
        { name: "billing__refund", input: { charge: "ch_2" } },
      ],
      held: true,
      limits: { calls: 3, concurrentCalls: 1 },
    });
    await h.host.resolveEffect(bash);
    expect(h.answers.map((answer) => ("error" in answer ? answer.error.code : "output"))).toEqual([
      "tool.unknown",
      "tool.invalid-arguments",
      "tool.needs_approval",
      "tool.call_limit",
    ]);
  });

  it("are offered only to an agent that declares it, on a computer", async () => {
    for (const off of [{ programmatic: false }, { computer: false }]) {
      const h = setup({ calls: [], ...off });
      await h.host.resolveEffect(bash);
      expect(h.offered()).toBe(false);
    }
    const h = setup({ calls: [] });
    await h.host.resolveEffect(bash);
    expect(h.offered()).toBe(true);
  });
});
