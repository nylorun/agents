import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  BrowserRouter,
  Routes,
  Route,
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { Tabs as TabsPrimitive } from "radix-ui";
import { ArrowDown, PanelRight, RefreshCw } from "lucide-react";
import { Workspaces } from "@/components/workspaces";
import { Agents } from "@/components/agent-definitions";
import { Sessions } from "@/components/sessions";
import { NewSessionProvider } from "@/components/new-session";
import { useAgentCatalog } from "@/resources/agents";
import { workspaceFilter } from "@/workspace-list";
import { WorkspacePage } from "@/components/workspace-page";
import { SessionWorkspacePanel } from "@/components/session-workspace";
import { Artifacts, SessionArtifacts } from "@/components/artifacts";
import { artifactReferences } from "@/resources/artifacts";
import { AppSidebar } from "@/components/app-sidebar";
import { TenantPage } from "@/components/tenant-page";
import { TenantOverview } from "@/components/tenant-overview";
import { ViewErrorBoundary } from "@/components/view-error-boundary";
import { AgentManifestPanel } from "@/components/agent-manifest-panel";
import { EventDetails } from "@/components/event-details";
import { EventTable } from "@/components/event-table";
import { TurnTrace } from "@/components/turn-trace";
import { MessageActions } from "@/components/message-actions";
import { IterationTimeline } from "@/components/iteration-timeline";
import { SessionComposer } from "@/components/session-composer";
import { ContextChip, SessionUsage } from "@/components/session-usage";
import { fullTime, shortTime } from "@/time-format";
import { AttachmentPreview } from "@/components/attachment-preview";
import { ToolTraceBadges } from "@/components/tool-trace";
import type { ComposerAttachment } from "@/attachments";
import { HeaderSlot, HeaderSlotContext } from "@/components/header-slot";
import { ViewOption, ViewSwitch } from "@/components/view-switch";
import { SessionIdCopy, SessionStatus } from "@/components/session-meta";
import { Separator } from "@/components/ui/separator";
import { useStickToBottom } from "@/hooks/use-stick-to-bottom";
import { WorkflowLinkBanner } from "@/components/workflow-link-banner";
import { WorkflowTree } from "@/components/workflow-tree";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import {
  toolLabel,
  toolTrace,
  agentOf,
  eventLabel,
  mergeStudioEvents,
  type StudioEvent,
} from "@/event-presentation";
import { trackPageView } from "@/analytics";
import { type StudioTenantInfo } from "@/config";
import {
  embedSession,
  embedded,
  onEmbedNavigate,
  postToEmbedder,
} from "@/embed/index.ts";
import {
  EmbedSessionUnavailableError,
  type EmbedStatus,
} from "@/embed/session.ts";
import {
  StudioSignedOutError,
  createTenantClient,
  fetchHello,
  tenantHref,
  tenantScope,
} from "@/proxy-client";
import { loadSessions } from "@/session-list";
import { STUDIO_OWNER, loadSessionDefinition, newSessionTarget } from "@/session-open";
import {
  agentRoute,
  legacyRedirect as legacyRedirectOf,
  sessionRoute,
  workspacePath,
  workspaceRoute,
} from "@/agent-path";
import { rejectionOf } from "@/resources/reads";
import type { PinnedManifestState } from "@/manifest/model";
import { ApprovalCard } from "@/components/approval-card";
import { Markdown } from "@/components/markdown";
import { pendingApprovals } from "@/approvals";
import {
  defaultEventsView,
  inspectorPlace,
  type AgentTabView,
  type EventsTabView,
  type FilesTabView,
  type InspectorTab,
} from "@/inspector-tabs";
import type { AgentManifest, Connection } from "@/studio-types";
import {
  isWorkflowManifest,
  iterationTimelineFromEvents,
  linksFromEvents,
  liveStatusFromEvents,
  lookupWorkflowLink,
  rememberWorkflowLinks,
  treeFromManifest,
  type IterationRecord,
  type WorkflowTreeNode,
} from "@/workflow";

export type { AgentManifest, Connection, SessionSummary } from "@/studio-types";

function studioClient(tenantId: string) {
  return createTenantClient(tenantId);
}

type BootState =
  | { kind: "booting" }
  | { kind: "signed-out" }
  | { kind: "waiting-for-app" }
  | { kind: "unreachable"; message: string }
  | { kind: "runtime-incompatible"; message: string }
  | { kind: "tenant-unavailable"; message: string }
  | { kind: "ready"; tenant: StudioTenantInfo };

function StatusScreen({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <main className="mx-auto flex min-h-svh w-full max-w-lg flex-col justify-center gap-4 p-8">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <div className="space-y-3 text-muted-foreground">{children}</div>
    </main>
  );
}
const pretty = (value: unknown) =>
  typeof value === "string" ? value : JSON.stringify(value, null, 2);

const code =
  "rounded bg-muted px-1.5 py-0.5 font-mono text-sm text-foreground";

/** Where Studio remembers whether the session inspector is shown. */
const INSPECTOR_STORAGE_KEY = "nylorun.studio.inspector";

function inspectorShownAtFirst(): boolean {
  try {
    return window.localStorage.getItem(INSPECTOR_STORAGE_KEY) !== "hidden";
  } catch {
    return true;
  }
}

function rememberInspector(shown: boolean): void {
  try {
    window.localStorage.setItem(INSPECTOR_STORAGE_KEY, shown ? "shown" : "hidden");
  } catch {
    /* Storage is optional: the toggle still works for this page. */
  }
}

/** A chat message's time, shown while the message is hovered or focused. */
function MessageTime({ value }: { value: string }) {
  return (
    <time
      dateTime={value}
      title={fullTime(value)}
      className="text-xs tabular-nums text-muted-foreground opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
    >
      {shortTime(value)}
    </time>
  );
}

/** A chat message's author, then its time and ⋯ menu, shown on hover or focus. */
function MessageHeader({
  label,
  time,
  text,
  onViewEvent,
}: Readonly<{ label: string; time: string; text: string; onViewEvent: () => void }>) {
  return (
    <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
      {label}
      <span className="flex items-center gap-1.5">
        <MessageTime value={time} />
        <MessageActions label={label} text={text} onViewEvent={onViewEvent} />
      </span>
    </div>
  );
}

