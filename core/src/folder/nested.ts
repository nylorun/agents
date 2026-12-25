/**
 * The folders inside an agent folder, compiled by the same
 * compiler, one level in:
 *
 * - **Subagents.** `agents/<id>/` is an agent folder without `runtime.json`, `triggers/` or `files/`, offered to the agent as a tool, exactly as
 *   the TypeScript builder offers an agent used as a tool: named `<id>`, with the agent's
 *   description, input `{ task }`, and the agent's manifest embedded. One level deep: a subagent
 *   has no `agents/` of its own.
 * - **Plugins.** `plugins/<name>/` (`plugins.ts`).
 *
 * A folder inside another reports its diagnostics with paths from the uploaded folder
 * (`agents/research/mcp.json:3:12`). `/x` in it names a file from the uploaded folder's root,
 * and `./x` one from its own. A slot it needs is derived in the uploaded folder's runtime
 * section.
 */
import { DELEGATE_INPUT_SCHEMA, DELEGATE_NAME_PATTERN } from "../definition/delegate.js";
import { loopManifestOf } from "../definition/sections.js";
import { TOOL_SECRET_NAME_PATTERN, type AgentManifestV8 } from "../contracts.js";
import type { AgentFolderEntry } from "./compile.js";
import {
  addInner,
  cloneJson,
  foldersUnder,
  isObject,
  jsonPosition,
  type FolderContext,
  type FolderScope,
  type SchemaLookup,
} from "./context.js";
import { foldPlugins, pluginTextPaths, type FoldedPlugins } from "./plugins.js";

export type { FolderScope } from "./context.js";

const AGENT_FILE = "AGENT.md";

/** The files of every folder under `agents/` and `plugins/` the compiler reads. */
export function nestedTextPaths(entries: readonly AgentFolderEntry[], folderTextPaths: (entries: readonly AgentFolderEntry[]) => string[]): string[] {
  const paths: string[] = [];
  const all = entries.map((entry) => entry.path);
  for (const id of foldersUnder("agents", all).keys()) {
    const prefix = `agents/${id}/`;
    const nested = entries.filter((entry) => entry.path.startsWith(prefix)).map((entry) => ({ ...entry, path: entry.path.slice(prefix.length) }));
    paths.push(...folderTextPaths(nested).map((path) => prefix + path));
  }
  for (const [name, inner] of foldersUnder("plugins", all)) paths.push(...pluginTextPaths(inner).map((path) => `plugins/${name}/${path}`));
  return paths;
}

/** `/x` from a folder inside another: the uploaded folder's file, or why not. */
export function scopedSchema(scope: FolderScope, value: string, fail: (code: string, message: string) => void): Record<string, unknown> | undefined {
  const found = scope.schema(value.slice(1));
  if (found === undefined) return undefined;
  if ("message" in found) {
    fail(found.code, found.message);
    return undefined;
  }
  return found.schema;
}

/** The hooks `compileAgentFolder` calls for one folder: plugins and subagents. */
export function folderParts(ctx: FolderContext) {
  let plugins: FoldedPlugins | undefined;
  const folded = () => (plugins ??= foldPlugins(ctx));
  return {
    /** Adds the plugins' MCP servers, before `AGENT.md` says how the agent uses them. */
    mergeServers(servers: Record<string, Record<string, unknown>>): void {
      for (const [key, { server, file }] of folded().servers) {
        if (servers[key]) {
          ctx.report("error", "plugin_duplicate", `MCP server ${key} is declared in mcp.json and by this plugin: an agent has one server of a name`, file, ["mcpServers", key], {
            at: jsonPosition(ctx, file, ["mcpServers", key], true),
          });
          continue;
        }
        servers[key] = server;
        ctx.origins.push([["harness", "mcpServers", key], { file, path: ["mcpServers", key] }]);
      }
    },
    /**
     * `credential` in `AGENT.md`'s block for a plugin's server, which cannot know the agent's slot
     * names. True when the server is a plugin's, so the block may name it.
     */
    serverCredential(servers: Record<string, Record<string, unknown>>, key: string, settings: Record<string, unknown>, at: readonly PropertyKey[]): boolean {
      const server = servers[key];
      if (!server || server.plugin === undefined) return false;
      const credential = settings.credential;
      if (credential === undefined) return true;
      const path = [...at, "credential"];
      if (typeof credential !== "string" || !TOOL_SECRET_NAME_PATTERN.test(credential)) {
        ctx.report("error", "credential_name", "credential names a secret slot: 1-64 letters, digits, '.', '_' and '-'", AGENT_FILE, path);
        return true;
      }
      server.credential = credential;
      ctx.deriveSlot(credential, "bearer", String(server.url), AGENT_FILE, path);
      ctx.origins.push([["harness", "mcpServers", key, "credential"], { file: AGENT_FILE, path }]);
      return true;
    },
    /** Adds the plugins' skills, before `AGENT.md` says which secrets each gets. */
    mergeSkills(skills: Record<string, Record<string, unknown>>): void {
      for (const [key, { skill, file }] of folded().skills) {
        if (skills[key]) {
          ctx.report("error", "plugin_duplicate", `Skill ${key} is in skills/ and in this plugin: an agent has one skill of a name`, file);
          continue;
        }
        skills[key] = skill;
        ctx.origins.push([["harness", "skills", key], { file, path: [] }]);
      }
    },
    /** Subagents: called once the folder's own parts are compiled. */
    compose(): void {
      if (ctx.scope && ctx.scope.role !== "plugin") nestedChecks(ctx);
      composeAgent(ctx, folded().mounted);
    },
  };
}

