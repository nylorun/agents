import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Agent } from "@nylorun/core/define";
import {
  HARNESS_API_VERSION,
  HarnessApiError,
  RUNTIME_LIMIT_DEFAULTS,
  effectRequestHash,
  memoryChannels,
  type RecordedOutcome,
  type TurnStart,
} from "@nylorun/core/harness-api";
import {
  DEFAULT_MAX_RUNS,
  createHarness,
  runAbortKind,
  type Harness,
  type HarnessExecutors,
} from "../../src/api/index.js";
import { createDurableCheckpoint, type HostEffect } from "../../src/run/index.js";

const manifest = Agent({ id: "bot", name: "Bot" }).build().manifest;

function start(fields: Partial<TurnStart> & { checkpoint?: unknown } = {}): TurnStart {
  return {
    type: "turn.start",
    engine: "agent",
    manifest,
    checkpoint: createDurableCheckpoint({ manifest, sessionId: "s1", turnId: "t1", input: "go" }),
    outcomes: [],
    transcript: { cursor: -1 },
    options: { fixtureModel: false },
    routing: { rootManifest: manifest },
    limits: RUNTIME_LIMIT_DEFAULTS,
    ...fields,
  };
}

/** A fake core: offers the given starts in order and records every request. */
function fakeCore(options: {
  answer?: (method: string, params: any) => unknown;
  renewEveryMs?: number;
}) {
  const channels = memoryChannels({ json: true });
  const calls: [string, any][] = [];
  const outputs: any[] = [];
  const offers: { start: TurnStart; turnId: string }[] = [];
  const leases: ((value: unknown) => void)[] = [];
  let runs = 0;
  const flush = () => {
    while (offers.length && leases.length) {
      const offer = offers.shift()!;
      runs += 1;
      leases.shift()!({
        run: { runId: `r${runs}`, sessionId: "s1", turnId: offer.turnId, epoch: 1 },
        input: offer.start,
      });
    }
  };
  let settled: (() => void) | undefined;
  channels.core.handle(async (method, params) => {
    calls.push([method, params]);
    const custom = options.answer?.(method, params);
    if (custom !== undefined) return custom;
    switch (method) {
      case "hello":
        return {
          api: HARNESS_API_VERSION,
          tenantId: "tn_test",
          sandbox: { backend: null },
          renewEveryMs: options.renewEveryMs ?? 1000,
        };
      case "lease":
        return new Promise((resolve) => {
          leases.push(resolve);
          flush();
        });
      case "effect.intent":
        return { status: "execute" };
      case "effect.outcome":
        return "value" in params
          ? { status: "completed", outcome: { value: params.value } }
          : { status: "uncertain" };
      case "lease.renew":
        return { ok: true };
      case "transcript.read":
        return { cursor: 3, entries: [] };
      case "lease.release":
        return {};
      default:
        outputs.push([method, params]);
        settled?.();
        return { cursor: 7 };
    }
  });
  return {
    channel: channels.harness,
    calls,
    outputs,
    /** Core's `cancel` of a run, as core sends it when it aborts the advance. */
    cancel(runId: string, reason: "cancel" | "shutdown") {
      channels.core.notify("cancel", { runId, reason });
    },
    offer(turnStart: TurnStart, turnId = "t1") {
      const done = new Promise<void>((resolve) => (settled = resolve));
      offers.push({ start: turnStart, turnId });
      flush();
      return done;
    },
  };
}

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.stop();
});

function executors(
  model: HarnessExecutors["model"],
  fields: Partial<HarnessExecutors> = {},
): HarnessExecutors {
  return {
    model,
    tool: async () => "tool",
    recovers: { model: false, tool: () => false },
    ...fields,
  };
}

async function harnessFor(core: ReturnType<typeof fakeCore>, run: HarnessExecutors) {
  const harness = createHarness({ channel: core.channel, executors: run });
  harnesses.push(harness);
  await harness.start();
  return harness;
}