/** A person's message as text: its content, then its text parts. */
function messageText(payload: Readonly<Record<string, unknown>>): string {
  const parts = Array.isArray(payload.parts)
    ? payload.parts.flatMap((part: unknown) =>
        typeof part === "object" &&
        part !== null &&
        (part as { type?: unknown }).type === "text"
          ? [String((part as { text?: unknown }).text)]
          : [],
      )
    : [];
  return [String(payload.content ?? ""), ...parts].filter((entry) => entry !== "").join("\n\n");
}

const tabTrigger =
  "border-b-2 border-transparent px-0 pb-3 text-sm font-medium text-muted-foreground outline-none transition-colors hover:text-foreground data-[state=active]:border-primary data-[state=active]:text-foreground";


const inspectorPanel = "flex min-h-0 flex-1 flex-col overflow-hidden outline-none";

/**
 * Studio serves its installation's one Tenant. `/tenants/<id>/…` is its
 * dashboard, with the router based at `/tenants/<id>` so its routes
 * (`/sessions/…`, `/tenant`) stay Tenant-relative. The server
 * redirects `/` there.
 */
export default function App() {
  const scope = tenantScope(window.location.pathname);
  return (
    <BrowserRouter basename={scope?.basename ?? "/"}>
      {embedded() ? <EmbedRouteSync basename={scope?.basename ?? ""} /> : null}
      <PageViews basename={scope?.basename ?? ""} />
      <Routes>
        <Route path="*" element={<StudioRoot tenantId={scope?.tenantId} />} />
      </Routes>
    </BrowserRouter>
  );
}

/** Reports each route as a page view (a no-op while analytics is off). */
function PageViews({ basename }: { basename: string }) {
  const location = useLocation();
  useEffect(() => {
    trackPageView(`${basename}${location.pathname}`);
  }, [basename, location.pathname]);
  return null;
}

/** The embed session's status, re-rendered on change (always "ready" outside embed mode). */
function useEmbedStatus(): EmbedStatus {
  const session = embedSession();
  const [status, setStatus] = useState<EmbedStatus>(session?.status() ?? "ready");
  useEffect(() => session?.subscribe(setStatus), [session]);
  return status;
}

/**
 * Embed mode: reports every route to the embedder (`route.changed`) and follows
 * its `navigate`. A route outside this Tenant is refused: Studio serves one.
 */
function EmbedRouteSync({ basename }: { basename: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const status = useEmbedStatus();
  // Posting needs the embedder's origin, known once `init` arrived: report the
  // route again when the session is ready.
  useEffect(() => {
    if (status !== "ready") return;
    const path = location.pathname === "/" ? "" : location.pathname;
    postToEmbedder({ kind: "route.changed", route: `${basename}${path}` || "/" });
  }, [basename, location.pathname, status]);
  useEffect(
    () =>
      onEmbedNavigate((route) => {
        if (basename === "" || (route !== basename && !route.startsWith(`${basename}/`))) {
          postToEmbedder({
            kind: "error",
            code: "route_other_tenant",
            message: "This Studio serves only its installation's Tenant.",
          });
          return;
        }
        void navigate(route.slice(basename.length) || "/");
      }),
    [basename, navigate],
  );
  return null;
}

function StudioRoot({ tenantId }: { tenantId?: string }) {
  const location = useLocation();
  const [boot, setBoot] = useState<BootState>({ kind: "booting" });
  const [attempt, setAttempt] = useState(0);
  const embedStatus = useEmbedStatus();
  // A session that arrives after Studio gave up waiting starts it again.
  useEffect(() => {
    if (embedStatus === "ready" && boot.kind === "waiting-for-app")
      setAttempt((value) => value + 1);
  }, [embedStatus, boot.kind]);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const hello = await fetchHello();
        if (cancelled) return;
        if (!hello.runtime.compatible) {
          setBoot({
            kind: "runtime-incompatible",
            message:
              hello.runtime.message ??
              "The Runtime is incompatible with this Studio.",
          });
          return;
        }
        const tenant = hello.tenant;
        if (tenant.state !== "open" || tenant.id === null) {
          setBoot({
            kind: "tenant-unavailable",
            message: tenant.message ?? "The Tenant is unavailable.",
          });
          return;
        }
        setBoot({
          kind: "ready",
          tenant: { id: tenant.id, name: tenant.name ?? tenant.id },
        });
      } catch (cause) {
        if (cancelled) return;
        if (cause instanceof EmbedSessionUnavailableError)
          setBoot({ kind: "waiting-for-app" });
        else if (cause instanceof StudioSignedOutError)
          setBoot({ kind: "signed-out" });
        else
          setBoot({
            kind: "unreachable",
            message: cause instanceof Error ? cause.message : String(cause),
          });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (boot.kind === "booting") {
    // Embedded, the shell shows nothing until the app has signed it in.
    if (embedded()) return <main className="min-h-svh" aria-busy="true" />;
    return (
      <StatusScreen title="Connecting to Studio">
        <p>Checking the Studio session…</p>
      </StatusScreen>
    );
  }
  if (boot.kind === "waiting-for-app") {
    return (
      <StatusScreen title="Waiting for the app">
        <p>Studio has not been signed in by the app that shows it.</p>
        <Button variant="outline" onClick={() => embedSession()?.retry()}>
          Try again
        </Button>
      </StatusScreen>
    );
  }
  if (boot.kind === "signed-out") {
    return (
      <StatusScreen title="Sign in to Studio">
        <p>
          Run <code className={code}>npx nylorun studio</code> in a terminal.
          It opens Studio here, signed in for 30 days.
        </p>
      </StatusScreen>
    );
  }
  if (boot.kind === "unreachable") {
    return (
      <StatusScreen title="Studio is unavailable">
        <p>{boot.message}</p>
        <p>
          Check the Tenant with <code className={code}>nylorun status</code>.
        </p>
      </StatusScreen>
    );
  }
  if (boot.kind === "runtime-incompatible") {
    return (
      <StatusScreen title="Runtime incompatible">
        <p>{boot.message}</p>
      </StatusScreen>
    );
  }
  if (boot.kind === "tenant-unavailable") {
    return (
      <StatusScreen title="Tenant unavailable">
        <p>{boot.message}</p>
        <p>
          Check the Tenant with <code className={code}>npx nylorun status</code>.
        </p>
        <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
          Try again
        </Button>
      </StatusScreen>
    );
  }
  const tenant = boot.tenant;
  if (tenantId === undefined) return <OpenTenant tenant={tenant} />;
  if (tenantId !== tenant.id) {
    return (
      <StatusScreen title="Tenant not found">
        <p>
          This Studio serves the Tenant{" "}
          <code className={code}>{tenant.name}</code>, not{" "}
          <code className={code}>{tenantId}</code>.
        </p>
        {embedded() ? null : (
          <p>
            <a className="text-primary underline" href={tenantHref(tenant.id)}>
              Open {tenant.name}
            </a>
          </p>
        )}
      </StatusScreen>
    );
  }
  // A failed RouteSwitch takes its sidebar with it: the next route (back, or an
  // embedder's `navigate`) renders it again.
  return (
    <ViewErrorBoundary resetKey={location.pathname}>
      <RouteSwitch tenant={tenant} />
    </ViewErrorBoundary>
  );
}

/**
 * A path outside `/tenants/<id>` (the server already redirects `/`): a browser
 * tab moves to the Tenant; an embedded Studio waits for the app to navigate.
 */
function OpenTenant({ tenant }: { tenant: StudioTenantInfo }) {
  useEffect(() => {
    if (!embedded()) window.location.replace(tenantHref(tenant.id));
  }, [tenant.id]);
  return embedded() ? (
    <StatusScreen title="No Tenant route">
      <p>
        Open Studio on <code className={code}>{tenantHref(tenant.id)}</code>{" "}
        from the app.
      </p>
    </StatusScreen>
  ) : (
    <main className="min-h-svh" aria-busy="true" />
  );
}

/** Where the route is: which page, and the id or name it names. */
type Place =
  | { page: "agents"; name?: string }
  | { page: "workspaces"; id?: string }
  | { page: "sessions"; id?: string }
  | { page: "tenant" }
  | { page: "artifacts" }
  | { page: "not-found"; what: RouteNotFoundProps["what"]; segment: string };

function placeOf(pathname: string): Place {
  const agent = agentRoute(pathname);
  if (agent?.kind === "invalid") return { page: "not-found", what: "agent", segment: agent.segment };
  if (agent) return agent.kind === "agent" ? { page: "agents", name: agent.id } : { page: "agents" };
  const workspace = workspaceRoute(pathname);
  if (workspace?.kind === "invalid") return { page: "not-found", what: "workspace", segment: workspace.segment };
  if (workspace) return workspace.kind === "workspace" ? { page: "workspaces", id: workspace.id } : { page: "workspaces" };
  const session = sessionRoute(pathname);
  if (session?.kind === "invalid") return { page: "not-found", what: "session", segment: session.segment };
  if (session) return session.kind === "session" ? { page: "sessions", id: session.id } : { page: "sessions" };
  if (/^\/tenant\/?$/u.test(pathname)) return { page: "tenant" };
  if (/^\/artifacts\/?$/u.test(pathname)) return { page: "artifacts" };
  return { page: "not-found", what: "page", segment: pathname };
}

const PAGE_TITLES = {
  agents: "Agents",
  workspaces: "Workspaces",
  sessions: "Sessions",
  tenant: "Tenant",
  artifacts: "Artifacts",
} as const;

/** The header's place: the page, then the agent or workspace open on it. */
function Breadcrumb({ place }: Readonly<{ place: Place }>) {
  if (place.page === "not-found") return <strong className="max-w-64 shrink-0 truncate">Nylorun Studio</strong>;
  const title = PAGE_TITLES[place.page];
  const item = place.page === "agents" ? place.name : place.page === "workspaces" ? place.id : undefined;
  // A session's id is in the header beside it, with its status.
  const nested = item !== undefined || (place.page === "sessions" && place.id !== undefined);
  if (!nested) return <strong className="max-w-64 shrink-0 truncate">{title}</strong>;
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 shrink items-center gap-1.5 text-sm">
      <Link to={`/${place.page}`} className="shrink-0 text-muted-foreground hover:text-foreground">
        {title}
      </Link>
      <span aria-hidden className="text-muted-foreground/60">
        /
      </span>
      {item !== undefined ? (
        <strong className="truncate font-mono text-[13px]" aria-current="page">
          {item}
        </strong>
      ) : null}
    </nav>
  );
}

