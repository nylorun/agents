import { describe, expect, it } from "vitest";
import { AgentManifestV9Schema, ToolCompletedPayloadSchema } from "../src/contracts.js";
import { lowerManifestV9 } from "../src/define.js";
import { DEFAULT_ENGINE_TOOL_LIMITS, engineProjection } from "../src/engine/index.js";
import { OPTIONAL_HOST_FEATURES } from "../src/compatibility.js";
import { PLUGIN_NAMES, pluginOf, pluginTools } from "../src/plugins/index.js";

/**
 * Programmatic tool calling (Host feature `programmatic-tools`): an agent's `programmaticTools`
 * lets its bash commands on a computer call its MCP tools, and our engine tells the model how.
 */
const declared = PLUGIN_NAMES.map((name) => ({ name, tools: pluginTools(name), sha256: pluginOf(name).sha256 }));
const onComputer = { sandbox: { workspace: "/workspace" } };
const blocksOf = (engine: Record<string, unknown>, computer: boolean) =>
  engineProjection({ engine: { plugins: declared, sandbox: ["bash", "read"], ...engine } }, onComputer, DEFAULT_ENGINE_TOOL_LIMITS, undefined, false, false, false, false, computer).blocks.map(
    (block) => block.name,
  );

describe("programmatic tool calling", () => {
  it("is a Host feature", () => {
    expect(OPTIONAL_HOST_FEATURES).toContain("programmatic-tools");
  });

  it("tells the model how only on a computer, with bash, for an agent that declares it", () => {
    expect(blocksOf({ programmaticTools: true }, true)).toContain("programmatic_tools");
    expect(blocksOf({ programmaticTools: true }, false)).not.toContain("programmatic_tools");
    expect(blocksOf({}, true)).not.toContain("programmatic_tools");
    const withoutBash = declared.map((plugin) => (plugin.name === "nylorun-sandbox" ? { ...plugin, tools: ["read"] } : plugin));
    const projection = engineProjection(
      { engine: { plugins: withoutBash, sandbox: ["bash", "read"], programmaticTools: true } },
      onComputer,
      DEFAULT_ENGINE_TOOL_LIMITS,
      undefined,
      false,
      false,
      false,
      false,
      true,
    );
    expect(projection.blocks.map((block) => block.name)).not.toContain("programmatic_tools");
    const text = engineProjection({ engine: { plugins: declared, sandbox: ["bash", "read"], programmaticTools: true } }, onComputer, DEFAULT_ENGINE_TOOL_LIMITS, undefined, false, false, false, false, true)
      .instructions.join("\n");
    expect(text).toContain("from nylo import tools");
  });

  it("is runtime.harness.programmaticTools in agent manifest v9, harness.engine's in v8", () => {
    const manifest = AgentManifestV9Schema.parse({
      manifestSchemaVersion: 9,
      name: "triage",
      plugin: { instructions: ["Sort."], plugins: [{ name: "nylorun-sandbox" }] },
      runtime: { kind: "pod", harness: { programmaticTools: true } },
    });
    const lowered = lowerManifestV9(manifest) as { harness: { engine?: { programmaticTools?: boolean } } };
    expect(lowered.harness.engine?.programmaticTools).toBe(true);
  });

  it("names a call from code's caller on tool.completed", () => {
    const payload = { callId: "call_1/c1", invocationId: "i", toolName: "linear__list", caller: { kind: "code", callId: "call_1" } };
    expect(ToolCompletedPayloadSchema.parse(payload).caller).toEqual({ kind: "code", callId: "call_1" });
  });
});
