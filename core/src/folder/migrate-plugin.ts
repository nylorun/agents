/**
 * `agent-folder/1`–`4` → an agent plugin folder: the Runtime plugins that keep what the root agent
 * gets, in `AGENT.md`'s `plugins:`, with its harness settings and roles, and its computer in
 * `environment.json`, which replaces `runtime.json`. `nylorun migrate folder <dir> --to plugin`
 * runs it on the root's files and adds `plugin.json`, then checks the folder before it writes.
 *
 * - `format` goes; `plugin.json` names the folder an Agent Plugin, with the agent's name.
 * - `agent-folder/3` and `4`: `plugins:` and `mcpServers.nylorun` → `plugins:` entries, each
 *   Runtime plugin with the tools it leaves on (`{ nylorun-sandbox: { tools: [read, grep] } }`).
 * - `agent-folder/1` and `2`: the plugins `migrate-v3.ts` writes for the same declarations
 *   (format 1 declares every engine feature by default), and `memory`'s settings, read-only access
 *   and `index: false` among them, in `nylorun-memory`'s entry.
 * - `harness` → `harness.id`; `loop` (less plan, connections and ask) → `harness.loop`;
 *   `engine.toolSearch` → `harness.toolSearch`; `runtime.json`'s `selfWake` → `nylorun-triggers`,
 *   and the rest of it → `environment.json`.
 * - Each plugin vendored under `plugins/<name>/` joins `plugins:` by name.
 *
 * It stops on what an agent plugin can't say: a replaced wording (`engine.instructions`), and what
 * `runtime.json` sets that is not the agent's computer.
 * Subagent folders (`agents/<id>/`) and flows are the caller's to refuse.
 */
import { Document, isMap, parseDocument, YAMLMap, YAMLSeq } from "yaml";
import { SANDBOX_TOOL_NAMES } from "../utils/sandbox.js";
import { PLUGIN_NAMES, pluginTools, RUNTIME_SERVER, type PluginName } from "../plugins/index.js";
import { ENVIRONMENT_FILE, environmentOfRuntime } from "./environment.js";
import { v3Declarations } from "./v3.js";
import { PLUGIN_LOOP_SETTINGS } from "../definition/agent-plugin.js";
import { AGENT_PLUGINS_PLUGIN_SCHEMA } from "../definition/agent-plugins.js";

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** A folder's root files, migrated, or why they can't be. */
export type FolderPluginEdit =
  | { readonly ok: true; readonly agentMd: string; readonly environmentJson?: string; readonly pluginJson: string }
  | { readonly ok: false; readonly reason: string };

function split(text: string): { front: string; body: string; eol: string; bom: string } | undefined {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const bom = text.startsWith("﻿") ? "﻿" : "";
  const lines = text.slice(bom.length).split(/\r?\n/);
  if (lines[0]?.trimEnd() !== "---") return undefined;
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (end < 0) return undefined;
  return { front: lines.slice(1, end).join("\n"), body: lines.slice(end + 1).join(eol), eol, bom };
}

/** One Runtime plugin the root agent keeps: its tools left on, and `nylorun-memory`'s settings. */
interface Kept {
  readonly name: PluginName;
  readonly tools: readonly string[];
  readonly settings?: Record<string, unknown>;
}

/**
 * The Runtime plugins an `agent-folder/1` or `2` root's declarations stand for, as
 * `folderV3Edit` writes them, with the tools each leaves on.
 */
function pluginsOfDeclarations(data: Record<string, unknown>, engine: Record<string, unknown>, selfWake: boolean): Kept[] {
  const kept: Kept[] = [];
  const memory = isObject(data.memory) ? data.memory : undefined;
  const loop = isObject(data.loop) ? data.loop : {};
  if (memory) {
    const settings = {
      ...(memory.access === "read_only" ? { access: "read_only" } : {}),
      ...(typeof memory.instructions === "string" && memory.instructions.trim() !== "" ? { instructions: memory.instructions } : {}),
      ...(memory.index === false ? { index: false } : {}),
    };
    kept.push({ name: "nylorun-memory", tools: pluginTools("nylorun-memory"), ...(Object.keys(settings).length === 0 ? {} : { settings }) });
  }
  if (engine.triggers === true || selfWake) kept.push({ name: "nylorun-triggers", tools: pluginTools("nylorun-triggers") });
  if (loop.plan === true) kept.push({ name: "nylorun-plan", tools: pluginTools("nylorun-plan") });
  if (loop.connections === true) kept.push({ name: "nylorun-interactions", tools: ["request_connection"] });
  // engine.artifacts: nylorun-files is a core plugin since protocol 22, on for every agent.
  const sandbox = Array.isArray(engine.sandbox) ? (engine.sandbox as string[]) : [];
  if (sandbox.length > 0) kept.push({ name: "nylorun-sandbox", tools: SANDBOX_TOOL_NAMES.filter((tool) => sandbox.includes(tool)) });
  return kept;
}

/**
 * Migrates a folder's root `AGENT.md` and `runtime.json` to an agent plugin's `AGENT.md` and
 * `environment.json`, with the `plugin.json` it adds. `format` is the folder's (1 to 4), `computer` whether its runtime has
 * one, and `vendored` the plugins under `plugins/<name>/`.
 */
