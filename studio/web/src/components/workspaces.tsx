import { useCallback, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { AgentManifestView, WorkspaceView } from "@nylorun/agents";

/** A workspace, as the list shows it. */
type AgentView = WorkspaceView;
import { ChevronDown, FileJson, LoaderCircle, Plus, X } from "lucide-react";
import { createTenantClient } from "@/proxy-client";
import { messageOf, useRead } from "@/resources/reads";
import type { AgentCatalog } from "@/resources/agents";
import { EMPTY_AGENT_FORM, agentRequest, manifestRef, type AgentForm } from "@/workspace-form";
import { workspacePath, agentPath } from "@/agent-path";
import {
  WORKSPACE_STATE_ORDER,
  NO_OWNER,
  workspaceActivity,
  agentGroups,
  workspacesPath,
  filterWorkspaces,
  labelsOf,
  manifestNameOf,
  ownerOf,
  sortWorkspaces,
  stateLabel,
  keepText,
  waitingSessions,
  type WorkspaceFilter,
  type SessionActivity,
} from "@/workspace-list";
import { STUDIO_OWNER } from "@/session-open";
import { fullTime, shortTime } from "@/time-format";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  ActionMenu,
  EmptyRow,
  SearchBox,
  TableFrame,
  TableToolbar,
  ToolbarCount,
  cellClass,
  countText,
  headClass,
  menuCellClass,
  rowClass,
} from "@/components/data-table";
import { useNewSession, useStartSession } from "@/components/new-session";
import { agentUnavailable } from "@/credential-coverage";
import { COUNT_BADGE, STATUS_DOT } from "@/lib/status";

export const date = (value?: string) =>
  value ? new Date(value).toLocaleString() : "—";

/** "2 other sessions run on it." for a confirmation, or nothing. */
export function otherSessionsNote(
  agent: Pick<AgentView, "sessions">,
  except?: string,
): string {
  const others = agent.sessions.filter((s) => s.id !== except).length;
  return others === 0
    ? ""
    : ` ${others} ${except ? "other " : ""}${others === 1 ? "session runs" : "sessions run"} on it.`;
}

/** The compute state a workspace shows: a pod's observed state, else its compute's. */
export const computeOf = (agent: Pick<AgentView, "compute">) =>
  agent.compute.pod?.observed ?? agent.compute.state;

/** Why a workspace is in its state, for a tooltip: the reasons behind it. */
export const attentionOf = (agent: Pick<AgentView, "attention" | "state">) =>
  agent.attention
    .filter((item) => item.state === agent.state)
    .map((item) => (item.sessionId ? `${item.sessionId}: ${item.reason}` : item.reason))
    .join("\n");

/** A workspace's state with a dot, or a spinner while it works. */
export function WorkspaceState({ state, title }: Readonly<{ state: string; title?: string }>) {
  const label = stateLabel(state);
  if (state === "working")
    return (
      <span className="inline-flex items-center gap-1.5" title={title || undefined}>
        <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" />
        {label}
      </span>
    );
  const dot =
    state === "failing" || state === "input_required"
      ? STATUS_DOT.attention
      : state === "sleeping"
        ? STATUS_DOT.running
        : STATUS_DOT.idle;
  return (
    <span className="inline-flex items-center gap-1.5" title={title || undefined}>
      <span className={"size-1.5 shrink-0 rounded-full " + dot} />
      {label}
    </span>
  );
}

