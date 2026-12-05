import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "../src/compatibility.js";
import type { AgentManifestV8, AgentManifestV9 } from "../src/contracts.js";
import { BUILTIN_UNAVAILABLE, lowerManifestV9, removedBuiltinRefusal } from "../src/define.js";

/**
 * New versions may not use the memory or triggers built-ins: `removedBuiltinRefusal` names what
 * the Runtime refuses at save (`builtin_unavailable`), from the agent manifest v8 a save runs,
 * whichever form it was saved in. Lowering and compiling still take them, so versions saved before
 * still read.
 */

const v8 = (harness: Record<string, unknown> = {}, runtime?: Record<string, unknown>): AgentManifestV8 =>
  ({
    manifestSchemaVersion: 8,
    name: "keeper",
    harness: { instructions: ["Keep notes."], ...harness },
    ...(runtime === undefined ? {} : { runtime: { kind: "none", ...runtime } }),
  }) as AgentManifestV8;

const v9 = (plugin: string): AgentManifestV9 => ({
  manifestSchemaVersion: 9,
  name: "keeper",
  plugin: { instructions: ["Keep notes."], plugins: [{ name: plugin }] },
  runtime: { kind: "none" },
});

describe("removedBuiltinRefusal", () => {
  it("is a known error code", () => {
    expect(ERROR_CODES).toContain(BUILTIN_UNAVAILABLE);
  });

  it("refuses harness.memory, harness.engine.triggers, runtime.triggers and runtime.selfWake", () => {
    expect(removedBuiltinRefusal(v8({ memory: {} }))?.fields).toEqual(["harness.memory"]);
    expect(removedBuiltinRefusal(v8({ engine: { triggers: true } }))?.fields).toEqual(["harness.engine.triggers"]);
    expect(removedBuiltinRefusal(v8({}, { triggers: { t: { schedule: "0 * * * *", session: "s", prompt: "x" } } }))?.fields).toEqual([
      "runtime.triggers",
    ]);
    expect(removedBuiltinRefusal(v8({}, { selfWake: true }))?.fields).toEqual(["runtime.selfWake"]);
    const all = removedBuiltinRefusal(
      v8({ memory: {}, engine: { triggers: true } }, { selfWake: true, triggers: { t: { at: "2030-01-01T00:00:00Z", session: "s", prompt: "x" } } }),
    )!;
    expect(all.fields).toEqual(["harness.memory", "harness.engine.triggers", "runtime.triggers", "runtime.selfWake"]);
    expect(all.message).toContain("harness.memory (the nylorun-memory plugin)");
    expect(all.message).toContain("harness.engine.triggers (the nylorun-triggers plugin)");
    expect(all.fix).toBe(
      "Remove harness.memory (the nylorun-memory plugin), harness.engine.triggers (the nylorun-triggers plugin), runtime.triggers, runtime.selfWake and save again.",
    );
  });

  it("refuses an agent manifest v9 with nylorun-memory or nylorun-triggers, as it lowers", () => {
    expect(removedBuiltinRefusal(lowerManifestV9(v9("nylorun-memory")))?.fields).toEqual(["harness.memory"]);
    expect(removedBuiltinRefusal(lowerManifestV9(v9("nylorun-triggers")))?.fields).toEqual(["harness.engine.triggers"]);
    expect(removedBuiltinRefusal(lowerManifestV9(v9("nylorun-plan")))).toBeUndefined();
  });

  it("takes what uses neither: selfWake off, no triggers, a flow", () => {
    expect(removedBuiltinRefusal(v8())).toBeUndefined();
    expect(removedBuiltinRefusal(v8({ engine: { triggers: false } }, { selfWake: false, triggers: {} }))).toBeUndefined();
    expect(
      removedBuiltinRefusal({ harness: { kind: "workflow", id: "f", version: 1, entry: "a", nodes: {}, agents: {} } } as never),
    ).toBeUndefined();
  });
});
