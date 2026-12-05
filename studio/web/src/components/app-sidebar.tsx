import { Link } from "react-router-dom";
import { Bot, Building2, LoaderCircle, MessagesSquare, SquarePen } from "lucide-react";
import type { Connection, SessionSummary } from "@/studio-types";
import { shortTenantId, type StudioTenantInfo } from "@/config";
import { embedded } from "@/embed/index.ts";
import { useNewSession } from "@/components/new-session";
import { agentPath, sessionPath, tenantPath } from "@/agent-path";
import { needsPerson, sortSessions } from "@/session-list";
import type { AgentCatalog } from "@/resources/agents";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { COUNT_BADGE, STATUS_DOT } from "@/lib/status";

/** The dot of a session's status: darkest when it waits on a person or failed. */
function sessionDot(status: string): string {
  return needsPerson(status) || status === "failed"
    ? STATUS_DOT.attention
    : status === "running" || status === "runnable"
      ? STATUS_DOT.running
      : STATUS_DOT.idle;
}

function statusDotClass(status: Connection["status"]): string {
  return status === "Running"
    ? STATUS_DOT.running
    : status === "Connecting"
      ? `${STATUS_DOT.running} animate-pulse`
      : STATUS_DOT.idle;
}
/** The Tenant and its Runtime status; opens the Tenant overview. */
function TenantNavigation({
  connection,
  tenant,
  active,
}: Readonly<{
  connection: Connection;
  tenant?: StudioTenantInfo;
  active: boolean;
}>) {
  // Embedded, the app owns the Tenant's name too.
  const named = tenant !== undefined && !embedded();
  const title = named ? tenant.name : "Runtime";
  return (
    // Set apart from the brand above it (when shown) and the items below it.
    <SidebarMenuItem
      className={
        "border-b border-sidebar-border py-2" +
        (embedded() ? "" : " border-t")
      }
    >
      <SidebarMenuButton
        size="lg"
        asChild
        isActive={active}
        tooltip={title + " · " + connection.status}
      >
        <Link to={tenantPath()} title={tenant?.id}>
          <div className="relative flex aspect-square size-8 items-center justify-center rounded-lg border bg-background">
            <Building2 className="size-4" />
            <span
              className={
                "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-sidebar " +
                statusDotClass(connection.status)
              }
            />
          </div>
          <div className="grid flex-1 text-left text-sm leading-tight">
            <span className="truncate font-medium">{title}</span>
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-sidebar-foreground/70">
              {named ? (
                <span className="truncate font-mono">
                  {shortTenantId(tenant.id)}
                </span>
              ) : null}
              {named ? <span aria-hidden>·</span> : null}
              <span className="flex shrink-0 items-center gap-1" role="status">
                {connection.status === "Connecting" ? (
                  <LoaderCircle className="size-3 animate-spin" />
                ) : null}
                {connection.status}
              </span>
            </span>
          </div>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
/** How many recent sessions the sidebar lists. */
const RECENT_SESSIONS = 8;

/** The page the route names, and the agent, workspace or session open on it. */
export type SidebarPlace = {
  page?: "agents" | "sessions" | "tenant" | "artifacts";
  id?: string;
};

/** A line under a group that says why it lists nothing, or that it is loading. */
function GroupNote({ children, loading = false }: Readonly<{ children: string; loading?: boolean }>) {
  return (
    <SidebarMenuSubItem>
      <span className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
        {loading ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
        {children}
      </span>
    </SidebarMenuSubItem>
  );
}

/**
 * Studio's navigation: the Tenant at the top, then New session and two groups. **Sessions** lists
 * the most recent sessions, each with its status, and how many wait on a person; **Agents** each
 * agent with its latest version. Each group's name opens its page. Workspaces are a filter of the
 * sessions list, not an item of their own.
 */
export function AppSidebar({
  connection,
  tenant,
  catalog,
  place,
}: Readonly<{
  connection: Connection;
  tenant?: StudioTenantInfo;
  catalog: AgentCatalog;
  place: SidebarPlace;
}>) {
  const agents = [...catalog.manifests].sort((a, b) => a.name.localeCompare(b.name));
  const recent: readonly SessionSummary[] = sortSessions(connection.sessions, "newest").slice(0, RECENT_SESSIONS);
  const waiting = connection.sessions.filter((session) => needsPerson(session.status)).length;
  const sessionsKnown = connection.status !== "Connecting";
  const newSession = useNewSession();
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          {/* Embedded, the app owns the branding. */}
          {embedded() ? null : (
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to="/">
                <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                  <img
                    alt=""
                    aria-hidden
                    className="size-5 dark:invert"
                    height={20}
                    src="/brand/nylorun-mark-white.svg"
                    width={20}
                  />
                </div>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">Nylorun</span>
                  <span className="truncate text-xs">Studio</span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
          )}
          <TenantNavigation
            connection={connection}
            tenant={tenant}
            active={place.page === "tenant"}
          />
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {/* Opens the picker: the agent, the first message and files, and Advanced options. */}
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="New session"
                  disabled={catalog.status === "Loading"}
                  onClick={() => newSession()}
                >
                  <SquarePen />
                  <span>New session</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={place.page === "sessions" && place.id === undefined} tooltip="Sessions">
                  <Link
                    to="/sessions"
                    aria-label={
                      waiting > 0
                        ? `Sessions · ${waiting} ${waiting === 1 ? "waits" : "wait"} on a person`
                        : "Sessions"
                    }
                  >
                    <MessagesSquare />
                    <span>Sessions</span>
                    {sessionsKnown && connection.status === "Running" ? (
                      <span className="tabular-nums text-sidebar-foreground/70">({connection.sessions.length})</span>
                    ) : null}
                    {waiting > 0 ? (
                      <span className={"ml-auto shrink-0 rounded-full px-1.5 text-xs tabular-nums " + COUNT_BADGE} aria-hidden>
                        {waiting}
                      </span>
                    ) : null}
                  </Link>
                </SidebarMenuButton>
                <SidebarMenuSub>
                  {recent.map((session) => (
                    <SidebarMenuSubItem key={session.session}>
                      <SidebarMenuSubButton
                        asChild
                        size="sm"
                        isActive={place.page === "sessions" && place.id === session.session}
                      >
                        <Link
                          to={sessionPath(session.session)}
                          aria-label={`${session.session} · ${session.agent ?? "no agent"} · ${session.status}`}
                          title={`${session.session} · ${session.agent ?? "no agent"} · ${session.status}`}
                        >
                          <span className={"size-1.5 shrink-0 rounded-full " + sessionDot(session.status)} aria-hidden />
                          <span className="min-w-0 flex-1 truncate font-mono text-xs">{session.session}</span>
                        </Link>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  ))}
                  {!sessionsKnown ? <GroupNote loading>Loading sessions</GroupNote> : null}
                  {connection.status === "Offline" ? <GroupNote>Sessions unavailable</GroupNote> : null}
                  {connection.status === "Running" && recent.length === 0 ? <GroupNote>No sessions yet</GroupNote> : null}
                  {connection.sessions.length > recent.length ? (
                    <SidebarMenuSubItem>
                      <SidebarMenuSubButton asChild size="sm">
                        <Link to="/sessions" className="text-xs text-sidebar-foreground/70">
                          All {connection.sessions.length} sessions
                        </Link>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  ) : null}
                </SidebarMenuSub>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={place.page === "agents" && place.id === undefined} tooltip="Agents">
                  <Link to={agentPath()}>
                    <Bot />
                    <span>Agents</span>
                    {catalog.status === "Ready" && !catalog.manifestsError ? (
                      <span className="tabular-nums text-sidebar-foreground/70">({agents.length})</span>
                    ) : null}
                  </Link>
                </SidebarMenuButton>
                <SidebarMenuSub>
                  {agents.map((agent) => (
                    <SidebarMenuSubItem key={agent.name}>
                      <SidebarMenuSubButton
                        asChild
                        size="sm"
                        isActive={place.page === "agents" && place.id === agent.name}
                      >
                        <Link to={agentPath(agent.name)} title={`${agent.name}, latest v${agent.version}`}>
                          <span className="min-w-0 flex-1 truncate font-mono text-xs">{agent.name}</span>
                          <span className="ml-auto shrink-0 text-xs tabular-nums text-sidebar-foreground/70">
                            v{agent.version}
                          </span>
                        </Link>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  ))}
                  {catalog.status === "Loading" ? <GroupNote loading>Loading agents</GroupNote> : null}
                  {catalog.status !== "Loading" && catalog.manifestsError ? <GroupNote>Agents unavailable</GroupNote> : null}
                  {catalog.status !== "Loading" && !catalog.manifestsError && agents.length === 0 ? (
                    <GroupNote>No agents yet</GroupNote>
                  ) : null}
                </SidebarMenuSub>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
}