/**
 * The dashboard's frame and the page its route names: the agents (`/agents`, `/agents/<name>`),
 * the sessions (`/sessions`, `/sessions/<id>`), the workspaces (`/workspaces`,
 * `/workspaces/<id>`), the Tenant and its artifacts. The routes Studio used before redirect.
 */
function RouteSwitch({ tenant }: { tenant: StudioTenantInfo }) {
  const location = useLocation();
  const embedStatus = useEmbedStatus();
  const [connection, setConnection] = useState<Connection>({
    status: "Connecting",
    sessions: [],
  });
  const [error, setError] = useState("");
  const [headerStart, setHeaderStart] = useState<HTMLDivElement | null>(null);
  const [headerEnd, setHeaderEnd] = useState<HTMLDivElement | null>(null);
  const headerSlots = useMemo(
    () => ({ start: headerStart, end: headerEnd }),
    [headerStart, headerEnd],
  );
  const catalog = useAgentCatalog(tenant.id);
  const { reload: reloadCatalog } = catalog;
  const loadList = useCallback(async () => {
    try {
      const sessions = await loadSessions(studioClient(tenant.id));
      setConnection({ status: "Running", url: "Runtime", sessions });
      setError("");
    } catch (e) {
      setError(String(e));
      setConnection((c) => ({ ...c, status: "Offline" }));
    }
  }, [tenant.id]);
  // The sessions, the agents and the workspaces, whose states a turn changes.
  const refresh = useCallback(async () => {
    reloadCatalog();
    await loadList();
  }, [reloadCatalog, loadList]);
  // The header's Refresh: an open page reads itself and its open tab again.
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    void loadList();
  }, [loadList]);
  const waiting =
    connection.status === "Running" &&
    catalog.status === "Ready" &&
    catalog.manifests.length === 0 &&
    catalog.manifestsError === "" &&
    catalog.agents.length === 0 &&
    connection.sessions.length === 0;
  // Until the first agent is published, look for it every few seconds.
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(timer);
  }, [waiting, refresh]);
  const legacyRedirect = legacyRedirectOf(location.pathname, location.search);
  const place = placeOf(location.pathname);
  // Each move to another list or page reads the lists again, so they and the sidebar follow what
  // was published, made or deleted.
  const catalogLocation = place.page === "not-found" ? undefined : location.pathname;
  const lastCatalogLocation = useRef(catalogLocation);
  useEffect(() => {
    const previous = lastCatalogLocation.current;
    lastCatalogLocation.current = catalogLocation;
    if (catalogLocation !== undefined && catalogLocation !== previous) void refresh();
  }, [catalogLocation, refresh]);
  return (
    <NewSessionProvider
      tenantId={tenant.id}
      catalog={catalog}
      sessions={connection.sessions}
      onCreated={() => void refresh()}
    >
    <SidebarProvider className="h-svh overflow-hidden">
      <AppSidebar
        connection={connection}
        tenant={tenant}
        catalog={catalog}
        place={
          place.page === "not-found"
            ? {}
            : {
                page: place.page,
                ...(place.page === "agents" && place.name !== undefined ? { id: place.name } : {}),
                ...((place.page === "workspaces" || place.page === "sessions") && place.id !== undefined
                  ? { id: place.id }
                  : {}),
              }
        }
      />
      <SidebarInset className="flex h-svh min-h-0 min-w-0 flex-col overflow-hidden">
        <HeaderSlotContext.Provider value={headerSlots}>
        <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
          <SidebarTrigger />
          <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-5" />
          <Breadcrumb place={place} />
          <div ref={setHeaderStart} className="flex min-w-0 items-center gap-2 overflow-hidden" />
          {embedStatus === "reconnecting" || embedStatus === "failed" ? (
            <Badge variant="outline" role="status">
              {embedStatus === "reconnecting" ? "Reconnecting…" : "Disconnected"}
            </Badge>
          ) : null}
          <div ref={setHeaderEnd} className="ml-auto flex min-w-0 items-center gap-3" />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh"
            title="Refresh"
            onClick={() => {
              setRevision((n) => n + 1);
              void refresh();
            }}
          >
            <RefreshCw />
          </Button>
        </header>
        {error && (
          <p role="alert" className="shrink-0 p-4 text-destructive">
            {error}
          </p>
        )}
        {/* One broken view shows an error panel; the sidebar and header stay. */}
        <ViewErrorBoundary resetKey={location.pathname}>
          {legacyRedirect !== undefined ? (
            <Navigate to={`${legacyRedirect}${location.hash}`} replace />
          ) : place.page === "not-found" ? (
            <RouteNotFound what={place.what} segment={place.segment} />
          ) : place.page === "sessions" && place.id !== undefined ? (
            <SessionWorkspace key={place.id} sessionId={place.id} tenantId={tenant.id} refresh={refresh} />
          ) : place.page === "sessions" ? (
            waiting ? (
              <TenantOverview tenant={tenant} waitingForAgents />
            ) : (
              <Sessions catalog={catalog} sessions={connection.sessions} status={connection.status} />
            )
          ) : place.page === "agents" ? (
            <Agents
              tenantId={tenant.id}
              catalog={catalog}
              sessions={connection.sessions}
              {...(place.name === undefined ? {} : { selected: place.name })}
            />
          ) : place.page === "workspaces" && place.id !== undefined ? (
            <WorkspacePage
              key={place.id}
              tenantId={tenant.id}
              id={place.id}
              sessions={connection.sessions}
              revision={revision}
              onChanged={reloadCatalog}
            />
          ) : place.page === "workspaces" ? (
            <Workspaces
              tenantId={tenant.id}
              catalog={catalog}
              sessions={connection.sessions}
              filter={workspaceFilter(location.search)}
            />
          ) : place.page === "tenant" ? (
            <TenantPage
              tenant={tenant}
              catalog={catalog}
              revision={revision}
              onChanged={() => void refresh()}
            />
          ) : (
            <Artifacts tenantId={tenant.id} />
          )}
        </ViewErrorBoundary>
        </HeaderSlotContext.Provider>
      </SidebarInset>
    </SidebarProvider>
    </NewSessionProvider>
  );
}

