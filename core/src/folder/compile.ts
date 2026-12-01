/**
 * Agent folders: `compileAgentFolder` turns a folder of Markdown and JSON into
 * the agent manifest v8 the Runtime runs. It is pure: it reads no file system, clock, network
 * or environment, only the folder's entries and the bytes of the files it compiles, so the
 * Runtime (on every upload) and the CLI (`nylorun check`, offline) give one verdict. Every
 * problem comes back in one pass, each naming its file and, for parse and schema errors, its
 * line and column.
 *
 * Format `agent-folder/1`:
 *
 * - `AGENT.md`: frontmatter (`name`, `description`, `format`, `harness`, `outputSchema`,
 *   `mcpServers`, `skills`, `memory`, `loop`, `model`, `roles`, `metadata`); the body is the instructions, then
 *   each of `instructions/*.md` in natural order (`2-x.md` before `10-y.md`).
 * - `runtime.json`: the runtime section. Without one, a folder that needs a runtime section (a
 *   derived secret slot, a trigger, files) gets kind `none`.
 * - `mcp.json`: MCP servers in Agent Plugins syntax. `${NAME}` in a header names the secret
 *   slot the server authenticates with (`Bearer ${NAME}` a `bearer` slot, `${NAME}` alone a
 *   `headers` slot); the header leaves the manifest, and a slot `runtime.json` does not declare
 *   is derived for the server's URL.
 * - `skills/<name>/`: Agent Skills; `SKILL.md` takes the spec's keys only.
 * - `tools/<name>.json`: an HTTP tool; its schemas inline or a path to a JSON Schema file.
 * - `triggers/<id>.md`: frontmatter `schedule` and `timezone`, `at` or `webhook`, and `session`;
 *   the body is the prompt.
 * - `files/**`: copied under `/workspace` when a disk is made.
 * - JSON Schema files: `output.schema.json`, `*.schema.json` and `schemas/**.json`, read when a
 *   path names them.
 * - `agents/<id>/`, `flow.json` and `plugins/<name>/`: subagents, flows (whose `AGENT.md` takes
 *   `inputSchema` and no body) and vendored Agent Plugins, compiled by `nested.ts`, `flow.ts` and
 *   `plugins.ts` through the hooks marked "folder/nested.ts" below.
 *
 * `check` is the whole verdict that needs no Runtime: every schema is checked as JSON Schema and
 * as the engine reads it, a cron and a time zone as the Runtime reads them, the harness and
 * runtime sections against each other (`sectionGapsAt`), and the runtime's kind against what the
 * folder asks of it. What depends on a Tenant (its limits, its sandbox settings) stays the
 * Runtime's. `$schema` is accepted in every JSON file and left out of the manifest; one that
 * names another kind of file is a warning.
 *
 * A secret in the folder is a warning, never a refusal: a `.env` or key file, a literal value in
 * an authentication header, a token-shaped string in any header. The folder is kept byte-exact as
 * the version's source, so each warning says who can read it and where secrets usually go.
 *
 * Any other file is kept with the source and noted.
 */
import type { z } from "zod";
import {
  AGENT_MANIFEST_V8_SCHEMA_VERSION,
  AGENT_MODEL_MAX_CHARS,
  AGENT_ROLE_PATTERN,
  AgentManifestV8Schema,
  ENVIRONMENT_NAME_PATTERN,
  HarnessIdSchema,
  RuntimeSectionSchema,
  TOOL_SECRET_NAME_PATTERN,
  TriggerSchema,
  agentModelChoice,
  isAgentManifestName,
  type AgentFolderFix,
  type AgentManifestV8,
  type AgentManifestV9,
} from "../contracts.js";
import { cronScheduleIssue, isTimeZone, timeZoneNames } from "../definition/cron.js";
import { RUNTIME_SERVER } from "../plugins/index.js";
import { enginePlugins, isFolderV3, pluginSkillNames, v3Declarations, type V3Plugins } from "./v3.js";
import { compileFormat4, folderIsV4, isFolderV4, narrowFront, narrowParts, rootSecretsOf, type Narrowing, type RootSecrets } from "./subagent-files.js";
import { AGENT_PLUGIN_FORMAT, PLUGIN_MANIFEST_FILE, applyPluginFacts, compileAgentPlugin, folderIsPlugin, pluginMemory, type PluginFolderFacts } from "./agent-plugin.js";
import { isPluginName, pluginTools } from "../plugins/index.js";
import { DELEGATE_NAME_PATTERN } from "../definition/delegate.js";
import { sectionGapsAt } from "../definition/sections.js";
import { DEFAULT_HARNESS } from "../utils/harness-id.js";
import { SKILL_ENTRY, skillFilePathIssue } from "../utils/definition-files.js";
import { parseMarkdown } from "./frontmatter.js";
import { parseJson, pointerOf, type Located, type Position } from "./json.js";
import { jsonSchemaIssues } from "./json-schema.js";
import { naturalCompare, suggestion, suggestions } from "./suggest.js";
import type { ReportOptions } from "./context.js";
import { folderParts, nestedTextPaths, scopedSchema, type FolderScope } from "./nested.js";
import {
  ENGINE_TEXT_DIR,
  compiledEngine,
  engineBlocksOf,
  engineDeclarations,
  folderFormatOf,
  unusedInstructions,
  type EngineScopeFacts,
} from "./engine.js";
import type { EngineBlockName } from "../engine/names.js";
import type { HarnessEngine } from "../types/manifest.js";

/** The compiler format this version builds by default: a folder with no `format`, or `format: 1`. */
export const AGENT_FOLDER_COMPILER = "agent-folder/1";
/**
 * The formats this compiler builds: `agent-folder/1`, and `agent-folder/2`, whose
 * folder declares every engine feature it uses (`folder/engine.ts`).
 */
export const AGENT_FOLDER_FORMATS = ["agent-folder/1", "agent-folder/2", "agent-folder/3", "agent-folder/4"] as const;
export type AgentFolderFormat = (typeof AGENT_FOLDER_FORMATS)[number];

/**
 * What a folder may hold, unless `compileAgentFolder` is given other limits (a Tenant's Runtime
 * limits `folderFiles`, `folderBytes` and `folderTextFileBytes`, which default to these).
 */
export const AGENT_FOLDER_LIMITS = Object.freeze({
  /** Files in one folder. */
  files: 2000,
  /** Every file's bytes together. */
  totalBytes: 50 * 1024 * 1024,
  /** One Markdown or JSON file the compiler reads. */
  textFileBytes: 1024 * 1024,
});