/** The agent version a workspace's sandbox was last pointed at (`triage@3`), or a dash before any. */
export function ManifestVersion({
  agent,
  onFilter,
}: Readonly<{ agent: Pick<AgentView, "sandboxAgent">; onFilter?: (manifest: string) => void }>) {
  const pin = agent.sandboxAgent;
  if (!pin) return <span className="text-xs text-muted-foreground">—</span>;
  const name = pin.name;
  const label = (
    <>
      <FileJson className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate font-mono text-xs">
        {name}@{pin.version}
      </span>
    </>
  );
  return onFilter ? (
    <button
      type="button"
      title={`Only workspaces of ${name}`}
      className="inline-flex max-w-full min-w-0 items-center gap-2 underline-offset-4 hover:underline"
      onClick={(event) => {
        event.stopPropagation();
        onFilter(name);
      }}
    >
      {label}
    </button>
  ) : (
    <Link
      to={agentPath(name, pin.version)}
      className="inline-flex max-w-full min-w-0 items-center gap-2 underline-offset-4 hover:underline"
    >
      {label}
    </Link>
  );
}

/** One filter menu of the workspaces list: every value, or one of `options`. */
function FilterMenu({
  label,
  all,
  value,
  options,
  onPick,
}: Readonly<{
  label: string;
  all: string;
  value?: string;
  options: readonly { value: string; label: string; count: number }[];
  onPick: (value?: string) => void;
}>) {
  const [open, setOpen] = useState(false);
  const picked = options.find((option) => option.value === value);
  const pick = (next?: string) => {
    setOpen(false);
    onPick(next);
  };
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="w-36 justify-between font-normal" aria-label={label}>
          <span className="truncate">{value === undefined ? all : (picked?.label ?? value)}</span>
          <ChevronDown className="size-4 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuCheckboxItem checked={value === undefined} onCheckedChange={() => pick()}>
          {all}
        </DropdownMenuCheckboxItem>
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.value}
            checked={option.value === value}
            onCheckedChange={() => pick(option.value)}
          >
            <span className="truncate">{option.label}</span>
            <span className="ml-auto text-xs tabular-nums text-muted-foreground">{option.count}</span>
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** How many of `agents` have each value of `of`, in first-seen order unless `order` is given. */
function counted(agents: readonly AgentView[], of: (agent: AgentView) => string, order?: readonly string[]) {
  const counts = new Map<string, number>((order ?? []).map((value) => [value, 0]));
  for (const agent of agents) counts.set(of(agent), (counts.get(of(agent)) ?? 0) + 1);
  return [...counts].filter(([, count]) => order === undefined || count > 0);
}

/**
 * Workspaces (protocol 19): where sessions run, each with its sandbox, its vault of secrets,
 * its disk versions and its sessions. One table of every workspace, those that need input or fail
 * first, filtered by state, agent, owner and metadata, with how many of its sessions wait on a
 * person. Each workspace opens its own page, on its sessions.
 */
