/**
 * Agent plugin folders: an agent written as an Agent Plugin, compiled to agent manifest v9.
 * A folder whose `AGENT.md` names no `format`, with an `environment.json` or a `plugin.json` at its
 * root, is one:
 *
 * ```markdown
 * ---
 * name: triage
 * description: Sorts the support inbox.
 * model: anthropic/claude-sonnet-4-5
 * plugins:
 *   - nylorun-memory                          # a Runtime plugin, every tool on
 *   - nylorun-sandbox: { tools: [read, grep] } # its tools left on, and its settings
 *   - support-kit                             # a plugin vendored under plugins/support-kit/
 * ---
 * You sort the support inbox…
 * ```
 *
 * `environment.json` is the agent's computer (`environment.ts`). `AGENT.md`'s `harness` sets the
 * harness that runs the loop (`id`, `loop`, `toolSearch`, `programmaticTools`), and `roles` the model
 * of each role. Subagents are files, `agents/<id>.md`, and
 * `tools/`, `skills/`, `mcp.json` and `plugins/` are the library they draw on, as in
 * `agent-folder/4`. `nylorun-memory` takes its settings in its entry
 * (`{ nylorun-memory: { access: read_only, instructions: … } }`).
 *
 * The compiler keeps every check it has: it reads the folder as the `agent-folder/4` folder it
 * stands for (`applyPluginFacts`, through `compileFormat4`), then writes the agent manifest v9
 * document from what that compiled (`documentOf`) and checks that it lowers (`lowerManifestV9`)
 * to exactly the agent manifest v8 the folder compiled to, which is the manifest the Runtime runs.
 */
import {
  AgentManifestV9Schema,
  AgentRolesSchema,
  HarnessMemorySchema,
  RuntimeHarnessSchema,
  type AgentManifestV8,
  type AgentManifestV9,
  type AgentMemorySettings,
  type RuntimeHarness,
  type RuntimePluginEntry,
  type RuntimeSection,
} from "../contracts.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { lowerManifestV9Checked, memoryOfPlugins, ownLoopOf, runtimeToolsOff } from "../definition/agent-plugin.js";
import { isPluginName, LEGACY_PLUGIN_NAMES, PLUGIN_NAMES, pluginTools, RUNTIME_SERVER, type PluginName } from "../plugins/index.js";
import { canonical } from "../utils/canonical.js";
import type { AgentFolderDiagnostic, CompileAgentFolderInput, CompiledAgentFolder } from "./compile.js";
import { AgentEnvironmentSchema, ENVIRONMENT_FILE, runtimeOfEnvironment } from "./environment.js";
import { parseMarkdown } from "./frontmatter.js";
import { parseJson, pointerOf, type Located } from "./json.js";
import { PLUGIN_KEYS } from "./plugins.js";
import { compileFormat4 } from "./subagent-files.js";
import { suggestion } from "./suggest.js";

/** The compiler format of an agent plugin folder. */
export const AGENT_PLUGIN_FORMAT = "agent-plugin/1";
/** The file that makes a folder an agent plugin. */
export const PLUGIN_MANIFEST_FILE = "plugin.json";
const AGENT_FILE = "AGENT.md";
/** The file an `agent-folder/1`–`4` folder says its runtime section in, which `environment.json` stands for. */
const RUNTIME_FILE = "runtime.json";

/** The keys of an agent plugin's `AGENT.md`: those of `agent-folder/4` it keeps. */
export const AGENT_PLUGIN_KEYS = ["name", "description", "model", "effort", "plugins", "metadata", "outputSchema", "mcpServers", "skills", "tools", "disallowedTools", "harness", "roles"] as const;
/** The `agent-folder/4` keys an agent plugin's `AGENT.md` refuses, with where each went. */
export const AGENT_PLUGIN_MOVED_KEYS: Readonly<Record<string, string>> = Object.freeze({
  format: "An agent plugin folder names no format. Fix: remove format (or remove plugin.json to keep an agent-folder/1-4 folder)",
  loop: "loop is harness.loop in an agent plugin folder; plan, connections and ask are the Runtime plugins nylorun-plan and nylorun-interactions",
  memory: "memory is the Runtime plugin nylorun-memory in an agent plugin folder: list it in plugins, with its settings ({ nylorun-memory: { access: read_only } })",
  engine:
    "engine is not written in an agent plugin folder: the Runtime plugins in plugins declare the engine features, and harness sets toolSearch and programmaticTools",
  inputSchema: "inputSchema was for flows, which are no longer supported: remove it",
});
/** The keys of a Runtime plugin's entry in `plugins:`: its tools left on, then `nylorun-memory`'s settings. */
const ENTRY_KEYS = ["tools", "access", "instructions", "index"] as const;

