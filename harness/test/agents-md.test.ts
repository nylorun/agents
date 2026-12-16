/**
 * AGENTS.md files a sandbox call brought (`ToolResult.agentsMd`): what the conversation holds is
 * read from the transcript, a step's parallel calls add a file once, the model reads them right
 * after the results (masking leaves them be), and a compaction carries them word for word.
 */
import { describe, expect, it } from "vitest";
import type {
  AgentsMdFile,
  ModelConfigurationSnapshot,
  ModelRequest,
  ToolResult,
  TranscriptEntry,
} from "@nylorun/core/define";
import { effectRequestHash } from "@nylorun/core/harness-api";
import {
  agentsMdOf,
  agentsMdPrompt,
  carriedAgentsMd,
  dedupeStepAgentsMd,
  knownAgentsMd,
} from "../src/loop/agents-md.js";
import { projectModelCall } from "../src/loop/model/project.js";
import { validateTranscript } from "../src/loop/transcript.js";
import { toolCalls } from "./fixtures.js";

const root: AgentsMdFile = {
  path: "/workspace/AGENTS.md",
  status: "new",
  sha256: "a1",
  text: "Root rules.",
  bytes: 11,
};
const shop: AgentsMdFile = {
  path: "/workspace/shop/AGENTS.md",
  status: "new",
  sha256: "b1",
  text: "Shop rules.",
  bytes: 11,
};

const result = (callId: string, agentsMd?: AgentsMdFile[], output: unknown = "ok"): ToolResult =>
  ({
    callId,
    toolName: "bash",
    kind: "completed",
    output,
    ...(agentsMd ? { agentsMd } : {}),
  }) as ToolResult;
const step = (stepId: string, ...results: ToolResult[]): TranscriptEntry[] => [
  {
    kind: "candidate",
    turnId: "t",
    stepId,
    candidate: toolCalls(
      ...results.map((r) => ({ id: r.callId, name: "bash", args: { command: "ls" } })),
    ),
  },
  { kind: "tool-results", turnId: "t", stepId, results },
];

function request(transcript: TranscriptEntry[]): ModelRequest {
  return Object.freeze({
    executionId: "session",
    turnId: "t",
    stepId: "next",
    configuration: Object.freeze({
      version: 1,
      instructions: [],
      tools: [],
      toolContracts: [],
      contributors: [],
    }) as ModelConfigurationSnapshot,
    instructions: ["Be brief."],
    context: { items: [], contributors: [] },
    transcript,
    arrivals: [],
    toolResults: [],
    tools: [],
  }) as ModelRequest;
}

describe("what the conversation holds", () => {
  it("is read from the compaction and each result in order", () => {
    const transcript: TranscriptEntry[] = [
      {
        kind: "compaction",
        turnId: "t",
        stepId: "c",
        summary: "s",
        trigger: "threshold",
        tokensBefore: 1,
        tokensAfter: 1,
        agentsMd: [root],
      },
      ...step("s1", result("c1", [shop])),
      ...step("s2", result("c2", [{ ...shop, status: "updated", sha256: "b2" }])),
      ...step("s3", result("c3", [{ path: root.path, status: "removed" }])),
    ];
    expect(knownAgentsMd(transcript)).toEqual({ "/workspace/shop/AGENTS.md": "b2" });
  });

  it("checks an outcome's files", () => {
    expect(agentsMdOf(undefined)).toBeUndefined();
    expect(agentsMdOf({ files: [] })).toBeUndefined();
    expect(agentsMdOf({ files: [root] })).toEqual([root]);
    expect(() => agentsMdOf({ files: [{ path: "/x", status: "new" }] })).toThrow(/malformed/);
  });
});

describe("a step's parallel calls", () => {
  it("add a file once, on the first call in order", () => {
    const [a, b] = dedupeStepAgentsMd([result("c1", [root, shop]), result("c2", [root])]);
    expect(a).toEqual(result("c1", [root, shop]));
    expect(b).toEqual(result("c2"));
  });
});

