/**
 * The Repo brief agent and its flow as an agent folder: the 26 Markdown and JSON files of
 * `agents/repo-brief-folder/` compile to the manifest the TypeScript `agents/repo-brief` saves.
 * The agent is the folder's root, and its subagent `brief`, the flow, is `agents/brief/`: a flow
 * root, with one flat `agents/` of its own.
 * Two differences are by design, and the comparison names them:
 *
 * - **Instructions.** A folder has one instruction string per Markdown file, wrapped as written;
 *   the engine joins them with a blank line, so the prompt is the same text (as in the triage agent).
 * - **Display names.** In a folder, an agent's `name` is its id, so an embedded
 *   agent has no display name ("Triage", "Brief writer") beside its id.
 *
 * And back (`folderOfManifest`, `nylorun export --folder`): the TypeScript flow's manifest writes
 * a folder that compiles to it, but for the display names, which the notes name.
 */
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { agentManifest, checkFolder, folderOfManifest, packFolder } from "@nylorun/agents";
import { createRepoBrief } from "../agents/repo-brief/agent.js";
import { DEEPWIKI_MCP_URL } from "../agents/mcp/agent.js";
import { EXAMPLES_ROOT } from "../agents/shared/root.js";

const FOLDER = join(EXAMPLES_ROOT, "agents/repo-brief-folder");
/** Where the folder's MCP servers reach the examples' tools service: TOOLS_URL's default. */
const TOOLS_URL = "http://localhost:3001";

type Json = Record<string, unknown>;

/**
 * Every agent the harness section embeds, `visit`ed: the flows its tools are (`tools[].agent`) and
 * the agents a flow embeds (`agents`), at any depth.
 */
function embedded(agent: Json, visit: (agent: Json) => Json): Json {
  const out: Json = { ...agent };
  if (Array.isArray(out.tools))
    out.tools = (out.tools as Json[]).map((tool) => (tool.agent ? { ...tool, agent: visit(tool.agent as Json) } : tool));
  if (out.agents) out.agents = Object.fromEntries(Object.entries(out.agents as Json).map(([id, item]) => [id, visit(item as Json)]));
  return out;
}

/** Each agent's instructions as the one prompt the engine builds, and no display names. */
function prompted(manifest: Json): Json {
  const visit = (agent: Json, isEmbedded: boolean): Json => {
    const { name: _, ...rest } = agent;
    const out = embedded(isEmbedded ? rest : { ...agent }, (item) => visit(item, true));
    if (Array.isArray(out.instructions))
      out.instructions = [(out.instructions as string[]).join("\n\n").replace(/(?<!\n)\n(?!\n)/g, " ")];
    return out;
  };
  return { ...manifest, harness: visit(manifest.harness as Json, false) };
}

/** The flow the agent calls: its subagent `brief`. */
const briefOf = (manifest: Json) =>
  ((manifest.harness as Json).tools as Json[]).find((tool) => tool.name === "brief")!.agent as {
    kind?: string;
    agents: Record<string, { agents?: Json }>;
  };

it("compiles the folder to the manifest the TypeScript agent saves", async () => {
  const folder = await packFolder(FOLDER);
  expect(folder.entries).toHaveLength(26);
  const compiled = await checkFolder(folder);
  expect(compiled.diagnostics).toEqual([]);
  const typescript = agentManifest({
    agent: createRepoBrief({ toolsUrl: TOOLS_URL, mcpUrl: DEEPWIKI_MCP_URL }),
    runtime: { kind: "virtual" },
  });
  expect(prompted(compiled.manifest as unknown as Json)).toEqual(prompted(typescript as unknown as Json));
  // The agent's subagent is the flow; the flow's sub-flow embeds its own agents, as v3 nests
  // them: the author wrote one flat agents/ under the flow.
  const brief = briefOf(compiled.manifest as unknown as Json);
  expect(brief.kind).toBe("workflow");
  expect(Object.keys(brief.agents)).toEqual(["triage", "research", "decline"]);
  expect(Object.keys(brief.agents.research!.agents!)).toEqual(["researcher", "overview", "risks", "writer", "editor", "publisher"]);
});

