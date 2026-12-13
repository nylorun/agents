import { useMemo, useState, type KeyboardEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Check, ChevronDown, Plus } from "lucide-react";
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
import { useNewSession } from "@/components/new-session";
import type { AgentCatalog } from "@/resources/agents";
import type { Connection, SessionSummary } from "@/studio-types";
import { agentPath, sessionPath } from "@/agent-path";
import { labelsOf } from "@/metadata-form";
import {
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

/** How many metadata entries the Metadata filter lists before a search narrows them. */
const LISTED_ENTRIES = 50;

/**
 * The Metadata filter: every session, or those with one metadata entry (`key=value`), found among
 * the sessions' entries or typed (Enter picks the entry typed). Metadata is how an application
 * groups its sessions, by user or by project.
 */
function MetadataFilterMenu({
  value,
  entries,
  onPick,
}: Readonly<{
  value: string | undefined;
  /** Every `key=value` the sessions carry. */
  entries: readonly string[];
  onPick: (entry: string | undefined) => void;
}>) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const needle = find.trim().toLowerCase();
  const matching = entries.filter((entry) => needle === "" || entry.toLowerCase().includes(needle));
  const shown = matching.slice(0, LISTED_ENTRIES);
  const pick = (next: string | undefined) => {
    setOpen(false);
    setFind("");
    onPick(next);
  };
  const typed = (event: KeyboardEvent<HTMLInputElement>) => {
    // The menu's own keys (type-ahead, arrows) stay out of the field, except to leave it.
    if (event.key !== "Escape" && event.key !== "ArrowDown") event.stopPropagation();
    if (event.key === "Enter" && find.includes("=")) {
      event.preventDefault();
      pick(find.trim());
    }
  };
  const item = (checked: boolean, label: string, onSelect: () => void) => (
    <DropdownMenuItem key={label} role="menuitemradio" aria-checked={checked} onSelect={onSelect} title={label}>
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
          aria-label="Filter by metadata"
          className={cn("max-w-72 gap-1.5 font-normal", value !== undefined && "border-foreground/40 bg-muted")}
        >
          <span className="text-muted-foreground">Metadata</span>
          <span className={cn("truncate", value !== undefined && "font-mono text-xs")}>{value ?? "Any"}</span>
          <ChevronDown className="size-3.5 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        {item(value === undefined, "Any", () => pick(undefined))}
        <DropdownMenuSeparator />
        <div className="p-1">
          <Input
            aria-label="Find a metadata entry"
            placeholder="Find, or type key=value"
            className="h-8"
            value={find}
            onChange={(event) => setFind(event.target.value)}
            onKeyDown={typed}
          />
        </div>
        <div className="max-h-72 overflow-y-auto">
          {shown.map((entry) => item(entry === value, entry, () => pick(entry)))}
          {matching.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              {needle === "" ? "No session has metadata yet" : "None found. Enter picks a key=value typed."}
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
 * The Tenant's sessions (`/sessions`, protocol 21), newest activity first: each with the agent
 * version it pinned, its metadata, who started it, its last activity and its status. `?agent=<name>`,
 * `?status=` and `?metadata=<key=value>` filter it; the sessions subagents and flows opened show
 * with `?opened=1`. A row opens the session, whose page shows its sandbox.
 */
export function Sessions({
  catalog,
  sessions,
  status,
}: Readonly<{
  tenantId: string;
  catalog: AgentCatalog;
  sessions: readonly SessionSummary[];
  status: Connection["status"];
  /** Bumped by the header's Refresh. */
  revision: number;
  /** A session was changed: the lists read again. */
  onChanged: () => void;
}>) {
  const navigate = useNavigate();
  const { search: query } = useLocation();
  const filter = sessionFilter(query);
  const [search, setSearch] = useState("");
  const newSession = useNewSession();
  const go = (patch: Partial<Record<"agent" | "status" | "metadata", string>> & { opened?: boolean }) => {
    const next: SessionFilter = { ...filter };
    for (const key of ["agent", "status", "metadata"] as const)
      if (key in patch) {
        const value = patch[key];
        if (value === undefined || value === ANY) delete next[key];
        else next[key] = value;
      }
    if ("opened" in patch) {
      if (patch.opened) next.opened = true;
      else delete next.opened;
    }
    void navigate(sessionsPath(next));
  };
  const sorted = sortSessions(filterSessions(sessions, filter), "newest");
  const needle = search.trim().toLowerCase();
  const rows =
    needle === ""
      ? sorted
      : sorted.filter((s) =>
          [s.session, s.agent ?? "", s.ownerUserId, ...labelsOf(s.metadata)].some((field) =>
            field.toLowerCase().includes(needle),
          ),
        );
  const agents = [...new Set([...catalog.manifests.map((m) => m.name), ...(filter.agent ? [filter.agent] : [])])].sort();
  const entries = useMemo(
    () => [...new Set(sessions.flatMap((s) => labelsOf(s.metadata)))].sort(),
    [sessions],
  );
  const statuses = [...new Set([...sessions.map((s) => s.status), ...(filter.status ? [filter.status] : [])])].sort();
  return (
    <section className="flex min-h-0 w-full flex-1 flex-col overflow-auto">
      <h1 className="sr-only">Sessions</h1>
      <TableToolbar>
        <SearchBox label="Search sessions" value={search} onChange={setSearch} />
        <FilterMenu
          label="Agent"
          value={filter.agent ?? ANY}
          options={[{ value: ANY, label: "Any" }, ...agents.map((value) => ({ value, label: value }))]}
          onChange={(agent) => go({ agent })}
        />
        <MetadataFilterMenu value={filter.metadata} entries={entries} onPick={(metadata) => go({ metadata })} />
        <FilterMenu
          label="Status"
          value={filter.status ?? ANY}
          options={[{ value: ANY, label: "Any" }, ...statuses.map((value) => ({ value, label: value }))]}
          onChange={(value) => go({ status: value })}
        />
        <FilterMenu
          label="Show"
          value={filter.opened ? "all" : "own"}
          options={[
            { value: "own", label: "Sessions" },
            { value: "all", label: "With subagents and flows" },
          ]}
          onChange={(value) => go({ opened: value === "all" })}
        />
        <ToolbarCount>{countText(rows.length, sessions.length, "session", "sessions")}</ToolbarCount>
        <Button
          size="sm"
          disabled={catalog.status === "Loading"}
          onClick={() => newSession(filter.agent ? { agent: filter.agent } : {})}
        >
          <Plus />
          New session
        </Button>
      </TableToolbar>
      {catalog.error ? (
        <p role="status" className="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground">
          Agents unavailable: {catalog.error}
        </p>
      ) : null}
      <TableFrame minWidth={860}>
        <thead>
          <tr>
            <th className={headClass}>Session</th>
            <th className={`${headClass} w-[16%]`}>Agent</th>
            <th className={`${headClass} w-[18%]`}>Metadata</th>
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
                  : "No sessions match these filters."}
            </EmptyRow>
          ) : null}
          {rows.map((s) => {
            const at = lastActivity(s);
            const pin = agentRefParts(s.agent);
            const labels = labelsOf(s.metadata);
            const open = () => void navigate(sessionPath(s.session));
            const stop = (event: { stopPropagation(): void }) => event.stopPropagation();
            return (
              <tr key={s.session} className={`${rowClass} cursor-pointer`} onClick={open}>
                <td className={`${cellClass} font-mono text-[13px]`} title={s.session}>
                  <Link to={sessionPath(s.session)} className="underline-offset-4 hover:underline" onClick={stop}>
                    {s.session}
                  </Link>
                  {s.sandboxOf !== s.session ? (
                    <span className="block truncate text-xs text-muted-foreground">opened by {s.sandboxOf}</span>
                  ) : null}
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
                <td className={`${cellClass} font-mono text-xs text-muted-foreground`} title={labels.join("\n")}>
                  {labels.length ? labels.join(" · ") : "—"}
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
                      ...(s.sandboxOf === s.session
                        ? [
                            {
                              label: "New session on a copy of its disk…",
                              onSelect: () => newSession({ from: s.session, ...(pin ? { agent: pin.name } : {}) }),
                            },
                          ]
                        : [{ label: "Open the session that opened it", onSelect: () => void navigate(sessionPath(s.sandboxOf)) }]),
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