/** The scope of a folder inside this one: its slots and `/x` schemas are the uploaded folder's. */
function innerScope(ctx: FolderContext, prefix: string): FolderScope {
  return {
    role: "subagent",
    deriveSlot: (credential, type, url, file, at, header) => ctx.deriveSlot(credential, type, url, prefix + file, [], header, at),
    schema: ctx.scope?.schema ?? rootSchema(ctx),
    engineFacts: ctx.engineFacts(),
  };
}

/** `/x` read from the uploaded folder: a JSON Schema file anywhere in it. */
function rootSchema(ctx: FolderContext): (target: string) => SchemaLookup {
  const read = new Map<string, Record<string, unknown> | undefined>();
  return (target) => {
    if (target.split("/").some((segment) => segment === "" || segment === "." || segment === ".."))
      return { code: "path_outside", message: `/${target} leaves the folder: a path names a file inside it` };
    if (!ctx.entries.has(target)) return { code: "schema_missing", message: `/${target} is not a file in the folder` };
    const kind = ctx.kinds.get(target);
    const segments = target.split("/");
    const base = segments.at(-1)!;
    const schemaFile = kind === "schema" || (kind === "nested" && (base.endsWith(".schema.json") || (segments.includes("schemas") && base.endsWith(".json"))));
    if (!schemaFile) return { code: "schema_invalid", message: `/${target} is not a JSON Schema file: name it *.schema.json or keep it under schemas/` };
    if (!read.has(target)) read.set(target, ctx.readJson(target));
    const schema = read.get(target);
    return schema === undefined ? undefined : { schema };
  };
}

/** Compiles `prefix` (`agents/<id>/`) as a folder of its own, its diagnostics added to this one's. */
function compileInner(ctx: FolderContext, prefix: string): AgentManifestV8 | undefined {
  const entries: AgentFolderEntry[] = [];
  for (const [path, entry] of ctx.entries) if (path.startsWith(prefix)) entries.push({ ...entry, path: path.slice(prefix.length) });
  const files = new Map<string, Uint8Array>();
  for (const [path, bytes] of ctx.files) if (path.startsWith(prefix)) files.set(path.slice(prefix.length), bytes);
  const name = prefix.split("/").at(-2)!;
  const result = ctx.compile({ entries, files, name }, innerScope(ctx, prefix));
  addInner(ctx, prefix, result.diagnostics);
  return result.manifest;
}

/** Why an id under `agents/` cannot name a tool, or undefined when it can. */
function badId(ctx: FolderContext, id: string): boolean {
  if (DELEGATE_NAME_PATTERN.test(id)) return false;
  ctx.report(
    "error",
    "agent_name",
    `agents/${id}/ names a tool, so its name takes only letters, digits, _ and -, up to 64 characters`,
    `agents/${id}/${AGENT_FILE}`,
  );
  return true;
}

/** The first file of `agents/<id>/`, for a diagnostic about the folder. */
const folderFile = (id: string, inner: readonly string[]) => `agents/${id}/${inner.includes(AGENT_FILE) ? AGENT_FILE : inner[0]!}`;