describe("a harness", () => {
  it("says hello with Harness API 5 and its features, declaring no tools", async () => {
    const plain = fakeCore({});
    await harnessFor(
      plain,
      executors(async () => "done"),
    );
    const [method, hello] = plain.calls[0]!;
    expect(method).toBe("hello");
    expect(hello).toMatchObject({ api: HARNESS_API_VERSION });
    expect(HARNESS_API_VERSION).toBe(5);
    expect(hello).not.toHaveProperty("capabilities");
    // A tool call names what runs it (protocol 15): our engine declares no tools by name.
    expect(hello.features).toEqual({});

    const serving = fakeCore({});
    const harness = createHarness({
      channel: serving.channel,
      executors: executors(async () => "done"),
      features: { workspace: { backends: ["docker"] } },
    });
    harnesses.push(harness);
    await harness.start();
    expect(serving.calls[0]![1].features).toMatchObject({ workspace: { backends: ["docker"] } });
  });

  it("runs a leased turn: the prompt stays here, and the output carries edits and a lean state", async () => {
    const core = fakeCore({});
    const prompts: unknown[] = [];
    await harnessFor(
      core,
      executors(async (effect) => {
        prompts.push(effect.input);
        return { output: [{ type: "text", text: "hi" }] };
      }),
    );
    await core.offer(start());
    const intents = core.calls.filter(([method]) => method === "effect.intent");
    expect(intents).toHaveLength(1);
    expect(intents[0]![1].effect).not.toHaveProperty("input");
    expect(prompts).toHaveLength(1);
    expect(intents[0]![1].requestHash).toBe(
      effectRequestHash({ ...intents[0]![1].effect, input: prompts[0] }),
    );
    const [[method, output]] = core.outputs;
    expect(method).toBe("turn.completed");
    expect(output.state.transcript).toEqual([]);
    expect(output.transcript.length).toBeGreaterThan(0);
    expect(output.output).toBe("hi");
  });

  it("shows the turn's files by turn.start.model and limits, reading text over the seam (protocol 15)", async () => {
    const csv = Buffer.from("a,b\n1,2");
    const core = fakeCore({
      answer: (method, params) =>
        method === "artifact.read"
          ? {
              artifact: {
                artifactId: params.artifactId,
                kind: "file",
                name: "data.csv",
                version: params.version,
                contentType: "text/csv",
                size: csv.byteLength,
                sha256: "0".repeat(64),
                tenantWide: false,
              },
              offset: params.offset,
              base64: csv.subarray(params.offset, params.offset + params.length).toString("base64"),
              eof: params.offset + params.length >= csv.byteLength,
            }
          : undefined,
    });
    const prompts: any[] = [];
    await harnessFor(
      core,
      executors(async (effect) => {
        prompts.push(effect.input);
        return { output: [{ type: "text", text: "read" }] };
      }),
    );
    const input = {
      content: [
        { type: "text", text: "look" },
        {
          type: "media",
          mediaType: "text/csv",
          reference: { artifactId: "af_c", version: 1, name: "data.csv", size: 7 },
        },
        {
          type: "media",
          mediaType: "image/png",
          reference: { artifactId: "af_p", version: 2, name: "a.png", size: 9 },
        },
      ],
    };
    await core.offer(
      start({
        checkpoint: createDurableCheckpoint({
          manifest,
          sessionId: "s1",
          turnId: "t1",
          input: input as never,
        }),
        model: {
          provider: "groq",
          id: "llama",
          inputs: ["text"],
          contextWindow: 8_192,
          maxOutputTokens: 1_024,
        },
        limits: { ...RUNTIME_LIMIT_DEFAULTS, chunkBytes: 4 },
      }),
    );
    // The text file is read a chunk of `limits.chunkBytes` at a time; the image is not read.
    const reads = core.calls
      .filter(([method]) => method === "artifact.read")
      .map(([, params]) => params);
    expect(reads).toEqual([
      { runId: "r1", artifactId: "af_c", version: 1, offset: 0, length: 4 },
      { runId: "r1", artifactId: "af_c", version: 1, offset: 4, length: 4 },
    ]);
    const userMessage = prompts[0].prompt.at(-1);
    expect(userMessage.content).toEqual([
      { type: "text", text: "look" },
      { type: "text", text: '[Uploaded artifact "data.csv" · af_c v1 · read_artifact to view]' },
      { type: "text", text: '<file name="data.csv" type="text/csv">\na,b\n1,2\n</file>' },
      { type: "text", text: '[Uploaded artifact "a.png" · af_p v2 · read_artifact to view]' },
      {
        type: "text",
        text: '(File "a.png", image/png, is not shown: this model does not read images.)',
      },
    ]);
    expect(core.outputs[0]![0]).toBe("turn.completed");
  });

  it("resumes from its cached transcript at the settled cursor, and reads it otherwise", async () => {
    const core = fakeCore({});
    await harnessFor(
      core,
      executors(async () => "done"),
    );
    await core.offer(start());
    const [, first] = core.outputs[0]!;
    const resumed = (cursor: number, turnId: string) =>
      start({
        transcript: { cursor },
        checkpoint: {
          ...createDurableCheckpoint({ manifest, sessionId: "s1", turnId, input: "again" }),
          state: first.state,
        },
      });
    await core.offer(resumed(7, "t2"), "t2");
    expect(core.calls.filter(([method]) => method === "transcript.read")).toHaveLength(0);
    await core.offer(resumed(9, "t3"), "t3");
    expect(core.calls.filter(([method]) => method === "transcript.read")).toHaveLength(1);
  });

  it("replays recorded outcomes without asking, and fails the step on drift", async () => {
    const core = fakeCore({});
    let calls = 0;
    await harnessFor(
      core,
      executors(async () => {
        calls += 1;
        return "done";
      }),
    );
    // Learn the model effect's id and hash from a first run.
    await core.offer(start());
    const intent = core.calls.find(([method]) => method === "effect.intent")![1];
    const outcome: RecordedOutcome = {
      effectId: intent.effect.effectId,
      requestHash: intent.requestHash,
      outcome: { value: "recorded" },
    };
    core.calls.length = 0;
    await core.offer(start({ outcomes: [outcome] }));
    expect(core.calls.filter(([method]) => method === "effect.intent")).toHaveLength(0);
    expect(calls).toBe(1);
    expect(core.outputs[1]).toMatchObject(["turn.completed", { output: "recorded" }]);

    await core.offer(start({ outcomes: [{ ...outcome, requestHash: "0".repeat(64) }] }));
    expect(core.outputs[2]).toMatchObject([
      "turn.failed",
      { status: "failed", error: { message: "Effect identity request drift" } },
    ]);
  });

  it("runs no flow turn: the Runtime runs flows itself", async () => {
    const core = fakeCore({});
    let calls = 0;
    await harnessFor(
      core,
      executors(async () => {
        calls += 1;
        return "done";
      }),
    );
    // A `turn.start` the schema still allows, which no Runtime of this version sends.
    await core.offer(start({ engine: "flow" }));
    expect(core.outputs[0]).toMatchObject([
      "turn.failed",
      {
        thrown: {
          code: "execution.invalid-input",
          message: expect.stringContaining("runs no flow turns"),
        },
      },
    ]);
    expect(core.calls.some(([method]) => method === "effect.intent")).toBe(false);
    expect(calls).toBe(0);
  });

  it("aborts a run with core's reason, and gives it back when it loses the lease", async () => {
    let refuse = false;
    const core = fakeCore({
      renewEveryMs: 20,
      answer: (method) => (method === "lease.renew" && refuse ? { ok: false } : undefined),
    });
    const seen: unknown[] = [];
    let entered!: () => void;
    const called = new Promise<void>((resolve) => (entered = resolve));
    await harnessFor(
      core,
      executors(
        (_effect, signal) =>
          new Promise((_, reject) => {
            entered();
            signal.addEventListener("abort", () => {
              seen.push(runAbortKind(signal));
              reject(signal.reason);
            });
          }),
      ),
    );
    const released = core.offer(start());
    await called;
    refuse = true;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(seen).toEqual(["ownership.lost"]);
    expect(
      core.calls.some(
        ([method, params]) => method === "lease.release" && params.reason === "ownership.lost",
      ),
    ).toBe(true);
    expect(core.outputs).toEqual([]);
    void released;
  });

  it("leaves a recoverable call at its gate on shutdown, recording nothing", async () => {
    const core = fakeCore({});
    let entered!: () => void;
    const called = new Promise<void>((resolve) => (entered = resolve));
    const harness = await harnessFor(
      core,
      executors(
        (_effect: HostEffect, signal) =>
          new Promise((_, reject) => {
            entered();
            signal.addEventListener("abort", () => reject(signal.reason));
          }),
        { recovers: { model: true, tool: () => false } },
      ),
    );
    void core.offer(start());
    await called;
    await harness.stop();
    expect(core.calls.filter(([method]) => method === "effect.outcome")).toEqual([]);
    expect(core.calls.at(-1)).toEqual(["lease.release", { runId: "r1", reason: "shutdown" }]);
  });

  it("saves the outputs folder before it reports a completed turn in a sandbox, and only then", async () => {
    const core = fakeCore({
      answer: (method, params) =>
        method === "artifact.write"
          ? params.op === "begin"
            ? {
                status: "open",
                uploadId: "u1",
                maxBytes: 1_000,
                maxFileBytes: 1_000,
                maxEntries: 10,
                received: 0,
              }
            : params.op === "file"
              ? { status: "open", uploadId: "u1", maxBytes: 1_000, received: 1 }
              : {
                  status: "written",
                  artifact: {
                    artifactId: "art_1",
                    kind: "folder",
                    name: "outputs",
                    version: 1,
                    contentType: "application/vnd.nylorun.folder+json",
                    size: 1,
                    sha256: "0".repeat(64),
                    tenantWide: false,
                  },
                  created: true,
                }
          : method === "event"
            ? {}
            : undefined,
    });
    const listed: string[] = [];
    await harnessFor(
      core,
      executors(async () => ({ output: [{ type: "text", text: "done" }] }), {
        files: {
          read: async (_run, path) => ({
            kind: "read",
            path,
            bytes: new TextEncoder().encode("x"),
          }),
          write: async () => ({ kind: "failed", code: "unused", message: "unused" }),
          mount: async () => ({ kind: "present" }),
          async list(_run, dir) {
            listed.push(dir);
            return { kind: "listed", entries: [{ path: "a.txt", size: 1 }], truncated: false };
          },
        },
      }),
    );
    await core.offer(
      start({ agent: { id: "env", kind: "pod", sandbox: { workspace: "/workspace" } } }),
    );
    expect(listed).toEqual(["/workspace/outputs"]);
    const methods = core.calls.map(([method, params]) =>
      method === "artifact.write" ? `artifact.write ${params.op}` : method,
    );
    const commit = methods.indexOf("artifact.write commit");
    expect(commit).toBeGreaterThan(0);
    expect(methods.indexOf("turn.completed")).toBeGreaterThan(commit);
    expect(core.calls.find(([method]) => method === "artifact.write")![1]).toMatchObject({
      kind: "folder",
      key: "outputs:t1",
    });

    // Without a sandbox nothing is listed.
    listed.length = 0;
    await core.offer(start(), "t2");
    expect(listed).toEqual([]);
  });

  it("defaults maxRuns to a finite DEFAULT_MAX_RUNS (64) and caps concurrent runs", async () => {
    expect(DEFAULT_MAX_RUNS).toBe(64);
    expect(Number.isInteger(DEFAULT_MAX_RUNS) && DEFAULT_MAX_RUNS > 0).toBe(true);
    const core = fakeCore({});
    const releaseAll: (() => void)[] = [];
    const harness = createHarness({
      channel: core.channel,
      executors: executors(
        () =>
          new Promise<string>((resolve) => {
            releaseAll.push(() => resolve("ok"));
          }),
      ),
    });
    harnesses.push(harness);
    await harness.start();

    for (let i = 1; i <= DEFAULT_MAX_RUNS + 1; i += 1) {
      void core.offer(start(), `t_cap_${i}`);
    }
    for (let t = 0; t < 100 && releaseAll.length < DEFAULT_MAX_RUNS; t += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(harness.runs).toBe(DEFAULT_MAX_RUNS);
    expect(releaseAll).toHaveLength(DEFAULT_MAX_RUNS);

    for (const done of releaseAll.splice(0)) done();
    for (let t = 0; t < 100 && releaseAll.length < 1; t += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(releaseAll).toHaveLength(1);
    for (const done of releaseAll.splice(0)) done();
    for (
      let t = 0;
      t < 100 && (core.outputs.length < DEFAULT_MAX_RUNS + 1 || harness.runs > 0);
      t += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(core.outputs).toHaveLength(DEFAULT_MAX_RUNS + 1);
    expect(harness.runs).toBe(0);
  });

  it("drain(waitMs) stops leasing new work, lets active runs finish, and aborts stragglers", async () => {
    const core = fakeCore({});
    let finishFirst!: () => void;
    let firstEntered!: () => void;
    const entered = new Promise<void>((resolve) => (firstEntered = resolve));
    const harness = createHarness({
      channel: core.channel,
      executors: executors(
        () =>
          new Promise<string>((resolve) => {
            firstEntered();
            finishFirst = () => resolve("finished cleanly");
          }),
      ),
    });
    harnesses.push(harness);
    await harness.start();

    void core.offer(start(), "t_drain_1");
    await entered;
    const drainPromise = harness.drain(500);
    // New offers made after drain begins must not be leased.
    void core.offer(start(), "t_drain_ignored");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.runs).toBe(1);
    finishFirst();
    await drainPromise;
    expect(core.outputs[0]).toMatchObject(["turn.completed", { output: "finished cleanly" }]);
    expect(core.outputs).toHaveLength(1);

    // Straggler exceeding drain waitMs gets aborted with shutdown and released.
    const core2 = fakeCore({});
    let stragglerEntered!: () => void;
    const stragglerWait = new Promise<void>((resolve) => (stragglerEntered = resolve));
    const aborted: unknown[] = [];
    const harness2 = createHarness({
      channel: core2.channel,
      executors: executors(
        (_effect, signal) =>
          new Promise((_, reject) => {
            stragglerEntered();
            signal.addEventListener("abort", () => {
              aborted.push(runAbortKind(signal));
              reject(signal.reason);
            });
          }),
      ),
    });
    harnesses.push(harness2);
    await harness2.start();
    void core2.offer(start(), "t_drain_timeout");
    await stragglerWait;
    await harness2.drain(40);
    expect(aborted).toEqual(["shutdown"]);
    expect(
      core2.calls.some(
        ([method, params]) => method === "lease.release" && params.reason === "shutdown",
      ),
    ).toBe(true);
  });

  it("aborts immediately when lease.renew rejects with ownership_lost", async () => {
    let failRenew = false;
    const core = fakeCore({
      renewEveryMs: 20,
      answer: (method) => {
        if (method === "lease.renew" && failRenew) {
          throw new HarnessApiError("ownership_lost", "lease expired elsewhere");
        }
        return undefined;
      },
    });
    const aborted: unknown[] = [];
    let entered!: () => void;
    const called = new Promise<void>((resolve) => (entered = resolve));
    await harnessFor(
      core,
      executors(
        (_effect, signal) =>
          new Promise((_, reject) => {
            entered();
            signal.addEventListener("abort", () => {
              aborted.push(runAbortKind(signal));
              reject(signal.reason);
            });
          }),
      ),
    );
    void core.offer(start());
    await called;
    failRenew = true;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(aborted).toEqual(["ownership.lost"]);
    expect(
      core.calls.some(
        ([method, params]) => method === "lease.release" && params.reason === "ownership.lost",
      ),
    ).toBe(true);
  });

  it("claims context.injected, tool.validation_failed, and subagent.compaction before turn completion", async () => {
    const scout = Agent({
      id: "scout",
      name: "Scout",
      description: "Inspects details.",
      instructions: "Analyze inputs carefully.",
    }).tools({
      name: "fetch_data",
      inputSchema: z.object({ text: z.string() }),
      execute: async ({ text }) => text,
    });
    const parent = Agent({
      id: "boss",
      name: "Boss",
      instructions: "Delegate work to scout or call ping.",
    })
      .tools({
        name: "ping",
        inputSchema: z.object({ count: z.number().int().positive() }),
        execute: async ({ count }) => ({ count }),
      })
      .subagents(scout)
      .build().manifest;

    const core = fakeCore({
      answer: (method) => (method === "event" ? {} : undefined),
    });
    let rootStep = 0;
    let scoutStep = 0;
    await harnessFor(
      core,
      executors(
        async (effect) => {
          if (effect.purpose === "summary") {
            return {
              output: [
                {
                  type: "text",
                  text: "## Anchored Facts & Constraints\nK\n\n## Recent Progress & Next Steps\nD",
                },
              ],
            };
          }
          if (effect.agent?.id === "scout") {
            scoutStep += 1;
            if (scoutStep === 1) {
              return {
                output: [
                  { type: "tool-call", id: "sc_1", name: "fetch_data", args: { text: "payload" } },
                ],
                usage: { inputTokens: 160, outputTokens: 20, totalTokens: 180 },
                evidence: { extras: { contextWindow: 8_192, maxOutputTokens: 256 } },
              };
            }
            return { output: [{ type: "text", text: "Scout finished cleanly." }] };
          }
          rootStep += 1;
          if (rootStep === 1) {
            return {
              output: [
                {
                  type: "tool-call",
                  id: "bad_args",
                  name: "ping",
                  args: { count: "wrong" } as never,
                },
              ],
            };
          }
          if (rootStep === 2) {
            return {
              output: [
                {
                  type: "tool-call",
                  id: "del_1",
                  name: "scout",
                  args: { task: "Check scout logs." },
                },
              ],
            };
          }
          return { output: [{ type: "text", text: "All finished." }] };
        },
        {
          tool: async () => ({ kind: "completed", output: "ROW ".repeat(150) }),
        },
      ),
    );

    const cp = createDurableCheckpoint({
      manifest: parent,
      sessionId: "s1",
      turnId: "t_trace",
      input: {
        kind: "user-message",
        text: "go",
        metadata: { context: [{ type: "env", value: { region: "us-east" } }] },
      } as never,
    });
    await core.offer(
      start({
        manifest: parent,
        checkpoint: cp,
        routing: { rootManifest: parent },
        memory: { access: "read_only", index: "- pref.md (pinned fact)", truncated: false },
        loop: { compaction: { threshold: 250, keepTokens: 60 } },
      }),
      "t_trace",
    );

    const eventIndices = core.calls
      .map(([method, params], index) =>
        method === "event" ? { index, type: params.type, payload: params.payload } : null,
      )
      .filter((x): x is { index: number; type: string; payload: any } => x !== null);
    const completedIndex = core.calls.findIndex(([method]) => method === "turn.completed");
    expect(completedIndex).toBeGreaterThan(0);
    for (const claim of eventIndices) {
      expect(claim.index).toBeLessThan(completedIndex);
    }

    expect(
      eventIndices.some((c) => c.type === "context.injected" && c.payload.kind === "pinned"),
    ).toBe(true);
    expect(
      eventIndices.some(
        (c) => c.type === "context.injected" && c.payload.kind === "message_context",
      ),
    ).toBe(true);
    expect(
      eventIndices.some(
        (c) =>
          c.type === "tool.validation_failed" &&
          c.payload.toolName === "ping" &&
          c.payload.code === "tool.invalid-arguments",
      ),
    ).toBe(true);
    expect(
      eventIndices.some(
        (c) =>
          c.type === "subagent.compaction" &&
          c.payload.trigger === "threshold" &&
          c.payload.agent?.id === "scout" &&
          c.payload.tokensBefore > c.payload.tokensAfter,
      ),
    ).toBe(true);
  });
});
