/**
 * Hosted trace events recorded during a turn: context injection (`context.injected`), sealed tool
 * validation failures (`tool.validation_failed`), reasoning summaries (`reasoning.summary`), and
 * delegated subagent compaction (`subagent.compaction`).
 */
import { afterEach, expect, it } from "vitest";
import { Agent } from "@nylorun/agents";
import { startTestTenant } from "../support/tenant.js";
import { deploy, openSession } from "../support/agents.js";
import { DEFAULT_HOST_TUNING, parseHostTuning, useHostTuning } from "../../src/tuning.js";
import type { ModelProvider } from "../../src/core/provider.js";

const APP = "trace-events-token-aaaaaaaaaaa";
const headers = { authorization: `Bearer ${APP}`, "content-type": "application/json" };

afterEach(() => {
  useHostTuning(DEFAULT_HOST_TUNING);
});

async function send(url: string, id: string, key: string, extra: Record<string, unknown> = {}) {
  return fetch(`${url}/v1/sessions/${id}/commands`, {
    method: "POST",
    headers,
    body: JSON.stringify({ type: "message", requestId: key, idempotencyKey: key, content: "go", ...extra }),
  });
}

async function settled(url: string, id: string) {
  let session: Record<string, any> = { status: "" };
  for (let attempt = 0; attempt < 400 && !["completed", "failed"].includes(session.status); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    session = (await (await fetch(`${url}/v1/sessions/${id}`, { headers })).json()) as Record<string, any>;
  }
  return session;
}

it("records context.injected, tool.validation_failed, reasoning.summary, and subagent.compaction on hosted turns", async () => {
  const { tuning } = parseHostTuning(
    JSON.stringify({ engine: { compaction: { threshold: 260, keepTokens: 60 } } }),
  );
  useHostTuning(tuning);

  let step = 0;
  let subagentCalls = 0;
  const modelProvider: ModelProvider = async (effect) => {
    if ((effect as { purpose?: unknown }).purpose === "summary") {
      return { output: [{ type: "text", text: "## Anchored Facts & Constraints\nKept\n\n## Recent Progress & Next Steps\nDone" }] };
    }
    const call = effect.input as { tools?: { name: string }[]; prompt?: unknown };
    const isSubagent = (effect as { agent?: unknown }).agent !== undefined;
    if (isSubagent) {
      subagentCalls += 1;
      if (subagentCalls === 1) {
        return {
          output: [
            { type: "text", text: `Inspecting logs ${"detail ".repeat(180)}` },
            { type: "tool-call", id: "sub_1", name: "missing_sub_tool", args: {} },
          ],
          usage: { inputTokens: 160, outputTokens: 190, totalTokens: 350 },
          evidence: { extras: { contextWindow: 8_192, maxOutputTokens: 256 } },
        };
      }
      return {
        output: [{ type: "text", text: "Subagent finished cleanly after compacting." }],
        usage: { inputTokens: 120, outputTokens: 20, totalTokens: 140 },
        evidence: { extras: { contextWindow: 8_192, maxOutputTokens: 256 } },
      };
    }

    step += 1;
    if (step === 1) {
      // Emit a reasoning block alongside an unknown tool call (`tool.validation_failed`).
      return {
        output: [
          { type: "reasoning", text: "Evaluating arguments before invoking ping and worker." },
          { type: "tool-call", id: "bad_1", name: "missing_tool", args: {} },
        ],
      };
    }
    if (step === 2) {
      const workerTool = (call.tools ?? []).find((t) => t.name === "worker")?.name ?? "worker";
      return {
        output: [{ type: "tool-call", id: "del_1", name: workerTool, args: { task: "Inspect notes." } }],
      };
    }
    return {
      output: [
        { type: "reasoning", text: "Synthesizing subagent findings into final answer." },
        { type: "text", text: "All checks completed." },
      ],
    };
  };

  const runtime = await startTestTenant({
    mode: "test",
    applicationKey: APP,
    vaultKek: null,
    modelProvider,
  });
  try {
    const worker = Agent({
      id: "worker",
      name: "Worker",
      description: "Inspects detailed notes.",
      instructions: "Inspect detailed notes thoroughly.",
    });
    const root = Agent({
      id: "ops",
      name: "ops",
      instructions: "Coordinate checks and delegate to worker when asked.",
    })
      .subagents(worker)
      .build();

    await deploy(runtime.url, headers, root);
    expect((await openSession(runtime.url, headers, "s1", { agent: "ops", ownerUserId: "ada" })).ok).toBe(true);

    const sent = await send(runtime.url, "s1", "m1", {
      context: [{ type: "ops", value: { zone: "iad-1" } }],
    });
    expect(sent.ok, await sent.clone().text()).toBe(true);
    expect((await settled(runtime.url, "s1")).status).toBe("completed");

    const res = await fetch(`${runtime.url}/v1/sessions/s1/items`, { headers });
    const { items } = (await res.json()) as { items: { type: string; payload: Record<string, unknown> }[] };

    const injected = items.filter((item) => item.type === "context.injected");
    expect(injected.some((item) => item.payload.kind === "message_context")).toBe(true);

    const validationFailed = items.filter((item) => item.type === "tool.validation_failed");
    expect(validationFailed.length).toBeGreaterThanOrEqual(1);
    expect(validationFailed[0]!.payload).toMatchObject({
      toolName: "missing_tool",
      code: "tool.unknown",
    });

    const reasoningSummaries = items.filter((item) => item.type === "reasoning.summary");
    expect(reasoningSummaries.length).toBeGreaterThanOrEqual(1);
    expect(String(reasoningSummaries[0]!.payload.summary)).toContain("Evaluating arguments");

    const subCompactions = items.filter((item) => item.type === "subagent.compaction");
    expect(subCompactions.length).toBeGreaterThanOrEqual(1);
    expect(subCompactions[0]!.payload).toMatchObject({
      trigger: "threshold",
      agent: expect.objectContaining({ id: "worker" }),
    });
  } finally {
    await runtime.close();
  }
});
