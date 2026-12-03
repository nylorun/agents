/**
 * Agent Plugins 1.0.0 (https://agent-plugins.org): what a plugin's `plugin.json` and `mcp.json`
 * must hold, and what a reader does when they do not. Both of Nylorun's readers of a plugin apply
 * these checks, so they agree: the SDK's loader (`.plugin()` and `harness.manifest.json` plugins of
 * `@nylorun/agents`) and the agent folder compiler (`plugins/<name>/`). Each check is pure: it
 * takes what was read and returns what to load and every issue, and the reader reports the issues
 * in its own way.
 *
 * - `plugin.json` is the only part that can reject a plugin (§5): it is a JSON object whose
 *   `$schema` is the 1.0.0 plugin schema, with a valid `name` (§5.5) and fields of the right types
 *   (§5.3, §5.4). An unknown field is reported and ignored (§5.2), and so is a non-object
 *   `extensions`; each extension namespace is ignored without reading its value (§8.1).
 * - `mcp.json` (§7.2): a file that is not a JSON object of `$schema` (the 1.0.0 MCP schema) and
 *   `mcpServers` disables the plugin's MCP servers, and the rest of the plugin loads (§7.2.2).
 *   Each server is checked on its own: an invalid entry, or a transport Nylorun does not run
 *   (`stdio`), is skipped with the reason, and the other servers load. `streamable-http` and the
 *   deprecated `sse` load. A URL and headers are used as written: Agent Plugins expands no
 *   placeholder in them (§7.2.1, §9.2).
 */
import { HEADER_NAME_PATTERN, LOOPBACK_HOSTS } from "../contracts.js";
import type { McpServerManifest } from "../types/manifest.js";
import { DELEGATE_NAME_PATTERN } from "./delegate.js";

/** The `$schema` of an Agent Plugins 1.0.0 `plugin.json`. */
export const AGENT_PLUGINS_PLUGIN_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
/** The `$schema` of an Agent Plugins 1.0.0 `mcp.json`. */
export const AGENT_PLUGINS_MCP_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
/** The top-level fields of `plugin.json` (§5.2): its schema is closed. */
export const AGENT_PLUGIN_MANIFEST_KEYS: readonly string[] = [
  "$schema",
  "name",
  "version",
  "description",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "extensions",
];
const AUTHOR_KEYS: readonly string[] = ["name", "email", "url"];
const STRING_FIELDS = ["version", "description", "homepage", "repository", "license"] as const;
const REMOTE_KEYS: readonly string[] = ["type", "url", "headers"];

/**
 * What a reader reports. `error` rejects the plugin (only `plugin.json` has them); `warning` is a
 * part ignored or skipped, or a server loaded with a caveat; `info` is something ignored by design.
 *
 * - `manifest-invalid`, `schema-missing`, `schema-unsupported`, `name-invalid`: the plugin is rejected.
 * - `unknown-field`, `extensions-ignored`, `extension-ignored`: a `plugin.json` field is ignored.
 * - `mcp-invalid`: the plugin's MCP servers are disabled.
 * - `mcp-server-skipped`: one server is skipped. `mcp-sse-deprecated`, `mcp-header-literal`: it loads.
 */
export type AgentPluginIssueCode =
  | "manifest-invalid"
  | "schema-missing"
  | "schema-unsupported"
  | "name-invalid"
  | "unknown-field"
  | "extensions-ignored"
  | "extension-ignored"
  | "mcp-invalid"
  | "mcp-server-skipped"
  | "mcp-sse-deprecated"
  | "mcp-header-literal";

export interface AgentPluginIssue {
  readonly severity: "error" | "warning" | "info";
  readonly code: AgentPluginIssueCode;
  readonly message: string;
  /** The field of the JSON file it is about, from the file's root (`["mcpServers", "github", "url"]`). */
  readonly path: readonly string[];
  /** It is about the key at `path`, not its value. */
  readonly key?: boolean;
  /** For a server skipped for its transport: the `type` it declares, such as `stdio`. */
  readonly transport?: string;
}

/** A valid `plugin.json`: what a reader labels the plugin's parts with. */
export interface AgentPluginIdentity {
  readonly name: string;
  readonly version?: string;
  readonly description?: string;
}

/**
 * `plugin.json`, parsed: the plugin's identity, or none when an `error` issue rejects the plugin.
 * Every issue is returned, so a reader can report them all.
 */
