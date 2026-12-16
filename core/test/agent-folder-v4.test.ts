import { describe, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { compileAgentFolder, folderTextPaths, type AgentFolderDiagnostic, type AgentFolderEntry } from "../src/folder/index.js";

/** agent-folder/4: a subagent is one file, drawing on the manifest's library. */

const encoder = new TextEncoder();

function compile(files: Record<string, string | undefined>) {
  const entries: AgentFolderEntry[] = [];
  const bytes = new Map<string, Uint8Array>();
  for (const [path, content] of Object.entries(files)) {
    if (content === undefined) continue;
    const data = encoder.encode(content);
    entries.push({ path, size: data.byteLength, sha256: bytesToHex(sha256(data)) });
    bytes.set(path, data);
  }
  const text = new Map(folderTextPaths(entries).map((path) => [path, bytes.get(path)!]));
  return compileAgentFolder({ entries, files: text });
}

const errors = (diagnostics: readonly AgentFolderDiagnostic[]) => diagnostics.filter((item) => item.severity === "error");
const md = (front: string, body = "") => `---\n${front}---\n${body}`;
/** The manifest a subagent is embedded as (agent manifest v7), by its tool's name. */
const subagentTools = (manifest: unknown, id: string) => {
  const tools = (manifest as { harness: { tools?: { name: string; agent?: Record<string, unknown> }[] } }).harness.tools ?? [];
  return tools.find((item) => item.name === id)?.agent;
};

/** The bot's shape: a root with a computer and the Runtime's plugins, and its subagents. */
const ROOT = (format: number, extra = "") =>
  md(`name: bot\ndescription: A bot.\nformat: agent-folder/${format}\nplugins: [nylorun-memory, nylorun-plan, nylorun-artifacts, nylorun-sandbox]\n${extra}`, "Help the person.\n");
const LIBRARY = {
  "runtime.json": JSON.stringify({ kind: "pod" }),
};
/** The sandbox tools an agent's `nylorun-sandbox` plugin offers, by its embedded manifest. */
const sandboxTools = (harness: Record<string, unknown>) =>
  ((harness.engine as { plugins?: { name: string; tools?: string[] }[] }).plugins ?? []).find((plugin) => plugin.name === "nylorun-sandbox")?.tools;

describe("agent-folder/4: subagent files", () => {
  it("compiles to the same manifest as an agent-folder/3 folder holding copies", () => {
    const v4 = compile({
      "AGENT.md": ROOT(4),
      ...LIBRARY,
      "agents/reviewer.md": md("name: reviewer\ndescription: Checks a result.\ntools: []\n", "Review it.\n"),
      "agents/history.md": md("name: history\ndescription: Searches past work.\ntools: []\n", "Search.\n"),
    });
    const v3 = compile({
      "AGENT.md": ROOT(3),
      ...LIBRARY,
      "agents/reviewer/AGENT.md": md("name: reviewer\ndescription: Checks a result.\n", "Review it.\n"),
      "agents/history/AGENT.md": md("name: history\ndescription: Searches past work.\n", "Search.\n"),
    });
    expect(errors(v4.diagnostics)).toEqual([]);
    expect(errors(v3.diagnostics)).toEqual([]);
    expect(v4.compiler).toBe("agent-folder/4");
    expect(v4.manifest).toEqual(v3.manifest);
  });

  it("inherits the library a subagent can use: MCP servers, the sandbox and artifacts, never the root's plan or memory", () => {
    const result = compile({
      "AGENT.md": ROOT(4),
      ...LIBRARY,
      "mcp.json": JSON.stringify({ mcpServers: { wiki: { type: "streamable-http", url: "https://wiki.example.com/mcp" } } }),
      "agents/planner.md": md("name: planner\ndescription: Plans.\n", "Plan.\n"),
    });
    expect(errors(result.diagnostics)).toEqual([]);
    const harness = subagentTools(result.manifest, "planner")!;
    expect(harness.tools).toBeUndefined();
    expect(Object.keys(harness.mcpServers as object)).toEqual(["wiki"]);
    const plugins = ((harness.engine as { plugins: { name: string }[] }).plugins ?? []).map((plugin) => plugin.name);
    expect(plugins).toEqual(["nylorun-sandbox"]);
  });

  it("narrows with tools, disallowedTools and readonly, and reads Claude Code's names", () => {
    const result = compile({
      "AGENT.md": ROOT(4),
      ...LIBRARY,
      "agents/a.md": md("name: a\ndescription: A.\ntools: Read, Grep\nmodel: sonnet\ncolor: blue\n", "A.\n"),
      "agents/b.md": md("name: b\ndescription: B.\ndisallowedTools: [bash]\n", "B.\n"),
      "agents/c.md": md("name: c\ndescription: C.\nreadonly: true\n", "C.\n"),
    });
    expect(errors(result.diagnostics)).toEqual([]);
    const a = subagentTools(result.manifest, "a")!;
    expect(a.tools).toBeUndefined();
    expect((a.engine as { plugins: { name: string; tools: string[] }[] }).plugins).toMatchObject([{ name: "nylorun-sandbox", tools: ["read", "grep"] }]);
    const b = subagentTools(result.manifest, "b")!;
    expect(sandboxTools(b)).toContain("read");
    expect((b.engine as { plugins: { name: string; tools: string[] }[] }).plugins.find((plugin) => plugin.name === "nylorun-sandbox")!.tools).not.toContain("bash");
    const c = subagentTools(result.manifest, "c")!;
    expect(c.tools).toBeUndefined();
    expect((c.engine as { plugins: { name: string; tools: string[] }[] }).plugins).toMatchObject([{ name: "nylorun-sandbox", tools: ["read", "grep", "glob"] }]);
    const notes = result.diagnostics.filter((item) => item.file === "agents/a.md").map((item) => item.code);
    expect(notes).toEqual(expect.arrayContaining(["tool_alias", "host_key"]));
  });

  it("takes effort on the root and on a subagent file, as Claude Code writes it", () => {
    const result = compile({
      ...LIBRARY,
      "AGENT.md": ROOT(4, "effort: high\n"),
      "agents/deep.md": md("name: deep\ndescription: Deep.\neffort: max\n", "Think.\n"),
      "agents/plain.md": md("name: plain\ndescription: Plain.\n", "Do.\n"),
    });
    expect(errors(result.diagnostics)).toEqual([]);
    expect((result.manifest as { harness: { effort?: string } }).harness.effort).toBe("high");
    expect(subagentTools(result.manifest, "deep")!.effort).toBe("max");
    // None of its own: the harness gives it the agent's when it runs on the same model.
    expect(subagentTools(result.manifest, "plain")!.effort).toBeUndefined();
    expect(result.diagnostics.filter((item) => item.code === "host_key")).toEqual([]);
    const bad = compile({ ...LIBRARY, "AGENT.md": ROOT(4), "agents/deep.md": md("name: deep\ndescription: Deep.\neffort: think-hard\n", "Think.\n") });
    expect(errors(bad.diagnostics)).toEqual([
      expect.objectContaining({ code: "value_invalid", message: 'effort is one of low, medium, high, xhigh, max, not "think-hard"' }),
    ]);
  });

  it("reports a name the library doesn't hold on the subagent's own file and line", () => {
    const result = compile({
      "AGENT.md": ROOT(4),
      ...LIBRARY,
      "agents/history.md": md("name: history\ndescription: Searches.\ntools: [read, gerp]\n", "Search.\n"),
    });
    expect(errors(result.diagnostics)).toEqual([
      expect.objectContaining({ code: "library_unknown", file: "agents/history.md", line: 4, message: expect.stringContaining("Did you mean 'grep'?") }),
    ]);
    expect(result.manifest).toBeUndefined();
  });

  it("leaves servers with a credential out unless named, and refuses one named", () => {
    const files = {
      "AGENT.md": ROOT(4),
      ...LIBRARY,
      "mcp.json": JSON.stringify({
        mcpServers: {
          wiki: { type: "streamable-http", url: "https://wiki.example.com/mcp" },
          crm: { type: "streamable-http", url: "https://crm.example.com/mcp", headers: { Authorization: "Bearer ${CRM}" } },
        },
      }),
    };
    const quiet = compile({ ...files, "agents/a.md": md("name: a\ndescription: A.\n", "A.\n") });
    expect(errors(quiet.diagnostics)).toEqual([]);
    expect(Object.keys(subagentTools(quiet.manifest, "a")!.mcpServers as object)).toEqual(["wiki"]);
    const narrowed = compile({ ...files, "agents/b.md": md("name: b\ndescription: B.\ndisallowedTools: [bash]\n", "B.\n") });
    expect(Object.keys(subagentTools(narrowed.manifest, "b")!.mcpServers as object)).toEqual(["wiki"]);
    const none = compile({ ...files, "agents/c.md": md("name: c\ndescription: C.\nmcpServers: {}\n", "C.\n") });
    expect(subagentTools(none.manifest, "c")!.mcpServers).toBeUndefined();
    const named = compile({ ...files, "agents/a.md": md("name: a\ndescription: A.\nmcpServers:\n  crm: {}\n", "A.\n") });
    expect(errors(named.diagnostics)).toEqual([expect.objectContaining({ code: "credential_unsupported" })]);
  });

  it("refuses a subagent folder in agent-folder/4, and a subagent file in an older format", () => {
    const folder = compile({ "AGENT.md": ROOT(4), ...LIBRARY, "agents/old/AGENT.md": md("name: old\ndescription: Old.\n", "Old.\n") });
    expect(errors(folder.diagnostics)).toEqual([expect.objectContaining({ code: "subagent_folder", file: "agents/old/AGENT.md" })]);
    const file = compile({ "AGENT.md": ROOT(3), ...LIBRARY, "agents/new.md": md("name: new\ndescription: New.\n", "New.\n") });
    expect(errors(file.diagnostics)).toEqual([expect.objectContaining({ code: "subagent_file", file: "agents/new.md" })]);
  });

  it("names a subagent by its name, whatever its file is called", () => {
    const result = compile({ "AGENT.md": ROOT(4), ...LIBRARY, "agents/history.md": md("name: past\ndescription: Searches.\n", "Search.\n") });
    expect(errors(result.diagnostics)).toEqual([]);
    expect(subagentTools(result.manifest, "past")).toBeDefined();
    expect(subagentTools(result.manifest, "history")).toBeUndefined();
  });

  it("requires a name a model can call, and reports one missing at the file", () => {
    const missing = compile({ "AGENT.md": ROOT(4), ...LIBRARY, "agents/history.md": md("description: Searches.\n", "Search.\n") });
    expect(errors(missing.diagnostics)).toEqual([expect.objectContaining({ code: "name_missing", file: "agents/history.md" })]);
    const invalid = compile({ "AGENT.md": ROOT(4), ...LIBRARY, "agents/history.md": md("name: past.work\ndescription: Searches.\n", "Search.\n") });
    expect(errors(invalid.diagnostics)).toEqual([expect.objectContaining({ code: "name_invalid", file: "agents/history.md" })]);
  });

  it("reads a schema beside the file", () => {
    const result = compile({
      "AGENT.md": ROOT(4),
      ...LIBRARY,
      "agents/triage.md": md("name: triage\ndescription: Triage.\noutputSchema: ./triage.schema.json\ntools: []\n", "Triage.\n"),
      "agents/triage.schema.json": JSON.stringify({ type: "object", properties: { route: { type: "string" } } }),
    });
    expect(errors(result.diagnostics)).toEqual([]);
    expect(subagentTools(result.manifest, "triage")!.outputSchema).toEqual({ type: "object", properties: { route: { type: "string" } } });
  });
});

describe("agent-folder/4: flows", () => {
  const STAGES = {
    "agents/triage.md": md("name: triage\ndescription: Triage.\n", "Triage.\n"),
    "agents/writer.md": md("name: writer\ndescription: Writes.\nskills: [brief]\n", "Write.\n"),
    "agents/editor.md": md("name: editor\ndescription: Edits.\nskills: []\nmcpServers: {}\n", "Edit.\n"),
    "agents/research.md": md("name: research\ndescription: Researches, then writes.\nflow: ./research.flow.json\n"),
    "agents/research.flow.json": JSON.stringify({ chain: [{ agent: "writer" }, { agent: "editor" }] }),
    "skills/brief/SKILL.md": md("name: brief\ndescription: How to write a brief.\n", "Write it well.\n"),
    "mcp.json": JSON.stringify({ mcpServers: { wiki: { type: "streamable-http", url: "https://wiki.example.com/mcp" } } }),
  };

  it("lets a root driven by a flow hold the library its stages draw on", () => {
    const result = compile({
      "AGENT.md": md("name: brief\ndescription: Writes a brief.\nformat: agent-folder/4\n"),
      "runtime.json": JSON.stringify({ kind: "pod" }),
      "flow.json": JSON.stringify({ chain: [{ agent: "triage" }, { agent: "research" }] }),
      ...STAGES,
    });
    expect(errors(result.diagnostics)).toEqual([]);
    const harness = result.manifest!.harness as { kind: string; agents: Record<string, Record<string, unknown>> };
    expect(harness.kind).toBe("workflow");
    // writer is a stage of research's sub-flow, embedded where that flow names it.
    const writer = (harness.agents.research as { agents: Record<string, Record<string, unknown>> }).agents.writer!;
    expect(Object.keys(writer.skills as object)).toEqual(["brief"]);
    expect(Object.keys(writer.mcpServers as object)).toEqual(["wiki"]);
    const editor = (harness.agents.research as { agents: Record<string, Record<string, unknown>> }).agents.editor!;
    expect(editor.skills).toBeUndefined();
    expect(editor.mcpServers).toBeUndefined();
    expect(Object.keys(harness.agents.triage!.mcpServers as object)).toEqual(["wiki"]);
  });

  it("offers a subagent driven by a flow to a root driven by a model loop", () => {
    const result = compile({
      "AGENT.md": ROOT(4),
      ...LIBRARY,
      ...STAGES,
    });
    expect(errors(result.diagnostics)).toEqual([]);
    const tools = (result.manifest!.harness as { tools: { name: string; agent?: { kind?: string } }[] }).tools;
    expect(tools.find((item) => item.name === "research")!.agent!.kind).toBe("workflow");
  });
});
