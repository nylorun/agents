import { useMemo, useState, type KeyboardEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Check, ChevronDown, Plus } from "lucide-react";
import type { WorkspaceView } from "@nylorun/agents";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useNewSession, useStartSession } from "@/components/new-session";
import { NewWorkspaceSheet } from "@/components/workspaces";
import { WorkspaceHeader } from "@/components/workspace-header";
import type { AgentCatalog } from "@/resources/agents";
import type { Connection, SessionSummary } from "@/studio-types";
import { agentPath, sessionPath, workspacePath } from "@/agent-path";
import {
  KEPT,
  agentRefParts,
  filterSessions,
  lastActivity,
  sessionFilter,
  sessionTone,
  sessionsPath,
  sortSessions,
  type SessionFilter,
} from "@/session-list";
import { fullTime, shortTime } from "@/time-format";
import {
  ActionMenu,
  EmptyRow,
  FilterMenu,
  SearchBox,
  StatusDot,
  TableFrame,
  TableToolbar,
  ToolbarCount,
  cellClass,
  countText,
  headClass,
  menuCellClass,
  rowClass,
} from "@/components/data-table";

const ANY = "";

/** How many workspaces the Workspace filter lists before a search narrows them. */
const LISTED_WORKSPACES = 50;

/**
 * The Workspace filter: every workspace, the kept ones, or one, found by id or metadata or typed
 * (Enter picks the id typed). Kept workspaces come first.
 */
function WorkspaceFilterMenu({
  filter,
  workspaces,
  onPick,
}: Readonly<{
  filter: SessionFilter;
  /** Every workspace Studio knows of: the Tenant's, and those its sessions name. */
  workspaces: readonly Pick<WorkspaceView, "id" | "keep" | "metadata">[];
  /** Picks every workspace (`{}`), the kept ones, or one. */
  onPick: (pick: { workspace?: string; workspaces?: typeof KEPT }) => void;
}>) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const needle = find.trim().toLowerCase();
  const matching = workspaces.filter(
    (workspace) =>
      needle === "" ||
      workspace.id.toLowerCase().includes(needle) ||
      Object.entries(workspace.metadata).some(([key, value]) => `${key}=${value}`.toLowerCase().includes(needle)),
  );
  const shown = matching.slice(0, LISTED_WORKSPACES);
  const current = filter.workspace ?? (filter.workspaces === KEPT ? "Kept" : "All");
  const pick = (next: { workspace?: string; workspaces?: typeof KEPT }) => {
    setOpen(false);
    setFind("");
    onPick(next);
  };
  const typed = (event: KeyboardEvent<HTMLInputElement>) => {
    // The menu's own keys (type-ahead, arrows) stay out of the field, except to leave it.
    if (event.key !== "Escape" && event.key !== "ArrowDown") event.stopPropagation();
    if (event.key === "Enter" && find.trim() !== "") {
      event.preventDefault();
      pick({ workspace: find.trim() });
    }
  };
  const item = (checked: boolean, label: string, onSelect: () => void, title?: string) => (
    <DropdownMenuItem role="menuitemradio" aria-checked={checked} onSelect={onSelect} title={title}>
      <Check className={cn("size-3.5", checked ? "opacity-100" : "opacity-0")} />
      {label}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label="Filter by workspace"
          className={cn(
            "max-w-72 gap-1.5 font-normal",
            (filter.workspace !== undefined || filter.workspaces !== undefined) && "border-foreground/40 bg-muted",
          )}
        >
          <span className="text-muted-foreground">Workspace</span>
          <span className={cn("truncate", filter.workspace !== undefined && "font-mono text-xs")}>{current}</span>
          <ChevronDown className="size-3.5 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        {item(filter.workspace === undefined && filter.workspaces === undefined, "All", () => pick({}))}
        {item(filter.workspace === undefined && filter.workspaces === KEPT, "Kept workspaces", () =>
          pick({ workspaces: KEPT }),
        )}
        <DropdownMenuSeparator />
        <div className="p-1">
          <Input
            aria-label="Find a workspace"
            placeholder="Find by id or metadata, or type an id"
            className="h-8"
            value={find}
            onChange={(event) => setFind(event.target.value)}
            onKeyDown={typed}
          />
        </div>
        <div className="max-h-72 overflow-y-auto">
          {shown.map((workspace) =>
            item(
              workspace.id === filter.workspace,
              workspace.keep ? `${workspace.id} · kept` : workspace.id,
              () => pick({ workspace: workspace.id }),
              workspace.id,
            ),
          )}
          {matching.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              {needle === "" ? "No workspaces yet" : "None found. Enter opens this id."}
            </p>
          ) : null}
          {matching.length > shown.length ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              {matching.length - shown.length} more: search to find one
            </p>
          ) : null}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The Tenant's sessions (`/sessions`, protocol 19), newest activity first: each with the agent
 * version it pinned, the workspace it runs in, who started it, its last activity and its status.
 * `?agent=<name>`, `?workspace=<id>` (or `?workspaces=kept`) and `?status=` filter it; a row opens
 * the session. One workspace picked shows its header above the list, with its own tabs.
 */