export function checkAgentPluginManifest(value: unknown): {
  readonly plugin?: AgentPluginIdentity;
  readonly issues: readonly AgentPluginIssue[];
} {
  const issues: AgentPluginIssue[] = [];
  const reject = (code: AgentPluginIssueCode, message: string, path: readonly string[] = [], key = false) =>
    issues.push({ severity: "error", code, message, path, ...(key ? { key } : {}) });
  if (!isRecord(value)) {
    reject("manifest-invalid", "plugin.json holds a JSON object: the plugin's manifest");
    return { issues };
  }
  for (const key of Object.keys(value))
    if (!AGENT_PLUGIN_MANIFEST_KEYS.includes(key))
      issues.push({
        severity: "warning",
        code: "unknown-field",
        message: `plugin.json has no field '${key}' in Agent Plugins 1.0.0: it is ignored`,
        path: [key],
        key: true,
      });
  if (value.$schema === undefined)
    reject(
      "schema-missing",
      `plugin.json needs $schema, the Agent Plugins version it targets: "$schema": "${AGENT_PLUGINS_PLUGIN_SCHEMA}"`,
    );
  else if (value.$schema !== AGENT_PLUGINS_PLUGIN_SCHEMA)
    reject(
      "schema-unsupported",
      `plugin.json's $schema names ${typeof value.$schema === "string" ? value.$schema : "no schema"}: Nylorun reads Agent Plugins 1.0.0 (${AGENT_PLUGINS_PLUGIN_SCHEMA})`,
      ["$schema"],
    );
  if (!isAgentPluginName(value.name))
    reject(
      "name-invalid",
      "plugin.json's name is required: 1-64 lowercase letters, digits, hyphens and periods, starting and ending with a letter or digit, with no -- or ..",
      value.name === undefined ? [] : ["name"],
    );
  for (const field of STRING_FIELDS)
    if (value[field] !== undefined && typeof value[field] !== "string")
      reject("manifest-invalid", `plugin.json's ${field} is a string`, [field]);
  if (value.keywords !== undefined && (!Array.isArray(value.keywords) || value.keywords.some((item) => typeof item !== "string")))
    reject("manifest-invalid", "plugin.json's keywords is a list of strings", ["keywords"]);
  if (value.author !== undefined) {
    if (!isRecord(value.author)) reject("manifest-invalid", "plugin.json's author is an object: name, email and url", ["author"]);
    else
      for (const [key, item] of Object.entries(value.author))
        if (!AUTHOR_KEYS.includes(key) || typeof item !== "string")
          reject("manifest-invalid", "plugin.json's author takes name, email and url, each a string", ["author", key], true);
  }
  if (value.extensions !== undefined) {
    if (!isRecord(value.extensions))
      issues.push({
        severity: "warning",
        code: "extensions-ignored",
        message: "plugin.json's extensions is an object of namespaces: it is ignored",
        path: ["extensions"],
      });
    else
      for (const namespace of Object.keys(value.extensions))
        issues.push({
          severity: "info",
          code: "extension-ignored",
          message: `The extension namespace '${namespace}' is not one Nylorun implements: it is ignored`,
          path: ["extensions", namespace],
          key: true,
        });
  }
  if (issues.some((issue) => issue.severity === "error")) return { issues };
  const name = value.name as string;
  return {
    plugin: {
      name,
      ...(typeof value.version === "string" ? { version: value.version } : {}),
      ...(typeof value.description === "string" ? { description: value.description } : {}),
    },
    issues,
  };
}

/** An Agent Plugins name (§5.5): 1-64 of `a-z`, `0-9`, `-` and `.`, alphanumeric at both ends, no `--` or `..`. */
export function isAgentPluginName(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > 64) return false;
  return /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(value) && !value.includes("--") && !value.includes("..");
}

/**
 * A plugin's `mcp.json`, as its text: the servers that load, by name, and every issue. A file
 * that is not the Agent Plugins 1.0.0 format is one `mcp-invalid` warning and no servers.
 */
export function checkAgentPluginMcp(text: string): {
  readonly servers: Readonly<Record<string, McpServerManifest>>;
  readonly issues: readonly AgentPluginIssue[];
} {
  const disabled = (message: string, path: readonly string[] = []) => ({
    servers: {},
    issues: [{ severity: "warning", code: "mcp-invalid", message: `${message}, so none of its MCP servers is loaded`, path } satisfies AgentPluginIssue],
  });
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return disabled("mcp.json is not valid JSON");
  }
  if (!isRecord(value)) return disabled("mcp.json holds a JSON object of $schema and mcpServers");
  const extra = Object.keys(value).filter((key) => key !== "$schema" && key !== "mcpServers");
  if (extra.length > 0) return disabled(`mcp.json holds only $schema and mcpServers, not ${extra.join(", ")}`, [extra[0]!]);
  if (value.$schema === undefined)
    return disabled(`mcp.json needs $schema, the Agent Plugins version it targets: "$schema": "${AGENT_PLUGINS_MCP_SCHEMA}"`);
  if (value.$schema !== AGENT_PLUGINS_MCP_SCHEMA)
    return disabled(
      `mcp.json's $schema names ${typeof value.$schema === "string" ? value.$schema : "no schema"}: Nylorun reads Agent Plugins 1.0.0 (${AGENT_PLUGINS_MCP_SCHEMA})`,
      ["$schema"],
    );
  if (!isRecord(value.mcpServers))
    return disabled("mcp.json's mcpServers is an object of servers by name", value.mcpServers === undefined ? [] : ["mcpServers"]);
  const servers: Record<string, McpServerManifest> = {};
  const issues: AgentPluginIssue[] = [];
  for (const [name, entry] of Object.entries(value.mcpServers)) {
    const checked = checkAgentPluginMcpServer(name, entry);
    issues.push(...checked.issues);
    if (checked.server) servers[name] = checked.server;
  }
  return { servers, issues };
}

