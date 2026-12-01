/**
 * `nylorun migrate folder <dir> --to 2`: makes an `agent-folder/1` folder an
 * `agent-folder/2` one, in place, declaring every engine feature it gets today by default, so no
 * prompt and no tool changes until the author removes a line:
 *
 * - `format: agent-folder/2`;
 * - `engine:` in `AGENT.md` and in each `agents/<id>/AGENT.md`: the six sandbox tools,
 *   `save_artifact` and the outputs folder when the runtime has a computer, `read_artifact`
 *   always, and tool search.
 *
 * It checks the folder before and after, offline, with the compiler the Runtime runs, and that
 * every agent's system text and tool list are the same (`previewTurn`), and writes nothing when
 * they are not. Reads no Runtime.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { AGENT_FOLDER_FILE, checkFolder } from "@nylorun/agents";
import { SANDBOX_TOOL_NAMES } from "@nylorun/core/define";
import { previewTurn, runtimeToolOf } from "@nylorun/core/engine";
import { folderPluginEdit, folderV3Edit, folderV4Plan } from "@nylorun/core/folder";
import { hashManifest } from "@nylorun/core/compatibility";
import { loopManifestOf } from "@nylorun/core/define";
import type { AgentManifestV8 } from "@nylorun/core/contracts";
import { CliError } from "../errors.js";
import type { StackDeps } from "../stack/commands.js";
import { diagnosticLines, packed } from "./folder.js";
import { usageError } from "./runtime.js";

export const migrateFormatUsage = `nylorun migrate folder <dir> --to 2|3|4|plugin

Makes the agent folder <dir> agent-folder/2, in place: it adds format: agent-folder/2 to its
AGENT.md, and to it and each subagent's AGENT.md the engine: block that declares every engine
feature the folder gets today by default (the sandbox tools, save_artifact and the outputs folder
when runtime.json has a computer, read_artifact, tool search). Nothing the model reads or may
call changes, which it checks before it writes; then remove the lines the agent does not need.

With --to 3, makes an agent-folder/2 folder agent-folder/3: the Runtime's plugins
(plugins: [nylorun-memory, ...]) in place of memory, loop's plan, connections and ask, runtime.selfWake and engine's
sandbox, artifacts and triggers, with mcpServers.nylorun turning off the tools the folder left
out, and memory's instructions moved to the end of AGENT.md's body. Every agent keeps the same
tools and features, which it checks before it writes; the words the model reads become the
plugins'. Reads no Runtime.

With --to 4, makes an agent-folder/3 folder agent-folder/4: each subagent folder,
agents/<id>/, becomes one file, agents/<id>.md, listing exactly the tools, skills and servers it had,
and what it held moves into the root's tools/, skills/ and mcp.json, the manifest's library. A tool
that moves up is kept out of the root agent's own tools (disallowedTools). It stops, writing nothing,
on what it can't keep, and writes only when the folder compiles to the same agent manifest. Reads no
Runtime.

With --to plugin, makes an agent-folder/1-4 folder an agent plugin, which compiles to agent manifest
v9: it adds plugin.json, AGENT.md's plugins: lists the Runtime plugins that keep what the root agent
gets (each with the tools it leaves on, nylorun-memory with its settings, read-only memory among
them) and the plugins vendored under plugins/, and runtime.json takes the harness settings (harness.id,
harness.loop, harness.toolSearch, harness.outputs) and roles. An agent-folder/3 or 4 folder must
compile to the same agent manifest, and so the same loop manifest hash; an agent-folder/1 or 2 folder,
whose words become the plugins', must keep every agent's tools and its memory settings. It writes
nothing otherwise, nor for a flow, subagent folders (migrate them to agent-folder/4 first) or a replaced
wording (engine.instructions). Reads no Runtime.`;

/** The `engine:` block that keeps what an agent-folder/1 agent gets, as YAML lines. */
export function engineLines(computer: boolean): string[] {
  return computer
    ? [
        "engine:",
        `  sandbox: [${SANDBOX_TOOL_NAMES.join(", ")}]`,
        "  artifacts: { read: true, save: true }",
        "  outputs: true",
        "  toolSearch: true",
      ]
    : ["engine:", "  artifacts: { read: true, save: false }", "  toolSearch: true"];
}