/** Each embedded agent without its display name, which a folder does not keep. */
function withoutDisplayNames(manifest: Json): Json {
  const visit = (agent: Json): Json => {
    const { name: _, ...rest } = agent;
    return embedded(rest, visit);
  };
  return { ...manifest, harness: embedded(manifest.harness as Json, visit) };
}

it("writes the TypeScript agent's manifest as a folder that compiles back to it, but for the display names", async () => {
  const typescript = agentManifest({ agent: createRepoBrief({ toolsUrl: TOOLS_URL }), runtime: { kind: "virtual" } });
  // The skill's bytes, by the hashes the manifest names them by.
  const skill = join(EXAMPLES_ROOT, "agents/repo-brief/skills/repo-brief");
  const bytes = new Map<string, Uint8Array>();
  for (const path of ["SKILL.md", "scripts/check.sh"]) {
    const data = new Uint8Array(await readFile(join(skill, path)));
    bytes.set(`sha256:${createHash("sha256").update(data).digest("hex")}`, data);
  }

  const folder = folderOfManifest(typescript, { files: bytes });
  expect(folder.exact).toBe(false);
  expect(folder.notes).toEqual(
    [
      ["brief", "Brief"],
      ["brief/agents/triage", "Triage"],
      ["brief/agents/research", "Research"],
      ["brief/agents/researcher", "Researcher"],
      ["brief/agents/overview", "Overview"],
      ["brief/agents/risks", "Risk reviewer"],
      ["brief/agents/writer", "Brief writer"],
      ["brief/agents/editor", "Editor"],
      ["brief/agents/publisher", "Publisher"],
      ["brief/agents/decline", "Decline"],
    ].map(([id, name]) => `agents/${id}/: The agent's display name "${name}" is left out: in a folder an agent's name is its id.`),
  );
  expect([...folder.files.keys()]).toEqual([
    "AGENT.md",
    "agents/brief/AGENT.md",
    "agents/brief/agents/decline/AGENT.md",
    "agents/brief/agents/editor/AGENT.md",
    "agents/brief/agents/editor/output.schema.json",
    "agents/brief/agents/overview/AGENT.md",
    "agents/brief/agents/overview/output.schema.json",
    "agents/brief/agents/publisher/AGENT.md",
    "agents/brief/agents/publisher/mcp.json",
    "agents/brief/agents/publisher/output.schema.json",
    "agents/brief/agents/research/AGENT.md",
    "agents/brief/agents/research/flow.json",
    "agents/brief/agents/researcher/AGENT.md",
    "agents/brief/agents/researcher/mcp.json",
    "agents/brief/agents/researcher/output.schema.json",
    "agents/brief/agents/risks/AGENT.md",
    "agents/brief/agents/risks/output.schema.json",
    "agents/brief/agents/triage/AGENT.md",
    "agents/brief/agents/triage/output.schema.json",
    "agents/brief/agents/writer/AGENT.md",
    "agents/brief/agents/writer/mcp.json",
    "agents/brief/agents/writer/output.schema.json",
    "agents/brief/agents/writer/skills/repo-brief/SKILL.md",
    "agents/brief/agents/writer/skills/repo-brief/scripts/check.sh",
    "agents/brief/flow.json",
    "runtime.json",
  ]);

  // Written to disk and packed as nylorun apply packs it, it compiles to the manifest without them.
  const root = await mkdtemp(join(tmpdir(), "repo-brief-export-"));
  try {
    for (const [path, content] of folder.files) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    expect((await readdir(root)).sort()).toEqual(["AGENT.md", "agents", "runtime.json"]);
    const compiled = await checkFolder(await packFolder(root), { name: "repo-brief" });
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.manifest).toEqual(withoutDisplayNames(typescript as unknown as Json));
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  // Without the display names, the round trip is exact.
  const plain = folderOfManifest(withoutDisplayNames(typescript as unknown as Json) as unknown as typeof typescript, { files: bytes });
  expect(plain.notes).toEqual([]);
  expect(plain.exact).toBe(true);
});
