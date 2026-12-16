/**
 * A tool call a command's code made (programmatic tool calling) names that command's call as its
 * `caller` on `tool.completed`, and AG-UI leaves it to the command's own result.
 */
import { expect, it } from "vitest";
import type { HostEffect } from "@nylorun/harness/run";
import { toolCompleted, toolIds } from "../src/tenant/transcript.js";
import { toolResultOf } from "../src/api/ag-ui/translate.js";

const nested = {
  kind: "tool",
  effectId: "t1:0:tool:call-1/c1",
  toolName: "billing__refund",
  context: { callId: "call-1/c1", invocationId: "inv-1", caller: { kind: "code", callId: "call-1" } },
} as unknown as HostEffect;

it("names a call from code's caller", () => {
  expect(toolIds(nested.context)).toEqual({ callId: "call-1/c1", invocationId: "inv-1", caller: { kind: "code", callId: "call-1" } });
  expect(toolIds({ callId: "c", invocationId: "i", caller: { kind: "model" } })).toEqual({ callId: "c", invocationId: "i" });
  expect(toolCompleted(nested, { kind: "completed", output: 1 })).toMatchObject({ caller: { kind: "code", callId: "call-1" }, output: 1 });
});

it("is no tool result of its own in AG-UI", () => {
  const payload = { callId: "call-1/c1", invocationId: "inv-1", toolName: "billing__refund", output: 1, caller: { kind: "code", callId: "call-1" } };
  expect(toolResultOf({ type: "tool.completed", payload } as never)).toBeUndefined();
});