/** What only the uploaded folder has: a subagent runs in its runtime and its harness. */
function nestedChecks(ctx: FolderContext): void {
  const what = "a subagent";
  const refuse = (message: string, file: string, path?: readonly PropertyKey[]) =>
    ctx.report("error", "nested_refused", message, file, path, { key: path !== undefined && path.length > 0 });
  for (const [path, kind] of ctx.kinds) {
    if (kind === "runtime") refuse(`runtime.json is the uploaded folder's: ${what} runs in its runtime, so move this to the root`, path);
    else if (kind === "trigger") refuse(`triggers/ is the uploaded folder's: a trigger starts the root agent, so move this to the root's triggers/`, path);
    else if (kind === "file") refuse(`files/ is the uploaded folder's: its runtime seeds the disk every agent shares, so move this to the root's files/`, path);
  }
  const keys: Record<string, string> = {
    format: "format is read only in the uploaded folder's AGENT.md: one folder, one format",
    harness: `${what} runs in the harness of the agent that holds it: set harness in the root's AGENT.md`,
    memory: `memory is the root agent's: ${what} keeps none of its own`,
    loop: `loop settings are the root agent's: ${what} has none of its own`,
    roles: `roles are the root agent's: ${what} runs in the root agent's session, on its model`,
  };
  for (const [key, message] of Object.entries(keys)) if (ctx.front[key] !== undefined) refuse(message, AGENT_FILE, [key]);
  // Triggers are the root agent's: a subagent of a parent without them fails engine_subset.
  if (
    isObject(ctx.front.engine) &&
    ctx.front.engine.triggers === true &&
    ctx.scope!.engineFacts?.engine?.triggers === true
  )
    refuse(`triggers are the root agent's: ${what} never sets up triggers, so leave engine.triggers out here`, AGENT_FILE, ["engine", "triggers"]);
  // Agent manifest v7, which embeds an agent, has no place for a credential or a skill's secrets.
  const settings = isObject(ctx.front.mcpServers) ? ctx.front.mcpServers : {};
  for (const [key, server] of Object.entries(isObject(ctx.harness.mcpServers) ? ctx.harness.mcpServers : {})) {
    if (!isObject(server) || server.credential === undefined) continue;
    const message = `${key} authenticates with ${String(server.credential)}, and ${what}'s MCP servers take no credential: only the root agent's servers do. Give the server to the root agent, or call it without one`;
    if (isObject(settings[key]) && settings[key].credential !== undefined) ctx.report("error", "credential_unsupported", message, AGENT_FILE, ["mcpServers", key, "credential"]);
    else if (server.plugin !== undefined) {
      const origin = ctx.origins.find(([path]) => path.length === 3 && path[1] === "mcpServers" && path[2] === key)?.[1];
      ctx.report("error", "credential_unsupported", message, origin?.file, origin?.path, { at: origin && jsonPosition(ctx, origin.file, origin.path, true) });
    }
    else ctx.report("error", "credential_unsupported", message, "mcp.json", ["mcpServers", key, "headers"]);
  }
  for (const [key, skill] of Object.entries(isObject(ctx.harness.skills) ? ctx.harness.skills : {}))
    if (isObject(skill) && skill.secrets !== undefined)
      ctx.report("error", "credential_unsupported", `Only the root agent's skills get secrets: ${what}'s skill ${key} gets none`, AGENT_FILE, ["skills", key, "secrets"]);
}

/** An agent: its `agents/` are tools, and its plugins are listed. */
function composeAgent(ctx: FolderContext, mounted: FoldedPlugins["mounted"]): void {
  if (ctx.front.inputSchema !== undefined)
    ctx.report(
      "error",
      "input_schema_refused",
      "inputSchema was for flows, which are no longer supported: an agent takes the message, and a subagent used as a tool takes { task }",
      AGENT_FILE,
      ["inputSchema"],
      { key: true },
    );
  const harness = ctx.harness;
  const folders = foldersUnder("agents", ctx.entries.keys());
  if (folders.size > 0 && ctx.scope?.role === "subagent")
    for (const [id, inner] of folders)
      ctx.report(
        "error",
        "subagent_depth",
        `A subagent has no subagents: subagents used as tools nest one level deep. Move agents/${id}/ to the manifest that uses it`,
        folderFile(id, inner),
      );
  else if (folders.size > 0) {
    const tools = Array.isArray(harness.tools) ? (harness.tools as Record<string, unknown>[]) : [];
    const httpTools = new Set(tools.map((tool) => tool.name));
    for (const [id, inner] of folders) {
      if (badId(ctx, id)) continue;
      if (httpTools.has(id)) {
        ctx.report("error", "tool_twice", `agents/${id}/ and tools/${id}.json both name the tool ${id}: rename one`, folderFile(id, inner));
        continue;
      }
      const manifest = compileInner(ctx, `agents/${id}/`);
      if (!manifest) continue;
      ctx.origins.push([["harness", "tools", tools.length], { file: `agents/${id}/${AGENT_FILE}`, path: [] }]);
      // As the TypeScript builder emits an agent used as a tool (`delegateTool`).
      tools.push({
        name: id,
        ...(manifest.description === undefined ? {} : { description: manifest.description }),
        inputSchema: cloneJson(DELEGATE_INPUT_SCHEMA),
        // Its own model, when it names one (Host feature `subagent-model`): the v7 manifest's `model`.
        agent: withSubagentModel(loopManifestOf(manifest), manifest.harness),
      });
    }
    if (tools.length > 0) harness.tools = tools;
  }
  // The plugins its skills and servers came from, each once, by name (`pluginsOf`).
  const labels = new Map<string, { name: string; version?: string }>();
  for (const item of [...Object.values(isObject(harness.skills) ? harness.skills : {}), ...Object.values(isObject(harness.mcpServers) ? harness.mcpServers : {})]) {
    const label = isObject(item) && isObject(item.plugin) ? (item.plugin as { name: string; version?: string }) : undefined;
    if (label && !labels.has(label.name)) labels.set(label.name, { ...label });
  }
  // A plugin mounted whole carries its files, whether or not its parts carry its label.
  for (const plugin of mounted.values()) labels.set(plugin.name, plugin as { name: string; version?: string });
  if (labels.size > 0) harness.plugins = [...labels.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** An agent used as a tool with the model its harness section names, if any. */
function withSubagentModel(
  agent: ReturnType<typeof loopManifestOf>,
  harness: object,
): ReturnType<typeof loopManifestOf> {
  const model = "model" in harness ? harness.model : undefined;
  return typeof model === "string" && !("kind" in agent) ? { ...agent, model } : agent;
}
