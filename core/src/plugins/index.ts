/**
 * The Runtime's own Agent Plugins: six plugins, one per Runtime primitive, which an
 * `agent-folder/3` folder declares by name (`plugins:`) and which share one reserved server,
 * `nylorun`. Their folders, in the repository's `plugins/`, are plain Agent Plugins 1.0 packages
 * (`plugin.json`, `mcp.json`, `skills/`), which `bundle.generated.ts` holds as data; their tools,
 * requirements and instructions are code, in `builtins.ts`. `pluginOf` joins the two, so the
 * compiler, the engine's projection, the harness and the Runtime read the same bytes offline.
 *
 * A plugin's tools keep their effects: the model calls `nylorun__memory`, and the effect is the
 * `memory` operation the Runtime serves, as without plugins. Only the name the model reads, and
 * where the words come from, change.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { canonical } from "../utils/canonical.js";
import { PLUGIN_BUILTINS } from "./builtins.js";
import { PLUGIN_BUNDLE } from "./bundle.generated.js";

/** The reserved server the Runtime's plugins share; no other plugin or `mcp.json` may name it. */
export const RUNTIME_SERVER = "nylorun";
/** What the model's tool names begin with: `nylorun__memory`. */
export const RUNTIME_TOOL_PREFIX = `${RUNTIME_SERVER}__`;

/** The Runtime's plugins, in the order their words reach the model. */
export const PLUGIN_NAMES = [
  "nylorun-memory",
  "nylorun-triggers",
  "nylorun-plan",
  "nylorun-interactions",
  "nylorun-files",
  "nylorun-sandbox",
] as const;
export type PluginName = (typeof PLUGIN_NAMES)[number];

/**
 * The core plugins: every agent has them, whether it declares them or not (protocol 22).
 * `nylorun-files` gives every agent its session's files; `nylorun-sandbox` gives an agent with a
 * computer its workspace tools. An agent may still narrow the sandbox tools it declares.
 */
export const CORE_PLUGINS = ["nylorun-files", "nylorun-sandbox"] as const satisfies readonly PluginName[];

/**
 * Plugin names a stored manifest may still hold, and the plugin each became: `nylorun-artifacts`
 * is `nylorun-files` since protocol 22. Accepted where a manifest is read, never written.
 */
export const LEGACY_PLUGIN_NAMES: Readonly<Record<string, PluginName>> = Object.freeze({ "nylorun-artifacts": "nylorun-files" });

/** nylorun-artifacts' tools before protocol 22, which a stored folder may still turn off: ignored. */
export const LEGACY_FILE_TOOLS: readonly string[] = Object.freeze(["read_artifact", "save_artifact"]);

/** What runs a plugin tool's calls: the Runtime (`runtime`), the harness, or the sandbox. */
export type PluginToolEffect = "runtime" | "harness" | "sandbox";

export interface RuntimePlugin {
  readonly name: PluginName;
  readonly description: string;
  readonly tools: readonly { readonly name: string; readonly effect: PluginToolEffect }[];
  /** `computer`: the plugin needs a computer in `runtime.json`. */
  readonly requires: readonly string[];
  /** Its words, by section: `_` when any tool is on, `<tool>` when that tool is on. */
  readonly instructions: Readonly<Record<string, string>>;
  readonly skills: Readonly<Record<string, { readonly name: string; readonly description: string; readonly body: string; readonly text: string }>>;
  /** `sha256:<hex>` of the plugin's files and of what `builtins.ts` gives it. */
  readonly sha256: string;
}

export function isPluginName(value: unknown): value is PluginName {
  return typeof value === "string" && (PLUGIN_NAMES as readonly string[]).includes(value);
}

const plugins = new Map<PluginName, RuntimePlugin>();