type RouteNotFoundProps = {
  what: "agent" | "workspace" | "session" | "page";
  segment: string;
};

const NOT_FOUND_TITLES: Record<RouteNotFoundProps["what"], string> = {
  agent: "Agent not found",
  workspace: "Workspace not found",
  session: "Session not found",
  page: "Page not found",
};

/** A route segment that names nothing (it does not decode). */
function RouteNotFound({ what, segment }: RouteNotFoundProps) {
  return (
    <section className="mx-auto w-full max-w-3xl flex-1 p-8">
      <h1 className="text-2xl font-semibold">{NOT_FOUND_TITLES[what]}</h1>
      <p className="mt-2 text-muted-foreground">
        This Tenant has no {what} <code className={code}>{segment}</code>.
      </p>
    </section>
  );
}

type SessionLoad =
  | { kind: "loading" }
  | {
      kind: "ready";
      workspace: string;
      definition: AgentManifest;
      pinned: PinnedManifestState;
      hasSandbox: boolean;
    }
  | { kind: "not-found" }
  | { kind: "failed"; message: string; fix?: string };

/**
 * A session's page (`/sessions/<id>`): opens the session by reading it. Only Studio's own "New
 * session" creates one, on the agent and in the workspace its navigation state names: a PUT with
 * Studio's parameters would answer 409 for a session an application created with another owner,
 * agent or info. What it runs is the loop manifest it pinned.
 */
