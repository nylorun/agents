/**
 * An agent folder, as a session runs it: read from disk and compiled when the session opens, and
 * pinned in the session's log, so a later edit changes only later sessions.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { ToolRuleSchema, type AgentManifest, type ToolRule } from "@nylorun/core/contracts";
import { delegatesOf, loopManifestOf } from "@nylorun/core/define";
import { AgentEnvironmentSchema, ENVIRONMENT_FILE, compileAgentFolder, type AgentEnvironment } from "@nylorun/core/folder";
import { canonical } from "../../server/src/shared/canonical.js";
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

/** Adds `rule` to the agent's folder, for its later sessions. */
export function addRule(folder: string, rule: ToolRule): void {
  const path = join(folder, POLICY_FILE);
  const policy = policyOf(existsSync(path) ? readFileSync(path, "utf8") : undefined);
  writeFileSync(path, `${JSON.stringify({ ...policy, rules: [...policy.rules, rule] }, null, 2)}\n`);
}

/** Never read as part of an agent: another program's files, and keys. */
const SKIPPED = new Set([".git", "node_modules", ".nylorun", ".DS_Store"]);

function read(folder: string): Map<string, Buffer> {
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

/** The agent folders under `project`: itself, else those in its `agents/`, else those right in it. */
export function agentFolders(project: string): Map<string, string> {
  if (existsSync(join(project, "AGENT.md"))) return new Map([[basename(resolve(project)), resolve(project)]]);
  for (const parent of [join(project, "agents"), project]) {
    if (!existsSync(parent)) continue;
    const found = readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(parent, entry.name, "AGENT.md")))
      .map((entry): [string, string] => [entry.name, resolve(parent, entry.name)]);
    if (found.length > 0) return new Map(found);
  }
  return new Map();
}

/** The agent in `folder`; every problem of the folder is one error. */
export async function loadAgent(folder: string, files?: Files): Promise<LocalAgent> {
  if (!existsSync(join(folder, "AGENT.md"))) throw new LocalError(404, `${folder} is not an agent folder: it has no AGENT.md`);
  const content = read(folder);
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
  const environment = AgentEnvironmentSchema.parse(JSON.parse(content.get(ENVIRONMENT_FILE)!.toString("utf8")));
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
    version: sha256(canonical([manifest, environment, headers])).slice(0, 12),
  };
}

/** Every agent of the tree: the root, then its subagents. */
export const treeOf = (manifest: AgentManifest): { agentId?: string; path: string; manifest: AgentManifest }[] => [
  { path: manifest.id, manifest },
  ...delegatesOf(manifest).map(({ manifest: child }) => ({ agentId: child.id, path: `${manifest.id}/${child.id}`, manifest: child })),
];