export function Sessions({
  tenantId,
  catalog,
  sessions,
  status,
  revision,
  onChanged,
}: Readonly<{
  tenantId: string;
  catalog: AgentCatalog;
  sessions: readonly SessionSummary[];
  status: Connection["status"];
  /** Bumped by the header's Refresh: an open workspace reads itself again. */
  revision: number;
  /** A workspace was made, changed or deleted: the lists read again. */
  onChanged: () => void;
}>) {
  const navigate = useNavigate();
  const { search: query } = useLocation();
  const filter = sessionFilter(query);
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const newSession = useNewSession();
  const startSession = useStartSession();
  const go = (patch: Partial<Record<keyof SessionFilter, string>>) => {
    const next: Partial<Record<keyof SessionFilter, string>> = { ...filter };
    for (const [key, value] of Object.entries(patch) as [keyof SessionFilter, string | undefined][]) {
      if (value === undefined || value === ANY) delete next[key];
      else next[key] = value;
    }
    void navigate(sessionsPath(next as SessionFilter));
  };
  const kept = useMemo(
    () => new Set(catalog.agents.filter((workspace) => workspace.keep).map((workspace) => workspace.id)),
    [catalog.agents],
  );
  const sorted = sortSessions(filterSessions(sessions, filter, kept), "newest");
  const needle = search.trim().toLowerCase();
  const rows =
    needle === ""
      ? sorted
      : sorted.filter((s) =>
          [s.session, s.agent ?? "", s.workspace, s.ownerUserId].some((field) => field.toLowerCase().includes(needle)),
        );
  const agents = [...new Set([...catalog.manifests.map((m) => m.name), ...(filter.agent ? [filter.agent] : [])])].sort();
  // The Tenant's workspaces, kept first, then any other its sessions name.
  const workspaces = useMemo(() => {
    const known = new Map<string, Pick<WorkspaceView, "id" | "keep" | "metadata">>(
      catalog.agents.map((workspace) => [workspace.id, workspace]),
    );
    for (const session of sessions)
      if (!known.has(session.workspace)) known.set(session.workspace, { id: session.workspace, keep: false, metadata: {} });
    return [...known.values()].sort((a, b) => Number(b.keep) - Number(a.keep) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }, [catalog.agents, sessions]);
  const statuses = [...new Set([...sessions.map((s) => s.status), ...(filter.status ? [filter.status] : [])])].sort();
  const list = (
    <>
      <TableToolbar>
        <SearchBox label="Search sessions" value={search} onChange={setSearch} />
        <FilterMenu
          label="Agent"
          value={filter.agent ?? ANY}
          options={[{ value: ANY, label: "Any" }, ...agents.map((value) => ({ value, label: value }))]}
          onChange={(agent) => go({ agent })}
        />
        <WorkspaceFilterMenu
          filter={filter}
          workspaces={workspaces}
          onPick={(pick) => go({ workspace: pick.workspace, workspaces: pick.workspaces })}
        />
        <FilterMenu
          label="Status"
          value={filter.status ?? ANY}
          options={[{ value: ANY, label: "Any" }, ...statuses.map((value) => ({ value, label: value }))]}
          onChange={(value) => go({ status: value })}
        />
        <ToolbarCount>{countText(rows.length, sessions.length, "session", "sessions")}</ToolbarCount>
        {filter.workspaces === KEPT ? (
          <Button size="sm" variant="outline" disabled={catalog.manifests.length === 0} onClick={() => setCreating(true)}>
            <Plus />
            New workspace
          </Button>
        ) : null}
        {/* One workspace picked: its header has New session here. */}
        {filter.workspace === undefined ? (
          <Button
            size="sm"
            disabled={catalog.manifests.length === 0}
            onClick={() => newSession(filter.agent ? { agent: filter.agent } : {})}
          >
            <Plus />
            New session
          </Button>
        ) : null}
      </TableToolbar>
      {catalog.error ? (
        <p role="status" className="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground">
          Workspaces unavailable: {catalog.error}
        </p>
      ) : null}
      <TableFrame minWidth={860}>
        <thead>
          <tr>
            <th className={headClass}>Session</th>
            <th className={`${headClass} w-[16%]`}>Agent</th>
            <th className={`${headClass} w-[18%]`}>Workspace</th>
            <th className={`${headClass} w-[14%]`}>Started by</th>
            <th className={`${headClass} w-[12%]`}>Last activity</th>
            <th className={`${headClass} w-[11%]`}>Status</th>
            <th className={`${headClass} w-12`}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <EmptyRow columns={7}>
              {status === "Connecting"
                ? "Loading sessions…"
                : sessions.length === 0
                  ? "No sessions yet. Start one with New session, or from an application."
                  : filter.workspace !== undefined && sorted.length === 0
                    ? "No sessions in this workspace yet. Start one with New session here."
                    : filter.workspaces === KEPT && sorted.length === 0
                      ? "No sessions in kept workspaces."
                      : "No sessions match these filters."}
            </EmptyRow>
          ) : null}
          {rows.map((s) => {
            const at = lastActivity(s);
            const pin = agentRefParts(s.agent);
            const open = () => void navigate(sessionPath(s.session));
            const stop = (event: { stopPropagation(): void }) => event.stopPropagation();
            return (
              <tr key={s.session} className={`${rowClass} cursor-pointer`} onClick={open}>
                <td className={`${cellClass} font-mono text-[13px]`} title={s.session}>
                  <Link to={sessionPath(s.session)} className="underline-offset-4 hover:underline" onClick={stop}>
                    {s.session}
                  </Link>
                </td>
                <td className={`${cellClass} font-mono text-[13px]`} title={s.agent ?? undefined}>
                  {pin ? (
                    <Link to={agentPath(pin.name, pin.version)} className="underline-offset-4 hover:underline" onClick={stop}>
                      {s.agent}
                    </Link>
                  ) : (
                    "—"
                  )}
                </td>
                <td className={`${cellClass} font-mono text-[13px]`} title={s.workspace}>
                  <Link to={workspacePath(s.workspace)} className="underline-offset-4 hover:underline" onClick={stop}>
                    {s.workspace}
                  </Link>
                </td>
                <td className={cellClass} title={s.ownerUserId}>
                  {s.ownerUserId}
                </td>
                <td className={`${cellClass} text-muted-foreground`}>
                  {at ? (
                    <time dateTime={at} title={fullTime(at)}>
                      {shortTime(at)}
                    </time>
                  ) : (
                    "—"
                  )}
                </td>
                <td className={cellClass}>
                  <StatusDot tone={sessionTone(s.status)}>{s.status}</StatusDot>
                </td>
                <td className={menuCellClass}>
                  <ActionMenu
                    label={`Actions for ${s.session}`}
                    actions={[
                      { label: "Open", onSelect: open },
                      ...(filter.workspace === s.workspace
                        ? []
                        : [{ label: "Show its workspace", onSelect: () => void navigate(workspacePath(s.workspace)) }]),
                      {
                        label: "New session in its workspace…",
                        onSelect: () => newSession({ session: s.session, ...(pin ? { agent: pin.name } : {}) }),
                      },
                      { label: "Copy session id", onSelect: () => void navigator.clipboard.writeText(s.session) },
                    ]}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </TableFrame>
    </>
  );
  return (
    <section className="flex min-h-0 w-full flex-1 flex-col overflow-auto">
      <h1 className="sr-only">Sessions</h1>
      {filter.workspace !== undefined ? (
        <WorkspaceHeader
          key={filter.workspace}
          tenantId={tenantId}
          id={filter.workspace}
          sessions={sessions}
          revision={revision}
          onChanged={onChanged}
          onDeleted={() => {
            onChanged();
            const { workspace: _deleted, ...rest } = filter;
            void navigate(sessionsPath(rest));
          }}
        >
          {list}
        </WorkspaceHeader>
      ) : (
        list
      )}
      {creating ? (
        <NewWorkspaceSheet
          tenantId={tenantId}
          manifests={catalog.manifests}
          {...(filter.agent === undefined ? {} : { manifest: filter.agent })}
          onClose={() => setCreating(false)}
          onCreated={(workspace, ref) => {
            setCreating(false);
            onChanged();
            startSession({ agent: ref, workspace: workspace.id });
          }}
        />
      ) : null}
    </section>
  );
}