function SessionWorkspace({
  sessionId,
  tenantId,
  refresh,
}: {
  sessionId: string;
  tenantId: string;
  refresh: () => Promise<void>;
}) {
  const location = useLocation();
  const target = newSessionTarget(location.state);
  const targetAgent = target?.agent;
  const targetWorkspace = target?.workspace;
  const [load, setLoad] = useState<SessionLoad>({ kind: "loading" });
  useEffect(() => {
    const abort = new AbortController();
    const sdk = studioClient(tenantId);
    void (async () => {
      // The workspace the session runs in.
      let workspace: string;
      try {
        workspace = (await sdk.session(sessionId).inspect(abort.signal)).workspace;
      } catch (cause) {
        if ((cause as { status?: unknown }).status !== 404) throw cause;
        if (targetAgent === undefined) {
          if (!abort.signal.aborted) setLoad({ kind: "not-found" });
          return;
        }
        await sdk.createSession({
          id: sessionId,
          agent: targetAgent,
          ...(targetWorkspace === undefined ? {} : { workspace: targetWorkspace }),
          ownerUserId: STUDIO_OWNER,
        });
        workspace = (await sdk.session(sessionId).inspect(abort.signal)).workspace;
        // The sidebar and the lists show the new session and its workspace.
        void refresh();
      }
      const [{ definition, pinned }, hasSandbox] = await Promise.all([
        loadSessionDefinition(sdk, sessionId, workspace, abort.signal),
        // A workspace that cannot be read, such as a deleted one, counts as a sandbox.
        sdk.workspaces.get(workspace, { signal: abort.signal }).then(
          (found) => found.kind !== "none",
          () => true,
        ),
      ]);
      if (!abort.signal.aborted)
        setLoad({ kind: "ready", workspace, definition, pinned, hasSandbox });
    })().catch((cause: unknown) => {
      if (abort.signal.aborted) return;
      const rejection = rejectionOf(cause);
      setLoad({
        kind: "failed",
        message: rejection.message,
        ...(rejection.fix === undefined ? {} : { fix: rejection.fix }),
      });
    });
    return () => abort.abort();
  }, [tenantId, sessionId, targetAgent, targetWorkspace, refresh]);

  if (load.kind === "loading")
    return <p className="p-8 text-muted-foreground">Opening the session…</p>;
  if (load.kind !== "ready")
    return (
      <section className="mx-auto w-full max-w-3xl flex-1 p-8">
        <h1 className="text-2xl font-semibold">
          {load.kind === "not-found" ? "Session not found" : "Session unavailable"}
        </h1>
        <p role="alert" className="mt-2 text-muted-foreground">
          {load.kind === "not-found" ? (
            <>
              This Tenant has no session <code className={code}>{sessionId}</code>.
            </>
          ) : (
            load.message
          )}
        </p>
        {load.kind === "failed" && load.fix ? (
          <p className="mt-2 text-sm">
            <span className="font-medium">Fix: </span>
            {load.fix}
          </p>
        ) : null}
      </section>
    );
  return (
    <SessionView
      agent={load.definition}
      workspace={load.workspace}
      pinned={load.pinned}
      hasSandbox={load.hasSandbox}
      sessionId={sessionId}
      tenantId={tenantId}
      refresh={refresh}
    />
  );
}

