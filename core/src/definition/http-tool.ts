/**
 * The execution of an HTTP target the Runtime still reads from a manifest saved before HTTP tools
 * were removed (`http-target.ts`): how a tool value carries it, and how a call's input became its
 * request (`httpToolRequest`). No authoring API makes one.
 */
import type { HttpToolMethod, HttpToolTarget, ApprovalMode, ToolManifest } from "../types/manifest.js";
import type { ToolDefinition } from "../types/tool.js";
import { ToolError } from "./tool-error.js";
import { schemaFromJSON } from "./schema-json.js";
import { HTTP_BODY_METHODS, httpPathParameters } from "./http-target.js";

type AnyTool = ToolDefinition<any, any, any>;

/** Survives duplicate installed copies of core, like the delegate brand. */
const HTTP = Symbol.for("@nylorun/core/http-tool");

/**
 * The default of a tool's `timeoutMs` setting: how long a service may take to answer when the
 * tool sets none. The longest a tool may set is the Tenant's Runtime limit `httpToolTimeoutMs`,
 * checked when the agent is deployed and when the tool is called.
 */
export const HTTP_TOOL_DEFAULT_TIMEOUT_MS = 60_000;

/** What an HTTP tool puts in its manifest entry besides its name and schemas. */
export interface HttpTool {
  readonly http: HttpToolTarget;
  /**
   * @deprecated A pinned manifest's `approval`, from before the Tenant's tool policy: kept so the rebuilt
   * definition hashes as pinned, and held by the Tool Gate. Nothing asks for it here, and
   * `http()` refuses it.
   */
  readonly approval?: ApprovalMode;
}

/** Rebuilds an HTTP tool from its manifest entry. */
export function httpToolFromManifest(declared: ToolManifest & { readonly http: HttpToolTarget }): AnyTool {
  return withHttpTarget(
    {
      name: declared.name,
      ...(declared.description === undefined ? {} : { description: declared.description }),
      inputSchema: schemaFromJSON(declared.inputSchema),
      ...(declared.outputSchema === undefined ? {} : { outputSchema: schemaFromJSON(declared.outputSchema) }),
    },
    { http: declared.http, ...(declared.approval === undefined ? {} : { approval: declared.approval }) },
  );
}

/**
 * Marks `tool` as an HTTP tool. A host gives its own `execute` (the Runtime's engine routes the
 * call to its Tool Gate); without one, calling it explains that only the Runtime runs it.
 */
export function withHttpTarget(
  tool: Omit<AnyTool, "execute"> & Pick<Partial<AnyTool>, "execute">,
  target: HttpTool,
): AnyTool {
  const definition: AnyTool = {
    ...tool,
    execute: tool.execute ?? runtimeOnly,
  };
  Object.defineProperty(definition, HTTP, {
    value: Object.freeze({ http: Object.freeze({ ...target.http }), ...(target.approval ? { approval: target.approval } : {}) }),
    enumerable: false,
  });
  return Object.freeze(definition);
}

/** The HTTP target behind a tool definition, or behind the bound snapshot of one. */
export function httpToolOf(tool: unknown): HttpTool | undefined {
  if (tool === null || typeof tool !== "object") return undefined;
  const value = tool as Record<symbol, HttpTool | undefined> & { source?: unknown };
  return value[HTTP] ?? (value.source === tool ? undefined : httpToolOf(value.source));
}

/** The request one call of an HTTP target makes, or why its input cannot make one. */
export type HttpToolRequest =
  | {
      readonly url: string;
      readonly method: HttpToolMethod;
      /** The JSON body, for `POST`, `PUT` and `PATCH`; `GET` and `DELETE` send none. */
      readonly body?: string;
    }
  | { readonly issue: string };

/**
 * The request a call of `target` with `input` makes. The fields the URL's path names fill it,
 * each percent-encoded as one path segment; the other fields are the JSON body for a body
 * method, and the query string, after the URL's own, for `GET` and `DELETE`. In the query
 * string an array repeats its name (`tag=a&tag=b`), a `null` is left out, and an object is
 * refused. A body-method target without URL parameters sends the input as it is.
 */
export function httpToolRequest(target: HttpToolTarget, input: unknown): HttpToolRequest {
  const method = target.method ?? "POST";
  const hasBody = (HTTP_BODY_METHODS as readonly string[]).includes(method);
  const names = httpPathParameters(target.url);
  if (hasBody && names.length === 0) return { url: target.url, method, body: JSON.stringify(input ?? {}) };
  const fields = input ?? {};
  if (typeof fields !== "object" || Array.isArray(fields)) return { issue: "The tool input must be an object" };
  const rest: Record<string, unknown> = { ...fields };
  let url = target.url;
  for (const name of names) {
    const segment = pathSegment(rest[name]);
    if (segment === undefined)
      return {
        issue: `'${name}' must be a non-empty string, a number or a boolean, and not . or ..: it fills {${name}} in the URL`,
      };
    delete rest[name];
    url = url.replace(`{${name}}`, () => segment);
  }
  if (hasBody) return { url, method, body: JSON.stringify(rest) };
  const query = queryString(rest);
  if (typeof query !== "string") return query;
  if (query === "") return { url, method };
  const joiner = !url.includes("?") ? "?" : url.endsWith("?") || url.endsWith("&") ? "" : "&";
  return { url: `${url}${joiner}${query}`, method };
}

/** `value` as one percent-encoded path segment, or undefined when it cannot be one. */
function pathSegment(value: unknown): string | undefined {
  if (typeof value === "number" && !Number.isFinite(value)) return undefined;
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return undefined;
  const text = String(value);
  // `.` and `..` are not encoded, and would move the request to another path. Side by side,
  // `{a}{b}` or `.{a}`, a `..` segment needs one value to be `.`, so this check covers them too.
  if (text === "" || text === "." || text === "..") return undefined;
  return encodeURIComponent(text);
}

/** `fields` as a query string, in their order, without a leading `?`; an object cannot be one. */
function queryString(fields: Readonly<Record<string, unknown>>): string | { readonly issue: string } {
  const pairs: string[] = [];
  for (const [name, value] of Object.entries(fields))
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item === null || item === undefined) continue;
      if (typeof item === "object")
        return { issue: `'${name}' is sent in the query string, so it must not be an object or hold objects` };
      pairs.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(item))}`);
    }
  return pairs.join("&");
}

async function runtimeOnly(): Promise<never> {
  throw new ToolError("http.runtime-only", "HTTP tools are run by the Nylorun Runtime, not in this process");
}
