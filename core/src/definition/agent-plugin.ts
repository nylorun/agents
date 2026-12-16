/**
 * Agent manifest v9 lowered to the agent manifest v8 body the Runtime runs. One normalizer, used
 * by the Runtime when it saves a v9 document, by the agent plugin folder compiler, and by the SDK
 * before it sends one, so the three agree on what an agent gets.
 *
 * The Runtime plugins of `plugin.plugins` are read as `agent-folder/3` reads its `plugins:`
 * (`v3Declarations`): each stands for the engine features, memory and loop settings it declares,
 * and the lowered `harness.engine` records them with their tools and hashes (`engine.plugins`)
 * and the text blocks the agent gets (`engine.blocks`), as an `agent-folder/3` folder compiles.
 * So a v9 manifest never lowers to a body without `engine`, which would give the agent every
 * default of `agent-folder/1`.
 *
 * - `plugin.instructions`, `model`, `outputSchema`, `tools`, `skills` and `mcpServers` →
 *   `harness`'s; the bundled plugins of `plugin.plugins` → `harness.plugins`.
 * - The Runtime plugins → `harness.engine` (and `engine.plugins`), `harness.memory` (from
 *   `nylorun-memory`, with its settings) and `harness.loop`'s `plan`, `connections` and `ask`.
 * - `runtime.harness.id` → `harness.id`; `runtime.harness.loop` → `harness.loop`, under what the
 *   plugins add; `runtime.harness.toolSearch` and `outputs` → `harness.engine`'s.
 * - `runtime.roles` → `harness.roles`; the rest of `runtime` → `runtime`.
 */
import {
  AgentManifestV8Schema,
  isRuntimePluginEntry,
  type AgentManifestV8,
  type AgentManifestV9,
  type AgentMemorySettings,
  type RuntimePluginEntry,
  virtualKindRefusal,
} from "../contracts.js";
import { LEGACY_PLUGIN_NAMES, pluginOf, pluginTools, RUNTIME_SERVER, type PluginName } from "../plugins/index.js";
import { enginePlugins, v3Declarations } from "../folder/v3.js";
import { compiledEngine, engineBlocksOf, engineDeclarations } from "../folder/engine.js";
import type { HarnessEngine, PluginManifest } from "../types/manifest.js";
import { DEFAULT_HARNESS } from "../utils/harness-id.js";