/** One of the Runtime's plugins: its folder's bundle joined with its built-ins. */
export function pluginOf(name: PluginName): RuntimePlugin {
  const known = plugins.get(name);
  if (known !== undefined) return known;
  const { description, skills, filesSha256 } = PLUGIN_BUNDLE[name];
  const builtins = PLUGIN_BUILTINS[name];
  // A manifest records the hash its version was compiled with: it covers the built-ins too, so a
  // change to a plugin's tools or words, not only to its files, makes a new version.
  const hash = bytesToHex(sha256(utf8ToBytes(`${filesSha256}\n${canonical(builtins)}`)));
  const plugin: RuntimePlugin = { name, description, skills, ...builtins, sha256: `sha256:${hash}` };
  plugins.set(name, plugin);
  return plugin;
}

/** Every tool name of `name`, in its order. */
export function pluginTools(name: PluginName): string[] {
  return pluginOf(name).tools.map((tool) => tool.name);
}

/** The plugin a tool belongs to. */
export function pluginOfTool(tool: string): PluginName | undefined {
  return PLUGIN_NAMES.find((name) => pluginTools(name).includes(tool));
}

/** The name the model reads for a plugin's tool: `nylorun__<tool>`. */
export function runtimeToolName(tool: string): string {
  return `${RUNTIME_TOOL_PREFIX}${tool}`;
}

/** A plugin tool's own name from the name the model reads, or undefined for any other name. */
export function runtimeToolOf(modelName: string): string | undefined {
  if (!modelName.startsWith(RUNTIME_TOOL_PREFIX)) return undefined;
  const tool = modelName.slice(RUNTIME_TOOL_PREFIX.length);
  return pluginOfTool(tool) === undefined ? undefined : tool;
}

/** The skills of the plugins an agent declares, in plugin order. */
export function pluginSkills(names: readonly PluginName[]): { name: string; description: string; plugin: PluginName; text: string }[] {
  return PLUGIN_NAMES.filter((name) => names.includes(name)).flatMap((name) =>
    Object.values(pluginOf(name).skills).map((skill) => ({ name: skill.name, description: skill.description, plugin: name, text: skill.text })),
  );
}

/** A declared plugin's skill by its name, when one of `names` has it. */
export function pluginSkill(names: readonly PluginName[], skill: string): { name: string; text: string; plugin: PluginName } | undefined {
  return pluginSkills(names).find((item) => item.name === skill);
}

/** How a manifest records a declared plugin (`harness.engine.plugins`). */
export interface DeclaredPlugin {
  readonly name: PluginName;
  /** The plugin's tools left on, in its order. */
  readonly tools: readonly string[];
  /** The plugin's `sha256` (`RuntimePlugin.sha256`) the version was compiled with. */
  readonly sha256: string;
  /** `nylorun-sandbox`: the hosts the runtime allows, from `runtime.json`. */
  readonly hosts?: readonly string[];
}

/**
 * `declared` with the core plugins every agent has: a legacy name (`LEGACY_PLUGIN_NAMES`) is
 * dropped for the plugin it became, `nylorun-files` is on with all its tools, and
 * `nylorun-sandbox` is added with all its tools when the agent did not declare it (an agent that
 * did keeps the tools it left on, and its hosts). In plugin order.
 */
export function withCorePlugins(declared: readonly { readonly name: string; readonly tools: readonly string[]; readonly sha256?: string; readonly hosts?: readonly string[] }[] | undefined): DeclaredPlugin[] {
  const own = (declared ?? []).filter((plugin): plugin is DeclaredPlugin => isPluginName(plugin.name) && plugin.sha256 !== undefined);
  const all = (name: PluginName): DeclaredPlugin => ({ name, tools: pluginTools(name), sha256: pluginOf(name).sha256 });
  const out = own.filter((plugin) => plugin.name !== "nylorun-files");
  out.push(all("nylorun-files"));
  if (!out.some((plugin) => plugin.name === "nylorun-sandbox")) out.push(all("nylorun-sandbox"));
  return PLUGIN_NAMES.flatMap((name) => out.filter((plugin) => plugin.name === name));
}

/** The tools of `declared` that are on, across every plugin. */
export function declaredTools(declared: readonly DeclaredPlugin[] | undefined): string[] {
  return (declared ?? []).flatMap((plugin) => plugin.tools);
}
