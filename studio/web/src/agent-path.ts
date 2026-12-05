/**
 * Where things live in Studio (protocol 19):
 * - the agents (definitions) at `/agents`, one at `/agents/<name>?version=<n>`
 * - the sessions at `/sessions`, one at `/sessions/<id>`
 * - the workspaces as a filter of the sessions: the kept ones at `/sessions?workspaces=kept`, one at
 *   `/sessions?workspace=<id>&tab=` (`/workspaces` and `/workspaces/<id>` redirect there)
 * - the Tenant at `/tenant?tab=`
 *
 * Each id or name is percent-encoded as one segment, since it may hold `/`. `legacyRedirect` says
 * where each route Studio used before points now. No React here, so `node --test` covers it.
 */

/**
 * The tabs of a workspace's header on the sessions list, in order: what it does (its sessions),
 * what it keeps (files, disk), what happened (activity), and how it is set up (its vault). It opens
 * on its sessions.
 */
export const WORKSPACE_TABS = ["sessions", "files", "disk", "activity", "vault"] as const;
export type WorkspaceTab = (typeof WORKSPACE_TABS)[number];

export function isWorkspaceTab(value: unknown): value is WorkspaceTab {
  return WORKSPACE_TABS.includes(value as WorkspaceTab);
}

/** Where each tab the page had before lives now: its overview opened the page. */
const RENAMED_TABS: Readonly<Record<string, WorkspaceTab>> = {
  overview: "sessions",
  details: "sessions",
  secrets: "vault",
  events: "activity",
  artifacts: "files",
  // A workspace runs no manifest of its own and has no triggers or memory.
  setup: "sessions",
  manifest: "sessions",
  triggers: "sessions",
  memory: "sessions",
};

/** The tab `?tab=` names, an old name read as its new one; undefined for none or an unknown one. */
export function workspaceTabOf(value: string | null): WorkspaceTab | undefined {
  if (value === null) return undefined;
  return isWorkspaceTab(value) ? value : RENAMED_TABS[value];
}

/** The sessions in the kept workspaces: `/sessions?workspaces=kept`. */
export const KEPT_WORKSPACES_PATH = "/sessions?workspaces=kept";

/**
 * One workspace: the sessions list filtered on it (`/sessions?workspace=<id>`), with its header
 * opened on `tab` (its sessions when omitted).
 */
export function workspacePath(id: string, tab?: WorkspaceTab): string {
  const query = new URLSearchParams({ workspace: id });
  if (tab !== undefined && tab !== "sessions") query.set("tab", tab);
  return `/sessions?${query.toString()}`;
}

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
 * What `pathname` names: the workspaces, one workspace (its decoded id), or an invalid segment.
 * `legacyRedirect` sends the first two to the sessions list; an invalid one is not found.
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
/** The query parameters of the workspaces list, which the sessions list does not take. */
const WORKSPACE_LIST_FILTERS = [...WORKSPACE_FILTERS, "keep"];

/**
 * Where an old Studio route goes now, keeping the rest of its query; undefined when `pathname`
 * is no old route:
 * - `/` → `/sessions`, Studio's home
 * - `/agents/<workspace>/sessions/<id>` → `/sessions/<id>`: a session has one page
 * - `/workspaces/<id>?tab=` → `/sessions?workspace=<id>&tab=`, and `/workspaces` →
 *   `/sessions?workspaces=kept` (`?keep=false` → `/sessions`): a workspace is a filter of the
 *   sessions. Its list's other filters are dropped.
 * - `/agents/<id>?tab=<workspace tab>` → that workspace, and `/agents` with the workspaces list's
 *   filters → the kept workspaces: workspaces lived at `/agents` before agents did
 * - `/environments/<id>` → that workspace, and `/environments?selected=<id>&tab=` → its tab
 * - `/environments` → the kept workspaces
 * - `/settings/credentials?environment=<id>` and `/vault?environment=<id>` → its Vault tab
 * - those without an Environment, and `/sandboxes` → the kept workspaces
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
  // The workspaces' list: the kept ones, or every session when it showed those not kept.
  const workspaces = () =>
    withQuery(query.get("keep") === "false" ? "/sessions" : KEPT_WORKSPACES_PATH, rest(WORKSPACE_LIST_FILTERS));
  // One workspace, from its encoded segment, on the tab `?tab=` names.
  const workspace = (segment: string) => {
    let id: string;
    try {
      id = decodeURIComponent(segment);
    } catch {
      return undefined;
    }
    const tab = workspaceTabOf(query.get("tab"));
    return withQuery(workspacePath(id, tab), rest(["tab"]));
  };
  if (pathname === "/") return withQuery("/sessions", query);
  const session = pathname.match(/^\/agents\/[^/]+\/sessions\/([^/]+)\/?$/u)?.[1];
  // The segment stays as it was encoded.
  if (session !== undefined) return withQuery(`/sessions/${session}`, query);
  if (/^\/workspaces\/?$/u.test(pathname)) return workspaces();
  const segment = pathname.match(/^\/(?:workspaces|environments)\/([^/]+)\/?$/u)?.[1];
  // A workspace's id is the Environment's.
  if (segment !== undefined) return workspace(segment);
  const agent = pathname.match(/^\/agents\/([^/]+)\/?$/u)?.[1];
  if (agent !== undefined && isWorkspaceTab(workspaceTabOf(query.get("tab")))) return workspace(agent);
  if (/^\/agents\/?$/u.test(pathname) && WORKSPACE_FILTERS.some((key) => query.has(key))) return workspaces();
  if (/^\/environments\/?$/u.test(pathname)) {
    const selected = query.get("selected");
    if (!selected) return workspaces();
    const tab = workspaceTabOf(query.get("tab"));
    return withQuery(workspacePath(selected, tab), rest(["selected", "tab"]));
  }
  if (/^\/(?:settings\/credentials|vault)\/?$/u.test(pathname)) {
    const environment = query.get("environment");
    rest(["environment"]);
    return environment ? withQuery(workspacePath(environment, "vault"), query) : workspaces();
  }
  if (/^\/sandboxes\/?$/u.test(pathname)) return workspaces();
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