export function folderPluginEdit(input: {
  readonly agentMd: string;
  readonly runtimeJson?: string;
  readonly format: 1 | 2 | 3 | 4;
  readonly computer: boolean;
  readonly vendored?: readonly string[];
}): FolderPluginEdit {
  const parts = split(input.agentMd);
  if (!parts) return { ok: false, reason: "AGENT.md has no frontmatter" };
  const doc = parseDocument(parts.front);
  const data = (doc.toJS() ?? {}) as Record<string, unknown>;
  let runtime: Record<string, unknown> | undefined;
  try {
    runtime = input.runtimeJson === undefined ? undefined : (JSON.parse(input.runtimeJson) as Record<string, unknown>);
  } catch {
    return { ok: false, reason: "runtime.json is not valid JSON" };
  }
  // agent-folder/1 declares nothing: it gets every engine feature, which the plugins now declare.
  const engine: Record<string, unknown> =
    input.format === 1
      ? input.computer
        ? { sandbox: [...SANDBOX_TOOL_NAMES], toolSearch: true }
        : { toolSearch: true }
      : isObject(data.engine)
        ? data.engine
        : {};
  if (engine.instructions !== undefined)
    return { ok: false, reason: "engine.instructions replaces the engine's wording, which an agent plugin doesn't do: the Runtime plugins' words are the Runtime's. Remove it first" };

  let kept: Kept[];
  if (input.format >= 3) {
    const errors: string[] = [];
    const declared = v3Declarations(data, { error: (_code, message) => errors.push(message), computer: input.computer, role: "root" });
    if (!declared) return { ok: false, reason: errors[0] ?? "plugins is not valid" };
    kept = declared.plugins.map((plugin) => ({ name: plugin.name, tools: plugin.tools }));
  } else kept = pluginsOfDeclarations(data, engine, runtime?.selfWake === true);
  // environment.json turns the shell and file tools on: an agent that had none says so.
  if (input.computer && !kept.some(({ name }) => name === "nylorun-sandbox")) kept.push({ name: "nylorun-sandbox", tools: [] });

  // AGENT.md's harness and roles.
  const loop = isObject(data.loop)
    ? Object.fromEntries(Object.entries(data.loop).filter(([key]) => !(PLUGIN_LOOP_SETTINGS as readonly string[]).includes(key)))
    : {};
  const harness = {
    ...(typeof data.harness === "string" ? { id: data.harness } : {}),
    ...(Object.keys(loop).length === 0 ? {} : { loop }),
    ...(typeof engine.toolSearch === "boolean" ? { toolSearch: engine.toolSearch } : {}),
    ...(typeof engine.programmaticTools === "boolean" ? { programmaticTools: engine.programmaticTools } : {}),
  };
  let environmentJson: string | undefined;
  if (runtime !== undefined) {
    const { selfWake: _selfWake, ...rest } = runtime;
    const stands = environmentOfRuntime(rest);
    if ("left" in stands) return { ok: false, reason: `runtime.json sets ${stands.left.join(", ")}, which ${ENVIRONMENT_FILE} doesn't hold: move or remove it first` };
    if (input.computer) environmentJson = `${JSON.stringify(stands.environment, null, 2)}\n`;
  }

  // AGENT.md's frontmatter, edited in place: comments and the other keys stay as they are.
  for (const key of ["format", "memory", "loop", "engine", "harness"]) doc.delete(key);
  if (Object.keys(harness).length > 0) doc.set("harness", doc.createNode(harness));
  const servers = doc.get("mcpServers", true);
  if (isMap(servers)) {
    servers.delete(RUNTIME_SERVER);
    if (servers.items.length === 0) doc.delete("mcpServers");
  }
  const seq = new YAMLSeq();
  for (const plugin of kept) {
    const all = pluginTools(plugin.name);
    const narrowed = plugin.tools.length !== all.length || !all.every((tool) => plugin.tools.includes(tool));
    const settings = { ...(narrowed ? { tools: [...plugin.tools] } : {}), ...(plugin.settings ?? {}) };
    if (Object.keys(settings).length === 0) seq.add(doc.createNode(plugin.name));
    else {
      const node = doc.createNode({ [plugin.name]: settings }) as YAMLMap;
      for (const pair of node.items) if (isMap(pair.value)) pair.value.flow = true;
      seq.add(node);
    }
  }
  for (const name of [...(input.vendored ?? [])].sort()) if (!(PLUGIN_NAMES as readonly string[]).includes(name)) seq.add(doc.createNode(name));
  if (seq.items.length > 0) doc.set("plugins", seq);
  else doc.delete("plugins");
  const front = new Document(doc.contents).toString({ lineWidth: 0 }).replace(/\n$/, "");
  const agentMd = parts.bom + ["---", ...front.split("\n"), "---"].join(parts.eol) + parts.eol + parts.body;
  const pluginJson = `${JSON.stringify(
    {
      $schema: AGENT_PLUGINS_PLUGIN_SCHEMA,
      name: data.name,
      ...(typeof data.description === "string" ? { description: data.description } : {}),
    },
    null,
    2,
  )}\n`;
  return { ok: true, agentMd, ...(environmentJson === undefined ? {} : { environmentJson }), pluginJson };
}
