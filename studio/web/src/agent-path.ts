/**
 * Where things live in Studio (protocol 21):
 * - the agents (definitions) at `/agents`, one at `/agents/<name>?version=<n>`
 * - the sessions at `/sessions`, one at `/sessions/<id>`, its sandbox on its inspector's Agent tab
 * - the Tenant at `/tenant?tab=`
 *
 * Each id or name is percent-encoded as one segment, since it may hold `/`. `legacyRedirect` says
 * where each route Studio used before points now. No React here, so `node --test` covers it.
 */

/**
 * The tabs of a session's sandbox, on its inspector's Agent tab: what it runs and holds
 * (overview), what its sessions made (files), its disk versions, what happened to it (activity)
 * and its secrets.
 */
export const SANDBOX_TABS = ["overview", "files", "disk", "activity", "secrets"] as const;
export type SandboxTab = (typeof SANDBOX_TABS)[number];

/** The sandbox tab `value` names; undefined for none or an unknown one. */
export function sandboxTabOf(value: string | null): SandboxTab | undefined {
  return SANDBOX_TABS.includes(value as SandboxTab) ? (value as SandboxTab) : undefined;
}

/**
 * The tabs a workspace's page had (protocol 19–20). Each session owns its sandbox now: a link to
 * one of them opens the sessions.
 */
const OLD_WORKSPACE_TABS = [
  "sessions",
  "files",
  "disk",
  "activity",
  "vault",
  "overview",
  "details",
  "secrets",
  "events",
  "artifacts",
  "setup",
  "manifest",
  "triggers",
  "memory",
];

/**
 * The views of an agent's version: a readable spec, the folder it was published from, and the
 * sessions that run it.
 */
export type AgentView = "spec" | "source" | "sessions";

/**
 * The agents (`/agents`), or one agent's page (`/agents/<name>`), on `version` (its latest when
 * omitted) and `view` (its spec when omitted).
 */
export function agentPath(name?: string, version?: number, view?: AgentView): string {
  if (name === undefined) return "/agents";
  const query = new URLSearchParams();
  if (version !== undefined) query.set("version", String(version));
  if (view === "source" || view === "sessions") query.set("view", view);
  const text = query.toString();
  return `/agents/${encodeURIComponent(name)}${text ? `?${text}` : ""}`;
}

/** A session's page: `/sessions/<id>`. */
export function sessionPath(sessionId: string): string {
  return `/sessions/${encodeURIComponent(sessionId)}`;
}

/**
 * The tabs of the Tenant's page, in the order a turn meets them: whether the Tenant is healthy,
 * then what it thinks with (models), where it runs (compute), what its tool calls may do (tool
 * policy) and how far it may go (limits), what it cost (usage and budgets), who may call the
 * Tenant at all (keys), and who changed any of it (audit). It opens on its status.
 */
export const TENANT_TABS = ["status", "models", "compute", "policy", "limits", "usage", "traffic", "keys", "audit"] as const;
export type TenantTab = (typeof TENANT_TABS)[number];

/** The tab `?tab=` names on the Tenant's page; undefined for none or an unknown one. */
export function tenantTabOf(value: string | null): TenantTab | undefined {
  return TENANT_TABS.includes(value as TenantTab) ? (value as TenantTab) : undefined;
}

/** `/tenant`, opened on `tab` (its status when omitted), with `query` beside it. */
export function tenantPath(tab?: TenantTab, query: Readonly<Record<string, string>> = {}): string {
  const search = new URLSearchParams(tab === undefined || tab === "status" ? {} : { tab });
  for (const [key, value] of Object.entries(query)) search.set(key, value);
  const text = search.toString();
  return text ? `/tenant?${text}` : "/tenant";
}

type Route<Kind extends string> =
  | { kind: "list" }
  | ({ kind: Kind } & { id: string })
  | { kind: "invalid"; segment: string }
  | undefined;

function routeOf<Kind extends string>(prefix: string, kind: Kind, pathname: string): Route<Kind> {
  if (new RegExp(`^/${prefix}/?$`, "u").test(pathname)) return { kind: "list" };
  const segment = pathname.match(new RegExp(`^/${prefix}/([^/]+)/?$`, "u"))?.[1];
  if (segment === undefined) return undefined;
  try {
    return { kind, id: decodeURIComponent(segment) };
  } catch {
    return { kind: "invalid", segment };
  }
}

/**
 * What `pathname` names: the agents, one agent (its decoded name), or a segment that is no valid
 * percent-encoding (`invalid`, shown as "not found"). Undefined off `/agents`.
 */
export function agentRoute(pathname: string): Route<"agent"> {
  return routeOf("agents", "agent", pathname);
}

