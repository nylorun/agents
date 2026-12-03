/**
 * Vendored Agent Plugins: `plugins/<name>/` holds an Agent Plugin exactly as its author published
 * it, read as Agent Plugins 1.0.0 says, by the checks the SDK's `.plugin()` applies too
 * (`definition/agent-plugins.ts`): its skills and its `mcp.json` servers join the agent's, each
 * labelled with the plugin's name and version, and `harness.plugins` lists the plugins they came
 * from.
 *
 * - `plugin.json` is the only part that rejects a plugin (`plugin_invalid`, an error): no
 *   `$schema` or another one, an invalid `name`, a field of the wrong type. An unknown field and a
 *   non-object `extensions` are warnings, an extension namespace a note.
 * - `mcp.json` at the plugin's root is the only file its servers are read from. One that is not
 *   Agent Plugins 1.0.0 is a warning and the plugin has no servers; a server that is not valid, or
 *   whose transport the Runtime does not run (stdio), is a warning and skipped. A plugin's URL and
 *   headers are used as written: no `${NAME}` slot is derived from them, as the agent's own
 *   `mcp.json` does. `AGENT.md`'s `credential` gives a plugin's server its slot.
 * - Each skill of `skills/` is read as the agent's own skills are, and one that does not conform
 *   to Agent Skills is skipped with warnings.
 *
 * Its other files are the package's: kept with the source and mounted with the plugin. A plugin's
 * subagent files, `agents/*.md`, are the manifest's subagents in agent-folder/4: the format 4
 * expansion reads them as it reads the folder's own (`compileFormat4`), so they never reach this
 * fold. In older formats they are noted with the migration.
 */
import {
  AGENT_PLUGIN_MANIFEST_KEYS,
  checkAgentPluginManifest,
  checkAgentPluginMcp,
  isAgentPluginName,
  type AgentPluginIssue,
  type AgentPluginIssueCode,
} from "../definition/agent-plugins.js";
import type { AgentFolderEntry } from "./compile.js";
import { addInner, foldersUnder, isObject, jsonPosition, SECRET_HEADER, TOKEN_SHAPES, type FolderContext } from "./context.js";

const PLUGIN_FILE = "plugin.json";
const MCP_FILE = "mcp.json";
/** The keys of an Agent Plugin's `plugin.json`. */
export const PLUGIN_KEYS: readonly string[] = AGENT_PLUGIN_MANIFEST_KEYS;
/** What the compiler reads of a plugin: the rest is the package's, kept with the source. */
const READ = new Set([PLUGIN_FILE, MCP_FILE, "skills"]);
const SUBAGENTS_NOTE = "A plugin's subagents (agents/*.md) run in agent-folder/4: nylorun migrate folder <dir> --to 4";
/** The agent the compiler wraps a plugin's skill in, to read it as an agent's. */
const WRAPPER = new TextEncoder().encode("---\nname: plugin\ndescription: An Agent Plugin's skills.\n---\n");
const isSecretShaped = (base: string) => base === ".env" || base.startsWith(".env.") || base.endsWith(".pem") || base.endsWith(".key");
const decoder = new TextDecoder("utf-8", { fatal: true });
/** The folder's code for an Agent Plugins issue, where it is not `plugin_<code>`. */
const FOLDER_CODES: Partial<Record<AgentPluginIssueCode, string>> = {
  "unknown-field": "plugin_unknown_key",
  "extensions-ignored": "plugin_unknown_key",
  "extension-ignored": "plugin_part_ignored",
};

/** One label: the plugin a skill or server came from. */
export interface PluginLabel {
  readonly name: string;
  readonly version?: string;
}

/** A plugin's skills and servers, labelled, with the file each came from, and the plugins mounted whole. */
export interface FoldedPlugins {
  readonly servers: Map<string, { readonly server: Record<string, unknown>; readonly file: string }>;
  readonly skills: Map<string, { readonly skill: Record<string, unknown>; readonly file: string }>;
  /** By name: each plugin holding files beyond the parts the manifest carries, with all its files. */
  readonly mounted: Map<string, { readonly name: string; readonly version?: string; readonly files: Record<string, string> }>;
}

/** A plugin file the manifest already carries: its plugin.json, servers, skills and subagent files. */
const carried = (path: string) =>
  path === PLUGIN_FILE || path === MCP_FILE || path.startsWith("skills/") || pluginSubagentFile(path) !== undefined;

/** The files of `plugins/<name>/` the compiler reads, relative to the plugin's folder. */
export function pluginTextPaths(paths: readonly string[]): string[] {
  return paths.filter(
    (path) =>
      path === PLUGIN_FILE ||
      path === MCP_FILE ||
      /^skills\/[^/]+\/SKILL\.md$/.test(path) ||
      pluginSubagentFile(path) !== undefined ||
      pluginSubagentFlow(path),
  );
}

