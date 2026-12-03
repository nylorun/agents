import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  checkAgentPluginManifest,
  checkAgentPluginMcp,
  stdioMcpRefusal,
  type AgentPluginIssue,
  type McpServerManifest,
} from "@nylorun/core/define";
import { hashFolder, loadSkillsFromDirectory, type LoadedSkill } from "../skills/load.js";

export interface PluginDiagnostic {
  readonly severity: "info" | "warning";
  readonly code: string;
  readonly message: string;
  readonly path?: string;
}

export class PluginError extends Error {
  readonly code: string;
  readonly diagnostics: readonly PluginDiagnostic[];

  constructor(
    code: string,
    message: string,
    diagnostics: readonly PluginDiagnostic[] = []
  ) {
    super(message);
    this.name = "PluginError";
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

export interface LoadedPlugin {
  readonly root: string;
  readonly name: string;
  readonly version?: string;
  readonly description?: string;
  readonly skills: Readonly<Record<string, LoadedSkill>>;
  readonly mcpServers: Readonly<Record<string, McpServerManifest>>;
  /**
   * When the plugin holds files beyond its plugin.json, servers and skills: all its
   * files but secret-shaped ones, by path, as `sha256:<hex>`, mounted read-only in the sandbox at
   * `/plugins/<name>@<hash>/`; `fileSources` says where to read each one's bytes.
   */
  readonly files?: Readonly<Record<string, string>>;
  readonly fileSources?: LoadedSkill["sources"];
  readonly diagnostics: readonly PluginDiagnostic[];
}

/**
 * A plugin file a manifest already carries: its plugin.json, servers and skills. Anything else, its
 * `agents/*.md` among them, is a package file: Agent Plugins brings skills and MCP servers only.
 */
const carried = (path: string) => path === "plugin.json" || path === "mcp.json" || path.startsWith("skills/");
const isSecretShaped = (base: string) => base === ".env" || base.startsWith(".env.") || base.endsWith(".pem") || base.endsWith(".key");

/** The plugin's files to mount, when it holds any a manifest doesn't carry. */
function pluginFiles(root: string, diagnostics: PluginDiagnostic[]): Pick<LoadedPlugin, "files" | "fileSources"> {
  const hashed = hashFolder(root, diagnostics as never, { boundary: root, codePrefix: "plugin" });
  const paths = Object.keys(hashed.files)
    .filter((path) => !isSecretShaped(path.split("/").at(-1)!))
    .sort();
  if (!paths.some((path) => !carried(path))) return {};
  const files = Object.fromEntries(paths.map((path) => [path, hashed.files[path]!]));
  const hashes = new Set(Object.values(files));
  const fileSources = Object.fromEntries(Object.entries(hashed.sources).filter(([hash]) => hashes.has(hash)));
  return { files, fileSources };
}

/**
 * An Agent Plugin package, read as Agent Plugins 1.0.0 says (`checkAgentPluginManifest` and
 * `checkAgentPluginMcp` of `@nylorun/core/define`, which the agent folder compiler applies too).
 * Only `plugin.json` rejects a plugin (`PluginError`): one that is not valid JSON, has no `$schema`
 * or another one, an invalid `name`, or a field of the wrong type. A skill or MCP server that is
 * not valid, or that Nylorun does not run, is skipped with a warning, and an `mcp.json` that is not
 * the 1.0.0 format leaves the plugin without servers, with a warning.
 */
export function loadPlugin(directory: string): LoadedPlugin {
  const root = resolveRoot(directory);
  const manifestPath = join(root, "plugin.json");
  const manifestReal = realInside(root, manifestPath);
  if (!manifestReal || !existsSync(manifestReal) || !statSync(manifestReal).isFile())
    throw new PluginError(
      "plugin.manifest-missing",
      `plugin.json must be a file inside ${root}`,
      [{ severity: "warning", code: "plugin.manifest-missing", message: "plugin.json is missing or escapes the package root", path: manifestPath }]
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestReal, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new PluginError("plugin.manifest-invalid", "plugin.json is not valid JSON");
  }
  const checked = checkAgentPluginManifest(parsed);
  const diagnostics: PluginDiagnostic[] = checked.issues
    .filter((issue) => issue.severity !== "error")
    .map((issue) => diagnosticOf(issue, manifestPath));
  const rejected = checked.issues.find((issue) => issue.severity === "error");
  if (rejected || !checked.plugin) {
    const code = `plugin.${rejected?.code ?? "manifest-invalid"}`;
    throw new PluginError(code, rejected?.message ?? "plugin.json is not a valid Agent Plugins manifest", diagnostics);
  }
  const skills = loadSkills(root, diagnostics);
  const mcpServers = loadMcp(root, diagnostics);
  const mounted = pluginFiles(root, diagnostics);
  return {
    root,
    ...mounted,
    ...checked.plugin,
    skills,
    mcpServers,
    diagnostics,
  };
}

/** An Agent Plugins issue as the loader reports it: `plugin.<code>`, at the file it is about. */
function diagnosticOf(issue: AgentPluginIssue, path: string, prefix = "plugin"): PluginDiagnostic {
  return {
    severity: issue.severity === "info" ? "info" : "warning",
    code: `${prefix}.${issue.code}`,
    message: issue.message,
    path,
  };
}

function resolveRoot(directory: string): string {
  const resolved = resolve(directory);
  if (!existsSync(resolved))
    throw new PluginError("plugin.missing", `Plugin directory does not exist: ${directory}`);
  const real = realpathSync(resolved);
  if (!statSync(real).isDirectory())
    throw new PluginError("plugin.missing", `Plugin path is not a directory: ${directory}`);
  return real;
}

function loadSkills(
  root: string,
  diagnostics: PluginDiagnostic[]
): Readonly<Record<string, LoadedSkill>> {
  const location = join(root, "skills");
  if (!existsSync(location)) return {};
  const real = realInside(root, location);
  if (!real || !statSync(real).isDirectory()) {
    diagnostics.push({
      severity: "warning",
      code: "plugin.skills-invalid",
      message: "skills/ is not a directory inside the package",
      path: location,
    });
    return {};
  }
  return loadSkillsFromDirectory(real, diagnostics as never, {
    boundary: root,
    codePrefix: "plugin",
  });
}

/**
 * The plugin's `mcp.json`, the only place its MCP servers are read from (§7.2.2). Every problem
 * is a warning: the file's disables the plugin's servers, a server's skips that server.
 */
function loadMcp(
  root: string,
  diagnostics: PluginDiagnostic[]
): Readonly<Record<string, McpServerManifest>> {
  const location = join(root, "mcp.json");
  if (!existsSync(location)) return {};
  const real = realInside(root, location);
  if (!real || !statSync(real).isFile()) {
    diagnostics.push({
      severity: "warning",
      code: "plugin.mcp-invalid",
      message: "mcp.json is not a file inside the package: the plugin's MCP servers are not loaded",
      path: location,
    });
    return {};
  }
  const checked = checkAgentPluginMcp(readFileSync(real, "utf8"));
  diagnostics.push(...checked.issues.map((issue) => diagnosticOf(issue, location)));
  return checked.servers;
}

/**
 * The remote MCP servers of an `mcp.json` in the Agent Plugins format (`$schema` and
 * `mcpServers`) that a `harness.manifest.json` names, checked as a plugin's are
 * (`checkAgentPluginMcp`). A file that cannot be read is a `<prefix>.mcp-invalid` diagnostic and
 * no servers; an invalid server is skipped with a diagnostic; a stdio server throws, since the
 * manifest's author declared it for this agent.
 */
export function loadMcpServers(
  location: string,
  diagnostics: PluginDiagnostic[],
  options: {
    readonly boundary?: string;
    readonly codePrefix?: string;
  } = {}
): Readonly<Record<string, McpServerManifest>> {
  const prefix = options.codePrefix ?? "plugin";
  const boundary = options.boundary ?? dirname(resolve(location));
  const real = realInside(boundary, location);
  if (!real || !statSync(real).isFile()) {
    diagnostics.push({
      severity: "warning",
      code: `${prefix}.mcp-invalid`,
      message: `${basename(location)} is not a file inside the package`,
      path: location,
    });
    return {};
  }
  const checked = checkAgentPluginMcp(readFileSync(real, "utf8"));
  const issues: PluginDiagnostic[] = [];
  for (const issue of checked.issues) {
    if (issue.transport === "stdio")
      throw new PluginError(`${prefix}.mcp-stdio`, stdioMcpRefusal(issue.path[1] ?? "(unnamed)"), [...diagnostics, ...issues]);
    // The caveats of a plugin's servers; a harness.manifest.json's mcp.json is read as before.
    if (issue.code === "mcp-sse-deprecated" || issue.code === "mcp-header-literal") continue;
    issues.push(diagnosticOf(issue, location, prefix));
  }
  diagnostics.push(...issues);
  return checked.servers;
}

function realInside(root: string, candidate: string): string | undefined {
  if (!existsSync(candidate)) return undefined;
  try {
    const real = realpathSync(candidate);
    // Both sides real: a package under a symlinked directory (macOS's /var → /private/var) is inside itself.
    return isInside(realpathSync(root), real) ? real : undefined;
  } catch {
    return undefined;
  }
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}