describe("what the model reads", () => {
  it("follows the results, after the cached prefix, and survives masking", () => {
    const before = step("s1", result("c1", undefined, "x".repeat(2_000)));
    const withFile = step("s1", result("c1", [root, shop], "x".repeat(2_000)));
    const plain = projectModelCall(request(before));
    const call = projectModelCall(request(withFile));
    // Nothing before the results changes.
    expect(call.prompt.slice(0, plain.prompt.length)).toEqual(plain.prompt);
    const added = call.prompt.at(-1)!;
    expect(added).toMatchObject({ kind: "context", role: "user" });
    const text = (added.content[0] as { text: string }).text;
    expect(text).toContain(
      "Project instructions from /workspace/AGENTS.md. Follow them for work under /workspace/.",
    );
    expect(text.indexOf("Root rules.")).toBeLessThan(text.indexOf("Shop rules."));
    // Masked, the output is a stub and the instructions stay.
    const masked = projectModelCall(request(withFile), undefined, true, {
      promptGc: { maskedBefore: 99 } as never,
    });
    expect(JSON.stringify(masked.prompt)).toContain("Observation masked");
    expect(JSON.stringify(masked.prompt.at(-1))).toContain("Shop rules.");
  });

  it("says when a file changed, was cut or was removed", () => {
    const text = agentsMdPrompt([
      { ...shop, status: "updated", truncated: true },
      { path: "/workspace/old/AGENTS.md", status: "removed" },
    ])!;
    expect(text).toContain("changed. They replace the earlier copy.");
    expect(text).toContain("read /workspace/shop/AGENTS.md for the rest");
    expect(text).toContain(
      "/workspace/old/AGENTS.md was deleted: its project instructions no longer apply.",
    );
    expect(agentsMdPrompt([])).toBeUndefined();
  });

  it("reads a compaction's files right after its summary", () => {
    const call = projectModelCall(
      request([
        {
          kind: "compaction",
          turnId: "t",
          stepId: "c",
          summary: "s",
          trigger: "threshold",
          tokensBefore: 1,
          tokensAfter: 1,
          agentsMd: [root],
        },
      ]),
    );
    const kinds = call.prompt.map((item) => item.kind);
    expect(kinds.slice(-2)).toEqual(["message", "context"]);
    expect(JSON.stringify(call.prompt.at(-1))).toContain("Root rules.");
  });
});

describe("a compaction", () => {
  it("carries the summarized part's latest files, less the tail's and removed ones, within its budget", () => {
    const older = [
      ...step("s1", result("c1", [root, shop])),
      ...step(
        "s2",
        result("c2", [{ ...shop, status: "updated", sha256: "b2", text: "Shop rules, v2." }]),
      ),
      ...step(
        "s3",
        result("c3", [
          { path: "/workspace/gone/AGENTS.md", status: "new", sha256: "g", text: "G" },
        ]),
      ),
      ...step("s4", result("c4", [{ path: "/workspace/gone/AGENTS.md", status: "removed" }])),
    ];
    const tail = step(
      "s5",
      result("c5", [
        { path: "/workspace/api/AGENTS.md", status: "new", sha256: "c", text: "Api." },
      ]),
    );
    expect(carriedAgentsMd(undefined, older, tail, 65_536)).toEqual([
      root,
      { ...shop, status: "new", sha256: "b2", text: "Shop rules, v2." },
    ]);
    // Newest first within the budget: the older root file is left for the next touch.
    expect(carriedAgentsMd(undefined, older, tail, 20).map((file) => file.path)).toEqual([
      shop.path,
    ]);
    expect(carriedAgentsMd(undefined, older, step("s5", result("c5", [shop])), 65_536)).toEqual([
      root,
    ]);
    expect(carriedAgentsMd([root], [], [], 0)).toEqual([]);
  });
});

describe("the transcript", () => {
  it("keeps a result's and a compaction's files, and refuses malformed ones", () => {
    const entries = [
      {
        kind: "compaction",
        turnId: "t",
        stepId: "c",
        summary: "s",
        trigger: "threshold",
        tokensBefore: 1,
        tokensAfter: 1,
        agentsMd: [root],
      },
      ...step("s1", result("c1", [shop])),
    ];
    const valid = validateTranscript(entries as never);
    expect((valid[0] as { agentsMd?: unknown }).agentsMd).toEqual([root]);
    expect(
      ((valid[2] as { results: ToolResult[] }).results[0] as { agentsMd?: unknown }).agentsMd,
    ).toEqual([shop]);
    expect(() =>
      validateTranscript(
        step("s1", { ...result("c1"), agentsMd: [{ path: "/x" }] } as never) as never,
      ),
    ).toThrow(/agentsMd/);
  });
});

describe("a sandbox call's request", () => {
  it("hashes the same with or without the files the conversation holds", () => {
    const context = { stepId: "s", callId: "c" };
    expect(
      effectRequestHash({
        kind: "tool",
        context: { ...context, agentsMd: { known: { a: "b" } } },
      } as never),
    ).toBe(effectRequestHash({ kind: "tool", context } as never));
  });
});
