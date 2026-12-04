/**
 * Where a workspace lives in Studio (protocol 19): `/agents/<id>` (the workspace's id
 * percent-encoded as one segment, since it may hold `/`) with `?tab=`, its sessions under
 * `/agents/<id>/sessions/<sessionId>`, the agents (definitions) on the Tenant's Manifests tab,
 * and where the routes Studio used before point now. A workspace holds its sandbox, its vault's
 * secrets, its disk versions and its sessions, so its page replaced the Environment's, which had
 * replaced `/environments?selected=`, the Credentials settings page and `/vault`. No React here,
 * so `node --test` covers it.
 */

/**
 * The tabs of a workspace's page, in order: what it does (its sessions), what it keeps
 * (artifacts, disk), what happened (activity), and how it is set up (its vault). It opens on its
 * sessions.
 */
export const AGENT_TABS = ["sessions", "artifacts", "disk", "activity", "vault"] as const;
export type AgentTab = (typeof AGENT_TABS)[number];

export function isAgentTab(value: unknown): value is AgentTab {
  return AGENT_TABS.includes(value as AgentTab);
}

/** Where each tab the page had before lives now: its overview opened the page. */
const RENAMED_TABS: Readonly<Record<string, AgentTab>> = {
  overview: "sessions",
  details: "sessions",
  secrets: "vault",
  events: "activity",
  // A workspace runs no manifest of its own and has no triggers or memory.
  setup: "sessions",
  manifest: "sessions",
  triggers: "sessions",
  memory: "sessions",
};

/** The tab `?tab=` names, an old name read as its new one; undefined for none or an unknown one. */
export function agentTabOf(value: string | null): AgentTab | undefined {
  if (value === null) return undefined;
  return isAgentTab(value) ? value : RENAMED_TABS[value];
}

/** `/agents/<id>`, opened on `tab` (its sessions when omitted). */
export function agentPath(id: string, tab?: AgentTab): string {
  const path = `/agents/${encodeURIComponent(id)}`;
  return tab === undefined || tab === "sessions" ? path : `${path}?tab=${tab}`;
}

/**
 * The tabs of the Tenant's page, in the order a turn meets them: whether the Tenant is healthy,
 * then what an Agent is made from (its manifests), what it thinks with (models), where it runs
 * (compute), what its tool calls may do (tool policy) and how far it may go (limits), what it cost
 * (usage and budgets), who may call the Tenant at all (keys), and who changed any of it (audit). It
 * opens on its status.
 */
export const TENANT_TABS = ["status", "manifests", "models", "compute", "policy", "limits", "usage", "traffic", "keys", "audit"] as const;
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

/**
 * The agent manifests (the Tenant's Manifests tab), or the list with one manifest open beside
 * it, on `version` (its latest when omitted).
 */
export function manifestPath(name?: string, version?: number): string {
  return tenantPath(
    "manifests",
    name === undefined ? {} : { selected: name, ...(version === undefined ? {} : { version: String(version) }) },
  );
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
 * What `pathname` names: the Agents list, one Agent (its decoded id), or a segment that is no
 * valid percent-encoding (`invalid`, shown as "not found"). Undefined off `/agents` and on a
 * session's page (`/agents/<id>/sessions/<sessionId>`).
 */
export function agentRoute(pathname: string): Route<"agent"> {
  return routeOf("agents", "agent", pathname);
}

/** The tab an old `?tab=` names on an Agent's page. */
function legacyTab(value: string | null): AgentTab | undefined {
  return agentTabOf(value);
}

/**
 * Where an old Studio route goes now, keeping the rest of its query; undefined when `pathname`
 * is no old route:
 * - `/environments/<id>` → `/agents/<id>`, and `/environments?selected=<id>&tab=` → its tab
 * - `/environments` → `/agents` (its `manifest` and `label` filters kept)
 * - `/settings/credentials?environment=<id>` and `/vault?environment=<id>` → its Vault tab
 * - those without an Environment, and `/sandboxes` → `/agents`
 * - `/settings` and `/settings/overview` → the Tenant's page, `/settings/models` → its Models tab
 * - `/agent-manifests` → its Manifests tab, and `/agent-manifests/<name>?version=` → that tab with
 *   the manifest open beside the list
 * - `/` and `/sessions` → `/agents`, Studio's home; `/sessions?agent=<id>` → that Agent's page,
 *   which opens on its sessions (a session always runs on one Agent, so its sessions live there)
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
  if (/^\/environments\/?$/u.test(pathname)) {
    const selected = query.get("selected");
    if (!selected) return withQuery("/agents", query);
    const tab = legacyTab(query.get("tab"));
    return withQuery(agentPath(selected, tab), rest(["selected", "tab"]));
  }
  const segment = pathname.match(/^\/environments\/([^/]+)\/?$/u)?.[1];
  // The segment stays as it was encoded: an Agent's id is the Environment's.
  if (segment !== undefined) return withQuery(`/agents/${segment}`, query);
  if (/^\/(?:settings\/credentials|vault)\/?$/u.test(pathname)) {
    const environment = query.get("environment");
    return environment
      ? withQuery(agentPath(environment, "vault"), rest(["environment"]))
      : withQuery("/agents", rest(["environment"]));
  }
  if (/^\/sandboxes\/?$/u.test(pathname)) return withQuery("/agents", query);
  if (/^\/settings(?:\/overview)?\/?$/u.test(pathname)) return withQuery(tenantPath(), query);
  if (/^\/settings\/models\/?$/u.test(pathname)) return withQuery(tenantPath("models"), query);
  if (/^\/agent-manifests\/?$/u.test(pathname)) return withQuery(manifestPath(), query);
  const manifest = pathname.match(/^\/agent-manifests\/([^/]+)\/?$/u)?.[1];
  if (manifest !== undefined) {
    let name: string;
    try {
      name = decodeURIComponent(manifest);
    } catch {
      // Not a valid encoding: the page says the manifest is not found.
      return undefined;
    }
    return withQuery(manifestPath(name), query);
  }
  if (pathname === "/" || /^\/sessions\/?$/u.test(pathname)) {
    const agent = query.get("agent");
    return agent ? withQuery(agentPath(agent), rest(["agent"])) : withQuery("/agents", query);
  }
  return undefined;
}
