import { describe, expect, it } from "vitest";
import {
  HARNESS_API_VERSION,
  HarnessApiError,
  RUNTIME_LIMIT_DEFAULTS,
  applyUpdates,
  effectRequestHash,
  memoryChannels,
  requestIdentity,
  transcriptUpdates,
  type EffectIntent,
  type Frame,
} from "../src/harness-api/index.js";

const effect = (fields: Partial<EffectIntent> = {}): EffectIntent => ({
  effectId: "t1:0:model:i1",
  sessionId: "s1",
  turnId: "t1",
  agentId: "bot",
  manifestHash: "h",
  kind: "model",
  input: { prompt: [{ role: "user", content: "hi" }] },
  context: { invocationId: "i1" },
  ...fields,
});

describe("effect request hash", () => {
  it("ignores key order and undefined members", () => {
    const a = effect();
    const b = JSON.parse(JSON.stringify({ context: a.context, ...a, toolName: undefined }));
    expect(effectRequestHash(b)).toBe(effectRequestHash(a));
    expect(effectRequestHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("covers the model prompt, so another prompt under the same id is drift", () => {
    expect(effectRequestHash(effect({ input: { prompt: [] } }))).not.toBe(effectRequestHash(effect()));
  });

  it("leaves a delegation's context out of its identity", () => {
    const started = effect({ kind: "delegation", context: { callId: "c1" } });
    expect(requestIdentity(started)).not.toHaveProperty("context");
    expect(effectRequestHash(started)).toBe(effectRequestHash({ ...started, context: {} }));
    expect(effectRequestHash(effect({ context: { invocationId: "i2" } }))).not.toBe(effectRequestHash(effect()));
  });
});

describe("transcript edits", () => {
  it("round-trip through applyUpdates", () => {
    const before = [{ n: 1 }, { n: 2 }];
    const after = [{ n: 1 }, { n: 3 }, { n: 4 }];
    expect(applyUpdates(before, transcriptUpdates(before, after, RUNTIME_LIMIT_DEFAULTS.recordEntryBytes))).toEqual(after);
    expect(transcriptUpdates(after, after, RUNTIME_LIMIT_DEFAULTS.recordEntryBytes)).toEqual([]);
  });

  it("fill each event up to the record entry limit, and no further", () => {
    const entry = (n: number) => ({ n, text: "é".repeat(100) });
    const after = Array.from({ length: 50 }, (_, n) => entry(n));
    const recordEntryBytes = 2_000;
    const updates = transcriptUpdates([], after, recordEntryBytes);
    expect(updates.length).toBeGreaterThan(1);
    // Each event's payload, measured as the record measures it (UTF-8 JSON), fits the limit.
    for (const update of updates)
      expect(Buffer.byteLength(JSON.stringify(update))).toBeLessThanOrEqual(recordEntryBytes);
    // And holds as many entries as fit: one more would not.
    const [first, second] = updates;
    expect(
      Buffer.byteLength(JSON.stringify({ ...first, entries: [...first!.entries, second!.entries[0]] })),
    ).toBeGreaterThan(recordEntryBytes - 64);
    expect(applyUpdates([], updates)).toEqual(after);
  });
});

describe("memory channel", () => {
  for (const json of [false, true]) {
    describe(json ? "JSON" : "by reference", () => {
      it("answers requests, reports errors with their code, and carries messages", async () => {
        const frames: Frame[] = [];
        const { harness, core } = memoryChannels({ json, tap: (frame) => frames.push(frame) });
        core.handle(async (method, params) => {
          if (method === "hello")
            return { api: HARNESS_API_VERSION, tenantId: "tn_test", sandbox: { backend: null }, renewEveryMs: 10 };
          if (method === "lease.renew") throw new HarnessApiError("run_not_held", `${(params as any).runId} is not held`);
          throw new Error("boom");
        });
        const messages: unknown[] = [];
        harness.listen((method, params) => messages.push([method, params]));
        await expect(
          harness.request("hello", { api: HARNESS_API_VERSION, name: "test", version: "0", features: {} })
        ).resolves.toMatchObject({ renewEveryMs: 10 });
        await expect(harness.request("lease.renew", { runId: "r1" })).rejects.toMatchObject({
          code: "run_not_held",
          message: "r1 is not held",
        });
        await expect(harness.request("transcript.read", { runId: "r1" })).rejects.toMatchObject({
          code: "internal",
          message: "boom",
        });
        core.notify("cancel", { runId: "r1", reason: "cancel" });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(messages).toEqual([["cancel", { runId: "r1", reason: "cancel" }]]);
        expect(frames.filter((frame) => frame.t === "req")).toHaveLength(3);
      });

      it("aborts the other side's handler and rejects open requests on close", async () => {
        const { harness, core } = memoryChannels({ json });
        let served: AbortSignal | undefined;
        core.handle(
          (_method, _params, signal) =>
            new Promise((_, reject) => {
              served = signal;
              signal.addEventListener("abort", () => reject(signal.reason));
            })
        );
        const controller = new AbortController();
        const asked = harness.request("lease", {}, controller.signal);
        await new Promise((resolve) => setTimeout(resolve, 0));
        controller.abort(new Error("gave up"));
        await expect(asked).rejects.toThrow("gave up");
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(served?.aborted).toBe(true);

        const open = harness.request("lease", {});
        core.close("gone");
        await expect(open).rejects.toMatchObject({ code: "unavailable" });
        expect(harness.closed).toBe(true);
      });
    });
  }

  it("validates frames in JSON mode", async () => {
    const { harness, core } = memoryChannels({ json: true });
    core.handle(async () => ({}));
    await expect(harness.request("lease.renew", { runId: "" } as never)).rejects.toMatchObject({ code: "invalid" });
    await expect(
      harness.request("effect.intent", { runId: "r", effect: effect(), requestHash: "nope" })
    ).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("Harness API 6", () => {
  it("names features in hello, not capabilities, and declares no tools (protocol 15)", async () => {
    const { validateParams } = await import("../src/harness-api/index.js");
    expect(HARNESS_API_VERSION).toBe(6);
    const hello = { api: 4, name: "h", version: "0" };
    // Harness API 6 (protocol 21): a harness serving sandboxes says `sandbox`, not `workspace`.
    expect(() => validateParams("hello", { ...hello, features: { workspace: true } })).toThrow();
    expect(() => validateParams("hello", { ...hello, features: { sandbox: true } })).not.toThrow();
    expect(() =>
      validateParams("hello", {
        ...hello,
        features: { tools: [{ name: "browse", inputSchema: { type: "object" } }] },
      })
    ).toThrow(HarnessApiError);
    expect(() => validateParams("hello", { ...hello, capabilities: {} })).toThrow(HarnessApiError);
  });

  it("reads and writes artifacts over the seam, and says not_found for what is not the run's", async () => {
    const { HARNESS_ERROR_CODES, validateParams, validateResult } = await import("../src/harness-api/index.js");
    expect(HARNESS_ERROR_CODES).toContain("not_found");
    expect(HARNESS_ERROR_CODES).toContain("limit_exceeded");
    const meta = {
      artifactId: "af_1",
      kind: "file",
      name: "a.txt",
      version: 1,
      contentType: "text/plain",
      size: 3,
      sha256: "a".repeat(64),
      tenantWide: false,
    };
    expect(() => validateParams("artifact.read", { runId: "r", artifactId: "af_1" })).not.toThrow();
    expect(() => validateParams("artifact.read", { runId: "r", artifactId: "af_1", length: 0 })).not.toThrow();
    // The session is the run's: a request never names one.
    expect(() => validateParams("artifact.read", { runId: "r", artifactId: "af_1", sessionId: "s" })).toThrow(
      HarnessApiError
    );
    expect(() => validateResult("artifact.read", { artifact: meta, offset: 0, base64: "YWJj", eof: true })).not.toThrow();
    expect(() => validateResult("artifact.read", { artifact: { ...meta, sha256: "nope" }, offset: 0, base64: "", eof: true })).toThrow(
      HarnessApiError
    );
    for (const params of [
      { runId: "r", op: "begin", key: "k", name: "a.txt", effectId: "t1:0:tool:c1", base64: "YWJj" },
      { runId: "r", op: "begin", key: "k", artifactId: "af_1", size: 3 },
      { runId: "r", op: "chunk", uploadId: "u", offset: 0, base64: "YWJj" },
      { runId: "r", op: "commit", uploadId: "u" },
      { runId: "r", op: "abort", uploadId: "u" },
    ])
      expect(() => validateParams("artifact.write", params), JSON.stringify(params)).not.toThrow();
    expect(() => validateParams("artifact.write", { runId: "r", op: "chunk", uploadId: "u", offset: 0, base64: "" })).toThrow(
      HarnessApiError
    );
    expect(() => validateParams("artifact.write", { runId: "r", op: "begin", key: "" })).toThrow(HarnessApiError);
    for (const result of [
      { status: "open", uploadId: "u", maxBytes: 10, received: 0 },
      { status: "written", artifact: meta, created: true },
      { status: "aborted" },
    ])
      expect(() => validateResult("artifact.write", result)).not.toThrow();
  });

  it("names a tool effect by its tool and what runs it, and the skill it ran (protocol 15)", async () => {
    const { EffectIntentSchema, effectRequestHash } = await import("../src/harness-api/index.js");
    const tool = effect({ kind: "tool", toolName: "bash", effectId: "t1:0:tool:c1", input: {} });
    expect(EffectIntentSchema.safeParse(tool).success).toBe(true);
    expect(EffectIntentSchema.safeParse({ ...tool, capabilityId: "nylorun.sandbox" }).success).toBe(false);
    for (const target of [
      { kind: "mcp", server: "github", tool: "create.issue" },
      { kind: "http", tool: "fetch_page" },
      { kind: "sandbox" },
      { kind: "harness" },
    ])
      expect(EffectIntentSchema.safeParse({ ...tool, target }).success, target.kind).toBe(true);
    // An MCP call names its tool's identity, an HTTP call its declared tool; `platform` is gone.
    for (const target of [
      { kind: "code" },
      { kind: "platform" },
      { kind: "mcp" },
      { kind: "mcp", server: "github" },
      { kind: "mcp", server: "", tool: "x" },
      { kind: "http" },
      { kind: "mcp", server: "github", tool: "x", extra: 1 },
    ])
      expect(EffectIntentSchema.safeParse({ ...tool, target }).success, JSON.stringify(target)).toBe(false);
    // The identity is part of the request: a replay that names another tool is drift.
    const mcp = { ...tool, target: { kind: "mcp", server: "github", tool: "a" } };
    expect(effectRequestHash(mcp as never)).not.toBe(
      effectRequestHash({ ...mcp, target: { kind: "mcp", server: "github", tool: "b" } } as never)
    );
    const ran = { ...tool, target: { kind: "sandbox" }, skill: "pdf" };
    expect(EffectIntentSchema.safeParse(ran).success).toBe(true);
    expect(EffectIntentSchema.safeParse({ ...ran, skill: "" }).success).toBe(false);
    // The target is part of the request: a replay that names another is drift.
    expect(effectRequestHash(ran as never)).not.toBe(
      effectRequestHash({ ...ran, target: { kind: "harness" } } as never)
    );
  });

  it("names an HTTP tool call by agent and tool, and an MCP server by its name", async () => {
    const { HttpCallBodySchema, McpServerRefSchema, McpToolRecordSchema } = await import(
      "../src/harness-api/index.js"
    );
    const call = HttpCallBodySchema.parse({ effectId: "e", turnId: "t1", tool: { toolName: "refund" }, input: {} });
    expect(call.tool).toEqual({ toolName: "refund" });
    expect(McpServerRefSchema.parse({ serverName: "docs", capabilityId: "mcp" } as never)).toEqual({
      serverName: "docs",
    });
    expect(McpToolRecordSchema.shape).not.toHaveProperty("capabilityId");
  });
});

describe("published contract", () => {
  it("derives effect ids from the turn and segment, and tells a segment's own", async () => {
    const { effectIdOf, isEffectIdOf } = await import("../src/harness-api/index.js");
    expect(effectIdOf("t1", 0, "model", "i1")).toBe("t1:0:model:i1");
    expect(isEffectIdOf("t1:0:tool:c1", "t1", 0)).toBe(true);
    expect(isEffectIdOf("t1:1:tool:c1", "t1", 0)).toBe(false);
    expect(isEffectIdOf("t10:0:tool:c1", "t1", 0)).toBe(false);
  });

  it("accepts trace context on turn.start, and refuses a malformed traceparent", async () => {
    const { TurnStartSchema } = await import("../src/harness-api/index.js");
    const start = {
      type: "turn.start",
      engine: "agent",
      manifest: {},
      checkpoint: {},
      outcomes: [],
      transcript: { cursor: 0 },
      options: { fixtureModel: false },
      routing: { rootManifest: {} },
      limits: RUNTIME_LIMIT_DEFAULTS,
    };
    expect(TurnStartSchema.safeParse(start).success).toBe(true);
    const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    expect(TurnStartSchema.safeParse({ ...start, trace: { traceparent } }).success).toBe(true);
    expect(TurnStartSchema.safeParse({ ...start, trace: { traceparent: "nope" } }).success).toBe(false);
  });

  it("carries the turn's model descriptor on turn.start, or none (protocol 15)", async () => {
    const { TurnStartSchema, ModelDescriptorSchema } = await import("../src/harness-api/index.js");
    const start = {
      type: "turn.start",
      engine: "agent",
      manifest: {},
      checkpoint: {},
      outcomes: [],
      transcript: { cursor: 0 },
      options: { fixtureModel: false },
      routing: { rootManifest: {} },
      limits: RUNTIME_LIMIT_DEFAULTS,
    };
    const model = {
      provider: "openai",
      id: "gpt-5",
      inputs: ["text", "image", "pdf"],
      contextWindow: 400_000,
      maxOutputTokens: 128_000,
      reasoning: true,
    };
    expect(TurnStartSchema.safeParse(start).success).toBe(true);
    expect(TurnStartSchema.safeParse({ ...start, model }).success).toBe(true);
    expect(ModelDescriptorSchema.safeParse({ ...model, inputs: ["text", "svg"] }).success).toBe(false);
    expect(ModelDescriptorSchema.safeParse({ ...model, inputs: [] }).success).toBe(false);
    expect(ModelDescriptorSchema.safeParse({ ...model, contextWindow: 0 }).success).toBe(false);
    expect(ModelDescriptorSchema.safeParse({ ...model, extra: 1 }).success).toBe(false);
  });

  it("states the turn's Agent on turn.start, its sandbox's workspace with one (Harness API 5)", async () => {
    const { TurnStartSchema, TurnAgentSchema } = await import("../src/harness-api/index.js");
    const start = {
      type: "turn.start",
      engine: "agent",
      manifest: {},
      checkpoint: {},
      outcomes: [],
      transcript: { cursor: 0 },
      options: { fixtureModel: false },
      routing: { rootManifest: {}, sandbox: { ownerId: "s", spec: { image: "node:24" } } },
      limits: RUNTIME_LIMIT_DEFAULTS,
    };
    expect(TurnStartSchema.safeParse(start).success).toBe(true);
    const agent = { id: "triage", kind: "pod", sandbox: { workspace: "/workspace" } };
    expect(TurnStartSchema.safeParse({ ...start, agent, definition: { name: "triage", version: 3 }, loop: { steps: 5 } }).success).toBe(true);
    // Harness API 4's environment is gone.
    expect(TurnStartSchema.safeParse({ ...start, environment: agent }).success).toBe(false);
    expect(TurnAgentSchema.safeParse({ id: "triage", kind: "none" }).success).toBe(true);
    expect(TurnAgentSchema.safeParse({ ...agent, kind: "cloud" }).success).toBe(false);
    expect(TurnAgentSchema.safeParse({ ...agent, sandbox: { workspace: "work" } }).success).toBe(false);
  });

  it("states the session's MCP discovery as facts on turn.start, raw names and enabled (protocol 15)", async () => {
    const { TurnStartSchema, McpFactsSchema, McpSnapshotSchema, validateParams, validateResult } = await import(
      "../src/harness-api/index.js"
    );
    const start = {
      type: "turn.start",
      engine: "agent",
      manifest: {},
      checkpoint: {},
      outcomes: [],
      transcript: { cursor: 0 },
      options: { fixtureModel: false },
      routing: { rootManifest: {} },
      limits: RUNTIME_LIMIT_DEFAULTS,
    };
    const tool = { name: "read.v2", description: "Read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } };
    const mcp = {
      servers: [
        { name: "files", instructions: "Read first.", tools: [{ ...tool, enabled: true }, { ...tool, name: "drop", enabled: false, deferred: true }] },
        { agentId: "helper", name: "docs", tools: [] },
      ],
    };
    expect(McpFactsSchema.safeParse(mcp).success).toBe(true);
    expect(TurnStartSchema.safeParse({ ...start, mcp }).success).toBe(true);
    // A fact says whether the turn leaves the tool enabled.
    expect(McpFactsSchema.safeParse({ servers: [{ name: "files", tools: [tool] }] }).success).toBe(false);
    // The model-facing tools and the snapshot no longer cross on turn.start.
    expect(TurnStartSchema.safeParse({ ...start, sessionTools: [] }).success).toBe(false);
    expect(
      TurnStartSchema.safeParse({ ...start, routing: { rootManifest: {}, mcpSnapshot: { snapshotSchemaVersion: 2 } } }).success
    ).toBe(false);
    const snapshot = { snapshotSchemaVersion: 2, manifestHash: "h", servers: [{ name: "files", tools: [tool] }] };
    expect(McpSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(McpSnapshotSchema.safeParse({ ...snapshot, snapshotSchemaVersion: 1 }).success).toBe(false);
    expect(() => validateParams("session.mcp", { runId: "r", snapshot, diagnostics: [] })).not.toThrow();
    expect(() => validateResult("session.mcp", { mcp })).not.toThrow();
    expect(() => validateResult("session.mcp", {})).not.toThrow();
    expect(() => validateResult("session.mcp", { snapshot, sessionTools: [] })).toThrow();
  });

  it("checks gate bodies and the pod join with the published schemas", async () => {
    const { HostJoinRequestSchema, ModelCallBodySchema, ToolCallBodySchema } = await import(
      "../src/harness-api/index.js"
    );
    expect(
      ModelCallBodySchema.safeParse({ effectId: "t1:0:model:i1", invocationId: "i1", call: { prompt: [], tools: [] } })
        .success
    ).toBe(true);
    // The gate takes the session from the run token: a body naming it is refused.
    expect(
      ModelCallBodySchema.safeParse({
        effectId: "e",
        invocationId: "i",
        sessionId: "s1",
        call: { prompt: [], tools: [] },
      }).success
    ).toBe(false);
    expect(
      ToolCallBodySchema.safeParse({
        server: { serverName: "docs" },
        effectId: "e",
        name: "search",
        arguments: {},
      }).success
    ).toBe(true);
    expect(HostJoinRequestSchema.safeParse({ sandboxId: "web", podUid: "abc-1", joinToken: "t" }).success).toBe(true);
    expect(HostJoinRequestSchema.safeParse({ sandboxId: "web", podUid: "a b", joinToken: "t" }).success).toBe(false);
  });

  it("generates one JSON Schema document with every published schema and request", async () => {
    const { harnessApiJsonSchema } = await import("../src/harness-api/index.js");
    const document = harnessApiJsonSchema() as { $defs: Record<string, unknown>; title: string };
    expect(document.title).toBe(`Nylorun Harness API ${HARNESS_API_VERSION}`);
    for (const name of [
      "TurnStart",
      "TurnAgent",
      "EffectTarget",
      "ModelDescriptor",
      "TurnOutput",
      "EffectIntent",
      "ModelCallBody",
      "ToolCallBody",
      "HttpCallBody",
      "McpSnapshot",
      "McpFacts",
      "McpServerFact",
      "McpToolFact",
      "session.mcp.result",
      "TranscriptEntry",
      "HostJoinRequest",
      "HostJoinAnswer",
      "ArtifactMeta",
      "artifact.read.params",
      "artifact.read.result",
      "artifact.write.params",
      "artifact.write.result",
      "hello.params",
      "effect.intent.params",
      "cancel.params",
    ])
      expect(document.$defs, name).toHaveProperty([name]);
  });
});