export function Workspaces({
  tenantId,
  catalog,
  sessions,
  filter,
}: Readonly<{
  tenantId: string;
  catalog: AgentCatalog;
  sessions: readonly SessionActivity[];
  filter: WorkspaceFilter;
}>) {
  const navigate = useNavigate();
  const activity = useMemo(() => workspaceActivity(catalog.agents, sessions), [catalog.agents, sessions]);
  const agents = sortWorkspaces(filterWorkspaces(catalog.agents, filter), activity);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const startSession = useStartSession();
  const newSession = useNewSession();
  const go = (patch: Partial<WorkspaceFilter>) => void navigate(workspacesPath({ ...filter, ...patch }));
  const withLabels = (labels: readonly string[]) => go({ labels });
  const groups = agentGroups(catalog.manifests, catalog.agents);
  const needle = search.trim().toLowerCase();
  const shown =
    needle === ""
      ? agents
      : agents.filter(
          (agent) => agent.id.toLowerCase().includes(needle) || manifestNameOf(agent).toLowerCase().includes(needle),
        );
  return (
    <section className="flex min-h-0 w-full flex-1 flex-col overflow-auto">
      <TableToolbar>
        <h1 className="sr-only">Workspaces</h1>
        <SearchBox label="Search workspaces" value={search} onChange={setSearch} />
        <FilterMenu
          label="Filter by state"
          all="All states"
          value={filter.state}
          options={counted(catalog.agents, (agent) => agent.state, WORKSPACE_STATE_ORDER).map(([value, count]) => ({
            value,
            label: stateLabel(value),
            count,
          }))}
          onPick={(state) => go({ state })}
        />
        <FilterMenu
          label="Filter by agent"
          all="All agents"
          value={filter.manifest}
          options={groups.map((group) => ({ value: group.name, label: group.name, count: group.agents.length }))}
          onPick={(manifest) => go({ manifest })}
        />
        <FilterMenu
          label="Filter by owner"
          all="All owners"
          value={filter.owner}
          options={counted(catalog.agents, ownerOf).map(([value, count]) => ({
            value,
            label: value === NO_OWNER ? "No owner guard" : value,
            count,
          }))}
          onPick={(owner) => go({ owner })}
        />
        <FilterMenu
          label="Filter by keep"
          all="Kept or not"
          value={filter.keep}
          options={counted(catalog.agents, (agent) => String(agent.keep), ["true", "false"]).map(([value, count]) => ({
            value,
            label: value === "true" ? "Kept" : "Sessions' own",
            count,
          }))}
          onPick={(keep) => go({ keep: keep as "true" | "false" | undefined })}
        />
        {filter.labels.map((label) => (
          <Badge key={label} variant="secondary" className="h-8 max-w-48 gap-1 font-mono">
            <span className="truncate">{label}</span>
            <button
              type="button"
              className="-mr-1 rounded-sm opacity-60 hover:opacity-100"
              aria-label={`Remove label filter ${label}`}
              onClick={() => withLabels(filter.labels.filter((l) => l !== label))}
            >
              <X className="size-3" />
            </button>
          </Badge>
        ))}
        <ToolbarCount>{countText(shown.length, catalog.agents.length, "workspace", "workspaces")}</ToolbarCount>
        <Button size="sm" onClick={() => setCreating(true)} disabled={catalog.manifests.length === 0}>
          <Plus />
          New workspace
        </Button>
      </TableToolbar>
      {catalog.manifestsError ? (
        <p role="status" className="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground">
          Agents unavailable: {catalog.manifestsError}
        </p>
      ) : null}
      <TableFrame minWidth={860}>
        <thead>
          <tr>
            <th className={headClass}>Workspace</th>
            <th className={`${headClass} w-[22%]`}>Sandbox of</th>
            <th className={`${headClass} w-[13%]`}>State</th>
            <th className={`${headClass} w-[8%]`}>Kind</th>
            <th className={`${headClass} w-[13%]`}>Sessions</th>
            <th className={`${headClass} w-[12%]`}>Last activity</th>
            <th className={`${headClass} w-12`}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {catalog.status === "Loading" ? (
            <EmptyRow columns={7}>Loading workspaces…</EmptyRow>
          ) : catalog.status === "Failed" && catalog.agents.length === 0 ? (
            <EmptyRow columns={7}>
              <span role="alert" className="inline-flex flex-col items-center gap-3">
                {catalog.error}
                <Button variant="outline" size="sm" onClick={catalog.reload} disabled={catalog.pending}>
                  Retry
                </Button>
              </span>
            </EmptyRow>
          ) : shown.length === 0 ? (
            <EmptyRow columns={7}>
              {catalog.agents.length === 0
                ? "No workspaces yet. A workspace is where sessions run: its sandbox, its secrets, its disk and its sessions. Publish an agent with nylorun apply, then start a session or make a workspace."
                : "No workspaces match these filters."}
            </EmptyRow>
          ) : (
            shown.map((agent) => {
              const href = workspacePath(agent.id);
              const at = activity.get(agent.id);
              const labels = labelsOf(agent);
              const waiting = waitingSessions(agent);
              const unavailable = agentUnavailable(agent, STUDIO_OWNER);
              return (
                <tr key={agent.id} className={`${rowClass} cursor-pointer`} onClick={() => void navigate(href)}>
                  <td className={cellClass}>
                    <span className="flex min-w-0 items-center gap-2">
                      <Link
                        to={href}
                        title={agent.id}
                        className="shrink-0 truncate font-mono text-[13px] underline-offset-4 hover:underline"
                        onClick={(event) => event.stopPropagation()}
                      >
                        {agent.id}
                      </Link>
                      {labels.map((label) =>
                        filter.labels.includes(label) ? (
                          <Badge key={label} variant="secondary" className="max-w-40 shrink font-mono">
                            <span className="truncate">{label}</span>
                          </Badge>
                        ) : (
                          <button
                            key={label}
                            type="button"
                            title={`Only workspaces with ${label}`}
                            className="max-w-40 min-w-0 shrink"
                            onClick={(event) => {
                              event.stopPropagation();
                              withLabels([...filter.labels, label]);
                            }}
                          >
                            <Badge variant="outline" className="max-w-full font-mono hover:bg-accent">
                              <span className="truncate">{label}</span>
                            </Badge>
                          </button>
                        ),
                      )}
                    </span>
                  </td>
                  <td className={cellClass}>
                    <ManifestVersion agent={agent} onFilter={(manifest) => go({ manifest })} />
                  </td>
                  <td className={cellClass}>
                    <WorkspaceState state={agent.state} title={attentionOf(agent)} />
                  </td>
                  <td
                    className={`${cellClass} text-muted-foreground`}
                    title={agent.keep ? "Kept until it is deleted" : keepText(agent)}
                  >
                    {agent.kind}
                    {agent.keep ? "" : " · own"}
                  </td>
                  <td className={`${cellClass} tabular-nums`}>
                    {agent.sessions.length}
                    {waiting > 0 ? (
                      <span className={"ml-2 rounded-full px-1.5 text-xs " + COUNT_BADGE}>
                        {waiting} waiting
                      </span>
                    ) : null}
                  </td>
                  <td className={`${cellClass} text-xs tabular-nums text-muted-foreground`}>
                    {at ? (
                      <time dateTime={at} title={fullTime(at)}>
                        {shortTime(at)}
                      </time>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className={menuCellClass}>
                    <ActionMenu
                      label={`Actions for ${agent.id}`}
                      actions={[
                        { label: "Open", onSelect: () => void navigate(href) },
                        {
                          label: "New session…",
                          onSelect: () =>
                            newSession({
                              workspace: agent.id,
                              ...(agent.sandboxAgent ? { agent: agent.sandboxAgent.name } : {}),
                            }),
                          disabled: unavailable !== undefined,
                        },
                        { label: "Copy workspace id", onSelect: () => void navigator.clipboard.writeText(agent.id) },
                      ]}
                    />
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </TableFrame>
      {creating ? (
        <NewWorkspaceSheet
          tenantId={tenantId}
          manifests={catalog.manifests}
          {...(filter.manifest === undefined ? {} : { manifest: filter.manifest })}
          onClose={() => setCreating(false)}
          onCreated={(agent, ref) => {
            setCreating(false);
            catalog.reload();
            startSession({ agent: ref, workspace: agent.id });
          }}
        />
      ) : null}
    </section>
  );
}

/** One labelled field of a form, with an optional hint. */
export function Field({
  label,
  hint,
  children,
}: Readonly<{ label: string; hint?: string; children: ReactNode }>) {
  return (
    <div className="grid gap-1 text-sm">
      <label className="grid gap-1">
        {label}
        {children}
      </label>
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </div>
  );
}

/**
 * Makes a workspace (`PUT /v1/workspaces/{id}`), its id, owner guard and metadata, and opens its
 * first session on the agent picked: its latest version, or the version picked.
 */
export function NewWorkspaceSheet({
  tenantId,
  manifests,
  manifest,
  version,
  onClose,
  onCreated,
}: Readonly<{
  tenantId: string;
  manifests: readonly AgentManifestView[];
  /** The agent picked first. */
  manifest?: string;
  /** The version picked first; none runs its latest. */
  version?: number;
  onClose: () => void;
  /** The workspace made, and the agent its first session runs (`name` or `name@n`). */
  onCreated: (agent: AgentView, agentRef: string) => void;
}>) {
  const sdk = useMemo(() => createTenantClient(tenantId), [tenantId]);
  const sorted = [...manifests].sort((a, b) => a.name.localeCompare(b.name));
  const [form, setForm] = useState<AgentForm>({ ...EMPTY_AGENT_FORM, owner: STUDIO_OWNER });
  const [picked, setPicked] = useState({
    manifest: manifest ?? sorted[0]?.name ?? "",
    version: version === undefined ? "" : String(version),
  });
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const set = (patch: Partial<AgentForm>) => setForm((current) => ({ ...current, ...patch }));
  const loadVersions = useCallback(
    (signal: AbortSignal) =>
      picked.manifest ? sdk.agents.versions(picked.manifest, { signal }) : Promise.resolve(undefined),
    [sdk, picked.manifest],
  );
  const versions = useRead(loadVersions).data;
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      const ref = manifestRef(picked.manifest, picked.version);
      const { id, input } = agentRequest(form);
      onCreated(await sdk.workspaces.put(id, input), ref);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <Sheet open onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent className="w-full sm:max-w-md">
        <form className="flex min-h-full flex-col" onSubmit={(event) => void submit(event)}>
          <SheetHeader>
            <SheetTitle>New workspace</SheetTitle>
            <SheetDescription>
              Where sessions run: a sandbox with its disk, and a vault. Its first session runs the
              agent picked; its sandbox follows the agent version of the sessions that run in it. Set
              its vault's values on its Vault tab.
            </SheetDescription>
          </SheetHeader>
          <div className="grid gap-4 px-4">
            <Field label="Agent">
              <select
                aria-label="Agent"
                className="h-8 rounded-md border bg-transparent px-3"
                value={picked.manifest}
                onChange={(event) => setPicked({ manifest: event.target.value, version: "" })}
              >
                {sorted.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Version">
              <select
                aria-label="Version"
                className="h-8 rounded-md border bg-transparent px-3"
                value={picked.version}
                onChange={(event) => setPicked((current) => ({ ...current, version: event.target.value }))}
              >
                <option value="">The latest{versions ? ` (v${versions.latest})` : ""}</option>
                {(versions?.versions ?? []).map((v) => (
                  <option key={v.version} value={String(v.version)}>
                    v{v.version}
                  </option>
                ))}
                {picked.version && !versions?.versions.some((v) => String(v.version) === picked.version) ? (
                  <option value={picked.version}>v{picked.version}</option>
                ) : null}
              </select>
            </Field>
            <Field label="ID" hint="Such as users/alice/triage or team/build: segments of letters, digits, '.', '_' and '-'.">
              <Input
                value={form.id}
                onChange={(event) => set({ id: event.target.value })}
                className="font-mono"
                required
                autoFocus
              />
            </Field>
            <Field
              label="Owner (optional)"
              hint="The owner guard: only this owner's sessions may run in it. Studio's sessions are local-developer's."
            >
              <Input value={form.owner} onChange={(event) => set({ owner: event.target.value })} />
            </Field>
            <Field label="Metadata" hint="One key=value per line.">
              <textarea
                aria-label="Metadata"
                className="min-h-16 rounded-md border bg-background p-2 font-mono text-sm"
                value={form.labels}
                onChange={(event) => set({ labels: event.target.value })}
                placeholder="team=support"
              />
            </Field>
            {error ? (
              <p role="alert" className="break-words text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>
          <SheetFooter className="mt-auto flex-row justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Creating" : "Create workspace"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