/**
 * `text`, an `AGENT.md`, with `lines` added at the end of its frontmatter and, when `format` is
 * set, its `format:` line replaced by `format: <format>` (first in the frontmatter when it had
 * none). Undefined when it has no frontmatter.
 */
export function withFrontmatter(text: string, lines: readonly string[], format?: string): string | undefined {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const bom = text.startsWith("﻿") ? "﻿" : "";
  const all = text.slice(bom.length).split(/\r?\n/);
  if (all[0]?.trimEnd() !== "---") return undefined;
  const end = all.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (end < 0) return undefined;
  let front = all.slice(1, end);
  if (format !== undefined) {
    const at = front.findIndex((line) => /^format\s*:/.test(line));
    if (at >= 0) front[at] = `format: ${format}`;
    else front = [`format: ${format}`, ...front];
  }
  return bom + ["---", ...front, ...lines, ...all.slice(end)].join(eol);
}

/** What each agent of a compiled folder reads and may call, by agent, for a comparison. */
function seen(manifest: AgentManifestV8): string {
  if ("kind" in manifest.harness) return "";
  const preview = previewTurn(manifest);
  const one = (item: { system: string; tools: readonly unknown[] }) => ({ system: item.system, tools: item.tools });
  return JSON.stringify({ root: one(preview), pinned: preview.pinned, agents: Object.fromEntries(Object.entries(preview.agents).map(([id, item]) => [id, one(item)])) });
}

/** What each agent of a compiled folder may call, by the effects of its tools, and what is pinned. */
function effects(manifest: AgentManifestV8): string {
  if ("kind" in manifest.harness) return "";
  const preview = previewTurn(manifest);
  // The skill tools come with the plugins' skills (memory, triggers), so they are left out here.
  const skillTools = new Set(["load_skill", "read_skill_resource"]);
  const tools = (item: { tools: readonly { name: string }[] }) =>
    item.tools
      .map((tool) => runtimeToolOf(tool.name) ?? tool.name)
      .filter((name) => !skillTools.has(name))
      .sort();
  return JSON.stringify({ root: tools(preview), pinned: preview.pinned.length, agents: Object.fromEntries(Object.entries(preview.agents).map(([id, item]) => [id, tools(item)])) });
}

