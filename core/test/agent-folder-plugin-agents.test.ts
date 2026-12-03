import { describe, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { compileAgentFolder, folderTextPaths, type AgentFolderDiagnostic, type AgentFolderEntry } from "../src/folder/index.js";
import { AgentManifestV8Schema } from "../src/contracts.js";

/**
 * Agent Plugins brings skills and MCP servers: a plugin's `agents/*.md` are package files, mounted
 * with the plugin, and the agent's subagents are its own `agents/<name>.md`.
 */

const encoder = new TextEncoder();

function compile(files: Record<string, string>) {
  const entries: AgentFolderEntry[] = [];
  const bytes = new Map<string, Uint8Array>();
  for (const [path, content] of Object.entries(files)) {
    const data = encoder.encode(content);
    entries.push({ path, size: data.byteLength, sha256: bytesToHex(sha256(data)) });
    bytes.set(path, data);
  }
  const text = new Map(folderTextPaths(entries).map((path) => [path, bytes.get(path)!]));
  return compileAgentFolder({ entries, files: text });
}

const errors = (diagnostics: readonly AgentFolderDiagnostic[]) => diagnostics.filter((item) => item.severity === "error");
const md = (front: string, body = "") => `---\n${front}---\n${body}`;
type Tool = { name: string; agent?: { skills?: Record<string, unknown> }; plugin?: unknown };
type Plugin = { name: string; version?: string; files?: Record<string, string> };
const toolsOf = (manifest: unknown): Tool[] => (manifest as { harness: { tools?: Tool[] } }).harness.tools ?? [];
const pluginsOf = (manifest: unknown): Plugin[] => (manifest as { harness: { plugins?: Plugin[] } }).harness.plugins ?? [];

const ROOT = (format: number) => md(`name: bot\ndescription: A bot.\nformat: agent-folder/${format}\nplugins: [nylorun-sandbox]\n`, "Help the person.\n");
const REVIEWER = md("name: reviewer\ndescription: Reviews a document.\n", "Review it with fresh eyes.\n");
const PLUGIN = {
  "runtime.json": JSON.stringify({ kind: "virtual" }),
  "plugins/review/plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "review", version: "1.2.0" }),
  "plugins/review/skills/checklist/SKILL.md": md("name: checklist\ndescription: A review checklist.\n", "Check each item.\n"),
  "plugins/review/agents/reviewer.md": REVIEWER,
  "plugins/review/agents/publish.flow.json": JSON.stringify({ chain: [{ agent: "reviewer" }] }),
};

describe("a plugin's agents/", () => {
  for (const format of [3, 4])
    it(`compiles to no subagent in agent-folder/${format}, and is mounted with the plugin`, () => {
      const result = compile({ "AGENT.md": ROOT(format), ...PLUGIN });
      expect(errors(result.diagnostics)).toEqual([]);
      expect(toolsOf(result.manifest).filter((tool) => tool.agent !== undefined)).toEqual([]);
      const [review] = pluginsOf(result.manifest);
      expect(Object.keys(review!.files!)).toEqual(["agents/publish.flow.json", "agents/reviewer.md", "plugin.json", "skills/checklist/SKILL.md"]);
      expect(result.diagnostics.filter((item) => item.code === "plugin_part_ignored")).toEqual([
        expect.objectContaining({ severity: "note", file: "plugins/review/agents/", message: expect.stringContaining("A file of the plugin's package") }),
      ]);
      expect(AgentManifestV8Schema.safeParse(result.manifest).success).toBe(true);
    });

  it("takes no name from the agent's own subagents, which still inherit the plugin's skills", () => {
    const result = compile({ "AGENT.md": ROOT(4), ...PLUGIN, "agents/reviewer.md": REVIEWER });
    expect(errors(result.diagnostics)).toEqual([]);
    const subagents = toolsOf(result.manifest).filter((tool) => tool.agent !== undefined);
    expect(subagents.map((tool) => tool.name)).toEqual(["reviewer"]);
    expect(subagents[0]!.plugin).toBeUndefined();
    expect(Object.keys(subagents[0]!.agent!.skills!)).toEqual(["checklist"]);
  });
});