/**
 * What `pathname` names under `/workspaces` (protocol 19–20): the list, one workspace, or an
 * invalid segment. `legacyRedirect` sends the first two to the sessions; an invalid one is not
 * found.
 */
export function workspaceRoute(pathname: string): Route<"workspace"> {
  return routeOf("workspaces", "workspace", pathname);
}

/** What `pathname` names: the sessions, one session (its decoded id), or an invalid segment. */
export function sessionRoute(pathname: string): Route<"session"> {
  return routeOf("sessions", "session", pathname);
}

/** The query parameters of the workspaces list before it moved off `/agents`. */
const WORKSPACE_FILTERS = ["state", "manifest", "owner", "label"];
/** The query parameters the workspaces and their pages took, which the sessions list does not. */
const WORKSPACE_PARAMS = [...WORKSPACE_FILTERS, "keep", "tab", "selected", "environment", "workspace", "workspaces"];

/**
 * Where an old Studio route goes now, keeping the rest of its query; undefined when `pathname`
 * is no old route:
 * - `/` → `/sessions`, Studio's home
 * - `/agents/<workspace>/sessions/<id>` → `/sessions/<id>`: a session has one page
 * - the workspaces (protocol 19–20) → `/sessions`: each session owns its sandbox now, shown on
 *   its page. That is `/workspaces` and `/workspaces/<id>`, `/agents/<id>?tab=<workspace tab>` and
 *   `/agents` with the workspaces list's filters, `/environments` and `/environments/<id>`,
 *   `/settings/credentials`, `/vault` and `/sandboxes`, and `/sessions?workspace=<id>`. Their
 *   own query parameters are dropped.
 * - `/settings` and `/settings/overview` → the Tenant's page, `/settings/models` → its Models tab
 * - `/agent-manifests` and `/tenant?tab=manifests` → `/agents`, and with a manifest named
 *   (`/agent-manifests/<name>`, `?selected=<name>`) → that agent's page
 *
 * A workspace segment that is no valid percent-encoding goes nowhere: the page says it is not found.
 */
export function legacyRedirect(pathname: string, search: string): string | undefined {
  const query = new URLSearchParams(search);
  const rest = (drop: readonly string[]) => {
    for (const key of drop) query.delete(key);
    return query;
  };
  const withQuery = (path: string, extra: URLSearchParams) => {
    const [base, own] = path.split("?");
    const merged = new URLSearchParams(own);
    for (const [key, value] of extra) if (!merged.has(key)) merged.append(key, value);
    const text = merged.toString();
    return text ? `${base}?${text}` : base!;
  };
  const sessions = () => withQuery("/sessions", rest(WORKSPACE_PARAMS));
  if (pathname === "/") return withQuery("/sessions", query);
  const session = pathname.match(/^\/agents\/[^/]+\/sessions\/([^/]+)\/?$/u)?.[1];
  // The segment stays as it was encoded.
  if (session !== undefined) return withQuery(`/sessions/${session}`, query);
  if (/^\/sessions\/?$/u.test(pathname) && (query.has("workspace") || query.has("workspaces"))) return sessions();
  if (/^\/(?:workspaces|environments|sandboxes|vault|settings\/credentials)\/?$/u.test(pathname)) return sessions();
  const segment = pathname.match(/^\/(?:workspaces|environments)\/([^/]+)\/?$/u)?.[1];
  if (segment !== undefined) {
    try {
      decodeURIComponent(segment);
    } catch {
      return undefined;
    }
    return sessions();
  }
  const agent = pathname.match(/^\/agents\/([^/]+)\/?$/u)?.[1];
  if (agent !== undefined && OLD_WORKSPACE_TABS.includes(query.get("tab") ?? "")) return sessions();
  if (/^\/agents\/?$/u.test(pathname) && WORKSPACE_FILTERS.some((key) => query.has(key))) return sessions();
  if (/^\/settings(?:\/overview)?\/?$/u.test(pathname)) return withQuery(tenantPath(), query);
  if (/^\/settings\/models\/?$/u.test(pathname)) return withQuery(tenantPath("models"), query);
  const manifests =
    /^\/agent-manifests\/?$/u.test(pathname) || (/^\/tenant\/?$/u.test(pathname) && query.get("tab") === "manifests");
  if (manifests) {
    const selected = query.get("selected");
    rest(["tab", "selected"]);
    return withQuery(selected ? `/agents/${encodeURIComponent(selected)}` : "/agents", query);
  }
  const manifest = pathname.match(/^\/agent-manifests\/([^/]+)\/?$/u)?.[1];
  if (manifest !== undefined) {
    try {
      decodeURIComponent(manifest);
    } catch {
      // Not a valid encoding: the page says the agent is not found.
      return undefined;
    }
    return withQuery(`/agents/${manifest}`, query);
  }
  return undefined;
}