/** One file of a folder: its `/`-separated path, size and SHA-256 (lowercase hex). */
export interface AgentFolderEntry {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

export type { AgentFolderFix };

/**
 * One problem or remark: an `error` keeps the folder from compiling; `warning`, `info` and
 * `note` do not. `file` is the folder path it is about, with the line and column when known,
 * and `pointer` the field in the manifest when it is about one. `fix` is the edit that fixes it
 * (`nylorun check --fix`), only where one edit can: an unknown key with one did-you-mean, CRLF
 * line ends, and a `SKILL.md`'s `secrets`. It changes no manifest.
 */
export interface AgentFolderDiagnostic {
  readonly severity: "error" | "warning" | "info" | "note";
  readonly code: string;
  readonly message: string;
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
  readonly pointer?: string;
  readonly fix?: AgentFolderFix;
}

export interface CompileAgentFolderInput {
  readonly entries: readonly AgentFolderEntry[];
  /** The bytes of each file `folderTextPaths(entries)` names. */
  readonly files: ReadonlyMap<string, Uint8Array>;
  /** The name the manifest must have: the path's, or the folder's. */
  readonly name?: string;
  /** What the folder may hold; each left out is `AGENT_FOLDER_LIMITS`'. */
  readonly limits?: Partial<AgentFolderLimits>;
}

/** What a folder may hold: its files, their bytes together, and one Markdown or JSON file. */
export interface AgentFolderLimits {
  readonly files: number;
  readonly totalBytes: number;
  readonly textFileBytes: number;
}

export interface CompiledAgentFolder {
  /** The manifest, when nothing is an error: the agent manifest v8 the Runtime runs. */
  readonly manifest?: AgentManifestV8;
  /** An agent plugin folder's (`agent-plugin/1`): the agent manifest v9 it compiles to, which lowers to `manifest`. */
  readonly document?: AgentManifestV9;
  readonly diagnostics: readonly AgentFolderDiagnostic[];
  /** The format the folder was compiled as: `agent-folder/1` to `agent-folder/4`, or `agent-plugin/1`. */
  readonly compiler: AgentFolderFormat | typeof AGENT_PLUGIN_FORMAT;
}

const AGENT_FILE = "AGENT.md";
const RUNTIME_FILE = "runtime.json";
const MCP_FILE = "mcp.json";
const OUTPUT_SCHEMA_FILE = "output.schema.json";
const WORKSPACE = "/workspace";
const AGENT_PLUGINS_MCP_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
/**
 * The schemas a JSON file of a folder may name in `$schema`, by the kind of file: ours first,
 * whose documents `schemas.ts` builds from the key lists below.
 */
export const FOLDER_SCHEMAS = "https://docs.nylorun.com/schemas/agent-folder/v1/";
export const SCHEMA_URLS = {
  runtime: [
    `${FOLDER_SCHEMAS}runtime.2.json`,
    `${FOLDER_SCHEMAS}runtime.1.json`,
    `${FOLDER_SCHEMAS}runtime.json`,
    "https://docs.nylorun.com/schemas/runtime-manifest/v1.2.json",
    "https://docs.nylorun.com/schemas/runtime-manifest/v1.1.json",
    "https://docs.nylorun.com/schemas/runtime-manifest/v1.json",
    `${FOLDER_SCHEMAS}agent-plugin-runtime.json`,
  ],
  tool: [`${FOLDER_SCHEMAS}tool.json`],
  mcp: [`${FOLDER_SCHEMAS}mcp.json`, AGENT_PLUGINS_MCP_SCHEMA],
  flow: [`${FOLDER_SCHEMAS}flow.json`],
} as const;
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const AGENT_KEYS = ["name", "description", "format", "harness", "inputSchema", "outputSchema", "mcpServers", "skills", "memory", "loop", "model", "roles", "engine", "plugins", "metadata"] as const;
/** Agent Skills' keys, and Claude Code's `disable-model-invocation`: a skill only a person starts. */
const SKILL_KEYS = ["name", "description", "license", "compatibility", "metadata", "allowed-tools", "disable-model-invocation"];
export const TRIGGER_KEYS = ["schedule", "timezone", "at", "webhook", "session"] as const;
export const MCP_KEYS = ["$schema", "mcpServers"] as const;
export const SERVER_KEYS = ["type", "url", "headers"] as const;
export const SERVER_SETTING_KEYS = ["deferred", "tools"] as const;
/** What `AGENT.md` may also set for a plugin's server, which cannot know the agent's slot names. */
export const PLUGIN_SERVER_SETTING_KEYS = [...SERVER_SETTING_KEYS, "credential"] as const;
export const TOOL_KEYS = ["description", "inputSchema", "outputSchema", "http"] as const;
/**
 * The loop settings our harness reads from `loop`: `plan` (`true` offers the agent `update_plan`),
 * `connections` (`true` offers it `request_connection`), `ask`, and `compaction` (when
 * the agent's sessions compact, `threshold` and `keepTokens`, and `roles.<role>` over them). A
 * custom harness reads its own.
 */
const NYLORUN_LOOP_KEYS: readonly string[] = ["plan", "connections", "ask", "compaction"];
/** What `loop.compaction` and each of its `roles` set: positive whole numbers of tokens. */
const COMPACTION_KEYS: readonly string[] = ["threshold", "keepTokens"];
const LOOP_TOOLS: Readonly<Record<string, string>> = { plan: "update_plan", connections: "request_connection", ask: "ask" };
/** The runtime fields only a sandbox has, and the ones only a pod has. */
const SANDBOX_FIELDS = ["image", "resources", "storage", "network", "setup", "files"] as const;
const POD_FIELDS = ["image", "storage", "setup", "files"] as const;
/** Headers that authenticate, whose value is a secret. */
const SECRET_HEADER = /^(?:authorization|x-api-key|api-key|cookie|.+-token)$/i;
/** Strings shaped like a token, by what they look like. */
const TOKEN_SHAPES: readonly [RegExp, string][] = [
  [/\bghp_[A-Za-z0-9]{20,}/, "a GitHub token (ghp_…)"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/, "a GitHub token (github_pat_…)"],
  [/\bsk-[A-Za-z0-9_-]{16,}/, "an API key (sk-…)"],
  [/\bxox[abp]-[A-Za-z0-9-]{10,}/, "a Slack token (xox…-)"],
  [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+/, "a JSON Web Token (eyJ…)"],
];
/** What every secret warning says about where the folder goes, and where secrets usually go. */
const KEPT_AS_SOURCE =
  "The folder is kept byte-exact as the version's source, readable by anyone with agents:read";
const APPROVAL_REMOVED =
  'approval is not set in an agent folder: tool approvals are the Tenant\'s tool policy, decided at the Tool Gate for every agent. To have a person approve a call, add a rule with "effect": "ask" for the tool to the Tenant\'s tool policy (nylorun tenant tool-policy put <file>, or PUT /v1/tenant/tool-policy)';

type Kind =
  | "agent"
  | "instructions"
  | "runtime"
  | "mcp"
  | "tool"
  | "trigger"
  | "skill"
  | "file"
  | "schema"
  | "flow"
  | "nested"
  | "plugin"
  | "engine_text"
  | "subagent_file"
  | "subagent_flow"
  | "other";

const isEnvFile = (name: string) => name === ".env" || name.startsWith(".env.");

/**
 * Why a path looks like it holds a secret: an environment file anywhere, or a key file outside
 * `skills/` and `files/` (where a skill or the disk may need one). Undefined when it does not.
 */
function secretFileOf(path: string): string | undefined {
  const segments = path.split("/");
  const base = segments.at(-1)!;
  if (isEnvFile(base)) return "An environment file usually holds secrets";
  if ((base.endsWith(".pem") || base.endsWith(".key")) && segments[0] !== "skills" && segments[0] !== "files")
    return "A key file is a secret";
  return undefined;
}

/** Whether a root file looks like a tool policy, which is the Tenant's and not the folder's. */
const isPolicyFile = (path: string) => path === "tool-policy.json" || path === "policy.json" || /^[^/]+\.policy\.json$/.test(path);

/** What a path is, or why the folder may not hold it. */
function classify(path: string): { kind: Kind } | { error: string; code: string } {
  const segments = path.split("/");
  const base = segments.at(-1)!;
  // A folder inside this one classifies its own paths (folder/nested.ts).
  if ((segments[0] === "agents" || segments[0] === "plugins") && segments.length >= 3)
    return { kind: segments[0] === "agents" ? "nested" : "plugin" };
  if (segments.includes(".git") || segments.includes("node_modules"))
    return { code: "path_refused", error: ".git/ and node_modules/ are not part of an agent folder: leave them out of the upload" };
  const top = segments[0]!;
  if (path === AGENT_FILE) return { kind: "agent" };
  if (path === RUNTIME_FILE) return { kind: "runtime" };
  if (path === MCP_FILE) return { kind: "mcp" };
  if (segments.length === 1) {
    if (base.toLowerCase() === "agent.md") return { code: "wrong_name", error: `The root file is named ${AGENT_FILE}, in capitals` };
    const stem = base.replace(/\.(?:ya?ml|jsonc|json5)$/, "");
    if (stem !== base && ["runtime", "mcp", "AGENT"].includes(stem))
      return { code: "wrong_syntax", error: `Write this file as ${stem === "AGENT" ? AGENT_FILE : `${stem}.json`}: an agent folder has one syntax per kind of file` };
    if (path === "flow.json") return { kind: "flow" };
    if (base.endsWith(".schema.json")) return { kind: "schema" };
    return { kind: "other" };
  }
  // agent-folder/4: a subagent is a file, with its flow file and schemas beside it.
  if (top === "agents" && segments.length === 2) {
    if (base.endsWith(".flow.json")) return { kind: "subagent_flow" };
    if (base.endsWith(".schema.json")) return { kind: "schema" };
    if (base.endsWith(".md")) return { kind: "subagent_file" };
  }
  if (top === "agents" || top === "plugins")
    return {
      code: "reserved_directory",
      error:
        top === "agents"
          ? "agents/ holds one file per subagent, agents/<id>.md (agent-folder/4), or one folder per subagent, each with its AGENT.md (agent-folder/3 and older)"
          : "plugins/ holds one folder per Agent Plugin, each with its plugin.json",
    };
  if (top === "instructions")
    return segments.length === 2 && base.endsWith(".md")
      ? { kind: "instructions" }
      : { code: "reserved_directory", error: "instructions/ holds Markdown files only, with no folders" };
  if (top === "tools")
    return segments.length === 2 && base.endsWith(".json")
      ? { kind: "tool" }
      : { code: "reserved_directory", error: "tools/ holds one JSON file per HTTP tool, named <tool>.json" };
  if (top === "triggers")
    return segments.length === 2 && base.endsWith(".md")
      ? { kind: "trigger" }
      : { code: "reserved_directory", error: "triggers/ holds one Markdown file per trigger, named <id>.md" };
  if (top === "skills")
    return segments.length >= 3 ? { kind: "skill" } : { code: "reserved_directory", error: "skills/ holds one folder per skill, each with its SKILL.md" };
  if (top === "files") return { kind: "file" };
  if (top === "schemas")
    return base.endsWith(".json") ? { kind: "schema" } : { code: "reserved_directory", error: "schemas/ holds JSON Schema files (.json)" };
  if (top === ".nylorun") return { kind: "other" };
  // A block's wording, replaced (agent-folder/2, `engine.instructions`): read when it is named.
  if (top === ENGINE_TEXT_DIR && base.endsWith(".md")) return { kind: "engine_text" };
  if (base.endsWith(".schema.json")) return { kind: "schema" };
  return { kind: "other" };
}

/** The files the compiler reads: the Runtime and the CLI pass their bytes in. */
export function folderTextPaths(entries: readonly AgentFolderEntry[]): string[] {
  const paths: string[] = [];
  for (const entry of entries) {
    const kind = classify(entry.path);
    if (!("kind" in kind)) continue;
    const textual =
      kind.kind === "agent" ||
      kind.kind === "instructions" ||
      kind.kind === "runtime" ||
      kind.kind === "mcp" ||
      kind.kind === "tool" ||
      kind.kind === "trigger" ||
      kind.kind === "schema" ||
      kind.kind === "flow" ||
      kind.kind === "engine_text" ||
      kind.kind === "subagent_file" ||
      kind.kind === "subagent_flow" ||
      (kind.kind === "skill" && entry.path.split("/").length === 3 && entry.path.endsWith(`/${SKILL_ENTRY}`)) ||
      // An agent plugin's manifest (`agent-plugin.ts`).
      entry.path === PLUGIN_MANIFEST_FILE;
    if (textual) paths.push(entry.path);
  }
  paths.push(...nestedTextPaths(entries, folderTextPaths));
  return paths.sort(compare);
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Why `path` cannot name a file in a folder, or undefined when it can. */
function pathIssue(path: string): string | undefined {
  if (path.length === 0 || path.length > 1024) return "must be 1 to 1024 characters";
  if (path.includes("\\")) return "must use / as its separator, not \\";
  if (path.startsWith("/")) return "must be relative to the folder";
  if (/[\u0000-\u001f\u007f]/.test(path)) return "must not contain control characters";
  if (path !== path.normalize("NFC")) return "must be in Unicode NFC";
  for (const segment of path.split("/"))
    if (segment === "" || segment === "." || segment === "..") return "must not have empty, . or .. segments";
  return undefined;
}

const unknownKeyMessage = (key: string, known: readonly string[]) => {
  const close = suggestion(key, known);
  return `Unknown key '${key}'.${close ? ` Did you mean '${close}'?` : ` Known keys: ${known.join(", ")}.`}`;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const show = (value: unknown) => JSON.stringify(value) ?? String(value);

/** One parsed file: its data and where each pointer in it is. */
interface ParsedFile {
  readonly path: string;
  readonly positions: ReadonlyMap<string, Located>;
}

/** Where a manifest field came from: a file, and the pointer in it. */
interface Origin {
  readonly file: string;
  readonly path: readonly PropertyKey[];
}

/**
 * Compiles an agent folder into agent manifest v8, with every diagnostic. `scope` is internal: the
 * compiler sets it when it compiles a folder inside another (`agents/<id>/`, a plugin's parts).
 */
export function compileAgentFolder(input: CompileAgentFolderInput, scope?: FolderScope): CompiledAgentFolder {
  // An agent plugin: the agent-folder/4 folder it stands for, then its agent manifest v9.
  if (!scope && folderIsPlugin(input)) return compileAgentPlugin(input, (expanded, facts) => compileFolder(expanded, undefined, facts));
  // agent-folder/4: its subagent files, expanded into the layout format 3 compiles.
  if (!scope && folderIsV4(input)) return compileFormat4(input, (expanded) => compileFolder(expanded, undefined));
  return compileFolder(input, scope);
}

/** `plugin`: the uploaded folder is an agent plugin, read as the agent-folder/4 folder it stands for (`agent-plugin.ts`). */
function compileFolder(input: CompileAgentFolderInput, scope?: FolderScope, plugin?: PluginFolderFacts): CompiledAgentFolder {
  const limits: AgentFolderLimits = { ...AGENT_FOLDER_LIMITS, ...input.limits };
  const diagnostics: AgentFolderDiagnostic[] = [];
  /** The folder's format: the uploaded folder's `format`, which a folder inside it shares. */
  let format: 1 | 2 = scope?.engineFacts?.format ?? 1;
  /** The folder is `agent-folder/3`: its plugins stand for v2 declarations (folder/v3.ts). */
  let v3 = scope?.engineFacts?.v3 === true;
  let v3Plugins: V3Plugins | undefined;
  const parsed = new Map<string, ParsedFile>();
  const report = (
    severity: AgentFolderDiagnostic["severity"],
    code: string,
    message: string,
    file?: string,
    path?: readonly PropertyKey[],
    options: ReportOptions = {},
  ) => {
    let at = options.at;
    if (!at && file && path) {
      const found = locate(parsed.get(file), path);
      at = options.key ? (found?.key ?? found?.value) : found?.value;
    }
    const fix = options.fix ?? (options.rename && file && path ? renameFix(parsed.get(file), path, options.rename) : undefined);
    diagnostics.push({
      severity,
      code,
      message,
      ...(file === undefined ? {} : { file }),
      ...(at === undefined ? {} : { line: at.line, column: at.column }),
      ...(options.pointer === undefined ? {} : { pointer: options.pointer }),
      ...(fix === undefined ? {} : { fix }),
    });
  };
  const error = (code: string, message: string, file?: string, path?: readonly PropertyKey[], options: ReportOptions = {}) =>
    report("error", code, message, file, path, options);

  // --- The entries ------------------------------------------------------------------------
  const entries = [...input.entries].sort((a, b) => compare(a.path, b.path));
  const byPath = new Map<string, AgentFolderEntry>();
  const folded = new Map<string, string>();
  let bytes = 0;
  for (const entry of entries) {
    const issue = pathIssue(entry.path);
    if (issue) {
      error("path_invalid", `The path ${JSON.stringify(entry.path.slice(0, 200))} ${issue}`, entry.path);
      continue;
    }
    if (byPath.has(entry.path)) {
      error("path_duplicate", "The folder lists this path twice", entry.path);
      continue;
    }
    const lower = entry.path.toLowerCase();
    const other = folded.get(lower);
    if (other !== undefined) {
      error("path_case", `This path and ${other} differ only in case, which some file systems cannot hold`, entry.path);
      continue;
    }
    if (!/^[0-9a-f]{64}$/.test(entry.sha256)) {
      error("path_invalid", "The file's sha256 is not 64 lowercase hex digits", entry.path);
      continue;
    }
    folded.set(lower, entry.path);
    byPath.set(entry.path, entry);
    bytes += entry.size;
  }
  if (entries.length > limits.files)
    error("limit_exceeded", `An agent folder holds at most ${limits.files} files; this one holds ${entries.length}`);
  if (bytes > limits.totalBytes)
    error("limit_exceeded", `An agent folder holds at most ${limits.totalBytes} bytes; this one holds ${bytes}`);

  const kinds = new Map<string, Kind>();
  for (const path of byPath.keys()) {
    const kind = classify(path);
    if ("kind" in kind) kinds.set(path, kind.kind);
    else error(kind.code, kind.error, path);
  }
  for (const [path, kind] of kinds) {
    const secret = secretFileOf(path);
    if (secret)
      report(
        "warning",
        "secret_file",
        `${secret}. ${KEPT_AS_SOURCE}${kind === "file" ? ", and files/ is copied to the Agent's disk" : ""}. A secret usually goes in a \${NAME} slot (in runtime.json, or a header in mcp.json), with its value set in the Agent's vault: leave this file out of the upload`,
        path,
      );
    else if (kind === "other" && isPolicyFile(path))
      report(
        "warning",
        "tool_policy_file",
        "This looks like a tool policy, and it is only kept with the source: tool policy is the Tenant's, for every agent, set with nylorun tenant tool-policy put <file> (PUT /v1/tenant/tool-policy)",
        path,
      );
    else if (kind === "other") report("note", "file_not_compiled", "Kept with the source; not part of the agent", path);
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  /** The files with CRLF line ends, noted once each. */
  const crlf = new Set<string>();
  /** The text of a file the compiler reads, or undefined after reporting why it has none. */
  const textOf = (path: string): string | undefined => {
    const entry = byPath.get(path);
    if (!entry) return undefined;
    if (entry.size > limits.textFileBytes) {
      error("limit_exceeded", `A Markdown or JSON file holds at most ${limits.textFileBytes} bytes; this one holds ${entry.size}`, path);
      return undefined;
    }
    const bytesOf = input.files.get(path);
    if (!bytesOf) {
      error("file_missing", "The compiler was not given this file's bytes", path);
      return undefined;
    }
    let text: string;
    try {
      text = decoder.decode(bytesOf).replace(/^﻿/, "");
    } catch {
      error("not_utf8", "The file is not UTF-8 text", path);
      return undefined;
    }
    // Read as LF, so nothing else changes: noted, with the fix.
    if (text.includes("\r\n") && !crlf.has(path)) {
      crlf.add(path);
      report("note", "crlf", "The file has CRLF line ends, read as LF. Fix: save it with LF line ends", path, undefined, { fix: { kind: "crlf", file: path } });
    }
    return text;
  };
  const readJson = (path: string): Record<string, unknown> | undefined => {
    const text = textOf(path);
    if (text === undefined) return undefined;
    const result = parseJson(text);
    if (!result.ok) {
      error("json_invalid", result.message, path, undefined, { at: result.at });
      return undefined;
    }
    parsed.set(path, { path, positions: result.positions });
    if (!isObject(result.value)) {
      error("json_invalid", "The file holds a JSON object", path, []);
      return undefined;
    }
    return result.value;
  };
  /** Whether runtime.json names a computer, read quietly before the runtime section is (v3). */
  const earlyComputer = (): boolean => {
    const bytes = input.files.get(RUNTIME_FILE);
    if (!bytes) return false;
    try {
      const value = JSON.parse(new TextDecoder().decode(bytes).replace(/^\uFEFF/, "")) as { kind?: unknown };
      return value?.kind === "virtual" || value?.kind === "pod";
    } catch {
      return false;
    }
  };
  const readMarkdown = (path: string) => {
    const text = textOf(path);
    if (text === undefined) return undefined;
    const result = parseMarkdown(text);
    if (!result.ok) {
      error("frontmatter_invalid", result.message, path, undefined, { at: result.at });
      return undefined;
    }
    parsed.set(path, { path, positions: result.positions });
    return result;
  };
  const warn = (code: string, message: string, file?: string, path?: readonly PropertyKey[], options: ReportOptions = {}) =>
    report("warning", code, message, file, path, options);
  const checkKeys = (file: string, value: Record<string, unknown>, known: readonly string[], path: readonly PropertyKey[] = []) => {
    for (const key of Object.keys(value))
      if (known.includes(key)) continue;
      else if (key === "approval") error("approval_removed", APPROVAL_REMOVED, file, [...path, key], { key: true });
      else error("unknown_key", unknownKeyMessage(key, known), file, [...path, key], { key: true, rename: known });
  };
  /**
   * `$schema` in a JSON file: accepted, and left out of the manifest. One that names the schema
   * of another kind of file, or a schema that is not ours, is a warning: the path gives the kind.
   */
  const checkSchemaUrl = (file: string, kind: keyof typeof SCHEMA_URLS | "schema", value: unknown, path: readonly PropertyKey[] = ["$schema"]) => {
    const urls: readonly string[] = kind === "schema" ? [] : SCHEMA_URLS[kind];
    if (typeof value === "string" && (urls.includes(value) || (kind === "schema" && /^https?:\/\/json-schema\.org\//.test(value)))) return;
    const names = { runtime: "runtime.json", tool: "a tool file (tools/<name>.json)", mcp: "mcp.json", flow: "flow.json", schema: "a JSON Schema" };
    const other = (Object.keys(SCHEMA_URLS) as (keyof typeof SCHEMA_URLS)[]).find((name) => typeof value === "string" && (SCHEMA_URLS[name] as readonly string[]).includes(value));
    const expected = kind === "schema" ? "a JSON Schema dialect, such as https://json-schema.org/draft/2020-12/schema" : urls.join(" or ");
    warn(
      "schema_url",
      other
        ? `$schema names the schema of ${names[other]}, and this is ${names[kind]}: is the file in the right place? It is read as ${names[kind]}`
        : `$schema ${show(value)} is not ${expected}: an editor may check this file against the wrong schema. It is read as ${names[kind]} either way`,
      file,
      path,
    );
  };
  /** The schema files already checked: one named twice is checked once. */
  const checkedSchemas = new Set<string>();
  /** Checks `schema` as JSON Schema and as the engine reads it; `path` is where it sits in `file`. */
  const checkSchema = (file: string, path: readonly PropertyKey[], schema: Record<string, unknown>, manifestPath?: readonly PropertyKey[]) => {
    if (path.length === 0) {
      if (checkedSchemas.has(file)) return;
      checkedSchemas.add(file);
    }
    if (schema.$schema !== undefined) checkSchemaUrl(file, "schema", schema.$schema, [...path, "$schema"]);
    for (const issue of jsonSchemaIssues(schema))
      report(issue.severity, issue.severity === "error" ? "json_schema_invalid" : "json_schema_keyword", issue.message, file, [...path, ...issue.path], {
        ...(issue.key ? { key: true } : {}),
        ...(issue.known ? { rename: issue.known } : {}),
        ...(manifestPath ? { pointer: pointerOf([...manifestPath, ...issue.path]) } : {}),
      });
  };
  /**
   * A literal header value that looks secret: any value of an authentication header, or a
   * token-shaped string in any header. A warning, never a refusal: the value is the author's
   * choice, and the warning says where it ends up.
   */
  const checkHeaderSecret = (file: string, path: readonly PropertyKey[], header: string, value: string) => {
    const shaped = TOKEN_SHAPES.find(([pattern]) => pattern.test(value))?.[1];
    if (!shaped && (!SECRET_HEADER.test(header) || value.trim() === "")) return;
    const slot = header.toLowerCase() === "authorization" ? '"Bearer ${NAME}"' : '"${NAME}"';
    warn(
      "secret_literal",
      `${header} holds ${shaped ? `what looks like ${shaped}` : "a literal value, not a ${NAME} slot"}. ${KEPT_AS_SOURCE}, and the value goes into the manifest as written. Fix: write ${slot} and set the value in the Agent's vault`,
      file,
      path,
    );
  };
  /** A trigger's cron and time zone, as the Runtime reads them when it is saved. */
  const checkSchedule = (file: string, path: readonly PropertyKey[], trigger: Record<string, unknown>) => {
    if (typeof trigger.schedule === "string") {
      const issue = cronScheduleIssue(trigger.schedule);
      if (issue) error("schedule_invalid", issue, file, [...path, "schedule"]);
    }
    if (typeof trigger.timezone === "string" && trigger.timezone !== "" && !isTimeZone(trigger.timezone)) {
      const close = suggestion(trigger.timezone, timeZoneNames());
      error(
        "timezone_invalid",
        `timezone ${show(trigger.timezone)} is not an IANA time zone, such as Asia/Kolkata or America/New_York.${close ? ` Did you mean '${close}'?` : ""} Without one, the schedule is in UTC`,
        file,
        [...path, "timezone"],
      );
    }
  };
  /** A JSON Schema a field names by path (`./x.json` from the root, `/x.json`), or inline. */
  const schemaAt = (file: string, field: readonly PropertyKey[], value: unknown, manifestPath?: readonly PropertyKey[]): Record<string, unknown> | undefined => {
    if (isObject(value)) {
      checkSchema(file, field, value, manifestPath);
      return value;
    }
    if (typeof value !== "string") {
      error("schema_invalid", "A schema is a JSON Schema object, or a path to a JSON Schema file", file, field);
      return undefined;
    }
    // `/x` in a folder inside another names a file of the uploaded folder (folder/nested.ts).
    if (scope && value.startsWith("/")) return scopedSchema(scope, value, (code, message) => error(code, message, file, field));
    // In a format 4 subagent file, `./x` is beside the file, under agents/; in its copy of the
    // library, it is the library file's, from the root (folder/subagent-files.ts).
    if (scope && scope.role !== "plugin" && scope.engineFacts?.v4 !== undefined)
      return scopedSchema(scope, file === AGENT_FILE ? `/agents/${value.replace(/^\.\//, "")}` : `/${value.replace(/^\.\//, "")}`, (code, message) => error(code, message, file, field));
    const target = value.startsWith("/") ? value.slice(1) : value.replace(/^\.\//, "");
    if (target.split("/").some((segment) => segment === ".." || segment === "")) {
      error("path_outside", `${value} leaves the folder: a path names a file inside it`, file, field);
      return undefined;
    }
    if (!byPath.has(target)) {
      error("schema_missing", `${value} is not a file in the folder`, file, field);
      return undefined;
    }
    if (kinds.get(target) !== "schema") {
      error("schema_invalid", `${value} is not a JSON Schema file: name it *.schema.json or keep it under schemas/`, file, field);
      return undefined;
    }
    const schema = readJson(target);
    if (schema) checkSchema(target, [], schema, manifestPath);
    return schema;
  };

  // --- AGENT.md ---------------------------------------------------------------------------
  if (!byPath.has(AGENT_FILE)) error("agent_missing", `An agent folder has an ${AGENT_FILE} at its root, with name and description in its frontmatter`);
  const agent = byPath.has(AGENT_FILE) ? readMarkdown(AGENT_FILE) : undefined;
  const front = agent?.data ?? {};
  let name: string | undefined;
  let description: string | undefined;
  const harness: Record<string, unknown> = {};
  const instructions: string[] = [];
  let metadata: Record<string, unknown> | undefined;
  const origins: [readonly PropertyKey[], Origin][] = [];
  /** agent-folder/4: the uploaded folder is format 4, or this is one of its subagent files. */
  const v4File = scope !== undefined && scope.role !== "plugin" && scope.engineFacts?.v4 !== undefined;
  let v4Root = false;
  /** What a format 4 subagent file, or root, keeps of what it inherits (folder/subagent-files.ts). */
  let narrowing: Narrowing | undefined;
  /** A format 4 root's frontmatter before it narrows itself: its library, which subagents inherit. */
  let libraryFront: Record<string, unknown> | undefined;
  let rootSecrets: RootSecrets | undefined;
  let libraryPlugins: V3Plugins["plugins"] | undefined;
  if (agent) {
    if (!agent.hasFrontmatter)
      error("frontmatter_missing", `${AGENT_FILE} opens with frontmatter between --- lines, with name and description`, AGENT_FILE, undefined, { at: { line: 1, column: 1 } });
    if (plugin) applyPluginFacts(front, plugin);
    v4Root = !scope && isFolderV4(front.format);
    if (v4Root || v4File) {
      if (v4Root) rootSecrets = rootSecretsOf(front);
      if (v4Root && [...kinds.values()].includes("flow")) {
        for (const key of ["tools", "disallowedTools"])
          if (front[key] !== undefined) {
            error("flow_refused", `${key} belongs to a model loop: a manifest driven by a flow has none, and each subagent narrows its own`, AGENT_FILE, [key], { key: true });
            delete front[key];
          }
      } else {
        if (v4Root && (front.tools !== undefined || front.disallowedTools !== undefined)) {
          libraryFront = JSON.parse(JSON.stringify(front)) as Record<string, unknown>;
          delete libraryFront.tools;
          delete libraryFront.disallowedTools;
        }
        const httpTools = [...kinds].filter(([, kind]) => kind === "tool").map(([path]) => path.slice("tools/".length, -".json".length));
        const plugins = v4File
          ? (scope!.engineFacts!.plugins ?? [])
          : Array.isArray(front.plugins)
            ? front.plugins.filter(isPluginName).map((name) => ({ name, tools: pluginTools(name) }))
            : [];
        narrowing = narrowFront(front, {
          role: v4File ? "subagent" : "root",
          httpTools,
          plugins,
          error: (code, message, path, options) => error(code, message, AGENT_FILE, path, options),
          note: (code, message, path, options) => report("note", code, message, AGENT_FILE, path, options),
        });
      }
    }
    checkKeys(AGENT_FILE, front, AGENT_KEYS);
    if (typeof front.name !== "string" || front.name === "")
      error("name_missing", "name is required: the agent manifest's name", AGENT_FILE, front.name === undefined ? undefined : ["name"]);
    else if (!isAgentManifestName(front.name))
      error("name_invalid", "name is 1-64 letters, digits, '.', '_' and '-', starting with a letter or digit", AGENT_FILE, ["name"]);
    // A subagent file goes by its name, whatever the file is called: the tool the model calls.
    else if (v4File && !/^[A-Za-z0-9_-]{1,64}$/.test(front.name))
      error("name_invalid", "name is the tool the model calls: 1-64 letters, digits, '_' and '-'", AGENT_FILE, ["name"]);
    else if (input.name !== undefined && front.name !== input.name)
      error(
        "name_mismatch",
        v4File ? `name is ${front.name}, and the file is agents/${input.name}.md: they must match` : `name is ${front.name}, and the folder is saved as ${input.name}: they must match`,
        AGENT_FILE,
        ["name"],
      );
    else name = front.name;
    if (typeof front.description !== "string" || front.description.trim() === "")
      error("description_missing", "description is required: what the agent does, in a sentence", AGENT_FILE, front.description === undefined ? undefined : ["description"]);
    else description = front.description.trim();
    if (!scope && (isFolderV3(front.format) || isFolderV4(front.format))) {
      v3 = true;
      format = 2;
    } else if (!scope && folderFormatOf(front.format) === undefined)
      error(
        "format_unsupported",
        `format ${JSON.stringify(front.format)} is not supported: this compiler builds ${AGENT_FOLDER_FORMATS.join(" and ")} (the default, ${AGENT_FOLDER_COMPILER})`,
        AGENT_FILE,
        ["format"],
      );
    else if (!scope) format = folderFormatOf(front.format)!;
    // agent-folder/3: the plugins stand for agent-folder/2's declarations.
    if (v3 && scope?.role !== "plugin") {
      const role = scope?.role === "subagent" ? "subagent" : "root";
      v3Plugins = v3Declarations(front, {
        error: (code, message, path, options) => error(code, message, AGENT_FILE, path, options),
        computer: scope?.engineFacts ? scope.engineFacts.computer : earlyComputer(),
        role,
        ...(scope?.engineFacts?.plugins === undefined ? {} : { parent: scope.engineFacts.plugins }),
      });
      // A format 4 root that narrows itself: its library, as it was before, is what subagents inherit.
      if (libraryFront)
        libraryPlugins = v3Declarations(libraryFront, { error: () => {}, computer: earlyComputer(), role: "root" })?.plugins;
      delete front.memory;
      delete front.loop;
      if (isObject(front.mcpServers)) {
        const { [RUNTIME_SERVER]: _runtime, ...rest } = front.mcpServers;
        if (Object.keys(rest).length > 0) front.mcpServers = rest;
        else delete front.mcpServers;
      }
      // A flow has no model loop, so nothing to declare: its stages declare their own.
      if (v3Plugins && ![...kinds.values()].includes("flow")) {
        const memory = plugin ? pluginMemory(v3Plugins.memory, plugin) : v3Plugins.memory;
        if (memory) front.memory = memory;
        if (v3Plugins.loop) front.loop = v3Plugins.loop;
        front.engine = v3Plugins.engine;
      } else delete front.engine;
    } else if (front.plugins !== undefined && scope?.role !== "plugin")
      error("v3_key", "plugins names the Runtime's plugins, a key of agent-folder/3. Fix: add format: agent-folder/3 to AGENT.md, or run nylorun migrate folder <dir> --to 3", AGENT_FILE, ["plugins"], { key: true });
    if (front.harness !== undefined) {
      if (HarnessIdSchema.safeParse(front.harness).success) harness.id = front.harness;
      else error("harness_invalid", "harness is the id of the harness that runs the loop, such as nylorun", AGENT_FILE, ["harness"]);
    }
    if (front.outputSchema !== undefined) {
      const schema = schemaAt(AGENT_FILE, ["outputSchema"], front.outputSchema, ["harness", "outputSchema"]);
      if (schema) harness.outputSchema = schema;
    }
    for (const key of ["memory", "loop"] as const) {
      if (front[key] === undefined) continue;
      if (isObject(front[key])) harness[key] = front[key];
      else error("value_invalid", `${key} is a map`, AGENT_FILE, [key]);
    }
    // loop is the harness's own settings, passed to it each turn. Ours reads the keys it knows,
    // so another key does nothing there: likely a typo, or meant for a custom harness.
    if (isObject(front.loop) && (front.harness === undefined || front.harness === DEFAULT_HARNESS))
      for (const key of Object.keys(front.loop))
        if (key in LOOP_TOOLS) {
          if (typeof front.loop[key] !== "boolean")
            error("value_invalid", `loop.${key} is true or false: true offers the agent ${LOOP_TOOLS[key]}`, AGENT_FILE, ["loop", key]);
        } else if (key === "compaction") checkCompaction(front.loop.compaction, error);
        else if (!NYLORUN_LOOP_KEYS.includes(key)) {
          const close = suggestion(key, NYLORUN_LOOP_KEYS);
          warn(
            "loop_key",
            `Unknown loop setting '${key}'.${close ? ` Did you mean '${close}'?` : ""} loop holds the harness's own settings, and the ${DEFAULT_HARNESS} harness reads ${NYLORUN_LOOP_KEYS.length === 0 ? "none yet" : NYLORUN_LOOP_KEYS.join(", ")}, so it is ignored`,
            AGENT_FILE,
            ["loop", key],
            { key: true },
          );
        }
    // The model the agent runs on (Host feature `agent-model`): `<provider>/<model>`.
    if (front.model !== undefined) {
      if (typeof front.model === "string" && agentModelChoice(front.model.trim()) !== undefined) harness.model = front.model.trim();
      else
        error(
          "value_invalid",
          `model is <provider>/<model>, such as anthropic/claude-sonnet-4-5: the provider's id (letters, digits, '.', '_' or '-'), a '/', then the model's id, at most ${AGENT_MODEL_MAX_CHARS} characters and no spaces${typeof front.model === "string" ? `, not ${JSON.stringify(front.model)}` : ""}`,
          AGENT_FILE,
          ["model"],
        );
    }
    // The model of each role a session may be opened with (Host feature `model-roles`).
    if (front.roles !== undefined) {
      if (!isObject(front.roles))
        error("value_invalid", "roles is a map from a role's name to its model, such as builder: anthropic/claude-sonnet-4-5", AGENT_FILE, ["roles"]);
      else {
        const roles: Record<string, string> = {};
        for (const [role, value] of Object.entries(front.roles)) {
          if (!AGENT_ROLE_PATTERN.test(role)) {
            error("value_invalid", `roles.${role}: a role is a lowercase letter, then up to 31 lowercase letters, digits and '-', such as builder`, AGENT_FILE, ["roles", role], { key: true });
            continue;
          }
          if (typeof value === "string" && agentModelChoice(value.trim()) !== undefined) roles[role] = value.trim();
          else
            error(
              "value_invalid",
              `roles.${role} is <provider>/<model>, such as anthropic/claude-sonnet-4-5, at most ${AGENT_MODEL_MAX_CHARS} characters and no spaces${typeof value === "string" ? `, not ${JSON.stringify(value)}` : ""}`,
              AGENT_FILE,
              ["roles", role],
            );
        }
        if (Object.keys(roles).length > 0) harness.roles = roles;
      }
    }
    if (front.metadata !== undefined) {
      if (isObject(front.metadata)) metadata = front.metadata;
      else error("value_invalid", "metadata is a map", AGENT_FILE, ["metadata"]);
    }
    const body = trimBlankLines(agent.body);
    if (body !== "") instructions.push(body);
    origins.push([["harness", "instructions"], { file: AGENT_FILE, path: [] }]);
    for (const key of ["memory", "loop", "model", "roles", "outputSchema"])
      origins.push([["harness", key], { file: AGENT_FILE, path: [key] }]);
    origins.push([["harness", "id"], { file: AGENT_FILE, path: ["harness"] }]);
  }
  // instructions/ in natural order: 2-style.md before 10-voice.md.
  for (const path of [...kinds].filter(([, kind]) => kind === "instructions").map(([path]) => path).sort(naturalCompare)) {
    const text = textOf(path);
    if (text === undefined) continue;
    const trimmed = trimBlankLines(text);
    if (trimmed !== "") instructions.push(trimmed);
  }
  if (instructions.length > 0) harness.instructions = instructions;
  // A flow has no instructions of its own: its stages do.
  else if (agent?.hasFrontmatter && ![...kinds.values()].includes("flow"))
    warn(
      "instructions_empty",
      `The agent has no instructions: ${AGENT_FILE}'s body is empty and instructions/ holds none, so the model gets the harness's own instructions only. Write them below the frontmatter`,
      AGENT_FILE,
      undefined,
      { at: { line: agent.bodyLine, column: 1 } },
    );

  // A subagent file outside agent-folder/4.
  if (!v4Root && !v4File)
    for (const [path, kind] of kinds)
      if (kind === "subagent_file" || kind === "subagent_flow") {
        const id = path.slice("agents/".length).replace(/(\.flow\.json|\.md)$/, "");
        error(
          "subagent_file",
          kind === "subagent_file"
            ? `agents/${id}.md is a subagent file, which agent-folder/4 reads. Fix: add format: agent-folder/4 to AGENT.md (nylorun migrate folder <dir> --to 4 moves every subagent folder to a file), or write it as agents/${id}/AGENT.md`
            : `${path} is a subagent's flow file, which agent-folder/4 reads. Fix: add format: agent-folder/4 to AGENT.md, or write it as agents/${id}/flow.json`,
          path,
        );
      }

  // --- runtime.json ----------------------------------------------------------------------
  let runtime: Record<string, unknown> | undefined;
  if (byPath.has(RUNTIME_FILE)) {
    const value = readJson(RUNTIME_FILE);
    if (value) {
      if ("$schema" in value) checkSchemaUrl(RUNTIME_FILE, "runtime", value.$schema);
      if ("extends" in value)
        error("not_supported", "resolve extends before uploading: nylorun apply and packFolder send runtime.json merged with the file it names", RUNTIME_FILE, ["extends"], { key: true });
      const { $schema: _, extends: __, ...rest } = value;
      // An agent plugin's Runtime Configuration: its harness and roles are AGENT.md's keys in format 4.
      if (plugin) {
        delete rest.harness;
        delete rest.roles;
      }
      runtime = rest;
      origins.push([["runtime"], { file: RUNTIME_FILE, path: [] }]);
      if (v3 && !scope && rest.selfWake !== undefined)
        error("v3_refused", "selfWake is a key of agent-folder/2: in agent-folder/3, nylorun-triggers sets a follow-up (in or at, session: this). Fix: run nylorun migrate folder <dir> --to 3", RUNTIME_FILE, ["selfWake"], { key: true });
      if (isObject(rest.triggers))
        for (const [id, trigger] of Object.entries(rest.triggers))
          if (isObject(trigger)) checkSchedule(RUNTIME_FILE, ["triggers", id], trigger);
    }
  }
  // --- engine: (agent-folder/2; folder/engine.ts) -------------------------------
  /** Whether the session's Agent has a computer: the uploaded folder's runtime kind. */
  const runtimeKind = isObject(runtime) && typeof runtime.kind === "string" ? runtime.kind : "none";
  const computer = scope?.engineFacts ? scope.engineFacts.computer : runtimeKind === "virtual" || runtimeKind === "pod";
  const role = scope?.role === "subagent" ? "subagent" : "root";
  let declared: { engine: HarnessEngine; sources: Partial<Record<EngineBlockName, string>> } | undefined;
  /** The engine text files a block's wording was read from. */
  const engineTexts = new Set<string>();
  if (agent && scope?.role !== "plugin") {
    const migrate = "add format: agent-folder/2 to AGENT.md, or run nylorun migrate folder <dir> --to 2, which writes the declarations that keep what the agent gets today";
    if (format === 1) {
      if (front.engine !== undefined)
        error("engine_format", `engine declares the engine features of an agent-folder/2 folder, and this folder is agent-folder/1, which gets them all by default. Fix: ${migrate}`, AGENT_FILE, ["engine"], {
          key: true,
        });
      if (isObject(front.memory) && front.memory.index !== undefined)
        error("engine_format", `memory.index is a key of agent-folder/2: an agent-folder/1 folder always pins its memory index. Fix: ${migrate}`, AGENT_FILE, ["memory", "index"], {
          key: true,
        });
    } else if ([...kinds.values()].includes("flow")) {
      if (front.engine !== undefined)
        error("flow_refused", "engine belongs to a model loop: set it in the AGENT.md of each subagent under agents/ that uses an engine feature", AGENT_FILE, ["engine"], { key: true });
    } else {
      declared = engineDeclarations(front.engine, {
        error: (code, message, path, options) => error(code, message, AGENT_FILE, path, options),
        computer,
        role,
        ...(scope?.engineFacts?.engine === undefined ? {} : { parent: scope.engineFacts.engine }),
        text: (path, at) => {
          if (kinds.get(path) !== "engine_text") {
            error("engine_text_missing", `${path} is not a file in the folder: write the block's wording there, in Markdown`, AGENT_FILE, at);
            return undefined;
          }
          const text = textOf(path);
          if (text === undefined) return undefined;
          engineTexts.add(path);
          const trimmed = trimBlankLines(text);
          if (trimmed === "") {
            error("engine_text_empty", `${path} is empty: write the block's wording, or leave engine.instructions out to keep the engine's`, path);
            return undefined;
          }
          return trimmed;
        },
      });
      if (declared && v3) {
        const network = isObject(runtime) && isObject(runtime.network) ? runtime.network : undefined;
        const hosts = Array.isArray(network?.allowedHosts) ? network.allowedHosts.filter((host): host is string => typeof host === "string") : undefined;
        declared = { ...declared, engine: { ...declared.engine, plugins: enginePlugins(v3Plugins?.plugins ?? [], hosts) } };
      }
      if (declared && !scope && computer && !v3 && (declared.engine.sandbox ?? []).length === 0)
        warn(
          "sandbox_undeclared",
          `The runtime has a computer (kind ${JSON.stringify(runtimeKind)}), and engine.sandbox names no sandbox tool, so the agent gets no shell or file tools and no sandbox note. Fix: engine: { sandbox: [bash, read, write, edit, grep, glob] } (any of them), or a runtime without a computer`,
          AGENT_FILE,
          front.engine === undefined ? undefined : ["engine"],
          front.engine === undefined ? { at: { line: 1, column: 1 } } : { key: true },
        );
      origins.push([["harness", "engine"], { file: AGENT_FILE, path: ["engine"] }]);
    }
  }
  for (const [path, kind] of kinds)
    if (kind === "engine_text" && !engineTexts.has(path) && !(declared && Object.values(declared.sources).includes(path)))
      report("note", "file_not_compiled", "Kept with the source; not part of the agent", path);
  /** What a folder inside this one knows of it (folder/nested.ts). */
  const engineFacts = (): EngineScopeFacts =>
    scope?.engineFacts ?? {
      format,
      computer,
      ...(format === 2 && declared ? { engine: declared.engine } : {}),
      ...(v3 ? { v3: true, plugins: libraryPlugins ?? v3Plugins?.plugins ?? [] } : {}),
      ...(v4Root ? { v4: rootSecrets ?? { skills: [], servers: [] } } : {}),
      memory: isObject(front.memory),
      selfWake: isObject(runtime) && runtime.selfWake === true,
    };
  const derivedSlots = new Map<string, { slot: Record<string, unknown>; file: string; path: readonly PropertyKey[]; url: string; at?: Position }>();
  /**
   * A slot for `credential`, derived when runtime.json does not declare it. `at` places it in a
   * file of a folder inside this one; in such a folder, the slot is the uploaded folder's.
   */
  const deriveSlot = (credential: string, type: "bearer" | "headers", url: string, file: string, path: readonly PropertyKey[], header?: string, at?: Position) => {
    if (scope) return scope.deriveSlot(credential, type, url, file, at ?? locate(parsed.get(file), path)?.value, header);
    const declared = isObject(runtime?.secrets) ? runtime.secrets[credential] : undefined;
    if (declared !== undefined) return;
    const existing = derivedSlots.get(credential);
    if (existing) {
      if (existing.url !== url || existing.slot.type !== type) {
        const first = existing.at ?? locate(parsed.get(existing.file), existing.path)?.value;
        error(
          "credential_urls",
          `${credential} is the credential of ${existing.url} (${existing.file}${first ? `:${first.line}` : ""}) and of ${url}: a slot is bound to one URL, so give each URL its own slot`,
          file,
          path,
          { at },
        );
      }
      return;
    }
    const slot: Record<string, unknown> = {
      type,
      url,
      required: true,
      ...(header ? { description: `Sets the ${header} header` } : {}),
    };
    derivedSlots.set(credential, { slot, file, path, url, ...(at === undefined ? {} : { at }) });
    report("info", "slot_derived", `A ${type} slot ${credential} is derived for ${url}`, file, path, { pointer: pointerOf(["runtime", "secrets", credential]), at });
  };
  // agents/, flow.json and plugins/ (folder/nested.ts): hooked in below.
  const parts = folderParts({
    scope,
    entries: byPath,
    files: input.files,
    kinds,
    front,
    agent,
    harness,
    origins,
    diagnostics,
    report,
    readJson,
    schemaAt,
    checkSchemaUrl,
    deriveSlot,
    suggest: suggestion,
    compile: compileAgentFolder,
    folderTextPaths,
    engineFacts,
  });

  // --- mcp.json --------------------------------------------------------------------------
  const servers: Record<string, Record<string, unknown>> = {};
  let mcpRead = false;
  if (byPath.has(MCP_FILE)) {
    const value = readJson(MCP_FILE);
    if (value) {
      mcpRead = true;
      checkKeys(MCP_FILE, value, MCP_KEYS);
      if (value.$schema !== undefined) checkSchemaUrl(MCP_FILE, "mcp", value.$schema);
      const listed = value.mcpServers;
      if (!isObject(listed)) error("mcp_invalid", "mcp.json holds mcpServers: a map of server names to servers", MCP_FILE, listed === undefined ? [] : ["mcpServers"]);
      else
        for (const [key, server] of Object.entries(listed)) {
          const at = ["mcpServers", key];
          if (!DELEGATE_NAME_PATTERN.test(key)) {
            error("mcp_invalid", `MCP server name '${key}' may use only letters, digits, _ and -, up to 64 characters`, MCP_FILE, at, { key: true });
            continue;
          }
          if (!isObject(server)) {
            error("mcp_invalid", "An MCP server is a map with type, url and headers", MCP_FILE, at);
            continue;
          }
          checkKeys(MCP_FILE, server, SERVER_KEYS, at);
          const type = server.type;
          if (type === undefined) {
            error("mcp_type", "type is required: streamable-http or sse (a server with no type is a stdio server, and the Runtime runs remote MCP servers only)", MCP_FILE, at, { key: true });
            continue;
          }
          if (type === "http") {
            error("mcp_type", 'type "http" is Claude Code\'s name; Agent Plugins writes "streamable-http". Fix: change it to "streamable-http"', MCP_FILE, [...at, "type"]);
            continue;
          }
          if (type === "stdio" || type === "ws") {
            error("mcp_type", `type ${type} is not served: the Runtime runs remote MCP servers only (streamable-http or sse)`, MCP_FILE, [...at, "type"]);
            continue;
          }
          if (type !== "streamable-http" && type !== "sse") {
            error("mcp_type", "type is streamable-http or sse", MCP_FILE, [...at, "type"]);
            continue;
          }
          if (typeof server.url !== "string" || server.url === "") {
            error("mcp_invalid", "url is required: the server's own URL", MCP_FILE, server.url === undefined ? at : [...at, "url"]);
            continue;
          }
          if (server.url.includes("${")) {
            error("credential_placement", "${…} names a credential in a header only: a URL is not secret", MCP_FILE, [...at, "url"]);
            continue;
          }
          const headers: Record<string, string> = {};
          let credential: { name: string; header: string; type: "bearer" | "headers"; path: PropertyKey[] } | undefined;
          let headersValid = true;
          if (server.headers !== undefined && !isObject(server.headers)) {
            error("mcp_invalid", "headers is a map of header names to strings", MCP_FILE, [...at, "headers"]);
            headersValid = false;
          }
          for (const [header, raw] of Object.entries(isObject(server.headers) ? server.headers : {})) {
            const path = [...at, "headers", header];
            if (typeof raw !== "string") {
              error("mcp_invalid", "A header's value is a string", MCP_FILE, path);
              headersValid = false;
              continue;
            }
            if (!raw.includes("${")) {
              checkHeaderSecret(MCP_FILE, path, header, raw);
              headers[header] = raw;
              continue;
            }
            const placeholder = /^(Bearer )?\$\{([^}]*)\}$/.exec(raw);
            const named = placeholder?.[2];
            if (!placeholder || named === undefined || raw.indexOf("${") !== raw.lastIndexOf("${")) {
              error("credential_placement", "A header names a credential as its whole value, ${NAME}, or as Bearer ${NAME}", MCP_FILE, path);
              headersValid = false;
              continue;
            }
            if (named.includes(":-") || named.includes(":")) {
              error("credential_default", `\${${named}} has a default: a secret has none, and its value goes to the Agent's vault`, MCP_FILE, path);
              headersValid = false;
              continue;
            }
            if (!TOOL_SECRET_NAME_PATTERN.test(named)) {
              error("credential_name", "A credential's name is 1-64 letters, digits, '.', '_' and '-'", MCP_FILE, path);
              headersValid = false;
              continue;
            }
            if (credential) {
              error("credential_twice", `This server already names ${credential.name} in ${credential.header}: a server authenticates with one credential, in one header`, MCP_FILE, path);
              headersValid = false;
              continue;
            }
            const bearer = placeholder[1] !== undefined;
            if (bearer && header.toLowerCase() !== "authorization") {
              error("credential_placement", "Bearer ${NAME} goes in the Authorization header; another header takes ${NAME} alone", MCP_FILE, path);
              headersValid = false;
              continue;
            }
            credential = { name: named, header, type: bearer ? "bearer" : "headers", path };
          }
          if (!headersValid) continue;
          if (credential) deriveSlot(credential.name, credential.type, server.url, MCP_FILE, credential.path, credential.type === "headers" ? credential.header : undefined);
          servers[key] = {
            name: key,
            type,
            url: server.url,
            ...(Object.keys(headers).length === 0 ? {} : { headers }),
            ...(credential ? { credential: credential.name } : {}),
          };
          origins.push([["harness", "mcpServers", key], { file: MCP_FILE, path: at }]);
          if (credential) origins.push([["harness", "mcpServers", key, "credential"], { file: MCP_FILE, path: credential.path }]);
        }
    }
  }
  parts.mergeServers(servers);
  if (front.mcpServers !== undefined) {
    if (!isObject(front.mcpServers)) error("value_invalid", "mcpServers is a map of server names to this agent's settings", AGENT_FILE, ["mcpServers"]);
    else
      for (const [key, settings] of Object.entries(front.mcpServers)) {
        const at = ["mcpServers", key];
        if (!servers[key]) {
          if (byPath.has(MCP_FILE) && !mcpRead) continue;
          const close = suggestion(key, Object.keys(servers));
          error("server_unknown", `No MCP server ${key} is declared in mcp.json.${close ? ` Did you mean '${close}'?` : ""}`, AGENT_FILE, at, { key: true });
          continue;
        }
        if (!isObject(settings)) {
          error("value_invalid", "A server's settings are a map: deferred and tools", AGENT_FILE, at);
          continue;
        }
        // A plugin's server takes its credential here (folder/plugins.ts).
        const fromPlugin = parts.serverCredential(servers, key, settings, at);
        checkKeys(AGENT_FILE, settings, fromPlugin ? PLUGIN_SERVER_SETTING_KEYS : SERVER_SETTING_KEYS, at);
        if ("credential" in settings && !fromPlugin) continue;
        // A tool's settings pass to the manifest as they are, so approval is refused here.
        if (isObject(settings.tools))
          for (const [tool, toolSettings] of Object.entries(settings.tools))
            if (isObject(toolSettings) && "approval" in toolSettings)
              error("approval_removed", APPROVAL_REMOVED, AGENT_FILE, [...at, "tools", tool, "approval"], { key: true });
        for (const setting of SERVER_SETTING_KEYS)
          if (settings[setting] !== undefined) {
            servers[key]![setting] = settings[setting];
            origins.push([["harness", "mcpServers", key, setting], { file: AGENT_FILE, path: [...at, setting] }]);
          }
      }
  }
  if (v3 && servers[RUNTIME_SERVER] !== undefined)
    error("server_reserved", `${RUNTIME_SERVER} is the Runtime's own server, which its plugins share: name this server differently`, MCP_FILE, ["mcpServers", RUNTIME_SERVER], { key: true });
  if (Object.keys(servers).length > 0) harness.mcpServers = servers;

  // --- skills/ ---------------------------------------------------------------------------
  /**
   * The fix-it for a `SKILL.md`'s `secrets`: moved to `AGENT.md`'s skills block, as `migrate
   * folder` writes it. Only the root agent's skills get secrets, and only a list of slot names
   * moves, into an `AGENT.md` with frontmatter that lists none for the skill, or lists them all.
   */
  const movedSecrets = (file: string, skill: string, secrets: unknown): { fix?: AgentFolderFix } => {
    if (scope || !agent?.hasFrontmatter) return {};
    if (!Array.isArray(secrets) || !secrets.every((item): item is string => typeof item === "string" && ENVIRONMENT_NAME_PATTERN.test(item))) return {};
    if (front.skills !== undefined && !isObject(front.skills)) return {};
    const settings = isObject(front.skills) ? front.skills[skill] : undefined;
    if (settings !== undefined && !isObject(settings)) return {};
    const listed = settings?.secrets;
    if (listed !== undefined && !(Array.isArray(listed) && secrets.every((item) => listed.includes(item)))) return {};
    return { fix: { kind: "move_skill_secrets", file, skill, secrets: [...new Set(secrets)] } };
  };
  const skills: Record<string, Record<string, unknown>> = {};
  const skillFolders = new Map<string, string[]>();
  for (const [path, kind] of kinds)
    if (kind === "skill") {
      const folder = path.split("/")[1]!;
      skillFolders.set(folder, [...(skillFolders.get(folder) ?? []), path]);
    }
  for (const [folder, paths] of skillFolders) {
    const entryPath = `skills/${folder}/${SKILL_ENTRY}`;
    if (!byPath.has(entryPath)) {
      error("skill_invalid", `skills/${folder}/ has no ${SKILL_ENTRY}`, `skills/${folder}/${SKILL_ENTRY}`);
      continue;
    }
    const markdown = readMarkdown(entryPath);
    if (!markdown) continue;
    const data = markdown.data;
    let valid = true;
    for (const key of Object.keys(data)) {
      if (key === "secrets") {
        error(
          "skill_secrets",
          `secrets is not an Agent Skills key: which secrets a skill gets is the agent's choice. Fix: move it to ${AGENT_FILE}'s skills block, as skills: { ${folder}: { secrets: [...] } }`,
          entryPath,
          ["secrets"],
          { key: true, ...movedSecrets(entryPath, folder, data.secrets) },
        );
        valid = false;
      } else if (!SKILL_KEYS.includes(key)) {
        error("unknown_key", unknownKeyMessage(key, SKILL_KEYS), entryPath, [key], { key: true, rename: SKILL_KEYS });
        valid = false;
      }
    }
    const skillName = typeof data.name === "string" ? data.name.trim() : "";
    const skillDescription = typeof data.description === "string" ? data.description.trim() : "";
    if (!SKILL_NAME.test(skillName) || skillName.length > 64) {
      error("skill_invalid", "name is required: 1-64 lowercase letters, digits and single hyphens", entryPath, data.name === undefined ? undefined : ["name"]);
      valid = false;
    } else if (skillName !== folder) {
      error("skill_invalid", `name is ${skillName}, and the skill's folder is ${folder}: they must match`, entryPath, ["name"]);
      valid = false;
    }
    if (skillDescription === "" || skillDescription.length > 1024) {
      error("skill_invalid", "description is required, at most 1024 characters", entryPath, data.description === undefined ? undefined : ["description"]);
      valid = false;
    }
    const personOnly = data["disable-model-invocation"];
    if (personOnly !== undefined && typeof personOnly !== "boolean") {
      error("skill_invalid", "disable-model-invocation is true or false: true keeps the skill from the model until a person starts it", entryPath, ["disable-model-invocation"]);
      valid = false;
    }
    const files: Record<string, string> = {};
    for (const path of paths.sort(compare)) {
      const relative = path.slice(`skills/${folder}/`.length);
      const issue = skillFilePathIssue(relative);
      if (issue) {
        error("path_invalid", `A skill's file path ${issue}`, path);
        valid = false;
        continue;
      }
      files[relative] = `sha256:${byPath.get(path)!.sha256}`;
    }
    if (!valid) continue;
    skills[skillName] = { name: skillName, description: skillDescription, files, ...(personOnly === true ? { disableModelInvocation: true } : {}) };
    origins.push([["harness", "skills", skillName], { file: entryPath, path: [] }]);
  }
  parts.mergeSkills(skills);
  if (front.skills !== undefined) {
    if (!isObject(front.skills)) error("value_invalid", "skills is a map of skill names to this agent's settings for them", AGENT_FILE, ["skills"]);
    else
      for (const [key, settings] of Object.entries(front.skills)) {
        const at = ["skills", key];
        if (!skills[key]) {
          if (skillFolders.has(key)) continue;
          const close = suggestion(key, [...skillFolders.keys()]);
          error("skill_unknown", `No skill ${key} is in skills/.${close ? ` Did you mean '${close}'?` : ""}`, AGENT_FILE, at, { key: true });
          continue;
        }
        if (!isObject(settings)) {
          error("value_invalid", "A skill's settings are a map: secrets", AGENT_FILE, at);
          continue;
        }
        checkKeys(AGENT_FILE, settings, ["secrets"], at);
        const secrets = settings.secrets;
        if (secrets === undefined) continue;
        if (!Array.isArray(secrets) || !secrets.every((item) => typeof item === "string" && ENVIRONMENT_NAME_PATTERN.test(item))) {
          error("value_invalid", "secrets is a list of secret slot names, each an environment variable name", AGENT_FILE, [...at, "secrets"]);
          continue;
        }
        if (secrets.length > 0) skills[key]!.secrets = [...new Set(secrets as string[])].sort();
        origins.push([["harness", "skills", key, "secrets"], { file: AGENT_FILE, path: [...at, "secrets"] }]);
      }
  }
  if (v3 && v3Plugins)
    for (const name of pluginSkillNames(v3Plugins.plugins))
      if (skills[name] !== undefined)
        error("skill_reserved", `${name} is the skill of a plugin this folder declares: name the folder's skill differently`, `skills/${name}/SKILL.md`);
  if (Object.keys(skills).length > 0) harness.skills = skills;

  // --- tools/ ----------------------------------------------------------------------------
  const tools: Record<string, unknown>[] = [];
  for (const path of [...kinds].filter(([, kind]) => kind === "tool").map(([path]) => path)) {
    const toolName = path.slice("tools/".length, -".json".length);
    if (!DELEGATE_NAME_PATTERN.test(toolName)) {
      error("tool_invalid", `A tool's name comes from its file name: '${toolName}' may use only letters, digits, _ and -, up to 64 characters`, path);
      continue;
    }
    const value = readJson(path);
    if (!value) continue;
    if ("name" in value) {
      error("tool_invalid", "A tool file takes no name: its file name is the tool's name", path, ["name"], { key: true });
      continue;
    }
    if ("agent" in value) {
      error("tool_invalid", `A tool file declares an HTTP tool: an agent used as a tool is a folder, agents/${toolName}/, with its AGENT.md`, path, ["agent"], { key: true });
      continue;
    }
    if ("$schema" in value) checkSchemaUrl(path, "tool", value.$schema);
    checkKeys(path, value, [...TOOL_KEYS, "$schema"]);
    if (!isObject(value.http)) {
      error("tool_invalid", "A tool file declares an HTTP tool: http with its url", path, value.http === undefined ? [] : ["http"]);
      continue;
    }
    const tool: Record<string, unknown> = { name: toolName };
    const at = ["harness", "tools", tools.length];
    if (value.description !== undefined) tool.description = value.description;
    const input = value.inputSchema === undefined ? undefined : schemaAt(path, ["inputSchema"], value.inputSchema, [...at, "inputSchema"]);
    if (value.inputSchema === undefined) error("tool_invalid", "inputSchema is required: the JSON Schema of the tool's input", path, []);
    if (input) tool.inputSchema = input;
    if (value.outputSchema !== undefined) {
      const output = schemaAt(path, ["outputSchema"], value.outputSchema, [...at, "outputSchema"]);
      if (output) tool.outputSchema = output;
    }
    tool.http = value.http;
    const credential = value.http.credential;
    if (typeof credential === "string" && typeof value.http.url === "string")
      deriveSlot(credential, "bearer", value.http.url, path, ["http", "credential"]);
    origins.push([["harness", "tools", tools.length], { file: path, path: [] }]);
    tools.push(tool);
  }
  if (tools.length > 0) harness.tools = tools;
  // agent-folder/4: what a subagent file, or the root, keeps of the library.
  if (narrowing)
    narrowParts(harness, narrowing, {
      role: v4File ? "subagent" : "root",
      secrets: scope?.engineFacts?.v4 ?? { skills: [], servers: [] },
      error: (code, message, path, options) => error(code, message, AGENT_FILE, path, options),
    });

  // --- triggers/ -------------------------------------------------------------------------
  const triggers: Record<string, unknown> = {};
  /** Where each trigger's body (its prompt) starts. */
  const bodyLines = new Map<string, number>();
  for (const path of [...kinds].filter(([, kind]) => kind === "trigger").map(([path]) => path)) {
    const id = path.slice("triggers/".length, -".md".length);
    const markdown = readMarkdown(path);
    if (!markdown) continue;
    if (!markdown.hasFrontmatter) {
      error("frontmatter_missing", "A trigger opens with frontmatter: schedule, at or webhook, and session", path, undefined, { at: { line: 1, column: 1 } });
      continue;
    }
    checkKeys(path, markdown.data, TRIGGER_KEYS);
    checkSchedule(path, [], markdown.data);
    bodyLines.set(path, markdown.bodyLine);
    const trigger = { ...markdown.data, prompt: trimBlankLines(markdown.body) };
    if (isObject(runtime?.triggers) && id in runtime.triggers) {
      error("trigger_twice", `Trigger ${id} is declared in runtime.json and in ${path}: keep one`, path);
      continue;
    }
    triggers[id] = trigger;
    origins.push([["runtime", "triggers", id], { file: path, path: [] }]);
  }

  // --- files/ ----------------------------------------------------------------------------
  const seeded: Record<string, string> = {};
  for (const [path, kind] of kinds) if (kind === "file") seeded[path.slice("files/".length)] = `sha256:${byPath.get(path)!.sha256}`;

  // --- agents/, flow.json and plugins/ (folder/nested.ts) ----------------------------------
  if (!parts.compose()) return finish(v3 ? 3 : format, diagnostics);

  // --- The engine blocks the agent gets (agent-folder/2) ------------------------------------
  if (declared && harness.kind !== "workflow") {
    const facts = engineFacts();
    const loop = isObject(harness.loop) && (harness.id === undefined || harness.id === DEFAULT_HARNESS) ? harness.loop : {};
    const memory = isObject(harness.memory) ? harness.memory : undefined;
    const names = engineBlocksOf(
      {
        engine: declared.engine,
        ...(Array.isArray(harness.tools) ? { tools: harness.tools as never } : {}),
        ...(isObject(harness.skills) ? { skills: harness.skills as never } : {}),
        ...(isObject(harness.mcpServers) ? { mcpServers: harness.mcpServers as never } : {}),
      },
      {
        computer,
        selfWake: facts.selfWake,
        ...(role === "root"
          ? memory
            ? { memory: { root: true, ...(memory.access === "read_only" ? { access: "read_only" as const } : {}), index: memory.index !== false } }
            : {}
          : facts.memory
            ? { memory: { root: false } }
            : {}),
        plan: role === "root" && loop.plan === true,
        connections: role === "root" && loop.connections === true,
        triggers: role === "root" && declared.engine.triggers === true,
        ask: role === "root" && loop.ask === true,
      },
    );
    for (const name of unusedInstructions(declared.engine, names))
      warn(
        "engine_text_unused",
        `engine.instructions.${name} replaces the wording of the ${name} block, and the agent does not get that block, so the text is never read`,
        AGENT_FILE,
        ["engine", "instructions", name],
        { key: true },
      );
    harness.engine = compiledEngine(declared.engine, names, declared.sources);
  }

  // --- The runtime section -----------------------------------------------------------------
  const needsRuntime = derivedSlots.size > 0 || Object.keys(triggers).length > 0 || Object.keys(seeded).length > 0;
  if (!runtime && needsRuntime) runtime = { kind: "none" };
  if (runtime) {
    if (derivedSlots.size > 0) {
      const declared = isObject(runtime.secrets) ? runtime.secrets : {};
      runtime.secrets = { ...declared, ...Object.fromEntries([...derivedSlots].map(([key, { slot }]) => [key, slot])) };
      for (const [key, derived] of derivedSlots) origins.push([["runtime", "secrets", key], { file: derived.file, path: derived.path }]);
    }
    if (Object.keys(triggers).length > 0) runtime.triggers = { ...(isObject(runtime.triggers) ? runtime.triggers : {}), ...triggers };
    if (Object.keys(seeded).length > 0) {
      runtime.files = [...(Array.isArray(runtime.files) ? runtime.files : []), { path: WORKSPACE, files: seeded }];
      origins.push([["runtime", "files"], { file: byPath.has(RUNTIME_FILE) ? RUNTIME_FILE : "files/", path: ["files"] }]);
    }
  }

  // --- Every field checked as the Runtime checks the manifest ------------------------------
  if (diagnostics.some((item) => item.severity === "error") || name === undefined || description === undefined)
    return finish(v3 ? 3 : format, diagnostics);
  const document = {
    manifestSchemaVersion: AGENT_MANIFEST_V8_SCHEMA_VERSION,
    name,
    description,
    ...(metadata === undefined ? {} : { metadata }),
    harness,
    ...(runtime === undefined ? {} : { runtime }),
  };
  origins.push([["name"], { file: AGENT_FILE, path: ["name"] }], [["description"], { file: AGENT_FILE, path: ["description"] }], [["metadata"], { file: AGENT_FILE, path: ["metadata"] }]);
  /** The file and field a manifest path came from, by the longest recorded origin. */
  const fromOrigins: Where = (path) => {
    const origin = originOf(origins, path);
    return origin ? { file: origin.file, path: [...origin.origin.path, ...path.slice(origin.prefix)] } : undefined;
  };
  // Triggers from triggers/ are checked against their own schema first, with the file's lines.
  for (const [id, trigger] of Object.entries(triggers)) {
    const file = `triggers/${id}.md`;
    const result = TriggerSchema.safeParse(trigger);
    if (result.success) continue;
    for (const issue of result.error.issues) {
      // The prompt is the file's body, which has no key to point at.
      if (issue.path[0] === "prompt")
        error(
          "prompt_empty",
          "The trigger's body is its prompt, and it is empty: write what the agent is asked each time the trigger fires",
          file,
          undefined,
          { at: { line: bodyLines.get(file) ?? 1, column: 1 }, pointer: pointerOf(["runtime", "triggers", id, "prompt"]) },
        );
      else place(issue, ["runtime", "triggers", id], (path) => ({ file, path: path.slice(3) }));
    }
  }
  const checked = AgentManifestV8Schema.safeParse(document);
  if (!checked.success) {
    for (const issue of checked.error.issues) {
      if (issue.path[0] === "runtime" && issue.path[1] === "triggers" && typeof issue.path[2] === "string" && issue.path[2] in triggers) continue;
      place(issue, [], fromOrigins);
    }
    return finish(v3 ? 3 : format, diagnostics);
  }
  if (diagnostics.some((item) => item.severity === "error")) return finish(v3 ? 3 : format, diagnostics);
  const manifest = checked.data as AgentManifestV8;

  // --- What the Runtime checks at save, where it needs no Tenant ---------------------------
  const hasRuntimeFile = byPath.has(RUNTIME_FILE);
  // The harness and runtime sections against each other, at the field that asks. A nested
  // folder has no runtime section of its own: the root checks the whole manifest it embeds.
  for (const gap of scope ? [] : sectionGapsAt(manifest)) {
    let at = fromOrigins(gap.path);
    let fix = "";
    if (gap.path[1] === "id")
      fix = gap.message.includes("runtime.image")
        ? ': add "image" to runtime.json'
        : `: ${hasRuntimeFile ? 'set "kind": "pod" and the harness\'s "image" in runtime.json' : 'add runtime.json with "kind": "pod" and the harness\'s "image"'}, or leave harness out to run ${DEFAULT_HARNESS}`;
    else if (gap.path[1] === "skills" && gap.path.length === 2) {
      // What to change is the runtime's kind; with no runtime.json, the skill asks for it.
      const skill = [...kinds].find(([, kind]) => kind === "skill")?.[0];
      at = hasRuntimeFile ? { file: RUNTIME_FILE, path: ["kind"] } : skill ? { file: `skills/${skill.split("/")[1]}/${SKILL_ENTRY}`, path: [] } : at;
      fix = hasRuntimeFile ? ': set "kind" to "virtual" or "pod" in runtime.json' : ': add runtime.json with "kind": "virtual" (or "pod")';
    }
    error("manifest_inconsistent", `${gap.message}${fix ? `. Fix${fix}` : ""}`, at?.file, at?.path, { pointer: pointerOf(gap.path) });
  }
  // The runtime's kind against what the folder asks of it: a sandbox, or a pod's disk.
  const section = manifest.runtime;
  if (section && section.kind !== "pod")
    for (const field of section.kind === "none" ? SANDBOX_FIELDS : POD_FIELDS) {
      const value = section[field];
      if (value === undefined || (Array.isArray(value) && value.length === 0 && section.kind !== "none")) continue;
      const seededFrom = field === "files" ? [...kinds].find(([, kind]) => kind === "file")?.[0] : undefined;
      if (seededFrom) {
        error(
          "runtime_kind",
          `files/ is copied to the Agent's disk under ${WORKSPACE} when a pod's disk is made or reset, and the runtime's kind is ${show(section.kind)}${hasRuntimeFile ? "" : " (the folder has no runtime.json)"}. Fix: ${hasRuntimeFile ? 'set "kind": "pod" in runtime.json' : 'add runtime.json with "kind": "pod"'}`,
          seededFrom,
          undefined,
          { pointer: "/runtime/files" },
        );
        continue;
      }
      error(
        "runtime_kind",
        section.kind === "none"
          ? `${field} is for an Agent with a sandbox: kind "none" has none. Fix: set "kind" to "virtual" or "pod"`
          : `${field} ${POD_ONLY[field as (typeof POD_FIELDS)[number]]}`,
        RUNTIME_FILE,
        [field],
        { key: true, pointer: pointerOf(["runtime", field]) },
      );
    }
  if (diagnostics.some((item) => item.severity === "error")) return finish(v3 ? 3 : format, diagnostics);
  return finish(v3 ? 3 : format, diagnostics, manifest);

  /** A schema issue in the compiler's words, at the file and field that wrote it. */
  function place(issue: z.core.$ZodIssue, base: readonly PropertyKey[], where: Where) {
    const full = [...base, ...issue.path];
    // A value that fits none of a union's forms: the issues of the form it comes closest to.
    if (issue.code === "invalid_union") {
      const closest = [...issue.errors].sort((a, b) => a.length - b.length)[0];
      if (closest && closest.length > 0) {
        for (const inner of closest) place(inner, full, where);
        return;
      }
    }
    const at = where(full);
    const value = valueAt(document, full);
    // A missing field whose name a typo'd key is close to: the unknown key's error names it.
    const parent = valueAt(document, full.slice(0, -1));
    const last = String(full.at(-1));
    if (value === undefined && isObject(parent) && Object.keys(parent).some((key) => key !== last && suggestion(key, [last]) === last)) return;
    if (issue.code === "invalid_union" && issue.errors.length === 0) {
      // A discriminated union's tag fits none of its forms: name the tags it takes.
      const tags = discriminatorValues(full);
      if (tags.length > 0) {
        error("schema_invalid", issueMessage({ ...issue, code: "invalid_value", values: tags } as z.core.$ZodIssue, (at ? at.path : full).map(String).join("."), value), at?.file, at?.path, {
          pointer: pointerOf(full),
        });
        return;
      }
    }
    if (issue.code === "unrecognized_keys") {
      const known = knownKeys(full);
      for (const key of issue.keys)
        error("unknown_key", known.length ? unknownKeyMessage(key, known) : `Unknown key '${key}'`, at?.file, at ? [...at.path, key] : undefined, {
          key: true,
          rename: known,
          pointer: pointerOf([...full, key]),
        });
      return;
    }
    // The field as the file names it, or as the manifest does when no file holds it.
    const field = (at ? at.path : full).map(String).join(".");
    error("schema_invalid", issueMessage(issue, field, value), at?.file, at?.path, { pointer: pointerOf(full) });
  }
}

/** The tags a discriminated union at `path` of the manifest takes, such as a slot's `type`s. */
function discriminatorValues(path: readonly PropertyKey[]): string[] {
  if (path.length === 0) return [];
  let schema: unknown = AgentManifestV8Schema;
  for (const part of path.slice(0, -1)) {
    schema = descend(schema, part);
    if (!schema) return [];
  }
  const def = defOf(unwrap(schema));
  if (def?.type !== "union") return [];
  const tags: string[] = [];
  for (const option of def.options as unknown[]) {
    const tag = defOf(unwrap(shapeOf(option)?.[String(path.at(-1))]));
    if (tag?.type === "literal") tags.push(...(tag.values as unknown[]).filter((item): item is string => typeof item === "string"));
  }
  return tags;
}

/** Where a manifest path came from: its file, and the path in that file. */
type Where = (path: readonly PropertyKey[]) => { file: string; path: readonly PropertyKey[] } | undefined;

/** Why a runtime field needs kind `pod`, as the Runtime says it. */
const POD_ONLY: Readonly<Record<(typeof POD_FIELDS)[number], string>> = {
  image: 'is for kind "pod": a virtual Agent runs no images',
  storage: 'is for kind "pod": a virtual Agent has no volume',
  setup: 'is for kind "pod": it runs when a pod\'s disk is made or reset',
  files: 'is for kind "pod": they are copied when a pod\'s disk is made or reset',
};

/** A few fields' meaning, for "x is required". */
const FIELD_HINTS: Readonly<Record<string, string>> = {
  session: 'a session id, or "new" for a new session each run',
};

/** The value at `path` in `root`, or undefined. */
function valueAt(root: unknown, path: readonly PropertyKey[]): unknown {
  let value = root;
  for (const part of path) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<PropertyKey, unknown>)[part];
  }
  return value;
}

const TYPE_TEXT: Readonly<Record<string, string>> = {
  string: "a string",
  number: "a number",
  int: "a whole number",
  boolean: "true or false",
  object: "a map",
  record: "a map",
  array: "a list",
  null: "null",
};

/** What a value is, as a person names it. */
function valueText(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "object") return "a map";
  if (typeof value === "string") return `the string ${show(value)}`;
  return String(value);
}

const orList = (items: readonly string[]) => (items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`);

/**
 * A schema issue as the compiler says it: the field, what it takes and, for a value close to an
 * allowed one, a "did you mean". A message a schema wrote itself is kept, after the field.
 */
function issueMessage(issue: z.core.$ZodIssue, field: string, value: unknown): string {
  const named = field === "" ? "The manifest" : field;
  if (issue.code === "invalid_value") {
    const allowed = orList(issue.values.map((item) => show(item)));
    if (value === undefined) return `${named} is required: ${allowed}`;
    const close = typeof value === "string" ? suggestion(value, issue.values.filter((item): item is string => typeof item === "string")) : undefined;
    return `${named} is ${allowed}, not ${show(value)}${close ? `. Did you mean '${close}'?` : ""}`;
  }
  const last = field.split(".").at(-1) ?? "";
  // zod's own wording starts so; a schema's own message does not, and may name the field itself.
  if (!/^(?:Invalid|Too (?:small|big)|Unrecognized)/.test(issue.message))
    return field === "" || issue.message.startsWith(`${last} `) ? issue.message : `${field}: ${issue.message}`;
  switch (issue.code) {
    case "invalid_type": {
      const expected = TYPE_TEXT[issue.expected] ?? `a ${issue.expected}`;
      return value === undefined ? `${named} is required: ${FIELD_HINTS[last] ?? expected}` : `${named} is ${expected}, not ${valueText(value)}`;
    }
    case "too_small":
    case "too_big": {
      const bound = Number(issue.code === "too_small" ? issue.minimum : issue.maximum);
      const most = issue.code === "too_small" ? "at least" : "at most";
      if (issue.origin === "string")
        return bound === 1 && issue.code === "too_small" ? `${named} is empty: write a value` : `${named} is ${most} ${bound} characters`;
      if (issue.origin === "array" || issue.origin === "set") return `${named} holds ${most} ${bound} item${bound === 1 ? "" : "s"}`;
      return `${named} is ${issue.inclusive === false ? (issue.code === "too_small" ? "above" : "below") : most} ${bound}${value === undefined ? "" : `, not ${valueText(value)}`}`;
    }
    case "invalid_format":
      return issue.format === "regex" && "pattern" in issue
        ? `${named} ${show(value)} does not have the form ${String(issue.pattern)}`
        : `${named} ${show(value)} is not a valid ${issue.format}`;
    case "not_multiple_of":
      return `${named} is a multiple of ${String(issue.divisor)}`;
    case "invalid_key":
    case "invalid_element": {
      const inner = issue.issues[0]?.message;
      return inner && !/^(?:Invalid|Too (?:small|big))/.test(inner) ? `${named}: ${inner}` : `${named} has a key that is not valid`;
    }
    default:
      return `${named} does not fit any form it can take`;
  }
}

function finish(format: 1 | 2 | 3, diagnostics: AgentFolderDiagnostic[], manifest?: AgentManifestV8): CompiledAgentFolder {
  const order = { error: 0, warning: 1, info: 2, note: 3 } as const;
  const sorted = [...diagnostics].sort(
    (a, b) =>
      order[a.severity] - order[b.severity] ||
      compare(a.file ?? "", b.file ?? "") ||
      (a.line ?? 0) - (b.line ?? 0) ||
      (a.column ?? 0) - (b.column ?? 0),
  );
  return { ...(manifest === undefined ? {} : { manifest }), diagnostics: sorted, compiler: AGENT_FOLDER_FORMATS[format - 1]! };
}

/** The closest recorded position for `path` in `file`: the field, else its nearest parent. */
function locate(file: ParsedFile | undefined, path: readonly PropertyKey[]): Located | undefined {
  if (!file) return undefined;
  for (let length = path.length; length >= 0; length--) {
    const found = file.positions.get(pointerOf(path.slice(0, length)));
    if (found) return found;
  }
  return undefined;
}

/**
 * The fix-it for the unknown key at `path` of `file`: renamed to the one of `known` closest to it.
 * None with two as close, with that key already beside it, or with no position for the key.
 */
function renameFix(file: ParsedFile | undefined, path: readonly PropertyKey[], known: readonly string[]): AgentFolderFix | undefined {
  const from = path.at(-1);
  const at = file?.positions.get(pointerOf(path))?.key;
  if (!file || !at || typeof from !== "string") return undefined;
  const [to, ...others] = suggestions(from, known);
  if (to === undefined || others.length > 0 || to === from || file.positions.has(pointerOf([...path.slice(0, -1), to]))) return undefined;
  return { kind: "rename_key", file: file.path, line: at.line, column: at.column, from, to };
}

/** The origin recorded for the longest prefix of a manifest path. */
function originOf(origins: readonly [readonly PropertyKey[], Origin][], path: readonly PropertyKey[]): { file: string; origin: Origin; prefix: number } | undefined {
  let best: { file: string; origin: Origin; prefix: number } | undefined;
  for (const [prefix, origin] of origins) {
    if (prefix.length > path.length || (best && prefix.length <= best.prefix)) continue;
    if (prefix.every((part, index) => String(part) === String(path[index]))) best = { file: origin.file, origin, prefix: prefix.length };
  }
  return best;
}

/** The keys an object at `path` of `value` holds, for a "did you mean". */
function knownKeys(path: readonly PropertyKey[]): string[] {
  let schema: unknown = AgentManifestV8Schema;
  for (const part of path) {
    schema = descend(schema, part);
    if (!schema) return [];
  }
  const shape = shapeOf(schema);
  return shape ? Object.keys(shape) : [];
}

type AnySchema = { _zod?: { def?: Record<string, unknown> } };

function defOf(schema: unknown): Record<string, unknown> | undefined {
  return (schema as AnySchema)?._zod?.def;
}

function unwrap(schema: unknown): unknown {
  for (let depth = 0; depth < 20; depth++) {
    const def = defOf(schema);
    if (!def) return schema;
    if (def.type === "optional" || def.type === "nullable" || def.type === "default" || def.type === "readonly" || def.type === "catch")
      schema = def.innerType;
    else if (def.type === "pipe") schema = def.in;
    else if (def.type === "lazy") schema = (def.getter as () => unknown)();
    else return schema;
  }
  return schema;
}

function shapeOf(schema: unknown): Record<string, unknown> | undefined {
  const def = defOf(unwrap(schema));
  return def?.type === "object" ? (def.shape as Record<string, unknown>) : undefined;
}

function descend(schema: unknown, part: PropertyKey): unknown {
  const inner = unwrap(schema);
  const def = defOf(inner);
  if (!def) return undefined;
  if (def.type === "object") return (def.shape as Record<string, unknown>)[String(part)];
  if (def.type === "array") return def.element;
  if (def.type === "record") return def.valueType;
  if (def.type === "union")
    for (const option of def.options as unknown[]) {
      const found = descend(option, part);
      if (found) return found;
    }
  return undefined;
}

/** `text` without its leading and trailing blank lines; nothing else is touched. */
function trimBlankLines(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
  while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
  return lines.join("\n");
}

/**
 * Checks `loop.compaction`: a map of `threshold` and `keepTokens`, positive whole numbers
 * of tokens, and `roles`, a map from a role's name to the same two. The harness also ignores a
 * value it cannot use, so a folder that passes here never changes how its sessions compact by
 * accident.
 */
function checkCompaction(
  value: unknown,
  error: (code: string, message: string, file?: string, path?: readonly PropertyKey[]) => void,
): void {
  const at = (...path: PropertyKey[]): PropertyKey[] => ["loop", "compaction", ...path];
  const settings = (from: unknown, path: PropertyKey[], roles: boolean) => {
    if (!isObject(from)) {
      error("value_invalid", `${path.join(".")} is a map of ${COMPACTION_KEYS.join(" and ")}${roles ? ", and roles" : ""}`, AGENT_FILE, path);
      return;
    }
    for (const [key, setting] of Object.entries(from)) {
      if (roles && key === "roles") continue;
      if (!COMPACTION_KEYS.includes(key))
        error("unknown_key", `Unknown compaction setting '${key}': ${path.join(".")} takes ${COMPACTION_KEYS.join(", ")}${roles ? " and roles" : ""}`, AGENT_FILE, [...path, key]);
      else if (typeof setting !== "number" || !Number.isInteger(setting) || setting <= 0)
        error("value_invalid", `${path.join(".")}.${key} is a positive whole number of tokens`, AGENT_FILE, [...path, key]);
    }
  };
  settings(value, at(), true);
  if (!isObject(value) || value.roles === undefined) return;
  if (!isObject(value.roles)) {
    error("value_invalid", "loop.compaction.roles is a map from a role's name to its threshold and keepTokens", AGENT_FILE, at("roles"));
    return;
  }
  for (const [role, entry] of Object.entries(value.roles)) settings(entry, at("roles", role), false);
}
