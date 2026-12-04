import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useNewSession } from "@/components/new-session";
import type { AgentCatalog } from "@/resources/agents";
import type { Connection, SessionSummary } from "@/studio-types";
import { agentPath, sessionPath, workspacePath } from "@/agent-path";
import {
  agentRefParts,
  filterSessions,
  lastActivity,
  sessionFilter,
  sessionsPath,
  sortSessions,
  type SessionFilter,
} from "@/session-list";
import { fullTime, shortTime } from "@/time-format";
import { sessionTone } from "@/components/workspace-sessions";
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

/**
 * The Tenant's sessions (`/sessions`, protocol 19), newest activity first: each with the agent
 * version it pinned, the workspace it runs in, who started it, its last activity and its status.
 * `?agent=<name>`, `?workspace=<id>` and `?status=` filter it; a row opens the session.
 */
export function Sessions({
  catalog,
  sessions,
  status,
}: Readonly<{
  catalog: AgentCatalog;
  sessions: readonly SessionSummary[];
  status: Connection["status"];
}>) {
  const navigate = useNavigate();
  const { search: query } = useLocation();
  const filter = sessionFilter(query);
  const [search, setSearch] = useState("");
  const newSession = useNewSession();
  const go = (patch: Partial<Record<keyof SessionFilter, string>>) => {
    const next: SessionFilter = { ...filter };
    for (const [key, value] of Object.entries(patch) as [keyof SessionFilter, string][]) {
      if (value === ANY) delete next[key];
      else next[key] = value;
    }
    void navigate(sessionsPath(next));
  };
  const sorted = sortSessions(filterSessions(sessions, filter), "newest");
  const needle = search.trim().toLowerCase();
  const rows =
    needle === ""
      ? sorted
      : sorted.filter((s) =>
          [s.session, s.agent ?? "", s.workspace, s.ownerUserId].some((field) => field.toLowerCase().includes(needle)),
        );
  const agents = [...new Set([...catalog.manifests.map((m) => m.name), ...(filter.agent ? [filter.agent] : [])])].sort();
  const workspaces = [...new Set([...sessions.map((s) => s.workspace), ...(filter.workspace ? [filter.workspace] : [])])].sort();
  const statuses = [...new Set([...sessions.map((s) => s.status), ...(filter.status ? [filter.status] : [])])].sort();
  return (
    <section className="flex min-h-0 w-full flex-1 flex-col overflow-auto">
      <TableToolbar>
        <h1 className="sr-only">Sessions</h1>
        <SearchBox label="Search sessions" value={search} onChange={setSearch} />
        <FilterMenu
          label="Agent"
          value={filter.agent ?? ANY}
          options={[{ value: ANY, label: "Any" }, ...agents.map((value) => ({ value, label: value }))]}
          onChange={(agent) => go({ agent })}
        />
        <FilterMenu
          label="Workspace"
          value={filter.workspace ?? ANY}
          options={[{ value: ANY, label: "Any" }, ...workspaces.map((value) => ({ value, label: value }))]}
          onChange={(workspace) => go({ workspace })}
        />
        <FilterMenu
          label="Status"
          value={filter.status ?? ANY}
          options={[{ value: ANY, label: "Any" }, ...statuses.map((value) => ({ value, label: value }))]}
          onChange={(value) => go({ status: value })}
        />
        <ToolbarCount>{countText(rows.length, sessions.length, "session", "sessions")}</ToolbarCount>
        <Button
          size="sm"
          disabled={catalog.manifests.length === 0}
          onClick={() => newSession(filter.agent ? { agent: filter.agent } : {})}
        >
          <Plus />
          New session
        </Button>
      </TableToolbar>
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
                  ? "No sessions yet. Open one on an agent with New session, or from an application."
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
                      { label: "Open its workspace", onSelect: () => void navigate(workspacePath(s.workspace)) },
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
    </section>
  );
}