/** A plugin's subagent file, relative to the plugin's folder (`agents/<file>.md`): its file name, or undefined. */
export function pluginSubagentFile(path: string): string | undefined {
  return /^agents\/([^/]+)\.md$/.exec(path)?.[1];
}

/** A JSON file beside a plugin's subagent files, such as the flow file a subagent's `flow:` names. */
export function pluginSubagentFlow(path: string): boolean {
  return /^agents\/[^/]+\.json$/.test(path);
}

/** A plugin's label as its `plugin.json` gives it, read quietly: undefined when it names none. */
export function pluginLabelOf(manifest: unknown): PluginLabel | undefined {
  if (!isObject(manifest) || !isAgentPluginName(manifest.name)) return undefined;
  return { name: manifest.name, ...(typeof manifest.version === "string" ? { version: manifest.version } : {}) };
}

/** Folds every plugin under `plugins/`. */
export function foldPlugins(ctx: FolderContext): FoldedPlugins {
  const folded: FoldedPlugins = { servers: new Map(), skills: new Map(), mounted: new Map() };
  for (const [folder, paths] of foldersUnder("plugins", ctx.entries.keys())) foldPlugin(ctx, folder, paths, folded);
  return folded;
}

function foldPlugin(ctx: FolderContext, folder: string, paths: readonly string[], folded: FoldedPlugins): void {
  const prefix = `plugins/${folder}/`;
  const file = prefix + PLUGIN_FILE;
  // Its other files, one note per top-level part. In agent-folder/4 a plugin's agents/*.md are
  // subagents, read by the format 4 expansion.
  const noted = new Set<string>();
  const v4 = ctx.engineFacts().v4 !== undefined;
  for (const path of paths) {
    const top = path.split("/")[0]!;
    if (READ.has(top) || isSecretShaped(path.split("/").at(-1)!) || noted.has(top) || (v4 && top === "agents")) continue;
    noted.add(top);
    ctx.report(
      "note",
      "plugin_part_ignored",
      top === "agents" ? SUBAGENTS_NOTE : "A file of the plugin's package, kept with the source and mounted with the plugin: Nylorun reads a plugin's plugin.json, mcp.json and skills/",
      `${prefix}${top}${path.includes("/") ? "/" : ""}`,
    );
  }
  if (!paths.includes(PLUGIN_FILE)) {
    ctx.report("error", "plugin_invalid", `${prefix} has no plugin.json: an Agent Plugin names itself there, with its $schema and name`, file);
    return;
  }
  const manifest = ctx.readJson(file);
  if (!manifest) return;
  const checked = checkAgentPluginManifest(manifest);
  for (const issue of checked.issues) {
    const close = issue.code === "unknown-field" ? ctx.suggest(issue.path[0]!, PLUGIN_KEYS) : undefined;
    report(ctx, issue, file, close ? ` Did you mean '${close}'?` : "");
  }
  if (!checked.plugin) return;
  const label: PluginLabel = { name: checked.plugin.name, ...(checked.plugin.version === undefined ? {} : { version: checked.plugin.version }) };

  // Its own files, mounted whole in the sandbox when it holds any the manifest doesn't carry, as
  // other hosts give a plugin's root: every file but secret-shaped ones.
  const kept = paths.filter((path) => !isSecretShaped(path.split("/").at(-1)!)).sort();
  if (kept.some((path) => !carried(path))) {
    const files: Record<string, string> = {};
    for (const path of kept) {
      const entry = ctx.entries.get(prefix + path);
      if (entry) files[path] = `sha256:${entry.sha256}`;
    }
    folded.mounted.set(label.name, { ...label, files });
  }

  foldServers(ctx, prefix, paths, label, folded);
  foldSkills(ctx, prefix, paths, label, folded);
}

/** An Agent Plugins issue as the folder reports it, at its place in `file`. */
function report(ctx: FolderContext, issue: AgentPluginIssue, file: string, more = ""): void {
  const severity = issue.severity === "info" ? "note" : issue.severity;
  const code = issue.severity === "error" ? "plugin_invalid" : (FOLDER_CODES[issue.code] ?? `plugin_${issue.code.replaceAll("-", "_")}`);
  ctx.report(severity, code, issue.message + more, file, issue.path, {
    ...(issue.key ? { key: true } : {}),
    at: jsonPosition(ctx, file, issue.path, issue.key),
  });
}

/**
 * The servers of the plugin's `mcp.json`, labelled. Every problem is a warning: the file's leaves
 * the plugin without servers, a server's skips that server.
 */