/** `nylorun migrate folder <dir> --to 3`. */
async function migrateToV3(deps: StackDeps, dir: string): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const where = relative(cwd, dir) || ".";
  const before = await checkFolder(await packed(dir));
  if (!before.manifest) {
    for (const line of diagnosticLines(dir, cwd, before.diagnostics)) deps.err(line);
    throw new CliError(`${where} does not compile: fix it first (nylorun check ${where}).`, 1);
  }
  if (before.compiler === "agent-folder/3") {
    deps.out(`${where} is agent-folder/3 already: nothing to do.`);
    return 0;
  }
  if (before.compiler !== "agent-folder/2") throw new CliError(`${where} is ${before.compiler}: migrate it to agent-folder/2 first (nylorun migrate folder ${where} --to 2).`, 1);
  const harness = before.manifest.harness;
  if ("kind" in harness) throw new CliError(`${where} is a flow: migrate each agent folder it holds instead.`, 1);
  const read = async (path: string) => readFile(join(dir, ...path.split("/")), "utf8");
  const edits = new Map<string, string>();
  const runtimeJson = await read("runtime.json").catch(() => undefined);
  const root = folderV3Edit({ agentMd: await read(AGENT_FOLDER_FILE), ...(runtimeJson === undefined ? {} : { runtimeJson }), role: "root" });
  if (!root.ok) throw new CliError(`${join(where, AGENT_FOLDER_FILE)}: ${root.reason}.`, 1);
  edits.set(AGENT_FOLDER_FILE, root.agentMd);
  if (root.runtimeJson !== undefined && root.runtimeJson !== runtimeJson) edits.set("runtime.json", root.runtimeJson);
  for (const tool of harness.tools ?? []) {
    if (!tool.agent) continue;
    const path = `agents/${tool.name}/${AGENT_FOLDER_FILE}`;
    const edited = folderV3Edit({ agentMd: await read(path), role: "subagent" });
    if (!edited.ok) throw new CliError(`${join(where, path)}: ${edited.reason}.`, 1);
    edits.set(path, edited.agentMd);
  }
  const pack = await packed(dir);
  const encoder = new TextEncoder();
  const files = new Map(pack.files);
  const entries = pack.entries.map((entry) => {
    const text = edits.get(entry.path);
    if (text === undefined) return entry;
    const bytes = encoder.encode(text);
    const source = files.get(entry.path)!;
    files.set(entry.path, { ...source, size: bytes.byteLength, read: async () => bytes });
    return { ...entry, size: bytes.byteLength, sha256: sha256Hex(bytes) };
  });
  const after = await checkFolder({ ...pack, entries, files });
  if (!after.manifest) {
    for (const line of diagnosticLines(dir, cwd, after.diagnostics)) deps.err(line);
    throw new CliError(`${where} would not compile as agent-folder/3: nothing was written.`, 1);
  }
  if (effects(after.manifest) !== effects(before.manifest))
    throw new CliError(`${where} as agent-folder/3 would change what its agents may call: nothing was written.`, 1);
  for (const [path, text] of edits) await writeFile(join(dir, ...path.split("/")), text);
  for (const path of edits.keys()) deps.out(`wrote ${join(where, path)}`);
  deps.out(
    `${where} is agent-folder/3: its agents keep their tools, now named nylorun__<tool>, with the plugins' words. Check what each gets with nylorun check --explain ${where}, and update instructions that name the tools.`,
  );
  return 0;
}

/** JSON with sorted keys, to compare two manifests. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );

type Embedded = { kind?: string; tools?: { name: string; agent?: Embedded }[]; agents?: Record<string, Embedded>; skills?: Record<string, unknown>; mcpServers?: Record<string, unknown>; engine?: { plugins?: { tools: string[] }[] } };

/** What each subagent of a compiled manifest has, by id: as `folderV4Plan` keeps it. */
function subagentsOf(manifest: AgentManifestV8) {
  const found = new Map<string, { tools: string[]; pluginTools: string[]; skills: string[]; servers: string[] }>();
  const add = (id: string, agent: Embedded) => {
    if (found.has(id) || agent.kind === "workflow") return;
    found.set(id, {
      tools: (agent.tools ?? []).filter((tool) => tool.agent === undefined).map((tool) => tool.name),
      pluginTools: (agent.engine?.plugins ?? []).flatMap((plugin) => plugin.tools),
      skills: Object.keys(agent.skills ?? {}),
      servers: Object.keys(agent.mcpServers ?? {}),
    });
  };
  const walk = (agents: Record<string, Embedded> | undefined) => {
    for (const [id, agent] of Object.entries(agents ?? {})) {
      add(id, agent);
      if (agent.kind === "workflow") walk(agent.agents);
    }
  };
  const harness = manifest.harness as Embedded;
  if (harness.kind === "workflow") walk(harness.agents);
  else for (const tool of harness.tools ?? []) if (tool.agent) add(tool.name, tool.agent);
  return found;
}