/** What an agent plugin folder says beyond the `agent-folder/4` folder it stands for. */
export interface PluginFolderFacts {
  /** The Runtime plugins it uses, in order, with the tools left on as written. */
  readonly runtimePlugins: readonly { readonly name: PluginName; readonly tools?: readonly string[] }[];
  /** `nylorun-memory`'s settings. */
  readonly memory?: AgentMemorySettings;
  /** `AGENT.md`'s `harness`. */
  readonly harness?: RuntimeHarness;
  /** `AGENT.md`'s `roles`. */
  readonly roles?: Readonly<Record<string, string>>;
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const decoder = new TextDecoder("utf-8", { fatal: true });
function textOf(bytes: Uint8Array | undefined): string | undefined {
  if (!bytes) return undefined;
  try {
    return decoder.decode(bytes).replace(/^﻿/, "");
  } catch {
    return undefined;
  }
}

/** Whether the uploaded folder is an agent plugin: a root `environment.json` or `plugin.json`, and an `AGENT.md` with no `format`. */
export function folderIsPlugin(input: CompileAgentFolderInput): boolean {
  if (!input.entries.some((entry) => entry.path === PLUGIN_MANIFEST_FILE || entry.path === ENVIRONMENT_FILE)) return false;
  const text = textOf(input.files.get(AGENT_FILE));
  if (text === undefined) return false;
  const parsed = parseMarkdown(text);
  return parsed.ok && parsed.data.format === undefined;
}

/**
 * `front`, an agent plugin's `AGENT.md` frontmatter, made the `agent-folder/4` frontmatter it
 * stands for, in place: its Runtime plugins by name, the tools they leave off in
 * `mcpServers.nylorun`, and `harness` and `roles` as the keys format 4 reads.
 */
export function applyPluginFacts(front: Record<string, unknown>, facts: PluginFolderFacts): void {
  for (const key of Object.keys(AGENT_PLUGIN_MOVED_KEYS)) delete front[key];
  for (const key of ["harness", "roles"]) delete front[key];
  front.format = "agent-folder/4";
  front.plugins = facts.runtimePlugins.map((entry) => entry.name);
  const off = runtimeToolsOff(facts.runtimePlugins);
  const servers = isObject(front.mcpServers) ? { ...front.mcpServers } : {};
  delete servers[RUNTIME_SERVER];
  if (Object.keys(off).length > 0) servers[RUNTIME_SERVER] = { tools: off };
  if (Object.keys(servers).length > 0) front.mcpServers = servers;
  else delete front.mcpServers;
  const harness = facts.harness ?? {};
  if (harness.id !== undefined) front.harness = harness.id;
  if (harness.loop !== undefined) front.loop = harness.loop;
  const engine = {
    ...(harness.toolSearch === undefined ? {} : { toolSearch: harness.toolSearch }),
    ...(harness.programmaticTools === undefined ? {} : { programmaticTools: harness.programmaticTools }),
  };
  if (Object.keys(engine).length > 0) front.engine = engine;
  if (facts.roles !== undefined) front.roles = facts.roles;
}

/** `harness.memory` of an agent plugin's root: what its plugins declare, with `nylorun-memory`'s settings. */
export function pluginMemory(declared: Readonly<Record<string, unknown>> | undefined, facts: PluginFolderFacts): AgentMemorySettings | undefined {
  return memoryOfPlugins(declared, facts.memory);
}

/**
 * The agent manifest v9 document of an agent plugin folder, from the agent manifest v8 it
 * compiled to: the Runtime plugins with the tools the root agent kept (as compiled, after any
 * narrowing) and `nylorun-memory`'s settings, the bundled plugins, and the Runtime Configuration.
 */
export function documentOf(manifest: AgentManifestV8, facts: PluginFolderFacts): AgentManifestV9 | undefined {
  const harness = manifest.harness;
  if ("kind" in harness) return undefined;
  const kept = new Map((harness.engine?.plugins ?? []).map((plugin) => [plugin.name, plugin.tools]));
  const runtimePlugins: RuntimePluginEntry[] = facts.runtimePlugins.map((entry) => {
    const tools = kept.get(entry.name) ?? [];
    const all = pluginTools(entry.name);
    return {
      name: entry.name,
      ...(tools.length === all.length && all.every((tool) => tools.includes(tool)) ? {} : { tools: [...tools] }),
      ...(entry.name === "nylorun-memory" && facts.memory !== undefined ? { settings: facts.memory } : {}),
    };
  });
  const plugins = [...runtimePlugins, ...(harness.plugins ?? [])];
  const loop = ownLoopOf(harness.loop);
  const runtimeHarness = {
    ...(harness.id === undefined ? {} : { id: harness.id }),
    ...(loop === undefined ? {} : { loop }),
    ...(harness.engine?.toolSearch === undefined ? {} : { toolSearch: harness.engine.toolSearch }),
    ...(harness.engine?.programmaticTools === undefined ? {} : { programmaticTools: harness.engine.programmaticTools }),
  };
  const configuration =
    manifest.runtime === undefined && Object.keys(runtimeHarness).length === 0 && harness.roles === undefined
      ? undefined
      : {
          ...(manifest.runtime ?? { kind: "none" as const }),
          ...(Object.keys(runtimeHarness).length === 0 ? {} : { harness: runtimeHarness }),
          ...(harness.roles === undefined ? {} : { roles: harness.roles }),
        };
  const document = {
    manifestSchemaVersion: 9,
    name: manifest.name,
    ...(manifest.description === undefined ? {} : { description: manifest.description }),
    ...(manifest.metadata === undefined ? {} : { metadata: manifest.metadata }),
    plugin: {
      instructions: [...(harness.instructions ?? [])],
      ...(harness.model === undefined ? {} : { model: harness.model }),
      ...(harness.effort === undefined ? {} : { effort: harness.effort }),
      ...(harness.outputSchema === undefined ? {} : { outputSchema: harness.outputSchema }),
      ...(harness.tools === undefined ? {} : { tools: harness.tools }),
      ...(harness.skills === undefined ? {} : { skills: harness.skills }),
      ...(harness.mcpServers === undefined ? {} : { mcpServers: harness.mcpServers }),
      ...(plugins.length === 0 ? {} : { plugins }),
    },
    ...(configuration === undefined ? {} : { runtime: configuration }),
  };
  const parsed = AgentManifestV9Schema.safeParse(document);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Compiles an agent plugin folder: its own checks (`AGENT.md`'s `plugins:`, `harness` and `roles`,
 * `environment.json`, `plugin.json`), then the `agent-folder/4` folder it stands for, through
 * `compile`, then its agent manifest v9 document, which must lower to what it compiled.
 */
export function compileAgentPlugin(
  input: CompileAgentFolderInput,
  compile: (input: CompileAgentFolderInput, facts: PluginFolderFacts) => CompiledAgentFolder,
): CompiledAgentFolder & { readonly document?: AgentManifestV9 } {
  const diagnostics: AgentFolderDiagnostic[] = [];
  const positions = new Map<string, ReadonlyMap<string, Located>>();
  const error = (code: string, message: string, file: string, path?: readonly PropertyKey[], key = false) => {
    const found = path === undefined ? undefined : locate(positions.get(file), path);
    const at = key ? (found?.key ?? found?.value) : found?.value;
    diagnostics.push({ severity: "error", code, message, file, ...(at === undefined ? {} : { line: at.line, column: at.column }) });
  };

  // AGENT.md: the keys format 4 keeps, and plugins:.
  const markdown = parseMarkdown(textOf(input.files.get(AGENT_FILE)) ?? "");
  const front = markdown.ok ? markdown.data : {};
  if (markdown.ok) positions.set(AGENT_FILE, markdown.positions);
  for (const [key, why] of Object.entries(AGENT_PLUGIN_MOVED_KEYS)) if (front[key] !== undefined) error("plugin_key_moved", why, AGENT_FILE, [key], true);
  const vendored = new Set(input.entries.flatMap((entry) => (/^plugins\/([^/]+)\//.exec(entry.path)?.[1] ?? [])));
  const runtimePlugins: { name: PluginName; tools?: string[] }[] = [];
  let memory: AgentMemorySettings | undefined;
  const listed = new Set<string>();
  if (isObject(front.mcpServers) && front.mcpServers[RUNTIME_SERVER] !== undefined)
    error(
      "plugin_key_moved",
      `mcpServers.${RUNTIME_SERVER} is not written in an agent plugin folder: a Runtime plugin's entry in plugins names the tools it leaves on ({ nylorun-sandbox: { tools: [read, grep] } })`,
      AGENT_FILE,
      ["mcpServers", RUNTIME_SERVER],
      true,
    );
  const known = `the Runtime's plugins (${PLUGIN_NAMES.join(", ")}) or a plugin vendored under plugins/<name>/`;
  if (front.plugins !== undefined && !Array.isArray(front.plugins))
    error("value_invalid", `plugins is a list: ${known}`, AGENT_FILE, ["plugins"]);
  for (const [index, item] of (Array.isArray(front.plugins) ? front.plugins : []).entries()) {
    const at = ["plugins", index];
    let name: unknown = item;
    let settings: Record<string, unknown> | undefined;
    if (isObject(item)) {
      const keys = Object.keys(item);
      if (keys.length !== 1 || !isObject(item[keys[0]!])) {
        error("value_invalid", "A plugin with settings is a map of one name to its settings, such as nylorun-sandbox: { tools: [read, grep] }", AGENT_FILE, at);
        continue;
      }
      name = keys[0];
      settings = item[keys[0]!] as Record<string, unknown>;
    }
    if (typeof name !== "string" || name === "") {
      error("value_invalid", `Each of plugins names ${known}`, AGENT_FILE, at);
      continue;
    }
    if (listed.has(name)) {
      error("value_invalid", `plugins names ${name} twice`, AGENT_FILE, at);
      continue;
    }
    listed.add(name);
    // nylorun-artifacts, the files plugin's name before protocol 22: a core plugin, declared or not.
    if (name in LEGACY_PLUGIN_NAMES) continue;
    if (!isPluginName(name)) {
      if (settings !== undefined) error("value_invalid", `${name} is vendored under plugins/${name}/, and takes no settings here`, AGENT_FILE, at);
      else if (!vendored.has(name)) {
        const close = suggestion(name, [...PLUGIN_NAMES, ...vendored]);
        error("plugin_unknown", `${name} is not ${known}.${close ? ` Did you mean '${close}'?` : ""}`, AGENT_FILE, at);
      }
      continue;
    }
    const entry: { name: PluginName; tools?: string[] } = { name };
    for (const key of Object.keys(settings ?? {}))
      if (!(ENTRY_KEYS as readonly string[]).includes(key) || (key !== "tools" && name !== "nylorun-memory"))
        error("unknown_key", name === "nylorun-memory" ? `Unknown key '${key}': nylorun-memory takes tools, access, instructions and index` : `Unknown key '${key}': ${name} takes tools only`, AGENT_FILE, [...at, name, key], true);
    if (settings?.tools !== undefined) {
      const all = pluginTools(name);
      if (!Array.isArray(settings.tools) || !settings.tools.every((tool) => typeof tool === "string"))
        error("value_invalid", `${name}'s tools is a list of its tools: ${all.join(", ")}`, AGENT_FILE, [...at, name, "tools"]);
      else {
        for (const [position, tool] of (settings.tools as string[]).entries())
          if (!all.includes(tool)) {
            const close = suggestion(tool, all);
            error("tool_unknown", `${tool} is not a tool of ${name}: ${all.join(", ")}.${close ? ` Did you mean '${close}'?` : ""}`, AGENT_FILE, [...at, name, "tools", position]);
          }
        entry.tools = settings.tools as string[];
      }
    }
    if (name === "nylorun-memory" && settings !== undefined) {
      const { tools: _tools, ...rest } = settings;
      if (Object.keys(rest).length > 0) {
        const parsed = HarnessMemorySchema.safeParse(rest);
        if (parsed.success) memory = parsed.data;
        else for (const issue of parsed.error.issues) error("value_invalid", `nylorun-memory's ${issue.path.join(".")}: ${issue.message}`, AGENT_FILE, [...at, name, ...issue.path]);
      }
    }
    // With none of its tools, the agent works without the shell and file tools.
    if (name !== "nylorun-sandbox" || entry.tools?.length !== 0) runtimePlugins.push(entry);
  }
  for (const name of [...vendored].sort())
    if (!listed.has(name))
      diagnostics.push({
        severity: "error",
        code: "plugin_unlisted",
        message: `plugins/${name}/ is vendored, and AGENT.md's plugins does not list it: add ${name} to plugins, or remove the folder`,
        file: `plugins/${name}/${PLUGIN_MANIFEST_FILE}`,
      });

  // AGENT.md: harness and roles.
  let harness: RuntimeHarness | undefined;
  if (front.harness !== undefined) {
    const parsed = RuntimeHarnessSchema.safeParse(front.harness);
    if (parsed.success) harness = parsed.data;
    else for (const issue of parsed.error.issues) error("value_invalid", `${["harness", ...issue.path].join(".")}: ${issue.message}`, AGENT_FILE, ["harness", ...issue.path], issue.code === "unrecognized_keys");
  }
  let roles: Readonly<Record<string, string>> | undefined;
  if (front.roles !== undefined) {
    const parsed = AgentRolesSchema.safeParse(front.roles);
    if (parsed.success) roles = parsed.data;
    else for (const issue of parsed.error.issues) error("value_invalid", `${["roles", ...issue.path].join(".")}: ${issue.message}`, AGENT_FILE, ["roles", ...issue.path]);
  }

  // environment.json: the agent's computer, compiled as the runtime section it stands for.
  if (input.entries.some((entry) => entry.path === RUNTIME_FILE))
    error(
      "runtime_json_replaced",
      `${ENVIRONMENT_FILE} replaces ${RUNTIME_FILE}, which is not read: move the computer (image, network, setup, env, resources) to ${ENVIRONMENT_FILE}, and harness and roles to ${AGENT_FILE}. Then remove ${RUNTIME_FILE}`,
      RUNTIME_FILE,
    );
  let runtime: RuntimeSection | undefined;
  if (input.entries.some((entry) => entry.path === ENVIRONMENT_FILE)) {
    const text = textOf(input.files.get(ENVIRONMENT_FILE));
    const json = text === undefined ? undefined : parseJson(text);
    if (!json?.ok) diagnostics.push({
        severity: "error",
        code: "json_invalid",
        message: `${ENVIRONMENT_FILE} is not JSON${json ? `: ${json.message}` : " in UTF-8"}`,
        file: ENVIRONMENT_FILE,
        ...(json ? { line: json.at.line, column: json.at.column } : {}),
      });
    else {
      positions.set(ENVIRONMENT_FILE, json.positions);
      const parsed = AgentEnvironmentSchema.safeParse(json.value);
      if (parsed.success) {
        runtime = runtimeOfEnvironment(parsed.data);
        // An agent with a computer works on it: the shell and file tools need no listing.
        if (!listed.has("nylorun-sandbox")) runtimePlugins.push({ name: "nylorun-sandbox" });
      } else
        for (const issue of parsed.error.issues) {
          if (issue.code === "unrecognized_keys")
            for (const key of issue.keys) {
              const known = issue.path[0] === "network" ? ["access", "allowedHosts"] : issue.path[0] === "resources" ? ["cpus", "memory", "disk"] : issue.path[0] === "credentials" ? ["name", "hosts", "description"] : issue.path[0] === "repositories" ? ["type", "url", "ref", "path"] : Object.keys(AgentEnvironmentSchema.shape);
              const close = suggestion(key, known);
              error("unknown_key", `Unknown key '${key}'. Known keys: ${known.join(", ")}.${close ? ` Did you mean '${close}'?` : ""}`, ENVIRONMENT_FILE, [...issue.path, key], true);
            }
          else error("value_invalid", `${issue.path.length > 0 ? `${issue.path.join(".")}: ` : ""}${issue.message}`, ENVIRONMENT_FILE, issue.path);
        }
    }
  }

  // plugin.json: the folder as an Agent Plugin, named as the agent is.
  // A folder with environment.json needs none.
  const named = input.entries.some((entry) => entry.path === PLUGIN_MANIFEST_FILE);
  const manifestText = textOf(input.files.get(PLUGIN_MANIFEST_FILE));
  const pluginJson = manifestText === undefined ? undefined : parseJson(manifestText);
  if (!named) {
    // Nothing to check.
  } else if (!pluginJson || !pluginJson.ok || !isObject(pluginJson.value))
    error("plugin_json_invalid", `${PLUGIN_MANIFEST_FILE} holds a JSON object, the Agent Plugin's manifest, with the agent's name`, PLUGIN_MANIFEST_FILE);
  else {
    positions.set(PLUGIN_MANIFEST_FILE, pluginJson.positions);
    for (const key of Object.keys(pluginJson.value))
      if (!PLUGIN_KEYS.includes(key)) error("unknown_key", `Unknown key '${key}'. Known keys: ${PLUGIN_KEYS.join(", ")}.`, PLUGIN_MANIFEST_FILE, [key], true);
    if (pluginJson.value.name !== front.name)
      error("name_mismatch", `${PLUGIN_MANIFEST_FILE}'s name is ${JSON.stringify(pluginJson.value.name)}, and AGENT.md's is ${JSON.stringify(front.name)}: they must match`, PLUGIN_MANIFEST_FILE, ["name"]);
  }

  const facts: PluginFolderFacts = {
    runtimePlugins,
    ...(memory === undefined ? {} : { memory }),
    ...(harness === undefined ? {} : { harness }),
    ...(roles === undefined ? {} : { roles }),
  };
  const compiled = compileFormat4(withRuntime(input, runtime), (expanded) => compile(expanded, facts));
  // plugin.json is this compiler's, not a file the folder only keeps.
  const rest = compiled.diagnostics.filter((item) => !(item.code === "file_not_compiled" && item.file === PLUGIN_MANIFEST_FILE)).map(asWritten);
  const all = sortDiagnostics([...diagnostics, ...rest]);
  if (all.some((item) => item.severity === "error") || !compiled.manifest) return { diagnostics: all, compiler: AGENT_PLUGIN_FORMAT };
  const document = documentOf(compiled.manifest, facts);
  const lowered = document && lowerManifestV9Checked(document).manifest;
  if (!document || !lowered || canonical(lowered) !== canonical(compiled.manifest))
    return {
      diagnostics: sortDiagnostics([
        ...all,
        {
          severity: "error",
          code: "plugin_document",
          message: "The folder's agent manifest v9 does not lower to the agent manifest v8 it compiles to: report this with the folder",
          file: AGENT_FILE,
        },
      ]),
      compiler: AGENT_PLUGIN_FORMAT,
    };
  return { manifest: lowered, document, diagnostics: all, compiler: AGENT_PLUGIN_FORMAT };
}

/** `input` with the runtime section `environment.json` stands for in its place. */
function withRuntime(input: CompileAgentFolderInput, runtime: RuntimeSection | undefined): CompileAgentFolderInput {
  const kept = input.entries.filter((entry) => entry.path !== ENVIRONMENT_FILE && entry.path !== RUNTIME_FILE);
  const files = new Map(input.files);
  files.delete(ENVIRONMENT_FILE);
  files.delete(RUNTIME_FILE);
  if (runtime === undefined) return { ...input, entries: kept, files };
  const bytes = new TextEncoder().encode(JSON.stringify(runtime));
  files.set(RUNTIME_FILE, bytes);
  return { ...input, entries: [...kept, { path: RUNTIME_FILE, size: bytes.byteLength, sha256: bytesToHex(sha256(bytes)) }], files };
}

/** A diagnostic about the runtime section, in the words of the `environment.json` it was written in. */
function asWritten(item: AgentFolderDiagnostic): AgentFolderDiagnostic {
  const message = item.message
    .replaceAll(`add ${RUNTIME_FILE} with "kind": "pod"`, `add ${ENVIRONMENT_FILE}, which may be {}`)
    .replaceAll(`set "kind": "pod" in ${RUNTIME_FILE}`, `add ${ENVIRONMENT_FILE}, which may be {}`)
    .replaceAll(RUNTIME_FILE, ENVIRONMENT_FILE);
  if (item.file !== RUNTIME_FILE) return message === item.message ? item : { ...item, message };
  const { line: _line, column: _column, ...rest } = item;
  return { ...rest, message, file: ENVIRONMENT_FILE };
}

function sortDiagnostics(diagnostics: AgentFolderDiagnostic[]): AgentFolderDiagnostic[] {
  const order = { error: 0, warning: 1, info: 2, note: 3 } as const;
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...diagnostics].sort(
    (a, b) => order[a.severity] - order[b.severity] || compare(a.file ?? "", b.file ?? "") || (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0),
  );
}

/** The closest recorded position for `path`: the field, else its nearest parent. */
function locate(positions: ReadonlyMap<string, Located> | undefined, path: readonly PropertyKey[]): Located | undefined {
  if (!positions) return undefined;
  for (let length = path.length; length >= 0; length--) {
    const found = positions.get(pointerOf(path.slice(0, length)));
    if (found) return found;
  }
  return undefined;
}
