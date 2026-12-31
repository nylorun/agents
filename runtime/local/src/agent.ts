/**
 * An agent folder, as a session runs it: read from disk and compiled when the session opens, and
 * pinned in the session's log, so a later edit changes only later sessions.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { z } from "zod";
import { ToolRuleSchema, type AgentManifest, type ToolRule } from "@nylorun/core/contracts";
import { delegatesOf, loopManifestOf } from "@nylorun/core/define";
import { AgentEnvironmentSchema, ENVIRONMENT_FILE, compileAgentFolder, type AgentEnvironment } from "@nylorun/core/folder";
import { canonical } from "../../shared/src/canonical.js";
import { sha256, type Files } from "./files.js";
import { LocalError } from "./settings.js";

export interface LocalAgent {
  readonly name: string;
  readonly description?: string;
  /** The model AGENT.md names, as `<provider>/<model>`. */
  readonly model?: string;
  /** What the harness runs. */
  readonly manifest: AgentManifest;
  readonly environment: AgentEnvironment;
  /** The headers of each MCP server, by URL, as mcp.json writes them: `${NAME}` stands for a key. */
  readonly headers: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Which tool calls run, ask a person or are refused: `tool-policy.json`. */
  readonly rules: readonly ToolRule[];
  /** The secrets its computer and its tools use, and who asks for each. */
  readonly secrets: readonly SecretUse[];
  /** Changes with anything the agent runs. Its rules are not part of it. */
  readonly version: string;
}

/** The agent's rules for its tool calls, in the format of a Tenant's tool policy. */
const POLICY_FILE = "tool-policy.json";
const PolicySchema = z.strictObject({ $schema: z.string().optional(), rules: z.array(ToolRuleSchema) });

function policyOf(text: string | undefined): z.infer<typeof PolicySchema> {
  if (text === undefined) return { rules: [] };
  try {
    return PolicySchema.parse(JSON.parse(text));
  } catch (error) {
    throw new LocalError(400, `${POLICY_FILE}: ${error instanceof z.ZodError ? z.prettifyError(error) : "This is not JSON"}`);
  }
}

export interface SecretUse {
  readonly secret: string;
  readonly hosts: readonly string[];
  readonly description?: string;
  readonly plugin?: string;
  /** Commands on the computer use it. The others are headers of an MCP server. */
  readonly onComputer: boolean;
}

/** The secrets a folder's files name: environment.json's, those its plugins declare, and those in the headers of an mcp.json. */
export function secretsOf(files: ReadonlyMap<string, Buffer>): SecretUse[] {
  const found = new Map<string, SecretUse>();
  const add = (use: SecretUse) => {
    const before = found.get(use.secret);
    found.set(use.secret, before ? { ...use, ...before, hosts: [...new Set([...before.hosts, ...use.hosts])], onComputer: before.onComputer || use.onComputer } : use);
  };
  for (const [path, bytes] of files) {
    const file = basename(path);
    if (file !== ENVIRONMENT_FILE && file !== "plugin.json" && file !== "mcp.json") continue;
    const plugin = /^plugins\/([^/]+)\//.exec(path)?.[1];
    const by = plugin ? { plugin } : {};
    let json: any;
    try {
      json = JSON.parse(bytes.toString("utf8"));
    } catch {
      continue;
    }
    const declared = file === "mcp.json" ? [] : file === "plugin.json" ? json?.extensions?.["com.nylorun"]?.credentials : path === file ? json?.credentials : [];
    for (const { name, hosts, description } of Array.isArray(declared) ? declared : [])
      if (typeof name === "string" && Array.isArray(hosts) && hosts.length > 0) add({ secret: name, hosts, ...(description ? { description } : {}), ...by, onComputer: true });
    if (file === "mcp.json")
      for (const { url, headers } of Object.values((json?.mcpServers ?? {}) as Record<string, { url?: string; headers?: Record<string, string> }>))
        for (const [, name] of Object.values(headers ?? {}).join(" ").matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g))
          if (url && URL.canParse(url)) add({ secret: name!, hosts: [new URL(url).hostname], ...by, onComputer: false });
  }
  return [...found.values()];
}