/** `nylorun migrate folder <dir> --to 4`. */
async function migrateToV4(deps: StackDeps, dir: string): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const where = relative(cwd, dir) || ".";
  const pack = await packed(dir);
  const before = await checkFolder(pack);
  if (!before.manifest) {
    for (const line of diagnosticLines(dir, cwd, before.diagnostics)) deps.err(line);
    throw new CliError(`${where} does not compile: fix it first (nylorun check ${where}).`, 1);
  }
  if (before.compiler === "agent-folder/4") {
    deps.out(`${where} is agent-folder/4 already: nothing to do.`);
    return 0;
  }
  if (before.compiler !== "agent-folder/3") throw new CliError(`${where} is ${before.compiler}: migrate it to agent-folder/3 first (nylorun migrate folder ${where} --to 3).`, 1);
  const texts = new Map<string, string>();
  for (const entry of pack.entries)
    if (/(^|\/)(AGENT\.md|mcp\.json)$/.test(entry.path) && (entry.path.split("/").length <= 3 || entry.path.startsWith("agents/")))
      texts.set(entry.path, new TextDecoder().decode(await pack.files.get(entry.path)!.read()));
  const plan = folderV4Plan({ entries: pack.entries, text: (path) => texts.get(path), subagents: subagentsOf(before.manifest) });
  if (!plan.ok) throw new CliError(`${where}: ${plan.reason}. Nothing was written.`, 1);

  // The folder as it would be, compiled and compared before anything is written.
  const encoder = new TextEncoder();
  const files = new Map(pack.files);
  for (const path of plan.deletes) files.delete(path);
  for (const [from, to] of plan.moves) files.set(to, pack.files.get(from)!);
  for (const [path, text] of plan.writes) {
    const bytes = encoder.encode(text);
    files.set(path, { size: bytes.byteLength, read: async () => bytes });
  }
  const entries = await Promise.all(
    [...files.keys()].sort().map(async (path) => {
      const bytes = await files.get(path)!.read();
      return { path, size: bytes.byteLength, sha256: sha256Hex(bytes) };
    }),
  );
  const after = await checkFolder({ ...pack, entries, files });
  if (!after.manifest) {
    for (const line of diagnosticLines(dir, cwd, after.diagnostics)) deps.err(line);
    throw new CliError(`${where} would not compile as agent-folder/4: nothing was written.`, 1);
  }
  if (canonical(after.manifest) !== canonical(before.manifest))
    throw new CliError(`${where} as agent-folder/4 would compile to a different agent manifest: nothing was written.`, 1);

  const at = (path: string) => join(dir, ...path.split("/"));
  for (const [from, to] of plan.moves) {
    await mkdir(dirname(at(to)), { recursive: true });
    await writeFile(at(to), await pack.files.get(from)!.read());
    deps.out(`moved ${join(where, from)} to ${join(where, to)}`);
  }
  for (const [path, text] of plan.writes) {
    await mkdir(dirname(at(path)), { recursive: true });
    await writeFile(at(path), text);
    deps.out(`wrote ${join(where, path)}`);
  }
  const moved = new Set(plan.moves.map(([, to]) => to));
  for (const path of plan.deletes) if (!moved.has(path) && !plan.writes.has(path)) await unlink(at(path)).catch(() => undefined);
  // The emptied folders, deepest first; one that still holds a file packing left out stays.
  const dirs = [...new Set(plan.deletes.flatMap((path) => path.split("/").slice(0, -1).map((_, index, all) => all.slice(0, index + 1).join("/"))))]
    .filter((path) => path.startsWith("agents/") && path !== "agents")
    .sort((a, b) => b.split("/").length - a.split("/").length);
  for (const path of dirs) await rmdir(at(path)).catch(() => undefined);
  deps.out(
    `${where} is agent-folder/4: each subagent is a file under agents/ and keeps exactly what it had, and the manifest compiles as before. Check what each gets with nylorun check --explain ${where}.`,
  );
  return 0;
}

/** A manifest as the comparison reads it: a runtime section of kind none and none at all are one. */
function comparable(manifest: AgentManifestV8): AgentManifestV8 {
  const { runtime, ...rest } = manifest;
  return runtime === undefined || canonical(runtime) === canonical({ kind: "none" }) ? rest : manifest;
}

