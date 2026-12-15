/**
 * The Runtime's primitives as its own Agent Plugins: an `agent-folder/3` folder
 * declares them by name under `plugins:`, they compile to the `agent-folder/2` declarations they
 * stand for plus `harness.engine.plugins`, and the engine presents their tools as server
 * `nylorun`, each keeping its effect.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { compileAgentFolder, folderTextPaths, type AgentFolderDiagnostic, type AgentFolderEntry } from "../src/folder/index.js";
import {
  DEFAULT_ENGINE_TOOL_LIMITS,
  MEMORY_DATA_RULE,
  PLUGIN_NAMES,
  RUNTIME_SERVER_HEADING,
  engineProjection,
  explainEngine,
  pluginOf,
  pluginTools,
  previewTurn,
  runtimeToolOf,
} from "../src/engine/index.js";
import { withoutTools } from "../src/define.js";
import { AGENT_PLUGINS_MCP_SCHEMA, AGENT_PLUGINS_PLUGIN_SCHEMA } from "../src/definition/agent-plugins.js";
import { PLUGIN_KEYS } from "../src/folder/plugins.js";
import { PLUGIN_BUILTINS } from "../src/plugins/builtins.js";
import { PLUGIN_BUNDLE } from "../src/plugins/bundle.generated.js";
import { AgentManifestV8Schema } from "../src/contracts.js";
import type { AgentManifest } from "../src/types/manifest.js";

const core = join(dirname(fileURLToPath(import.meta.url)), "..");
const encoder = new TextEncoder();

function compile(files: Record<string, string>) {
  const entries: AgentFolderEntry[] = [];
  const bytes = new Map<string, Uint8Array>();
  for (const [path, content] of Object.entries(files)) {
    const data = encoder.encode(content);
    entries.push({ path, size: data.byteLength, sha256: bytesToHex(sha256(data)) });
    bytes.set(path, data);
  }
  return compileAgentFolder({ entries, files: new Map(folderTextPaths(entries).map((path) => [path, bytes.get(path)!])) });
}
const codes = (diagnostics: readonly AgentFolderDiagnostic[], severity: AgentFolderDiagnostic["severity"] = "error") =>
  diagnostics.filter((item) => item.severity === severity).map((item) => item.code);
const agent = (front: string, body = "Help.") => `---\nname: helper\ndescription: Helps.\nformat: agent-folder/3\n${front}---\n${body}\n`;
const ALL = `plugins: [${PLUGIN_NAMES.join(", ")}]\n`;
const POD = JSON.stringify({ kind: "pod", network: { allowedHosts: ["pypi.org", "github.com"] } });
const harnessOf = (manifest: unknown) => (manifest as { harness: Record<string, any> }).harness;

describe("the plugin bundle", () => {
  it("is generated from plugins/ and fresh", () => {
    execFileSync(process.execPath, [join(core, "scripts", "build-plugins.mjs"), "--check"]);
  });

  it("lists each plugin's tools as the engine defines them, with their effects", () => {
    const declared = PLUGIN_NAMES.map((name) => ({ name, tools: pluginTools(name), sha256: pluginOf(name).sha256 }));
    const projection = engineProjection(
      { engine: { plugins: declared, artifacts: { read: true, save: true }, sandbox: ["bash", "read", "write", "edit", "grep", "glob"] } },
      { sandbox: { workspace: "/workspace" } },
      DEFAULT_ENGINE_TOOL_LIMITS,
      { access: "read_write", root: true },
      true,
      true,
      true,
      true,
    );
    const engineTools = projection.tools.filter((tool) => tool.effectName !== undefined);
    // read_input is offered only to an agent with no computer: one with a computer reads its
    // inputs at /workspace/inputs.
    const bare = engineProjection({ engine: { plugins: declared } }, undefined, DEFAULT_ENGINE_TOOL_LIMITS).tools;
    expect(bare.find((item) => item.effectName === "read_input")?.target?.kind).toBe("harness");
    expect(engineTools.find((item) => item.effectName === "read_input")).toBeUndefined();
    for (const name of PLUGIN_NAMES)
      for (const { name: tool, effect } of pluginOf(name).tools.filter((item) => item.name !== "read_input")) {
        const found = engineTools.find((item) => item.effectName === tool);
        expect(found, `${name}'s ${tool}`).toBeDefined();
        expect(found!.name).toBe(`nylorun__${tool}`);
        expect(found!.target?.kind).toBe(effect);
      }
    expect(engineTools).toHaveLength(PLUGIN_NAMES.flatMap(pluginTools).length - 1);
  });

  it("keeps the memory rule that outside text is data, verbatim", () => {
    expect(pluginOf("nylorun-memory").instructions.memory).toContain(MEMORY_DATA_RULE);
  });

  it("keeps each plugin's folder a plain Agent Plugins 1.0 package: plugin.json, mcp.json and skills/", () => {
    const walk = (dir: string, at = ""): string[] =>
      readdirSync(join(dir, at), { withFileTypes: true }).flatMap((item) =>
        item.isDirectory() ? walk(dir, join(at, item.name)) : [join(at, item.name)],
      );
    for (const name of PLUGIN_NAMES) {
      const dir = join(core, "..", "plugins", name);
      for (const path of walk(dir)) expect(path, `${name}/${path}`).toMatch(/^(plugin\.json|mcp\.json|skills\/[^/]+\/SKILL\.md)$/);
      const manifest = JSON.parse(readFileSync(join(dir, "plugin.json"), "utf8"));
      expect(manifest.$schema).toBe(AGENT_PLUGINS_PLUGIN_SCHEMA);
      expect(manifest.name).toBe(name);
      expect(manifest.description).toBe(pluginOf(name).description);
      // Every key is one Agent Plugins defines, and none is a host's own extension.
      expect(Object.keys(manifest).filter((key) => !PLUGIN_KEYS.includes(key) || key === "extensions"), name).toEqual([]);
      const mcp = JSON.parse(readFileSync(join(dir, "mcp.json"), "utf8"));
      expect(mcp.$schema).toBe(AGENT_PLUGINS_MCP_SCHEMA);
      expect(Object.keys(mcp.mcpServers)).toEqual(["nylorun"]);
      expect(mcp.mcpServers.nylorun.type).toBe("streamable-http");
    }
  });

  it("hashes each plugin's built-ins with its files, so a change to its tools or words is a new version", () => {
    for (const name of PLUGIN_NAMES) {
      expect(pluginOf(name).sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(pluginOf(name).sha256).not.toBe(PLUGIN_BUNDLE[name].filesSha256);
      expect(pluginOf(name).tools).toEqual(PLUGIN_BUILTINS[name].tools);
    }
    expect(new Set(PLUGIN_NAMES.map((name) => pluginOf(name).sha256)).size).toBe(PLUGIN_NAMES.length);
  });
});

describe("agent-folder/3", () => {
  it("compiles plugins into the v2 declarations they stand for, and records them", () => {
    const result = compile({
      "AGENT.md": agent(`${ALL}mcpServers:\n  nylorun:\n    tools: { grep: { enabled: false } }\nengine: { toolSearch: false }\n`),
      "runtime.json": POD,
    });
    expect(codes(result.diagnostics)).toEqual([]);
    expect(result.compiler).toBe("agent-folder/3");
    const harness = harnessOf(result.manifest);
    expect(harness.memory).toEqual({ access: "read_write" });
    expect(harness.loop).toEqual({ plan: true, connections: true, ask: true });
    expect(harness.engine).toMatchObject({
      sandbox: ["bash", "read", "write", "edit", "glob"],
      artifacts: { read: true, save: true },
      toolSearch: false,
      triggers: true,
    });
    const plugins = harness.engine.plugins as { name: string; tools: string[]; sha256: string; hosts?: string[] }[];
    expect(plugins.map((plugin) => plugin.name)).toEqual([...PLUGIN_NAMES]);
    expect(plugins.find((plugin) => plugin.name === "nylorun-files")!.tools).toEqual(["share_file", "read_result", "read_input"]);
    expect(plugins.find((plugin) => plugin.name === "nylorun-sandbox")!.tools).not.toContain("grep");
    expect(plugins.find((plugin) => plugin.name === "nylorun-sandbox")!.hosts).toEqual(["pypi.org", "github.com"]);
    expect(plugins.every((plugin) => plugin.sha256 === pluginOf(plugin.name as never).sha256)).toBe(true);
    expect(harness.mcpServers?.nylorun).toBeUndefined();
    expect(AgentManifestV8Schema.safeParse(result.manifest).success).toBe(true);
  });

  it("refuses the keys the plugins replace, naming migrate", () => {
    const result = compile({
      "AGENT.md": agent(`${ALL}memory: { access: read_write }\nloop: { plan: true }\nengine: { sandbox: [bash], triggers: true }\n`),
      "runtime.json": JSON.stringify({ kind: "pod", selfWake: true }),
    });
    expect(codes(result.diagnostics).filter((code) => code === "v3_refused")).toHaveLength(5);
    expect(result.diagnostics.find((item) => item.code === "v3_refused")!.message).toContain("migrate folder <dir> --to 3");
  });

  it("keeps loop as the harness's own settings, such as compaction, beside what the plugins stand for", () => {
    const result = compile({
      "AGENT.md": agent(`${ALL}loop:\n  compaction:\n    threshold: 40000\n    roles: { builder: { threshold: 120000 } }\n`),
      "runtime.json": JSON.stringify({ kind: "pod" }),
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.manifest!.harness.loop).toEqual({
      compaction: { threshold: 40000, roles: { builder: { threshold: 120000 } } },
      plan: true,
      connections: true,
      ask: true,
    });
    const bad = compile({ "AGENT.md": agent(`${ALL}loop: { compaction: { threshold: 0 } }\n`), "runtime.json": JSON.stringify({ kind: "pod" }) });
    expect(bad.diagnostics.map((item) => item.message)).toEqual(["loop.compaction.threshold is a positive whole number of tokens"]);
  });

  it("keeps loop.compaction when it migrates a folder to agent-folder/3", async () => {
    const { folderV3Edit } = await import("../src/folder/migrate-v3.js");
    const edit = folderV3Edit({
      agentMd: "---\nname: helper\ndescription: Helps.\nloop:\n  plan: true\n  compaction: { threshold: 40000 }\n---\nHelp.\n",
      role: "root",
    });
    expect(edit.ok).toBe(true);
    const text = (edit as { agentMd: string }).agentMd;
    expect(text).toContain("compaction: { threshold: 40000 }");
    expect(text).not.toContain("plan: true");
    expect(compile({ "AGENT.md": text }).diagnostics).toEqual([]);
    const only = folderV3Edit({ agentMd: "---\nname: helper\ndescription: Helps.\nloop: { plan: true }\n---\nHelp.\n", role: "root" });
    expect((only as { agentMd: string }).agentMd).not.toContain("loop");
  });

  it("refuses an unknown plugin or tool, a sandbox without a computer, and plugins in v2", () => {
    expect(codes(compile({ "AGENT.md": agent("plugins: [nylorun-memroy]\n") }).diagnostics)).toContain("plugin_unknown");
    expect(codes(compile({ "AGENT.md": agent("plugins: [nylorun-sandbox]\n") }).diagnostics)).toContain("plugin_needs_computer");
    expect(
      codes(compile({ "AGENT.md": agent("plugins: [nylorun-plan]\nmcpServers:\n  nylorun:\n    tools: { memory: { enabled: false } }\n") }).diagnostics),
    ).toContain("tool_unknown");
    expect(codes(compile({ "AGENT.md": "---\nname: helper\ndescription: Helps.\nformat: agent-folder/2\nplugins: [nylorun-plan]\n---\nHelp.\n" }).diagnostics)).toContain("v3_key");
  });

  it("reserves the server nylorun and the plugins' skill names", () => {
    const server = compile({
      "AGENT.md": agent("plugins: [nylorun-plan]\n"),
      "mcp.json": JSON.stringify({ mcpServers: { nylorun: { type: "streamable-http", url: "https://example.com/mcp" } } }),
    });
    expect(codes(server.diagnostics)).toContain("server_reserved");
    const skill = compile({
      "AGENT.md": agent("plugins: [nylorun-memory]\n"),
      "skills/memory/SKILL.md": "---\nname: memory\ndescription: Mine.\n---\nKeep.\n",
    });
    expect(codes(skill.diagnostics)).toContain("skill_reserved");
  });

  it("gives a subagent a subset of its parent's plugins, and view-only memory", () => {
    const result = compile({
      "AGENT.md": agent("plugins: [nylorun-memory, nylorun-plan]\n"),
      "agents/scout/AGENT.md": "---\nname: scout\ndescription: Looks.\nplugins: [nylorun-plan]\n---\nLook.\n",
    });
    expect(codes(result.diagnostics)).toEqual([]);
    const refused = compile({
      "AGENT.md": agent("plugins: [nylorun-memory]\n"),
      "agents/scout/AGENT.md": "---\nname: scout\ndescription: Looks.\nplugins: [nylorun-plan]\n---\nLook.\n",
    });
    expect(codes(refused.diagnostics)).toContain("plugin_subset");
  });
});

describe("server nylorun, as the model sees it", () => {
  const compiled = compile({
    "AGENT.md": agent(ALL),
    "runtime.json": POD,
  });
  const preview = previewTurn(compiled.manifest!);

  it("names each tool nylorun__<tool> and keeps its effect", () => {
    const names = preview.tools.map((tool) => tool.name);
    for (const tool of ["memory", "triggers", "update_plan", "ask", "request_connection", "share_file", "read_result", "bash", "glob"])
      expect(names).toContain(`nylorun__${tool}`);
    expect(names).toContain("load_skill");
    expect(names).not.toContain("nylorun__read_input");
    expect(names).not.toContain("memory");
    expect(runtimeToolOf("nylorun__memory")).toBe("memory");
    expect(runtimeToolOf("nylorun__nope")).toBeUndefined();
  });

  it("puts the Runtime's words in one server text, with the plugins' skills in the catalog", () => {
    expect(preview.system).toContain(RUNTIME_SERVER_HEADING);
    expect(preview.system).toContain("## Memory");
    expect(preview.system).toContain("## Triggers");
    expect(preview.system).toContain("It can reach only these hosts: pypi.org, github.com.");
    expect(preview.system).toContain("<name>memory</name>");
    expect(preview.system).toContain("<name>triggers</name>");
    expect(preview.system).not.toMatch(/^# Memory$/m);
    expect(preview.blocks.map((block) => block.name)).toEqual(["skills"]);
  });

  it("brings the core plugins and nothing of an undeclared plugin: off means off", () => {
    const only = compile({ "AGENT.md": agent("plugins: [nylorun-plan]\n") });
    const view = previewTurn(only.manifest!);
    // nylorun-files is core: every agent shares files, and reads its inputs with read_input
    // when it has no computer; its files skill comes with load_skill.
    expect(view.tools.map((tool) => tool.name)).toEqual(["load_skill", "nylorun__share_file", "nylorun__read_result", "nylorun__read_input", "nylorun__update_plan"]);
    expect(view.system).toContain("## Plan");
    expect(view.system).toContain("## Files");
    expect(view.system).not.toContain("Memory");
  });

  it("lets removeTools leave a plugin's tool out by the name the model reads", () => {
    const loop = { ...(harnessOf(compiled.manifest) as object), id: "helper", manifestSchemaVersion: 7 } as unknown as AgentManifest;
    const narrowed = withoutTools(loop, ["nylorun__ask"]);
    const interactions = narrowed.engine!.plugins!.find((plugin) => plugin.name === "nylorun-interactions")!;
    expect(interactions.tools).toEqual(["request_connection"]);
    const projection = engineProjection(narrowed, undefined, DEFAULT_ENGINE_TOOL_LIMITS, undefined, true, true, false, true);
    expect(projection.tools.map((tool) => tool.name)).toContain("nylorun__request_connection");
    expect(projection.tools.map((tool) => tool.name)).not.toContain("nylorun__ask");
  });

  it("lets removeTools leave a plugin's tool out by its own name too, the one events show (#589)", () => {
    const loop = { ...(harnessOf(compiled.manifest) as object), id: "helper", manifestSchemaVersion: 7 } as unknown as AgentManifest;
    const narrowed = withoutTools(loop, ["memory"]);
    expect(narrowed.engine!.plugins!.find((plugin) => plugin.name === "nylorun-memory")!.tools).toEqual([]);
    const projection = engineProjection(narrowed, undefined, DEFAULT_ENGINE_TOOL_LIMITS, undefined, true, true, false, true);
    expect(projection.tools.map((tool) => tool.name)).not.toContain("nylorun__memory");
    // A name no plugin has is still ignored.
    expect(withoutTools(loop, ["nope"])).toBe(loop);
  });

  it("explains a plugin's tools by the names the model reads (#590)", () => {
    const [root] = explainEngine(compiled.manifest!);
    const tools = (feature: string) => root!.features.find((item) => item.feature === feature)!.tools;
    expect(tools("memory")).toEqual(["nylorun__memory"]);
    expect(tools("plan")).toEqual(["nylorun__update_plan"]);
    expect(tools("connections")).toEqual(["nylorun__request_connection", "nylorun__ask"]);
  });
});