/** One reason a v9 manifest does not lower: the field it is about, and why. */
export interface ManifestV9Issue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * `harness.memory` from what the Runtime plugins declare (`{ access: "read_write" }` when the root
 * agent has `nylorun-memory`'s tool, as `agent-folder/3` gives it) and `nylorun-memory`'s
 * settings, which say the rest: read-only access, what to remember, no pinned index.
 */
export function memoryOfPlugins(
  declared: Readonly<Record<string, unknown>> | undefined,
  settings: AgentMemorySettings | undefined,
): AgentMemorySettings | undefined {
  if (declared === undefined) return undefined;
  if (settings === undefined) return declared as AgentMemorySettings;
  return {
    access: settings.access ?? "read_write",
    ...(settings.instructions === undefined ? {} : { instructions: settings.instructions }),
    ...(settings.index === undefined ? {} : { index: settings.index }),
  };
}

/**
 * The settings `mcpServers.nylorun` of an `agent-folder/3` folder writes for these Runtime plugin
 * entries: each tool an entry leaves out of its `tools`, turned off. Unknown tool names are
 * reported to `issue`, with the entry's index.
 */
export function runtimeToolsOff(
  entries: readonly { readonly name: PluginName; readonly tools?: readonly string[] }[],
  issue?: (index: number, position: number, message: string) => void,
): Record<string, { enabled: false }> {
  const off: Record<string, { enabled: false }> = {};
  for (const [index, entry] of entries.entries()) {
    const known = pluginTools(entry.name);
    if (entry.tools === undefined) continue;
    for (const [position, tool] of entry.tools.entries())
      if (!known.includes(tool)) issue?.(index, position, `${tool} is not a tool of ${entry.name}: ${known.join(", ")}`);
    for (const tool of known) if (!entry.tools.includes(tool)) off[tool] = { enabled: false };
  }
  return off;
}

/** What the engine blocks of a root agent depend on, beside its parts: as the folder compiler passes them. */
interface BlockFacts {
  readonly computer: boolean;
  readonly selfWake: boolean;
  readonly harnessId: string | undefined;
  readonly loop: Readonly<Record<string, unknown>> | undefined;
  readonly memory: AgentMemorySettings | undefined;
}

/** `harness.engine` as the compiled manifest holds it: the declarations, then the blocks the root agent gets. */
function rootEngine(
  declared: HarnessEngine,
  parts: Pick<AgentManifestV9["plugin"], "tools" | "skills" | "mcpServers">,
  facts: BlockFacts,
): HarnessEngine {
  const loop = facts.loop !== undefined && (facts.harnessId === undefined || facts.harnessId === DEFAULT_HARNESS) ? facts.loop : {};
  const names = engineBlocksOf(
    {
      engine: declared,
      ...(parts.tools === undefined ? {} : { tools: parts.tools }),
      ...(parts.skills === undefined ? {} : { skills: parts.skills as never }),
      ...(parts.mcpServers === undefined ? {} : { mcpServers: parts.mcpServers }),
    },
    {
      computer: facts.computer,
      selfWake: facts.selfWake,
      ...(facts.memory
        ? { memory: { root: true, ...(facts.memory.access === "read_only" ? { access: "read_only" as const } : {}), index: facts.memory.index !== false } }
        : {}),
      plan: loop.plan === true,
      connections: loop.connections === true,
      triggers: declared.triggers === true,
      ask: loop.ask === true,
    },
  );
  return compiledEngine(declared, names, {});
}

/**
 * `manifest` lowered to agent manifest v8, or every reason it does not lower. The manifest is
 * taken as `AgentManifestV9Schema` parsed it; the lowered body is checked as agent manifest v8 too.
 */
export function lowerManifestV9Checked(manifest: AgentManifestV9): { manifest?: AgentManifestV8; issues: ManifestV9Issue[] } {
  const issues: ManifestV9Issue[] = [];
  const issue = (path: readonly (string | number)[], message: string) => issues.push({ path, message });
  const { plugin } = manifest;
  const { harness: runtimeHarness = {}, roles, ...section } = manifest.runtime ?? { kind: "none" as const };
  const kind = section.kind;
  const computer = kind === "pod";
  const removed = virtualKindRefusal(kind);
  if (removed) issue(["runtime", "kind"], removed);
  if (manifest.runtime?.selfWake !== undefined)
    issue(["runtime", "selfWake"], "runtime.selfWake is not part of agent manifest v9: nylorun-triggers books the agent's follow-ups (in or at, session: this)");

  // The Runtime plugins, by their index in plugin.plugins, and the bundled ones.
  const entries = (plugin.plugins ?? []).map((entry, index) => ({ entry, index }));
  // A legacy name (`nylorun-artifacts`) stands for a core plugin every agent has: it lowers to nothing.
  const runtimeEntries = entries.filter(
    (item): item is { entry: RuntimePluginEntry & { name: PluginName }; index: number } =>
      isRuntimePluginEntry(item.entry) && !(item.entry.name in LEGACY_PLUGIN_NAMES),
  );
  const bundled = entries.filter((item) => !isRuntimePluginEntry(item.entry)).map((item) => item.entry as PluginManifest);
  for (const { entry, index } of runtimeEntries)
    if (pluginOf(entry.name).requires.includes("computer") && !computer)
      issue(["plugin", "plugins", index, "name"], `${entry.name} needs a computer, and runtime.kind ${JSON.stringify(kind)} has none: use pod, or leave it out`);
  const off = runtimeToolsOff(
    runtimeEntries.map((item) => item.entry),
    (index, position, message) => issue(["plugin", "plugins", runtimeEntries[index]!.index, "tools", position], message),
  );
  if (issues.length > 0) return { issues };

  // What agent-folder/3 reads from the same plugins, through the same code.
  const front: Record<string, unknown> = {
    plugins: runtimeEntries.map((item) => item.entry.name),
    ...(Object.keys(off).length === 0 ? {} : { mcpServers: { [RUNTIME_SERVER]: { tools: off } } }),
    ...(runtimeHarness.loop === undefined ? {} : { loop: runtimeHarness.loop }),
    engine: {
      ...(runtimeHarness.toolSearch === undefined ? {} : { toolSearch: runtimeHarness.toolSearch }),
      ...(runtimeHarness.programmaticTools === undefined ? {} : { programmaticTools: runtimeHarness.programmaticTools }),
    },
  };
  const fail = (_code: string, message: string) => issue(["plugin", "plugins"], message);
  const declarations = v3Declarations(front, { error: fail, computer, role: "root" });
  const declared = declarations && engineDeclarations(declarations.engine, { error: fail, computer, role: "root", text: () => undefined });
  if (!declarations || !declared) return { issues };
  const memoryEntry = runtimeEntries.find((item) => item.entry.name === "nylorun-memory");
  if (memoryEntry?.entry.settings !== undefined && declarations.memory === undefined)
    issue(["plugin", "plugins", memoryEntry.index, "settings"], "nylorun-memory's settings are for its memory tool, which its tools leave off");
  if (issues.length > 0) return { issues };
  const memory = memoryOfPlugins(declarations.memory, memoryEntry?.entry.settings);
  const hosts = section.network?.allowedHosts;
  const engine = rootEngine(
    { ...declared.engine, plugins: enginePlugins(declarations.plugins, hosts) },
    plugin,
    { computer, selfWake: false, harnessId: runtimeHarness.id, loop: declarations.loop, memory },
  );

  const lowered = {
    manifestSchemaVersion: 8 as const,
    name: manifest.name,
    ...(manifest.description === undefined ? {} : { description: manifest.description }),
    ...(manifest.metadata === undefined ? {} : { metadata: manifest.metadata }),
    harness: {
      ...(runtimeHarness.id === undefined ? {} : { id: runtimeHarness.id }),
      ...(plugin.instructions.length === 0 ? {} : { instructions: plugin.instructions }),
      ...(plugin.tools === undefined ? {} : { tools: plugin.tools }),
      ...(plugin.skills === undefined ? {} : { skills: plugin.skills }),
      ...(plugin.mcpServers === undefined ? {} : { mcpServers: plugin.mcpServers }),
      ...(bundled.length === 0 ? {} : { plugins: bundled }),
      ...(plugin.outputSchema === undefined ? {} : { outputSchema: plugin.outputSchema }),
      ...(declarations.loop === undefined ? {} : { loop: declarations.loop }),
      ...(memory === undefined ? {} : { memory }),
      ...(plugin.model === undefined ? {} : { model: plugin.model }),
      ...(plugin.effort === undefined ? {} : { effort: plugin.effort }),
      ...(roles === undefined ? {} : { roles }),
      engine,
    },
    ...(manifest.runtime === undefined ? {} : { runtime: section }),
  };
  const checked = AgentManifestV8Schema.safeParse(lowered);
  if (!checked.success) {
    for (const item of checked.error.issues) issue(v9PathOf(item.path), item.message);
    return { issues };
  }
  return { manifest: checked.data, issues };
}

/** Where a field of the lowered body came from in the v9 manifest, for its issue. */
function v9PathOf(path: readonly PropertyKey[]): (string | number)[] {
  const keys = path.map((key) => (typeof key === "number" ? key : String(key)));
  if (keys[0] !== "harness") return keys;
  const [, field, ...rest] = keys;
  if (field === "id" || field === "loop") return ["runtime", "harness", field, ...rest];
  if (field === "roles") return ["runtime", "roles", ...rest];
  if (field === "memory" || field === "engine") return ["plugin", "plugins"];
  return ["plugin", ...(field === undefined ? [] : [field]), ...rest];
}

/**
 * Agent manifest v9 lowered to the agent manifest v8 body the Runtime runs (see the module's
 * comment); a `TypeError` naming every reason when it does not lower.
 */
export function lowerManifestV9(manifest: AgentManifestV9): AgentManifestV8 {
  const { manifest: lowered, issues } = lowerManifestV9Checked(manifest);
  if (lowered) return lowered;
  const lines = issues.map((item) => `  ${item.path.length > 0 ? `${item.path.join(".")}: ` : ""}${item.message}`);
  throw new TypeError(`Agent manifest ${manifest.name} does not lower to agent manifest v8:\n${lines.join("\n")}`);
}

/** Whether a `loop` setting is a Runtime plugin's in agent manifest v9, so the plugins write it back. */
export const PLUGIN_LOOP_SETTINGS = ["plan", "connections", "ask"] as const;

/** `harness.loop` without the settings the Runtime plugins write: what `runtime.harness.loop` holds. */
export function ownLoopOf(loop: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> | undefined {
  if (!isObject(loop)) return undefined;
  const own = Object.fromEntries(Object.entries(loop).filter(([key]) => !(PLUGIN_LOOP_SETTINGS as readonly string[]).includes(key)));
  return Object.keys(own).length === 0 ? undefined : own;
}