function foldServers(ctx: FolderContext, prefix: string, paths: readonly string[], label: PluginLabel, folded: FoldedPlugins): void {
  const file = prefix + MCP_FILE;
  if (paths.some((path) => path.startsWith(`${MCP_FILE}/`))) {
    ctx.report("warning", "plugin_mcp_invalid", "mcp.json is a folder, not a file, so none of the plugin's MCP servers is loaded", `${file}/`);
    return;
  }
  const bytes = ctx.files.get(file);
  if (!paths.includes(MCP_FILE) || !bytes) return;
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    ctx.report("warning", "plugin_mcp_invalid", "mcp.json is not UTF-8 text, so none of its MCP servers is loaded", file);
    return;
  }
  const checked = checkAgentPluginMcp(text);
  for (const issue of checked.issues) report(ctx, issue, file);
  for (const [key, server] of Object.entries(checked.servers)) {
    const at = ["mcpServers", key];
    const other = folded.servers.get(key);
    if (other) {
      ctx.report("error", "plugin_duplicate", `MCP server ${key} is also in ${other.file}: an agent has one server of a name`, file, at, {
        key: true,
        at: jsonPosition(ctx, file, at, true),
      });
      continue;
    }
    for (const [header, value] of Object.entries(server.headers ?? {})) {
      const shaped = TOKEN_SHAPES.find(([pattern]) => pattern.test(value))?.[1];
      if (!shaped && (!SECRET_HEADER.test(header) || value.trim() === "" || value.includes("${"))) continue;
      const path = [...at, "headers", header];
      ctx.report(
        "warning",
        "secret_literal",
        `${header} holds ${shaped ? `what looks like ${shaped}` : "a literal value"}, and a plugin's headers are package data, sent as written. The folder is kept byte-exact as the version's source, readable by anyone with agents:read. Fix: leave it out of the plugin, and give the server its credential in AGENT.md (mcpServers: { ${key}: { credential: NAME } }), with the value in the Agent's vault`,
        file,
        path,
        { at: jsonPosition(ctx, file, path) },
      );
    }
    folded.servers.set(key, { server: { ...server, plugin: label }, file });
  }
}

/**
 * The plugin's skills, each read as the agent's own are, inside a wrapper agent of its own: one
 * that does not conform to Agent Skills is skipped, its errors reported as warnings. The plugin's
 * secret-shaped files are read the same way, for the folder's warnings about them.
 */
function foldSkills(ctx: FolderContext, prefix: string, paths: readonly string[], label: PluginLabel, folded: FoldedPlugins): void {
  if (paths.includes("skills"))
    ctx.report("warning", "plugin_skills_invalid", "skills is a file, not a folder of skills, so none of the plugin's skills is loaded", `${prefix}skills`);
  const compile = (inner: readonly string[]) => {
    const entries: AgentFolderEntry[] = [{ path: "AGENT.md", size: WRAPPER.byteLength, sha256: "0".repeat(64) }];
    const files = new Map<string, Uint8Array>([["AGENT.md", WRAPPER]]);
    for (const path of inner) {
      const entry = ctx.entries.get(prefix + path);
      if (!entry) continue;
      entries.push({ ...entry, path });
      const bytes = ctx.files.get(prefix + path);
      if (bytes) files.set(path, bytes);
    }
    const result = ctx.compile(
      { entries, files },
      {
        role: "plugin",
        deriveSlot: (credential, type, url, at, position, header) => ctx.deriveSlot(credential, type, url, prefix + at, [], header, position),
        schema: () => ({ code: "schema_invalid", message: "A plugin's skills name no schema files" }),
      },
    );
    return { ...result, diagnostics: result.diagnostics.filter((item) => item.file !== "AGENT.md") };
  };

  const secrets = paths.filter((path) => !READ.has(path.split("/")[0]!) && isSecretShaped(path.split("/").at(-1)!));
  if (secrets.length > 0) addInner(ctx, prefix, compile(secrets).diagnostics);

  // A skill is a folder of skills/ with a SKILL.md: another folder or file there is the package's.
  for (const [name, inner] of foldersUnder("skills", paths)) {
    if (!inner.includes("SKILL.md")) continue;
    const result = compile(inner.map((path) => `skills/${name}/${path}`));
    const skill = (result.manifest?.harness as { skills?: Record<string, Record<string, unknown>> } | undefined)?.skills?.[name];
    if (!skill || result.diagnostics.some((item) => item.severity === "error")) {
      addInner(
        ctx,
        prefix,
        result.diagnostics.map((item) =>
          item.severity === "error" ? { ...item, severity: "warning", code: "plugin_skill_skipped", message: `Skill ${name} is skipped, as it does not conform to Agent Skills: ${item.message}` } : item,
        ),
      );
      continue;
    }
    addInner(ctx, prefix, result.diagnostics);
    const at = `${prefix}skills/${name}/SKILL.md`;
    const other = folded.skills.get(name);
    if (other) {
      ctx.report("error", "plugin_duplicate", `Skill ${name} is also in ${other.file}: an agent has one skill of a name`, at);
      continue;
    }
    folded.skills.set(name, { skill: { ...skill, plugin: label }, file: at });
  }
}