/** Adds `rule` to the agent's folder, for its later sessions. */
export function addRule(folder: string, rule: ToolRule): void {
  const path = join(folder, POLICY_FILE);
  const policy = policyOf(existsSync(path) ? readFileSync(path, "utf8") : undefined);
  writeFileSync(path, `${JSON.stringify({ ...policy, rules: [...policy.rules, rule] }, null, 2)}\n`);
}

/** Never read as part of an agent: another program's files, and keys. */
const SKIPPED = new Set([".git", "node_modules", ".nylorun", ".DS_Store"]);

export function readFolder(folder: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (SKIPPED.has(entry.name) || entry.name === ".env" || entry.name.startsWith(".env.")) continue;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.set(relative(folder, path).split(sep).join("/"), readFileSync(path));
    }
  };
  walk(folder);
  return files;
}

/** The agent in `folder`; every problem of the folder is one error. */
export async function loadAgent(folder: string, files?: Files): Promise<LocalAgent> {
  if (!existsSync(join(folder, "AGENT.md"))) throw new LocalError(404, `${folder} is not an agent folder: it has no AGENT.md`);
  const content = readFolder(folder);
  // An agent without the file runs in the small default computer.
  if (!content.has(ENVIRONMENT_FILE)) content.set(ENVIRONMENT_FILE, Buffer.from("{}"));
  const { manifest, diagnostics } = compileAgentFolder({
    entries: [...content].map(([path, bytes]) => ({ path, size: bytes.length, sha256: sha256(bytes) })),
    files: content,
  });
  const problems = diagnostics.filter(({ severity }) => severity === "error");
  if (!manifest || problems.length > 0)
    throw new LocalError(400, problems.map(({ file, line, message }) => `${file ?? "AGENT.md"}${line ? `:${line}` : ""}: ${message}`).join("\n"));
  const { harness } = manifest;
  const needs = [
    ...("memory" in harness && harness.memory ? ["memory"] : []),
    ...("programmaticTools" in harness && harness.programmaticTools ? ["programmaticTools"] : []),
    ...(manifest.runtime?.triggers ? ["triggers"] : []),
  ];
  if (needs.length > 0) throw new LocalError(400, `${manifest.name} uses ${needs.join(" and ")}, which the local Runtime does not run`);
  const rules = policyOf(content.get(POLICY_FILE)?.toString("utf8")).rules;
  if (files) await Promise.all([...content.values()].map((bytes) => files.define(sha256(bytes), bytes)));
  const declared = AgentEnvironmentSchema.parse(JSON.parse(content.get(ENVIRONMENT_FILE)!.toString("utf8")));
  const secrets = secretsOf(content);
  // The skills of a plugin run on the computer, so it gets the secrets the plugin declares.
  const credentials = secrets.filter(({ onComputer }) => onComputer).map(({ secret, hosts, description }) => ({ name: secret, hosts: [...hosts], ...(description ? { description } : {}) }));
  const environment = credentials.length > 0 ? { ...declared, credentials } : declared;
  const headers = Object.fromEntries(
    [...content]
      .filter(([path]) => basename(path) === "mcp.json")
      .flatMap(([, bytes]) => Object.values((JSON.parse(bytes.toString("utf8")) as { mcpServers?: Record<string, { url?: string; headers?: Record<string, string> }> }).mcpServers ?? {}))
      .flatMap(({ url, headers }) => (url && headers ? [[url, headers]] : [])),
  );
  return {
    name: manifest.name,
    ...(manifest.description === undefined ? {} : { description: manifest.description }),
    ...("model" in harness && typeof harness.model === "string" ? { model: harness.model } : {}),
    manifest: loopManifestOf(manifest) as AgentManifest,
    environment,
    headers,
    rules,
    secrets,
    version: sha256(canonical([manifest, environment, headers])).slice(0, 12),
  };
}

/** Every agent of the tree: the root, then its subagents. */
export const treeOf = (manifest: AgentManifest): { agentId?: string; path: string; manifest: AgentManifest }[] => [
  { path: manifest.id, manifest },
  ...delegatesOf(manifest).map(({ manifest: child }) => ({ agentId: child.id, path: `${manifest.id}/${child.id}`, manifest: child })),
];
