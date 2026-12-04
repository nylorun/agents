/**
 * HTTP targets in a manifest: an agent's tool with `http`, a flow's tool stage with `http`, and
 * a Loop's HTTP verifier (`verify: { http }`). The Runtime no longer runs them: an API is reached
 * through a remote MCP server, or by a skill that calls it from the sandbox. So
 * `PUT /v1/agent-manifests/{name}` refuses a definition with one (`400 http_tools_removed`), the
 * SDK refuses it before sending, and an agent folder's `tools/<name>.json` is an error.
 *
 * A manifest saved before still reads: the schemas parse `http` as they did, with the checks
 * below, so a pinned version, an Agent made from it and its sessions keep their identity. A call
 * of such a tool fails to the model with `tool.unavailable`, saying why.
 */
import type { ApprovalMode, HttpToolMethod, HttpToolTarget } from "../types/manifest.js";
import type { JsonObject } from "../types/shared.js";
import type { AgentManifest } from "../types/manifest.js";
import type { WorkflowManifest } from "../types/workflow.js";
import { forEachFlowNode } from "./flow/paths.js";

export const HTTP_TOOL_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const satisfies readonly HttpToolMethod[];
/** The methods that sent the input as a JSON body; the others sent it as the query string. */
export const HTTP_BODY_METHODS = ["POST", "PUT", "PATCH"] as const satisfies readonly HttpToolMethod[];

/** Survives duplicate installed copies of core, like the delegate brand. */
const STORED = Symbol.for("@nylorun/core/http-tool");

/** What a tool of a manifest saved before declared besides its name and schemas. */
export interface StoredHttpTool {
  readonly http: HttpToolTarget;
  /** The `approval` it was saved with, from before the Tenant's tool policy. */
  readonly approval?: ApprovalMode;
}

/**
 * `tool`, rebuilt from a manifest saved before, carrying the HTTP target it declared, so the
 * rebuilt definition hashes as the pinned manifest does. A host routes its calls by its own
 * means (our harness names the `http` target, which the record refuses); nothing here runs it.
 */
export function withStoredHttpTarget<T extends object>(tool: T, stored: StoredHttpTool): T {
  const definition = { ...tool };
  Object.defineProperty(definition, STORED, {
    value: Object.freeze({ http: Object.freeze({ ...stored.http }), ...(stored.approval ? { approval: stored.approval } : {}) }),
    enumerable: false,
  });
  return Object.freeze(definition);
}

/** The stored HTTP target behind a tool definition, or behind the bound snapshot of one. */
export function storedHttpTargetOf(tool: unknown): StoredHttpTool | undefined {
  if (tool === null || typeof tool !== "object") return undefined;
  const value = tool as Record<symbol, StoredHttpTool | undefined> & { source?: unknown };
  return value[STORED] ?? (value.source === tool ? undefined : storedHttpTargetOf(value.source));
}

/** Why an HTTP tool cannot run, as the model and a person read it, for the tool `name`. */
export function httpToolRemoved(name: string): string {
  return `HTTP tools are no longer supported: serve tool '${name}' from a remote MCP server (see MIGRATION.md)`;
}

/** One HTTP target of a definition, and the definition that declares it. */
export interface HttpToolUse {
  /** The tool's name, a flow stage's tool name, or `verify` for a Loop's HTTP verifier. */
  readonly name: string;
  /** The agent or flow agent that declares it. */
  readonly owner: string;
  readonly kind: "tool" | "stage" | "verify";
}

/**
 * Every HTTP target of a definition document: its agents' tools, its flows' tool stages and Loop
 * verifiers, and those of the agents it embeds or uses as tools, at any depth.
 */
export function httpToolsOf(manifest: AgentManifest | WorkflowManifest, into: HttpToolUse[] = []): HttpToolUse[] {
  if ("kind" in manifest && manifest.kind === "workflow") {
    forEachFlowNode(manifest.root, ({ node, role }) => {
      if ("http" in node) into.push({ name: "verify", owner: manifest.id, kind: role === "verify" ? "verify" : "stage" });
      else if ("tool" in node && node.tool.http !== undefined) into.push({ name: node.tool.name, owner: manifest.id, kind: "stage" });
    });
    for (const agent of Object.values(manifest.agents)) httpToolsOf(agent, into);
    return into;
  }
  for (const tool of (manifest as AgentManifest).tools ?? []) {
    if (tool.agent !== undefined) httpToolsOf(tool.agent as AgentManifest | WorkflowManifest, into);
    else if (tool.http !== undefined) into.push({ name: tool.name, owner: manifest.id, kind: "tool" });
  }
  return into;
}

/** Why a definition with an HTTP target is refused, naming the first; undefined when it has none. */
export function httpToolRefusal(manifest: AgentManifest | WorkflowManifest): string | undefined {
  const [first, ...rest] = httpToolsOf(manifest);
  if (!first) return undefined;
  const more = rest.length === 0 ? "" : ` (and ${rest.length} more)`;
  const what =
    first.kind === "verify"
      ? `judge each attempt of the Loop with a verifier agent instead of the HTTP verifier in the flow of '${first.owner}'`
      : first.kind === "stage"
        ? `serve tool '${first.name}' from a remote MCP server and call it from an agent, instead of the HTTP stage in the flow of '${first.owner}'`
        : `serve tool '${first.name}' from a remote MCP server, instead of the HTTP tool of agent '${first.owner}'`;
  return `HTTP tools are no longer supported: ${what}${more}. See MIGRATION.md.`;
}