function SessionView({
  agent,
  workspace,
  pinned,
  hasSandbox,
  sessionId,
  tenantId,
  refresh,
}: {
  /** What the session runs: the loop manifest it pinned. */
  agent: AgentManifest;
  /** The workspace it runs in. */
  workspace: string;
  pinned: PinnedManifestState;
  hasSandbox: boolean;
  sessionId: string;
  tenantId?: string;
  refresh: () => Promise<void>;
}) {
  const workflowManifest = isWorkflowManifest(agent.manifest)
    ? agent.manifest
    : undefined;
  const isWorkflow = workflowManifest !== undefined;
  const [events, setEvents] = useState<readonly StudioEvent[]>([]);
  const [content, setContent] = useState("");
  const [attachments, setAttachments] = useState<readonly ComposerAttachment[]>([]);
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [activeTab, setActiveTab] = useState<InspectorTab>("events");
  const [agentView, setAgentView] = useState<AgentTabView>("version");
  const [filesView, setFilesView] = useState<FilesTabView>("workspace");
  const [eventsView, setEventsView] = useState<EventsTabView>(defaultEventsView(isWorkflow));
  // The turn the Trace view shows; none means the latest.
  const [traceTurn, setTraceTurn] = useState<string | undefined>();
  const [selectedEvent, setSelectedEvent] = useState<StudioEvent | undefined>();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [inspectorShown, setInspectorShown] = useState(inspectorShownAtFirst);
  const toggleInspector = (): void => {
    setInspectorShown((shown) => {
      rememberInspector(!shown);
      return !shown;
    });
  };
  const [selectedNode, setSelectedNode] = useState<WorkflowTreeNode | undefined>();
  const [selectedIteration, setSelectedIteration] = useState<
    IterationRecord | undefined
  >();
  const workflowLink = lookupWorkflowLink(sessionId);
  const [sessionQuery, setSessionQuery] = useSearchParams();
  useEffect(() => {
    const place = inspectorPlace(sessionQuery.get("inspector"), sessionQuery.get("view"), isWorkflow);
    setActiveTab(place.tab);
    // The other tab keeps the view it was left on.
    if (place.tab === "agent") setAgentView(place.agentView);
    if (place.tab === "files") setFilesView(place.filesView);
    if (place.tab === "events") setEventsView(place.eventsView);
  }, [sessionQuery, isWorkflow]);
  function openArtifact(id: string, version: number) {
    const query = new URLSearchParams(sessionQuery);
    query.set("inspector", "files");
    query.set("view", filesView);
    query.set("artifact", id);
    query.set("artifactVersion", String(version));
    query.set("artifactTab", "preview");
    query.delete("artifactFile");
    setSessionQuery(query);
  }

  useEffect(() => {
    if (!tenantId) {
      setError("Studio is missing a Tenant id.");
      return;
    }
    const abort = new AbortController();
    const sdk = studioClient(tenantId);
    const current = sdk.session(sessionId);
    void (async () => {
      const history = await current.history({ signal: abort.signal });
      if (abort.signal.aborted) return;
      const loaded = mergeStudioEvents(
        [],
        history.items.map((event) => ({ ...event, committed: true })),
      );
      setEvents(loaded);
      if (isWorkflow) {
        rememberWorkflowLinks(
          linksFromEvents(loaded, sessionId),
        );
      }
      const inspect = await current.inspect(abort.signal);
      setStatus(inspect.status);
      await refresh();
      for await (const event of current.observe({
        cursor: history.cursor ?? undefined,
        signal: abort.signal,
      })) {
        setEvents((previous) => {
          const next = mergeStudioEvents(previous, [
            { ...event, committed: false },
          ]);
          if (isWorkflow) {
            rememberWorkflowLinks(
              linksFromEvents(next, sessionId),
            );
          }
          return next;
        });
        if (event.type.startsWith("turn.")) {
          setStatus(event.type.slice(5));
          void refresh();
        } else if (event.type === "command.message") setStatus("running");
      }
    })().catch((e) => {
      if (!abort.signal.aborted) setError(String(e));
    });
    return () => abort.abort();
  }, [sessionId, refresh, tenantId, isWorkflow]);

  useEffect(() => {
    setSelectedEvent(undefined);
    setDetailsOpen(false);
    setSelectedNode(undefined);
    setSelectedIteration(undefined);
    // An uploaded attachment belongs to its session.
    setAttachments([]);
  }, [sessionId, isWorkflow]);

  const {
    scroller: chatScroller,
    content: chatContent,
    atBottom: atLatest,
    scrollToBottom: scrollToLatest,
  } = useStickToBottom(sessionId);

  const busy =
    sending || ["loading", "running", "runnable", "waiting"].includes(status);
  // Tool calls the Tool Gate holds for a person.
  const approvals = useMemo(() => pendingApprovals(events), [events]);

  const attach = useCallback((files: readonly File[]) => {
    setAttachments((previous) => [
      ...previous,
      ...files.map((file) => ({ id: crypto.randomUUID(), file })),
    ]);
  }, []);
  const removeAttachment = useCallback((id: string) => {
    setAttachments((previous) => previous.filter((item) => item.id !== id));
  }, []);
  const markAttachment = (id: string, change: Partial<ComposerAttachment>) =>
    setAttachments((previous) =>
      previous.map((item) => (item.id === id ? { ...item, ...change } : item)),
    );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!tenantId || (!content.trim() && attachments.length === 0) || busy) return;
    scrollToLatest();
    setSending(true);
    setStatus("running");
    setError("");
    const sdk = studioClient(tenantId);
    const session = sdk.session(sessionId);
    try {
      // Each file once: a resend after a refusal names the artifacts already uploaded.
      const files: { artifactId: string; version: number }[] = [];
      for (const attachment of attachments) {
        let uploaded = attachment.uploaded;
        if (!uploaded) {
          try {
            const reply = await sdk.artifacts.upload(attachment.file, {
              name: attachment.file.name,
              sessionId,
              contentType: attachment.file.type || "application/octet-stream",
            });
            uploaded = { artifactId: reply.artifact.artifactId, version: reply.version.version };
            markAttachment(attachment.id, { uploaded, error: undefined });
          } catch (cause) {
            markAttachment(attachment.id, { error: "Upload failed" });
            throw cause;
          }
        } else if (attachment.error) markAttachment(attachment.id, { error: undefined });
        files.push(uploaded);
      }
      const idempotencyKey = crypto.randomUUID();
      if (files.length === 0) await session.input(content, { idempotencyKey });
      else
        await session.inputParts(
          [
            ...(content.trim() ? [{ type: "text" as const, text: content }] : []),
            ...files.map((file) => ({ type: "file" as const, ...file })),
          ],
          { idempotencyKey },
        );
      setContent("");
      setAttachments([]);
    } catch (e) {
      // The draft stays, with its uploaded files, to send again.
      setError(String(e));
      try {
        setStatus((await session.inspect()).status);
      } catch {
        setStatus("idle");
      }
    } finally {
      setSending(false);
    }
  }

  function stop() {
    if (!tenantId) return;
    void studioClient(tenantId)
      .session(sessionId)
      .cancel({ idempotencyKey: crypto.randomUUID() })
      .catch((e) => setError(String(e)));
  }

  if (!tenantId) {
    return (
      <p role="alert" className="p-4 text-destructive">
        Studio is missing a Tenant id.
      </p>
    );
  }

  const openEvent = (event: StudioEvent): void => {
    setSelectedEvent(event);
    setDetailsOpen(true);
  };
  const showInspector = (tab: InspectorTab, view?: string): void => {
    const query = new URLSearchParams(sessionQuery);
    query.set("inspector", tab);
    if (view) query.set("view", view);
    else query.delete("view");
    setSessionQuery(query);
  };
  const changeTab = (value: string): void => {
    const nextTab = value as InspectorTab;
    setActiveTab(nextTab);
    // A tab opens on the view it was left on.
    showInspector(
      nextTab,
      nextTab === "agent"
        ? agentView
        : nextTab === "files"
          ? filesView
          : nextTab === "events"
            ? eventsView
            : undefined,
    );
    if (nextTab !== "events") setDetailsOpen(false);
  };
  // A chat message's "View event": its row in the Events tab, with the inspector shown.
  const viewEvent = (event: StudioEvent): void => {
    if (!inspectorShown) toggleInspector();
    changeTab("events");
    openEvent(event);
  };
  const changeAgentView = (value: string): void => {
    setAgentView(value as AgentTabView);
    showInspector("agent", value);
  };
  const changeFilesView = (value: string): void => {
    setFilesView(value as FilesTabView);
    showInspector("files", value);
  };
  const changeEventsView = (value: string): void => {
    setEventsView(value as EventsTabView);
    showInspector("events", value);
  };
  // An event's "Open trace": its turn in the Trace view.
  const openTrace = (turnId: string): void => {
    setTraceTurn(turnId);
    setDetailsOpen(false);
    changeEventsView("trace");
  };
  // A span's "Open event": its row in the log, with its details.
  const openSpanEvent = (event: StudioEvent): void => {
    changeEventsView("log");
    openEvent(event);
  };
  const showDetails =
    inspectorShown && activeTab === "events" && detailsOpen && selectedEvent !== undefined;

  const chronological = [...events].reverse();
  const liveByPath = liveStatusFromEvents(chronological);
  const tree =
    workflowManifest !== undefined
      ? treeFromManifest(workflowManifest)
      : undefined;
  const iterations =
    workflowManifest !== undefined
      ? iterationTimelineFromEvents(chronological)
      : [];

  // A new or changed artifact reads the Files tab again.
  const artifactRevision = events
    .filter((e) => e.type.startsWith("artifact."))
    .map((e) => e.eventId)
    .join("|");
  // Newest-first in the Events table; chat stays chronological.
  const chatEvents = chronological;
  const eventLog = <EventTable events={events} sessionId={sessionId} selected={selectedEvent} onSelect={openEvent} />;
  const turnTrace = (
    <TurnTrace
      tenantId={tenantId}
      sessionId={sessionId}
      events={chronological}
      turnId={traceTurn}
      onTurn={setTraceTurn}
      onOpenEvent={openSpanEvent}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {workflowLink && !workflowManifest ? (
        <WorkflowLinkBanner link={workflowLink} />
      ) : null}
      <ResizablePanelGroup
        orientation="horizontal"
        className="min-h-0 flex-1 overflow-hidden"
      >
      <ResizablePanel id="chat" defaultSize={!inspectorShown ? 100 : showDetails ? 34 : 42} minSize={28}>
        <section className="flex h-full min-h-0 flex-col overflow-hidden">
          <HeaderSlot side="start">
            <SessionIdCopy id={sessionId} />
            <SessionStatus status={status} />
            <ContextChip
              events={events}
              onOpen={() => {
                if (!inspectorShown) toggleInspector();
                changeTab("usage");
              }}
            />
            {workflowManifest ? (
              <Badge variant="secondary">workflow</Badge>
            ) : null}
          </HeaderSlot>
          <HeaderSlot side="end">
            <Link
              className="hidden max-w-56 truncate whitespace-nowrap text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline lg:inline"
              to={workspacePath(workspace)}
              title={workspace}
            >
              Workspace: {workspace}
            </Link>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={inspectorShown ? "Hide inspector" : "Show inspector"}
              aria-pressed={inspectorShown}
              title={inspectorShown ? "Hide inspector" : "Show inspector"}
              onClick={toggleInspector}
            >
              <PanelRight />
            </Button>
          </HeaderSlot>
          <div ref={chatScroller} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            {/* Long unbroken text (paths, ids, URLs) wraps instead of widening the chat. */}
            <div ref={chatContent} className="min-w-0 space-y-4 break-words p-4">
              {chatEvents.map((event) => {
                const payload = event.payload as Record<string, unknown>;
                const references = artifactReferences(event);
                const referenceLinks = references.map((ref) => (
                  <Button
                    key={`${ref.artifactId}:${ref.version}`}
                    size="sm"
                    variant="outline"
                    className="m-1 max-w-full whitespace-normal break-all"
                    onClick={() => openArtifact(ref.artifactId, ref.version)}
                  >
                    {ref.name} · v{ref.version}
                  </Button>
                ));
                if (event.type.startsWith("artifact.") && references.length)
                  return (
                    <div key={event.eventId} className="rounded border p-3">
                      <p className="text-xs text-muted-foreground">Artifact</p>
                      {referenceLinks}
                    </div>
                  );

                if (event.type === "command.message")
                  return (
                    <article
                      key={event.eventId}
                      className="group ml-8 rounded-xl bg-muted p-4"
                    >
                      <MessageHeader
                        label="You"
                        time={event.time}
                        text={messageText(payload)}
                        onViewEvent={() => viewEvent(event)}
                      />
                      {payload.content ? (
                        <p className="whitespace-pre-wrap">{String(payload.content)}</p>
                      ) : null}
                      {Array.isArray(payload.parts)
                        ? payload.parts.map((part, i) =>
                            typeof part === "object" &&
                            part !== null &&
                            part.type === "text" ? (
                              <p key={i} className="whitespace-pre-wrap">{String(part.text)}</p>
                            ) : null,
                          )
                        : null}
                      {references.length ? (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {references.map((ref) => (
                            <AttachmentPreview
                              key={`${ref.artifactId}:${ref.version}`}
                              tenantId={tenantId}
                              artifactId={ref.artifactId}
                              version={ref.version}
                              name={ref.name}
                              onOpen={() => openArtifact(ref.artifactId, ref.version)}
                            />
                          ))}
                        </div>
                      ) : null}

                    </article>
                  );
                if (event.type === "turn.completed")
                  return (
                    <article
                      key={event.eventId}
                      className="group mr-8 rounded-xl border p-4"
                    >
                      <MessageHeader
                        label="Assistant"
                        time={event.time}
                        text={
                          typeof payload.output === "string"
                            ? payload.output
                            : pretty(payload.output)
                        }
                        onViewEvent={() => viewEvent(event)}
                      />
                      {typeof payload.output === "string" ? (
                        <Markdown>{payload.output}</Markdown>
                      ) : (
                        <pre className="whitespace-pre-wrap font-sans">
                          {pretty(payload.output)}
                        </pre>
                      )}
                    </article>
                  );
                if (
                  ["delegation.started", "delegation.completed"].includes(
                    event.type,
                  )
                )
                  return (
                    <details
                      key={event.eventId}
                      className="rounded-lg border border-dashed p-3"
                      open={event.type === "delegation.completed"}
                    >
                      <summary className="cursor-pointer text-sm font-medium">
                        {eventLabel(event)} · {agentOf(payload)?.id}
                      </summary>
                      <pre className="mt-2 overflow-auto whitespace-pre-wrap text-xs">
                        {pretty(
                          event.type === "delegation.started"
                            ? payload.task
                            : payload.outcome,
                        )}
                      </pre>
                    </details>
                  );
                if (event.type === "tool.completed")
                  return (
                    <details
                      key={event.eventId}
                      className={
                        agentOf(payload)
                          ? "ml-6 rounded-lg border p-3"
                          : "rounded-lg border p-3"
                      }
                    >
                      <summary className="cursor-pointer text-sm font-medium">
                        <span className="inline-flex flex-wrap items-center gap-1.5 align-middle">
                          <span>
                            {toolLabel(payload)}
                            {payload.error ? " · failed" : ""}
                          </span>
                          <ToolTraceBadges trace={toolTrace(payload)} />
                        </span>
                      </summary>
                      <pre className="mt-2 overflow-auto whitespace-pre-wrap text-xs">
                        {pretty(payload.error ?? payload.output)}
                      </pre>
                      {/* The artifacts the harness stored the result in (protocol 15). */}
                      {referenceLinks.length ? <div className="mt-2">{referenceLinks}</div> : null}
                    </details>
                  );
                if (
                  ["turn.failed", "turn.cancelled", "turn.uncertain"].includes(
                    event.type,
                  )
                )
                  return (
                    <p
                      key={event.eventId}
                      className="whitespace-pre-wrap text-sm text-muted-foreground"
                    >
                      {event.type}: {pretty(payload)}
                    </p>
                  );
                return null;
              })}
              {status === "paused" &&
                approvals.map((approval) => (
                  <ApprovalCard
                    key={approval.id}
                    approval={approval}
                    answer={async (approved) => {
                      await studioClient(tenantId)
                        .session(sessionId)
                        .approve(approval.id, approved, { idempotencyKey: crypto.randomUUID() });
                      setStatus("running");
                    }}
                  />
                ))}
              {["paused", "uncertain"].includes(status) && approvals.length === 0 && (
                <p className="rounded border p-3 text-sm">
                  This session needs attention. This release supports text and
                  ordinary tools; advanced waits and reconciliation are not
                  available in Studio.
                </p>
              )}
              {error && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
              {!atLatest ? (
                <div className="pointer-events-none sticky bottom-0 flex justify-center">
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="outline"
                    className="pointer-events-auto rounded-full shadow-sm"
                    aria-label="Scroll to latest"
                    title="Scroll to latest"
                    onClick={() => scrollToLatest("smooth")}
                  >
                    <ArrowDown />
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
          <SessionComposer
            tenantId={tenantId}
            sessionId={sessionId}
            agentName={agent.name}
            value={content}
            onChange={setContent}
            onSubmit={submit}
            onStop={stop}
            running={busy && status !== "loading"}
            sending={sending}
            blocked={["paused", "uncertain"].includes(status)}
            attachments={attachments}
            onAttach={attach}
            onRemove={removeAttachment}
          />
        </section>
      </ResizablePanel>
      {inspectorShown ? (
      <>
      <ResizableHandle withHandle />
      <ResizablePanel id="inspector" defaultSize={showDetails ? 36 : 58} minSize={28}>
        <TabsPrimitive.Root
          value={activeTab}
          onValueChange={changeTab}
          className="flex h-full min-h-0 flex-col overflow-hidden"
        >
          <div className="flex h-12 shrink-0 items-end border-b bg-background px-4">
            <TabsPrimitive.List className="flex h-full items-end gap-5 overflow-x-auto">
              <TabsPrimitive.Trigger value="agent" className={tabTrigger}>
                Agent
              </TabsPrimitive.Trigger>
              <TabsPrimitive.Trigger value="files" className={tabTrigger}>
                Files
              </TabsPrimitive.Trigger>
              <TabsPrimitive.Trigger value="events" className={tabTrigger}>
                Events
              </TabsPrimitive.Trigger>
              <TabsPrimitive.Trigger value="usage" className={tabTrigger}>
                Usage
              </TabsPrimitive.Trigger>
            </TabsPrimitive.List>
          </div>
          <TabsPrimitive.Content value="agent" className={inspectorPanel}>
            <TabsPrimitive.Root
              value={agentView}
              onValueChange={changeAgentView}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <ViewSwitch label="Agent views">
                <ViewOption value="version">Version</ViewOption>
                <ViewOption value="workspace">Workspace</ViewOption>
              </ViewSwitch>
              <TabsPrimitive.Content value="version" className={inspectorPanel}>
                <AgentManifestPanel agent={agent} pinned={pinned} hasSandbox={hasSandbox} />
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="workspace" className={inspectorPanel}>
                <SessionWorkspacePanel
                  tenantId={tenantId}
                  sessionId={sessionId}
                  workspace={workspace}
                  {...((pinned.kind === "pinned" || pinned.kind === "agent") && pinned.version
                    ? { version: pinned.version }
                    : {})}
                />
              </TabsPrimitive.Content>
            </TabsPrimitive.Root>
          </TabsPrimitive.Content>
          <TabsPrimitive.Content value="files" className={inspectorPanel}>
            <TabsPrimitive.Root
              value={filesView}
              onValueChange={changeFilesView}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <ViewSwitch label="Files views">
                <ViewOption value="workspace">Workspace</ViewOption>
                <ViewOption value="session">This session</ViewOption>
              </ViewSwitch>
              <TabsPrimitive.Content value="workspace" className={inspectorPanel}>
                <SessionArtifacts
                  tenantId={tenantId}
                  sessionId={sessionId}
                  workspace={workspace}
                  revision={artifactRevision}
                />
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="session" className={inspectorPanel}>
                <SessionArtifacts tenantId={tenantId} sessionId={sessionId} revision={artifactRevision} />
              </TabsPrimitive.Content>
            </TabsPrimitive.Root>
          </TabsPrimitive.Content>
          <TabsPrimitive.Content value="events" className={inspectorPanel}>
            <TabsPrimitive.Root
              value={eventsView}
              onValueChange={changeEventsView}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <ViewSwitch label="Events views">
                {tree ? (
                  <>
                    <ViewOption value="progress">Progress</ViewOption>
                    <ViewOption value="iterations">Iterations</ViewOption>
                  </>
                ) : null}
                <ViewOption value="log">Log</ViewOption>
                <ViewOption value="trace">Trace</ViewOption>
              </ViewSwitch>
              {tree ? (
                <>
                <TabsPrimitive.Content value="progress" className={inspectorPanel}>
                  <WorkflowTree
                    root={tree}
                    liveByPath={liveByPath}
                    selectedPath={selectedNode?.path}
                    onSelect={setSelectedNode}
                  />
                  {selectedNode ? (
                    <p className="shrink-0 border-t px-4 py-2 font-mono text-xs text-muted-foreground">
                      {selectedNode.path}
                      {selectedNode.kind === "item" || selectedNode.kind === "map"
                        ? " · item drill-down"
                        : ""}
                      {liveByPath.get(selectedNode.path)?.agentSessionId
                        ? ` · agent session ${liveByPath.get(selectedNode.path)?.agentSessionId}`
                        : ""}
                    </p>
                  ) : null}
                </TabsPrimitive.Content>
                <TabsPrimitive.Content value="iterations" className={inspectorPanel}>
                  <IterationTimeline
                    rows={iterations}
                    selected={selectedIteration}
                    onSelect={setSelectedIteration}
                  />
                </TabsPrimitive.Content>
                </>
              ) : null}
              <TabsPrimitive.Content value="log" className={inspectorPanel}>
                {eventLog}
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="trace" className={inspectorPanel}>
                {turnTrace}
              </TabsPrimitive.Content>
            </TabsPrimitive.Root>
          </TabsPrimitive.Content>
          <TabsPrimitive.Content
            value="usage"
            className="flex min-h-0 flex-1 flex-col overflow-hidden outline-none"
          >
            <SessionUsage
              tenantId={tenantId}
              sessionId={sessionId}
              revision={events
                .filter((e) => e.type.startsWith("turn."))
                .map((e) => e.eventId)
                .join("|")}
              events={events}
              onViewEvent={(event) => {
                changeTab("events");
                openEvent(event);
              }}
            />
          </TabsPrimitive.Content>
        </TabsPrimitive.Root>
      </ResizablePanel>
      </>
      ) : null}
      {showDetails ? (
        <>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize={30} minSize={22}>
            <EventDetails
              event={selectedEvent}
              onOpenTrace={openTrace}
              onClose={() => {
                setDetailsOpen(false);
                setSelectedEvent(undefined);
              }}
            />
          </ResizablePanel>
        </>
      ) : null}
    </ResizablePanelGroup>
    </div>
  );
}
