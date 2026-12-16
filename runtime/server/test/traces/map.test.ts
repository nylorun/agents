/** Row to span: the mapping, the ids, what never leaves, and the content opt-ins. */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { effectSpanOf, traceIdOf, turnSpanOf } from "../../src/traces/ids.js";
import { RUNTIME_LIMIT_DEFAULTS } from "@nylorun/core/contracts";
import {
  SPAN_KIND,
  STATUS,
  TRACE_CONTENT_KINDS,
  anyValueOf,
  spanOf,
  truncate,
  turnTraceOf,
  type OtlpAnyValue,
  type OtlpSpan,
  type SpanSettings,
  type TraceContentKind,
} from "../../src/traces/map.js";
import { SESSION, TENANT, TURN, message, row } from "./rows.js";

const key = randomBytes(32);
const contentBytes = RUNTIME_LIMIT_DEFAULTS.traceContentBytes;
const plain: SpanSettings = { key, content: new Set(), contentBytes };
const all: SpanSettings = { key, content: new Set(TRACE_CONTENT_KINDS), contentBytes };
const ids = { tenantId: TENANT, sessionId: SESSION, turnId: TURN };
const attrs = (span: OtlpSpan | undefined) =>
  Object.fromEntries(
    (span?.attributes ?? []).map(({ key: name, value }) => [
      name,
      value.stringValue ?? value.intValue ?? value.doubleValue ?? value.boolValue ?? value.arrayValue?.values.map((v) => v.stringValue),
    ]),
  );
/** An OTLP AnyValue back as the JSON value it encodes. */
function plainOf(value: OtlpAnyValue | undefined): unknown {
  if (value === undefined) return undefined;
  if (value.kvlistValue) return Object.fromEntries(value.kvlistValue.values.map((entry) => [entry.key, plainOf(entry.value)]));
  if (value.arrayValue) return value.arrayValue.values.map(plainOf);
  if (value.intValue !== undefined) return Number(value.intValue);
  return value.stringValue ?? value.doubleValue ?? value.boolValue ?? null;
}
const ms = (nanos: string) => Number(BigInt(nanos) / 1_000_000n);

/** A turn of a coding agent, as the Runtime records it. */
function turnRows() {
  return [
    message(),
    row(
      "message.assistant",
      {
        invocationId: "inv_6",
        text: "Looking",
        toolCalls: [{ callId: "toolu_01", name: "search", input: { query: "flaky" } }],
        model: { provider: "anthropic", model: "claude-sonnet-4-5" },
        finishReason: "tool-calls",
        usage: { inputTokens: 2140, outputTokens: 96 },
        effectId: `${TURN}:0:model:inv_6`,
        durationMs: 2720,
        gate: { startedAt: "2026-10-11T09:14:00.120Z", endedAt: "2026-10-11T09:14:02.840Z" },
        firstTokenMs: 640,
        meteredUsage: { inputTokens: 2140, outputTokens: 97, totalTokens: 2237, cachedTokens: 1800, costUsd: 0.0081 },
      },
      { source: { kind: "harness", id: "ours" }, evidence: "claimed", time: "2026-10-11T09:14:02.900Z" },
    ),
    row(
      "tool.completed",
      {
        callId: "toolu_01",
        invocationId: "inv_7",
        effectId: `${TURN}:0:tool:inv_7`,
        toolName: "linear__search",
        status: "completed",
        kind: "mcp",
        server: "linear",
        tool: "search",
        attempts: 1,
        durationMs: 812,
        gate: { startedAt: "2026-10-11T09:14:02.900Z", endedAt: "2026-10-11T09:14:03.710Z" },
        policy: { decision: "ask", reason: "writes", approvedBy: "app:alice@example.com" },
        output: { issues: ["WEB-412"] },
      },
      { time: "2026-10-11T09:14:03.800Z" },
    ),
    row(
      "tool.completed",
      {
        callId: "toolu_02",
        invocationId: "inv_8",
        effectId: `${TURN}:0:tool:inv_8`,
        toolName: "bash",
        status: "completed",
        kind: "sandbox",
        attempts: 1,
        durationMs: 3440,
        output: { exitCode: 1 },
        error: { code: "sandbox.exit", message: "exit 1 at /home/alice" },
      },
      { time: "2026-10-11T09:14:06.350Z" },
    ),
    row("transcript.updated", { keep: 0, entries: [], length: 0 }, { visibility: "internal" }),
    row(
      "model.failed",
      { invocationId: "inv_9", code: "rate_limited", message: "429 for alice", retryable: true, effectId: `${TURN}:1:model:inv_9`, durationMs: 50, attempts: 3 },
      { time: "2026-10-11T09:14:07.000Z" },
    ),
    row("turn.paused", { interactions: [{ invocationId: "inv_10", interaction: { id: "i1", kind: "approval" } }] }),
    row(
      "command.approve",
      { type: "approve", requestId: "r2", idempotencyKey: "idem-approve-secret", interactionId: "i1", approved: true },
      { source: { kind: "client", id: "alice@example.com" }, principal: { kind: "subject", id: "alice@example.com" } },
    ),
    row(
      "turn.completed",
      {
        output: "Opened PR #482",
        durationMs: 12930,
        pausedMs: 100,
        agentId: "users/alice/coder",
        manifest: { name: "coder", version: 2 },
        totals: { steps: 3, tokens: 13796, costUsd: 0.0492 },
      },
      { time: "2026-10-11T09:14:12.930Z" },
    ),
  ];
}