// What a stored target's `http` must be to parse, kept as it was when such targets were saved.

/** Why `url` is not an HTTP target's URL, or undefined. */
export function httpUrlIssue(url: unknown): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(String(url));
  } catch {
    return "url must be an absolute http or https URL";
  }
  if (typeof url !== "string" || (parsed.protocol !== "http:" && parsed.protocol !== "https:"))
    return "url must be an absolute http or https URL";
  if (parsed.username !== "" || parsed.password !== "")
    return "url must not carry credentials; name a vault credential with `credential`";
  if (parsed.hash !== "") return "url must not have a fragment";
  return undefined;
}

const PLACEHOLDER = /\{([^{}]*)\}/g;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The input fields an HTTP target's URL names in its path as `{field}`, in order. */
export function httpPathParameters(url: string): string[] {
  return [...url.matchAll(PLACEHOLDER)].map((match) => match[1]!);
}

/**
 * Why the `{field}` parameters of an absolute http(s) `url` are malformed, or undefined: each is
 * a field name, named once, in the path (never the host or the query string).
 */
export function httpUrlTemplateIssue(url: string): string | undefined {
  if (!/[{}]/.test(url)) return undefined;
  if (/[{}]/.test(url.replace(PLACEHOLDER, ""))) return "url has an unmatched { or }";
  const scheme = url.indexOf("://");
  if (scheme === -1) return "url must be an absolute http or https URL";
  const authority = scheme + 3;
  const query = url.indexOf("?", authority);
  const end = query === -1 ? url.length : query;
  const path = url.indexOf("/", authority);
  const seen = new Set<string>();
  for (const match of url.matchAll(PLACEHOLDER)) {
    const name = match[1]!;
    if (path === -1 || match.index < path || match.index >= end)
      return "url may name input fields as {field} only in its path";
    if (!FIELD_NAME.test(name)) return `url parameter {${name}} must be an input field name`;
    if (seen.has(name)) return `url names {${name}} twice`;
    seen.add(name);
  }
  return undefined;
}

/** Why `target` cannot be a Loop's HTTP verifier, or undefined: a body method, no URL parameters. */
export function httpVerifierIssue(target: HttpToolTarget): string | undefined {
  if (target.method !== undefined && !(HTTP_BODY_METHODS as readonly string[]).includes(target.method))
    return `an HTTP verifier is sent a JSON body: method must be one of ${HTTP_BODY_METHODS.join(", ")}`;
  if (httpPathParameters(target.url).length > 0) return "an HTTP verifier's url takes no {field} parameters";
  return undefined;
}

/**
 * Why an HTTP target's `inputSchema` does not fit it, or undefined. Each `{field}` its URL names
 * is a required property of the input, and not an object or an array. For `GET` and `DELETE`,
 * which sent the other fields as the query string, no field is an object, and none is a query
 * parameter the URL already fixes.
 */
export function httpInputIssue(target: HttpToolTarget, inputSchema: JsonObject | undefined): string | undefined {
  // A malformed URL reports its own issue.
  if (inputSchema === undefined || httpUrlTemplateIssue(target.url)) return undefined;
  const properties = (
    inputSchema.properties && typeof inputSchema.properties === "object" ? inputSchema.properties : {}
  ) as Record<string, unknown>;
  const required = Array.isArray(inputSchema.required) ? inputSchema.required : [];
  const names = httpPathParameters(target.url);
  for (const name of names) {
    if (!Object.hasOwn(properties, name))
      return `url names {${name}}, which is not a property of the input schema`;
    if (!required.includes(name)) return `url names {${name}}, which the input schema must list as required`;
    if (typesOf(properties[name]).some((type) => type === "object" || type === "array"))
      return `url names {${name}}, which must be a string, a number or a boolean`;
  }
  if ((HTTP_BODY_METHODS as readonly string[]).includes(target.method ?? "POST")) return undefined;
  let fixed: URLSearchParams;
  try {
    fixed = new URL(target.url.replace(PLACEHOLDER, "x")).searchParams;
  } catch {
    return undefined; // the URL's own issue is reported
  }
  for (const [name, property] of Object.entries(properties)) {
    if (names.includes(name)) continue;
    if (fixed.has(name)) return `'${name}' is both an input field and a query parameter the url fixes`;
    const types = typesOf(property);
    const items = types.includes("array") ? typesOf((property as { items?: unknown }).items) : [];
    if (types.includes("object") || items.includes("object") || items.includes("array"))
      return `'${name}' is sent in the query string by ${target.method}, so it must not be an object or hold objects`;
  }
  return undefined;
}

/** The JSON Schema `type`s a property declares, if any. */
function typesOf(schema: unknown): string[] {
  const type = schema && typeof schema === "object" ? (schema as { type?: unknown }).type : undefined;
  return typeof type === "string" ? [type] : Array.isArray(type) ? type.filter((t) => typeof t === "string") : [];
}
