/**
 * A model call's input parts (`gates/prompt-parts.ts`): what each part of the call counts toward,
 * and that the parts add up to the input the provider reported.
 */
import { describe, expect, it } from "vitest";
import { MEDIA_CHARS, promptParts } from "../../src/gates/prompt-parts.js";
import { usageRow } from "../../src/gates/meter.js";
import type { ModelGateRequest } from "../../src/gates/model-gate.js";
import type { RuntimeModelCall } from "../../src/contracts.js";

const text = (t: string) => ({ type: "text" as const, text: t });
const call: RuntimeModelCall = {
  executionId: "e",
  tools: [{ name: "bash", description: "Run a command", inputSchema: { type: "object" } }],
  prompt: [
    { kind: "instructions", role: "system", content: [text("i".repeat(400))] },
    { kind: "message", role: "user", content: [text("u".repeat(100))] },
    {
      kind: "message",
      role: "assistant",
      content: [text("a".repeat(50)), { type: "tool-call", id: "c1", name: "bash", args: { cmd: "ls" } }],
    },
    { kind: "tool-result", toolCallId: "c1", toolName: "bash", status: "completed", content: [text("o".repeat(300))] },
    { kind: "message", role: "user", content: [{ type: "media", mediaType: "image/png", reference: { id: "f1" } }] },
    {
      kind: "message",
      role: "user",
      content: [text("Earlier parts of this conversation were summarized to fit the context window.\n<summary>s</summary>")],
    },
    { kind: "context", role: "user", content: [text("c".repeat(80))] },
  ],
};

describe("promptParts", () => {
  it("puts each part of the call where it belongs and adds up to the reported input", () => {
    const parts = promptParts(call, 10_000)!;
    expect(Object.values(parts).reduce((a, b) => a + b, 0)).toBe(10_000);
    expect(parts.instructions).toBeGreaterThan(0);
    expect(parts.tools).toBeGreaterThan(0);
    expect(parts.messages).toBeGreaterThan(0);
    expect(parts.toolOutputs).toBeGreaterThan(0);
    expect(parts.summary).toBeGreaterThan(0);
    expect(parts.context).toBeGreaterThan(0);
    // The image counts as a file at a fixed size, the largest part here.
    expect(parts.files).toBe(Math.max(...Object.values(parts)));
    // Instructions (400 chars) outweigh tool outputs (300), which outweigh the context (80).
    expect(parts.instructions).toBeGreaterThan(parts.toolOutputs);
    expect(parts.toolOutputs).toBeGreaterThan(parts.context);
  });

  it("scales the characters to the tokens in proportion", () => {
    const only: RuntimeModelCall = {
      executionId: "e",
      tools: [],
      prompt: [
        { kind: "instructions", role: "system", content: [text("i".repeat(300))] },
        { kind: "message", role: "user", content: [text("u".repeat(100))] },
      ],
    };
    expect(promptParts(only, 1_000)).toEqual({
      instructions: 750,
      tools: 0,
      messages: 250,
      toolOutputs: 0,
      files: 0,
      summary: 0,
      context: 0,
    });
    expect(MEDIA_CHARS).toBe(6_400);
  });

  it("has nothing to say without reported input or anything to measure", () => {
    expect(promptParts(call, 0)).toBeUndefined();
    expect(promptParts({ executionId: "e", tools: [], prompt: [] }, 500)).toBeUndefined();
  });
});

describe("usageRow", () => {
  it("keeps the call's input parts, scaled to uncached, cached and written input together", () => {
    const request: ModelGateRequest = {
      tenantId: "t",
      sessionId: "s1",
      turnId: "turn-1",
      agentId: "bot",
      effectId: "turn-1:0:model:1",
      invocationId: "1",
      call,
    };
    const row = usageRow(
      request,
      {
        output: [text("hi")],
        finishReason: "stop",
        usage: { inputTokens: 100, cachedTokens: 800, cacheWriteTokens: 100, outputTokens: 5, totalTokens: 1_005 },
      },
      new Date("2030-05-17T13:45:00.000Z"),
    )!;
    const parts = row.promptParts as Record<string, number>;
    expect(Object.values(parts).reduce((a, b) => a + b, 0)).toBe(1_000);
  });
});