function spans(settings: SpanSettings, rows = turnRows()) {
  const turn = turnTraceOf(settings, ids, rows[0]);
  return rows.map((r) => spanOf(r, turn, settings));
}

describe("spanOf", () => {
  it("maps each crossing to one span under the turn's span, with derived ids", () => {
    const out = spans(plain);
    const traceId = traceIdOf(key, TENANT, SESSION, TURN);
    const turnSpan = turnSpanOf(key, TURN);
    const [start, chat, mcp, bash, internal, failed, paused, approve, root] = out;
    expect(start).toBeUndefined();
    expect(internal).toBeUndefined();
    for (const span of out.filter(Boolean)) expect(span!.traceId).toBe(traceId);
    for (const span of [chat, mcp, bash, failed, paused, approve])
      expect(span!.parentSpanId).toBe(turnSpan);

    expect(root).toMatchObject({ spanId: turnSpan, name: "invoke_agent coder", kind: SPAN_KIND.internal, status: { code: STATUS.ok } });
    expect(root!.parentSpanId).toBeUndefined();
    expect(ms(root!.endTimeUnixNano) - ms(root!.startTimeUnixNano)).toBe(12930);
    expect(attrs(root)).toMatchObject({
      "gen_ai.operation.name": "invoke_agent",
      // Named for the agent manifest the session runs; its id is the Agent (protocol 16).
      "gen_ai.agent.id": "users/alice/coder",
      "gen_ai.agent.name": "coder",
      // The agent manifest version the turn ran.
      "nylorun.manifest.version": "2",
      "gen_ai.conversation.id": SESSION,
      "nylorun.turn.status": "completed",
      "nylorun.turn.steps": "3",
      "nylorun.usage.cost_usd": 0.0492,
      "nylorun.principal.kind": "subject",
    });

    // The gate's own measurement, not the window; usage from the gate, with the mismatch noted.
    expect(chat).toMatchObject({ spanId: effectSpanOf(key, `${TURN}:0:model:inv_6`), name: "chat claude-sonnet-4-5", kind: SPAN_KIND.client });
    expect(chat!.startTimeUnixNano).toBe(String(Date.parse("2026-10-11T09:14:00.120Z") * 1_000_000));
    expect(chat!.endTimeUnixNano).toBe(String(Date.parse("2026-10-11T09:14:02.840Z") * 1_000_000));
    expect(attrs(chat)).toMatchObject({
      "gen_ai.provider.name": "anthropic",
      "gen_ai.response.finish_reasons": ["tool-calls"],
      "gen_ai.usage.input_tokens": "2140",
      "gen_ai.usage.output_tokens": "97",
      "gen_ai.usage.cache_read.input_tokens": "1800",
      "gen_ai.response.time_to_first_chunk": 0.64,
      "nylorun.usage.source": "gate",
      "nylorun.usage.mismatch": true,
      "nylorun.effect.window_ms": "2720",
      "nylorun.source.kind": "harness",
      "nylorun.source.id": "ours",
      "nylorun.evidence": "claimed",
    });

    // The span is named by the model's name; the tool's identity rides beside it (protocol 15).
    expect(mcp).toMatchObject({ name: "execute_tool linear__search", kind: SPAN_KIND.internal, status: { code: STATUS.ok } });
    expect(ms(mcp!.endTimeUnixNano) - ms(mcp!.startTimeUnixNano)).toBe(810);
    expect(attrs(mcp)).toMatchObject({
      "gen_ai.tool.call.id": "toolu_01",
      "gen_ai.tool.type": "extension",
      "nylorun.tool.kind": "mcp",
      "nylorun.tool.server": "linear",
      "nylorun.tool.identity": "search",
      "gen_ai.tool.name": "linear__search",
      "nylorun.tool.attempts": "1",
      "nylorun.policy.decision": "ask",
      "nylorun.policy.reason": "writes",
    });
    // A sandbox tool has no gate: its window, ending at the row.
    expect(ms(bash!.endTimeUnixNano) - ms(bash!.startTimeUnixNano)).toBe(3440);
    expect(bash!.status).toEqual({ code: STATUS.error });
    expect(attrs(bash)).toMatchObject({ "gen_ai.tool.type": "function", "error.type": "sandbox.exit" });

    expect(failed).toMatchObject({ name: "chat", status: { code: STATUS.error } });
    expect(failed!.status.message).toBeUndefined();
    expect(attrs(failed)["error.type"]).toBe("rate_limited");
    // The gate's provider calls for it; a call without them has none.
    expect(attrs(failed)["nylorun.model.attempts"]).toBe("3");
    expect(attrs(chat)).not.toHaveProperty("nylorun.model.attempts");
    expect(paused!.startTimeUnixNano).toBe(paused!.endTimeUnixNano);
    // Stored as `command.approve` (protocol 19), it maps as `interaction.answered`.
    expect(approve).toMatchObject({ name: "interaction.answered" });
    expect(attrs(approve)).toMatchObject({ "nylorun.interaction.id": "i1", "nylorun.interaction.approved": true });
  });

  it("gives the same spans twice", () => {
    const rows = turnRows();
    expect(JSON.stringify(spans(plain, rows))).toBe(JSON.stringify(spans(plain, rows)));
  });

  it("uses the inbound trace, and parents the turn's span under the caller's", () => {
    const traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    const rows = turnRows();
    rows[0] = message({ trace: { traceparent } });
    const out = spans(plain, rows);
    for (const span of out.filter(Boolean)) expect(span!.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(out.at(-1)!.parentSpanId).toBe("00f067aa0ba902b7");
    expect(out.at(-1)!.spanId).toBe(turnSpanOf(key, TURN));
  });

  it("makes no span for a row without a turn, and none for a command.message", () => {
    expect(spanOf(row("environment.state", { state: "running", backend: "virtual" }, { turnId: null }), turnTraceOf(plain, ids), plain)).toBeUndefined();
    expect(spanOf(message(), turnTraceOf(plain, ids), plain)).toBeUndefined();
  });

  it("never exports a person's id, an idempotency key, or content by default", () => {
    const text = JSON.stringify(spans(plain));
    for (const secret of [
      "alice@example.com",
      "idem-secret-key",
      "idem-approve-secret",
      "Fix the failing test",
      "Looking",
      "WEB-412",
      "429 for alice",
      "/home/alice",
      "Opened PR",
      "flaky",
    ])
      expect(text).not.toContain(secret);
  });

  it("exports content per kind when the installation opts in", () => {
    const only = (kind: TraceContentKind) => JSON.stringify(spans({ key, content: new Set([kind]), contentBytes }));
    expect(only("user")).toContain("Fix the failing test");
    expect(only("user")).not.toContain("WEB-412");
    expect(only("outputs")).toContain("Looking");
    expect(only("outputs")).toContain("Opened PR #482");
    expect(only("tool-results")).toContain("WEB-412");
    expect(only("errors")).toContain("429 for alice");
    expect(only("errors")).not.toContain("Looking");
    const everything = JSON.stringify(spans(all));
    for (const value of ["Fix the failing test", "Looking", "WEB-412", "429 for alice"]) expect(everything).toContain(value);
    // Even with every kind on, no person's id or idempotency key.
    for (const secret of ["alice@example.com", "idem-secret-key", "idem-approve-secret"]) expect(everything).not.toContain(secret);
  });

  it("records content as structured values, with each tool call's arguments", () => {
    const out = spans(all);
    const [, chat, mcp, bash, , , , , root] = out;
    const value = (span: OtlpSpan | undefined, name: string) =>
      plainOf(span!.attributes.find((attribute) => attribute.key === name)?.value);
    // kvlistValue and arrayValue, never JSON in a string.
    expect(root!.attributes.find((a) => a.key === "gen_ai.input.messages")!.value.arrayValue).toBeDefined();
    expect(value(root, "gen_ai.input.messages")).toEqual([
      { role: "user", parts: [{ type: "text", content: "Fix the failing test" }] },
    ]);
    expect(value(root, "gen_ai.output.messages")).toEqual([
      { role: "assistant", parts: [{ type: "text", content: "Opened PR #482" }] },
    ]);
    expect(value(chat, "gen_ai.output.messages")).toEqual([
      {
        role: "assistant",
        parts: [
          { type: "text", content: "Looking" },
          { type: "tool_call", id: "toolu_01", name: "search", arguments: { query: "flaky" } },
        ],
        finish_reason: "tool-calls",
      },
    ]);
    expect(value(mcp, "gen_ai.tool.call.result")).toEqual({ issues: ["WEB-412"] });
    // The call's arguments, from the assistant message that asked for it (by call id).
    expect(value(mcp, "gen_ai.tool.call.arguments")).toEqual({ query: "flaky" });
    // A call the turn's messages never asked for has none.
    expect(value(bash, "gen_ai.tool.call.arguments")).toBeUndefined();
    expect(value(bash, "gen_ai.tool.call.result")).toEqual({ exitCode: 1 });
    // Arguments are the model's output: not exported without that kind.
    const results = spans({ key, content: new Set(["tool-results"]), contentBytes });
    expect(value(results[2], "gen_ai.tool.call.arguments")).toBeUndefined();
    expect(value(results[2], "gen_ai.tool.call.result")).toEqual({ issues: ["WEB-412"] });
  });

  it("cuts each text in the content at the Tenant's traceContentBytes, on a character boundary, keeping the structure", () => {
    const rows = [
      message({ content: undefined, parts: [{ type: "text", text: "é".repeat(10_000) }, { type: "text", text: "short" }, { type: "file", artifactId: "art_1", version: 2 }] }),
      row("turn.completed", { output: null, agentId: "coder" }),
    ];
    const input = plainOf(spans(all, rows)[1]!.attributes.find((a) => a.key === "gen_ai.input.messages")!.value) as {
      parts: { content?: string }[];
    }[];
    const [long, short, file] = input[0]!.parts;
    expect(Buffer.byteLength(long!.content!)).toBeLessThanOrEqual(contentBytes);
    expect(Buffer.byteLength(long!.content!)).toBeGreaterThan(contentBytes - 2);
    expect(long!.content).not.toContain("�");
    expect(short).toEqual({ type: "text", content: "short" });
    expect(file).toEqual({ type: "file", file_id: "art_1", version: 2 });
    expect(Buffer.byteLength(truncate("x".repeat(9000), contentBytes))).toBe(contentBytes);
    expect(truncate("short", contentBytes)).toBe("short");
    // A lowered limit cuts shorter.
    const lowered = plainOf(
      spans({ ...all, contentBytes: 100 }, rows)[1]!.attributes.find((a) => a.key === "gen_ai.input.messages")!.value,
    ) as { parts: { content?: string }[] }[];
    expect(Buffer.byteLength(lowered[0]!.parts[0]!.content!)).toBeLessThanOrEqual(100);
    expect(lowered[0]!.parts[1]).toEqual({ type: "text", content: "short" });
  });

  it("encodes any JSON value as an OTLP AnyValue", () => {
    expect(anyValueOf({ a: 1, b: 1.5, c: true, d: null, e: [1, "x"], f: undefined }, 10)).toEqual({
      kvlistValue: {
        values: [
          { key: "a", value: { intValue: "1" } },
          { key: "b", value: { doubleValue: 1.5 } },
          { key: "c", value: { boolValue: true } },
          { key: "d", value: {} },
          { key: "e", value: { arrayValue: { values: [{ intValue: "1" }, { stringValue: "x" }] } } },
        ],
      },
    });
    expect(anyValueOf("0123456789abc", 10)).toEqual({ stringValue: "0123456789" });
  });

  it("marks an uncertain call as an error on its span", () => {
    const span = spanOf(row("turn.uncertain", { effectId: `${TURN}:0:model:inv_1` }), turnTraceOf(plain, ids), plain);
    expect(span).toMatchObject({ spanId: effectSpanOf(key, `${TURN}:0:model:inv_1`), name: "chat", status: { code: STATUS.error } });
  });

  it("maps a settled subagent to an invoke_agent span named for it, with the model it ran on", () => {
    const span = spanOf(
      row("subagent.completed", {
        agent: { id: "helper", path: "root/helper", delegationId: "dlg_1" },
        callId: "toolu_02",
        status: "completed",
        outcome: { kind: "completed", output: "391" },
        durationMs: 1600,
        model: { provider: "vercel-ai-gateway", model: "anthropic/claude-haiku-5.5", source: "subagent" },
      }),
      turnTraceOf(plain, ids),
      plain,
    );
    expect(span).toMatchObject({
      traceId: traceIdOf(key, TENANT, SESSION, TURN),
      parentSpanId: turnSpanOf(key, TURN),
      name: "invoke_agent helper",
      kind: SPAN_KIND.internal,
      status: { code: STATUS.ok },
    });
    expect(ms(span!.endTimeUnixNano) - ms(span!.startTimeUnixNano)).toBe(1600);
    expect(attrs(span)).toMatchObject({
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.id": "helper",
      "gen_ai.agent.name": "helper",
      "gen_ai.tool.call.id": "toolu_02",
      "gen_ai.request.model": "anthropic/claude-haiku-5.5",
      "nylorun.agent.path": "root/helper",
      "nylorun.subagent.model_source": "subagent",
    });
    // Its outcome is content: it leaves only when outputs are opted in.
    expect(attrs(span)["gen_ai.output.messages"]).toBeUndefined();
    const failed = spanOf(
      row("subagent.completed", { agent: { id: "helper", path: "root/helper" }, status: "failed", outcome: { kind: "failed", code: "delegation.failed", message: "boom" } }),
      turnTraceOf(plain, ids),
      plain,
    );
    expect(failed).toMatchObject({ status: { code: STATUS.error } });
    expect(attrs(failed)).toMatchObject({ "error.type": "delegation.failed" });
    // The start is not a span: the settled row carries the whole window.
    expect(spanOf(row("subagent.started", { agent: { id: "helper", path: "root/helper" } }), turnTraceOf(plain, ids), plain)).toBeUndefined();
  });

  it("maps a flow's HTTP stage from node.completed", () => {
    const span = spanOf(
      row("flow.stage_completed", {
        path: "root/0",
        kind: "http",
        key: "notify",
        effectId: `${TURN}:0:flow:notify`,
        status: "completed",
        durationMs: 30,
        gate: { startedAt: "2026-10-11T09:14:00.000Z", endedAt: "2026-10-11T09:14:00.020Z" },
      }),
      turnTraceOf(plain, ids),
      plain,
    );
    expect(span).toMatchObject({ name: "execute_tool notify", status: { code: STATUS.ok } });
    expect(ms(span!.endTimeUnixNano) - ms(span!.startTimeUnixNano)).toBe(20);
    expect(attrs(span)).toMatchObject({ "nylorun.tool.kind": "http", "nylorun.flow.path": "root/0" });
  });
});