/**
 * One server of a plugin's `mcp.json`: the server, or none when it is skipped, with the issues
 * either way. Nylorun runs remote servers only, so a `stdio` server is skipped for its transport.
 */
export function checkAgentPluginMcpServer(
  name: string,
  value: unknown,
): { readonly server?: McpServerManifest; readonly issues: readonly AgentPluginIssue[] } {
  const at = ["mcpServers", name];
  const skip = (reason: string, path: readonly string[] = at, extra: { key?: boolean; transport?: string } = {}) => ({
    issues: [{ severity: "warning", code: "mcp-server-skipped", message: `MCP server '${name}' is skipped: ${reason}`, path, ...extra } satisfies AgentPluginIssue],
  });
  if (!isRecord(value)) return skip("a server is an object with its type");
  const type = value.type;
  if (typeof type !== "string") return skip("type is required: streamable-http or sse", type === undefined ? at : [...at, "type"]);
  if (type === "stdio")
    return skip(
      "it uses stdio, and Nylorun runs remote MCP servers only (streamable-http or sse). Run the server behind an HTTP transport and declare its URL",
      [...at, "type"],
      { transport: type },
    );
  if (type === "http")
    return skip('type "http" is Claude Code\'s name: Agent Plugins writes "streamable-http". Fix: change it to "streamable-http"', [...at, "type"]);
  if (type !== "streamable-http" && type !== "sse")
    return skip(`type '${type}' is not an Agent Plugins transport that Nylorun runs: streamable-http or sse`, [...at, "type"]);
  const unknown = Object.keys(value).filter((key) => !REMOTE_KEYS.includes(key));
  if (unknown.length > 0)
    return skip(`a ${type} server takes only type, url and headers, not ${unknown.join(", ")}`, [...at, unknown[0]!], { key: true });
  if (!DELEGATE_NAME_PATTERN.test(name))
    return skip("its name may use only letters, digits, _ and -, up to 64 characters, so that every model provider accepts it", at, { key: true });
  if (value.url === undefined) return skip("url is required: the server's own URL");
  if (typeof value.url !== "string" || value.url === "") return skip("url is a string, the server's own URL", [...at, "url"]);
  const problem = remoteUrlProblem(value.url);
  if (problem) return skip(problem, [...at, "url"]);
  if (value.headers !== undefined && !isRecord(value.headers)) return skip("headers is an object of header names to strings", [...at, "headers"]);
  const headers: Record<string, string> = {};
  const issues: AgentPluginIssue[] = [];
  const seen = new Set<string>();
  for (const [header, item] of Object.entries(value.headers ?? {})) {
    const path = [...at, "headers", header];
    if (typeof item !== "string") return skip(`header '${header}' is not a string`, path);
    if (!HEADER_NAME_PATTERN.test(header)) return skip(`header '${header}' is not a valid header name`, path, { key: true });
    if (/[\r\n\0]/.test(item)) return skip(`header '${header}' has a CR, LF or NUL in its value`, path);
    const folded = header.toLowerCase();
    if (seen.has(folded)) return skip(`header '${header}' is repeated: header names are case-insensitive`, path, { key: true });
    seen.add(folded);
    if (item.includes("${"))
      issues.push({
        severity: "warning",
        code: "mcp-header-literal",
        message: `MCP server '${name}': header '${header}' is sent as written, \${…} and all: Agent Plugins expands no placeholder in a header`,
        path,
      });
    headers[header] = item;
  }
  if (type === "sse")
    issues.push({
      severity: "warning",
      code: "mcp-sse-deprecated",
      message: `MCP server '${name}' uses sse, MCP's deprecated HTTP+SSE transport: it is loaded, and streamable-http is its successor`,
      path: [...at, "type"],
    });
  return {
    server: { name, type, url: value.url, ...(Object.keys(headers).length === 0 ? {} : { headers }) },
    issues,
  };
}

/**
 * Why `value` is not a remote server URL (§7.2.1): https, or plain http to a loopback host (a
 * local Tenant in Docker reaches it on the Docker host); no credentials or fragment.
 */
function remoteUrlProblem(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `url '${value}' is not a URL`;
  }
  if (url.username || url.password) return "url must not carry credentials";
  if (url.hash || value.includes("#")) return "url must not have a fragment";
  if (url.protocol === "https:") return undefined;
  if (url.protocol !== "http:") return `url must be https, not ${url.protocol.slice(0, -1)}`;
  if (LOOPBACK_HOSTS.test(url.hostname)) return undefined;
  return `plain http is allowed only for localhost, 127.0.0.1 or [::1]; use https for ${url.hostname}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