/** `nylorun migrate folder <dir> --to plugin`. */
async function migrateToPlugin(deps: StackDeps, dir: string): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const where = relative(cwd, dir) || ".";
  const pack = await packed(dir);
  const before = await checkFolder(pack);
  if (!before.manifest) {
    for (const line of diagnosticLines(dir, cwd, before.diagnostics)) deps.err(line);
    throw new CliError(`${where} does not compile: fix it first (nylorun check ${where}).`, 1);
  }
  if (before.compiler === "agent-plugin/1") {
    deps.out(`${where} is an agent plugin already: nothing to do.`);
    return 0;
  }
  if ("kind" in before.manifest.harness) throw new CliError(`${where} is a flow, and a flow is not an agent plugin: it stays ${before.compiler}.`, 1);
  const format = Number(before.compiler.slice(-1)) as 1 | 2 | 3 | 4;
  if (format < 4 && pack.entries.some((entry) => /^agents\/[^/]+\/./.test(entry.path)))
    throw new CliError(
      `${where}'s subagents are folders (agents/<id>/), and an agent plugin's are files: migrate it to agent-folder/4 first (${format < 3 ? `nylorun migrate folder ${where} --to 3, then ` : ""}nylorun migrate folder ${where} --to 4).`,
      1,
    );
  const read = async (path: string) => readFile(join(dir, ...path.split("/")), "utf8");
  const runtimeJson = await read("runtime.json").catch(() => undefined);
  const kind = before.manifest.runtime?.kind ?? "none";
  const vendored = [...new Set(pack.entries.flatMap((entry) => /^plugins\/([^/]+)\//.exec(entry.path)?.[1] ?? []))];
  const edit = folderPluginEdit({
    agentMd: await read(AGENT_FOLDER_FILE),
    ...(runtimeJson === undefined ? {} : { runtimeJson }),
    format,
    computer: kind === "virtual" || kind === "pod",
    vendored,
  });
  if (!edit.ok) throw new CliError(`${join(where, AGENT_FOLDER_FILE)}: ${edit.reason}. Nothing was written.`, 1);
  const writes = new Map<string, string>([[AGENT_FOLDER_FILE, edit.agentMd], ["plugin.json", edit.pluginJson]]);
  if (edit.runtimeJson !== undefined && edit.runtimeJson !== runtimeJson) {
    if (runtimeJson !== undefined && /"extends"\s*:/.test(runtimeJson))
      throw new CliError(`${join(where, "runtime.json")} extends another file: move its harness settings and roles by hand. Nothing was written.`, 1);
    writes.set("runtime.json", edit.runtimeJson);
  }
  if (pack.files.has("plugin.json")) throw new CliError(`${join(where, "plugin.json")} exists already: remove it, or name the format in AGENT.md. Nothing was written.`, 1);

  // The folder as it would be, compiled and compared before anything is written.
  const encoder = new TextEncoder();
  const files = new Map(pack.files);
  for (const [path, text] of writes) {
    const bytes = encoder.encode(text);
    files.set(path, { size: bytes.byteLength, read: async () => bytes });
  }
  const entries = await Promise.all(
    [...files.keys()].sort().map(async (path) => {
      const bytes = await files.get(path)!.read();
      return { path, size: bytes.byteLength, sha256: sha256Hex(bytes) };
    }),
  );
  const after = await checkFolder({ ...pack, entries, files });
  if (!after.manifest || !after.document) {
    for (const line of diagnosticLines(dir, cwd, after.diagnostics)) deps.err(line);
    throw new CliError(`${where} would not compile as an agent plugin: nothing was written.`, 1);
  }
  const loopHash = (manifest: AgentManifestV8) => hashManifest(loopManifestOf(manifest) as never);
  if (format >= 3) {
    if (canonical(comparable(after.manifest)) !== canonical(comparable(before.manifest)) || loopHash(after.manifest) !== loopHash(before.manifest))
      throw new CliError(`${where} as an agent plugin would compile to a different agent manifest: nothing was written.`, 1);
  } else {
    const memory = (manifest: AgentManifestV8) => canonical("kind" in manifest.harness ? null : (manifest.harness.memory ?? null));
    if (effects(after.manifest) !== effects(before.manifest) || memory(after.manifest) !== memory(before.manifest))
      throw new CliError(`${where} as an agent plugin would change what its agents may call or remember: nothing was written.`, 1);
  }
  for (const [path, text] of writes) {
    await writeFile(join(dir, ...path.split("/")), text);
    deps.out(`wrote ${join(where, path)}`);
  }
  deps.out(
    format >= 3
      ? `${where} is an agent plugin (agent manifest v9), and compiles to the same agent manifest as before. Check it with nylorun check ${where}.`
      : `${where} is an agent plugin (agent manifest v9): its agents keep their tools, now named nylorun__<tool>, with the plugins' words. Check what each gets with nylorun check --explain ${where}, and update instructions that name the tools.`,
  );
  return 0;
}

/** `nylorun migrate folder <dir> --to 2|3|4|plugin` */
export async function migrateFormatCommand(deps: StackDeps, dir: string, to: string): Promise<number> {
  if (to === "plugin") return migrateToPlugin(deps, dir);
  if (to === "4" || to === "agent-folder/4") return migrateToV4(deps, dir);
  if (to === "3" || to === "agent-folder/3") return migrateToV3(deps, dir);
  if (to !== "2" && to !== "agent-folder/2") throw usageError(`--to takes 2 (agent-folder/2), 3 (agent-folder/3), 4 (agent-folder/4) or plugin (an agent plugin).\n${migrateFormatUsage}`);
  const cwd = deps.cwd ?? process.cwd();
  const where = relative(cwd, dir) || ".";
  const before = await checkFolder(await packed(dir));
  if (!before.manifest) {
    for (const line of diagnosticLines(dir, cwd, before.diagnostics)) deps.err(line);
    throw new CliError(`${where} does not compile: fix it first (nylorun check ${where}).`, 1);
  }
  if (before.compiler === "agent-folder/2") {
    deps.out(`${where} is agent-folder/2 already: nothing to do.`);
    return 0;
  }
  const harness = before.manifest.harness;
  if ("kind" in harness) throw new CliError(`${where} is a flow: migrate each agent folder it holds instead.`, 1);
  const kind = before.manifest.runtime?.kind ?? "none";
  const computer = kind === "virtual" || kind === "pod";
  // The root, then each subagent (`agents/<id>/`), each with the declarations it gets today.
  const edits = new Map<string, string>();
  const read = async (path: string) => readFile(join(dir, ...path.split("/")), "utf8");
  const root = withFrontmatter(await read(AGENT_FOLDER_FILE), engineLines(computer), "agent-folder/2");
  if (root === undefined) throw new CliError(`${join(where, AGENT_FOLDER_FILE)} has no frontmatter.`, 1);
  edits.set(AGENT_FOLDER_FILE, root);
  for (const tool of harness.tools ?? []) {
    if (!tool.agent) continue;
    const path = `agents/${tool.name}/${AGENT_FOLDER_FILE}`;
    const edited = withFrontmatter(await read(path), engineLines(computer));
    if (edited === undefined) throw new CliError(`${join(where, path)} has no frontmatter.`, 1);
    edits.set(path, edited);
  }
  // The folder as it would be, compiled and compared before anything is written.
  const pack = await packed(dir);
  const encoder = new TextEncoder();
  const files = new Map(pack.files);
  const entries = pack.entries.map((entry) => {
    const text = edits.get(entry.path);
    if (text === undefined) return entry;
    const bytes = encoder.encode(text);
    const source = files.get(entry.path)!;
    files.set(entry.path, { ...source, size: bytes.byteLength, read: async () => bytes });
    return { ...entry, size: bytes.byteLength, sha256: sha256Hex(bytes) };
  });
  const after = await checkFolder({ ...pack, entries, files });
  if (!after.manifest) {
    for (const line of diagnosticLines(dir, cwd, after.diagnostics)) deps.err(line);
    throw new CliError(`${where} would not compile as agent-folder/2: nothing was written.`, 1);
  }
  if (seen(after.manifest) !== seen(before.manifest))
    throw new CliError(`${where} as agent-folder/2 would change what its model reads or may call: nothing was written.`, 1);
  for (const [path, text] of edits) await writeFile(join(dir, ...path.split("/")), text);
  for (const path of edits.keys()) deps.out(`wrote ${join(where, path)}`);
  deps.out(
    `${where} is agent-folder/2, and its agents get what they got before. Remove the engine features they do not use, and see what each adds with nylorun check --explain ${where}.`,
  );
  return 0;
}

const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
