/**
 * An engine's setup report (`POST host/setup`) as core reads it, and the session event made from
 * it: steps, reason and duration are optional (an older engine sends none), and one of another shape
 * is dropped; the event
 * cuts each command and the output to the Tenant's limits, names the failed step, and drops the
 * steps rather than outgrow a record entry.
 */
import { describe, expect, it } from "vitest";
import { parseSetupReport, setupCompletedPayload } from "../../src/sandbox/setup.js";

const step = { kind: "command", command: "npm ci", cwd: "/workspace", exitCode: 0, durationMs: 12 } as const;

describe("parseSetupReport", () => {
  it("reads an older engine's report, and the steps, reason and duration of a newer one", () => {
    expect(parseSetupReport({ status: "ok" })).toEqual({ status: "ok" });
    expect(parseSetupReport({ status: "ok", reason: "forked", durationMs: 20, steps: [{ kind: "file", path: "/workspace/a", durationMs: 1 }, step] })).toEqual({
      status: "ok",
      reason: "forked",
      durationMs: 20,
      steps: [{ kind: "file", path: "/workspace/a", durationMs: 1 }, step],
    });
  });

  it("reads a session step's failure: its id, and the reason `added`", () => {
    const ran = { kind: "command", id: "git:repo", command: "git clone x", cwd: "/workspace", exitCode: 128, durationMs: 5 };
    expect(parseSetupReport({ status: "failed", step: "git:repo", exitCode: 128, reason: "added", steps: [ran] })).toEqual({
      status: "failed",
      step: "git:repo",
      exitCode: 128,
      reason: "added",
      steps: [ran],
    });
    expect(parseSetupReport({ status: "failed", step: "x".repeat(129) })).toEqual({ status: "failed" });
  });

  it("drops steps, a reason or a duration of another shape, keeping what the report says of the setup", () => {
    expect(parseSetupReport({ status: "failed", exitCode: 2, steps: [step, { kind: "other" }] })).toEqual({ status: "failed", exitCode: 2 });
    expect(parseSetupReport({ status: "ok", steps: "npm ci" })).toEqual({ status: "ok" });
    expect(parseSetupReport({ status: "ok", reason: "because" })).toEqual({ status: "ok" });
    expect(parseSetupReport({ status: "ok", durationMs: -1 })).toEqual({ status: "ok" });
    expect(parseSetupReport({ status: "done" })).toBeUndefined();
  });
});

describe("setupCompletedPayload", () => {
  const limits = { commandChars: 5, outputChars: 4, maxBytes: 256 * 1024 };

  it("cuts commands and the output, and names the failed step, the last", () => {
    expect(setupCompletedPayload({ status: "failed", index: 0, exitCode: 1, output: "abcdefgh", steps: [step], reason: "new_disk", durationMs: 12.4 }, limits)).toEqual({
      status: "failed",
      reason: "new_disk",
      durationMs: 12,
      output: "efgh",
      steps: [{ ...step, command: "npm c" }],
      failedStep: 0,
    });
    // A success keeps no output.
    expect(setupCompletedPayload({ status: "ok", output: "ignored", steps: [step] }, limits)).toEqual({ status: "ok", steps: [{ ...step, command: "npm c" }] });
  });

  it("leaves the steps out rather than outgrow a record entry", () => {
    const many = Array.from({ length: 50 }, () => step);
    expect(setupCompletedPayload({ status: "ok", steps: many, durationMs: 9 }, { ...limits, maxBytes: 2048 })).toEqual({ status: "ok", durationMs: 9 });
  });
});
