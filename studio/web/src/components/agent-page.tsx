import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { WorkspaceView } from "@nylorun/agents";
import { Tabs as TabsPrimitive } from "radix-ui";
import { FileJson, Plus } from "lucide-react";
import { createTenantClient } from "@/proxy-client";
import { messageOf, useRead } from "@/resources/reads";
import type { SessionSummary } from "@/studio-types";
import { workspaceTabOf, agentPath, type WorkspaceTab } from "@/agent-path";
import { editRequest, labelsText } from "@/agent-form";
import { agentUnavailable } from "@/credential-coverage";
import { STUDIO_OWNER } from "@/session-open";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ReadState } from "@/components/resource-layout";
import { AgentState, Field, attentionOf, otherSessionsNote } from "@/components/agents";
import { ActionMenu, type MenuAction } from "@/components/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useStartSession } from "@/components/new-session";
import { AgentSessionsTab } from "@/components/agent-sessions-tab";
import { AgentArtifacts } from "@/components/agent-artifacts";
import { AgentDisk } from "@/components/agent-disk";
import { AgentActivity } from "@/components/agent-activity";
import { AgentVault } from "@/components/agent-vault";

/** A titled block of a page. */
export function Section({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

const TAB_LABELS: Record<WorkspaceTab, string> = {
  sessions: "Sessions",
  artifacts: "Artifacts",
  disk: "Disk",
  activity: "Activity",
  vault: "Vault",
};

const tabTrigger =
  "shrink-0 border-b-2 border-transparent px-0 pb-3 text-sm font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:text-foreground data-[state=active]:border-primary data-[state=active]:text-foreground";

/**
 * One workspace's page (`/workspaces/<id>`): where sessions run, with what it holds. Its header says
 * which agent version its sandbox was last pointed at; one tab for each thing it does, keeps or
 * did (sessions, artifacts, disk, activity), then how it is set up (its vault). Every tab is one
 * table; a row opens a panel on the right. It opens on its sessions (`?tab=` picks another).
 */
export function AgentPage({
  tenantId,
  id,
  sessions,
  revision = 0,
  onChanged,
}: {
  tenantId: string;
  id: string;
  /** The Tenant's sessions as Studio read them, for their last activity. */
  sessions: readonly SessionSummary[];
  /** Bumped by the header's Refresh: the page and its open tab read again. */
  revision?: number;
  /** The workspace was made, changed or deleted: the lists read again. */
  onChanged?: () => void;
}) {
  const sdk = useMemo(() => createTenantClient(tenantId), [tenantId]);
  const navigate = useNavigate();
  const startSession = useStartSession();
  const [query, setQuery] = useSearchParams();
  const load = useCallback((signal: AbortSignal) => sdk.workspaces.get(id, { signal }), [sdk, id]);
  const read = useRead(load);
  const s = read.data;
  const name = s?.sandboxAgent?.name;
  const version = s?.sandboxAgent?.version;
  // The version its sandbox was last pointed at, whole: the Vault reads its slots' uses.
  const loadManifest = useCallback(
    async (signal: AbortSignal) =>
      name === undefined || version === undefined
        ? undefined
        : await sdk.agents.get(name, version, { signal }).catch(() => undefined),
    [sdk, name, version],
  );
  const manifest = useRead(loadManifest).data;
  // The agents a new session may run, when its sandbox was never pointed at one.
  const loadAgents = useCallback(
    async (signal: AbortSignal) => (name === undefined ? await sdk.agents.list({ signal }) : undefined),
    [sdk, name],
  );
  const agentsToRun = useRead(loadAgents).data;
  const [editing, setEditing] = useState(false);
  const [acting, setActing] = useState(false);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  // The header's Refresh reads the Agent again and remounts the open tab, which reads its own.
  const [tabRevision, setTabRevision] = useState(0);
  const seenRevision = useRef(revision);
  const { reload } = read;
  useEffect(() => {
    if (seenRevision.current === revision) return;
    seenRevision.current = revision;
    reload();
    setTabRevision((n) => n + 1);
  }, [revision, reload]);
  const unavailable = s ? agentUnavailable(s, STUDIO_OWNER) : undefined;
  const asked = workspaceTabOf(query.get("tab"));
  // A workspace of kind none has no disk: its Disk tab opens its sessions.
  const tab: WorkspaceTab = asked === undefined || (asked === "disk" && s?.kind === "none") ? "sessions" : asked;
  function openTab(value: string) {
    const next = new URLSearchParams(query);
    if (value === "sessions") next.delete("tab");
    else next.set("tab", value);
    setQuery(next);
  }
  const changed = useCallback(() => {
    reload();
    onChanged?.();
  }, [reload, onChanged]);

  async function act(what: "stop" | "reset" | "delete"): Promise<void> {
    if (!s) return;
    const others = otherSessionsNote(s);
    if (
      what === "reset" &&
      !window.confirm(
        `Reset ${id}? Its pod starts again on a new, empty volume, with its setup and input files; the old volume is deleted.${others}`,
      )
    )
      return;
    if (
      what === "delete" &&
      !window.confirm(
        `Delete ${id}, its vault, its disk and its disk versions, and every session in it with its history?${others} This cannot be undone.`,
      )
    )
      return;
    setActing(true);
    setActionError("");
    setNotice("");
    try {
      if (what === "delete") {
        await sdk.workspaces.delete(id);
        onChanged?.();
        navigate("/workspaces");
        return;
      }
      await (what === "stop" ? sdk.workspaces.stop(id) : sdk.workspaces.reset(id));
      setNotice(what === "stop" ? `Stopped ${id}.` : `Reset ${id}.`);
      changed();
    } catch (cause) {
      setActionError(messageOf(cause));
    } finally {
      setActing(false);
    }
  }

  const actions: MenuAction[] = s
    ? [
        { label: "Edit metadata and owner…", onSelect: () => setEditing(true), disabled: acting },
        ...(s.kind === "pod"
          ? [
              { label: "Stop compute", onSelect: () => void act("stop"), disabled: acting },
              { label: "Reset disk…", onSelect: () => void act("reset"), disabled: acting },
            ]
          : []),
        { label: "Delete workspace…", onSelect: () => void act("delete"), destructive: true, separated: true, disabled: acting },
      ]
    : [];
  const tabs = s ? (Object.keys(TAB_LABELS) as WorkspaceTab[]).filter((key) => key !== "disk" || s.kind !== "none") : [];
  const tabProps = s ? { tenantId, agent: s, onChanged: changed } : undefined;

  return (
    <section className="min-h-0 flex-1 overflow-auto">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3 px-4 pt-5 pb-4">
        <div className="min-w-0 flex-[1_1_22rem] space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="min-w-0 font-mono text-xl leading-tight font-semibold break-all">{id}</h1>
            {s ? (
              <span className="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium">
                <AgentState state={s.state} title={attentionOf(s)} />
              </span>
            ) : null}
          </div>
          {s ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              {name !== undefined && version !== undefined ? (
                <>
                  <span>Sandbox of</span>
                  <Link
                    to={agentPath(name, version)}
                    className="inline-flex items-center gap-1.5 text-foreground underline underline-offset-[3px]"
                  >
                    <FileJson className="size-3.5" />
                    <span className="font-mono text-[13px]">
                      {name} v{version}
                    </span>
                  </Link>
                  <Dot />
                </>
              ) : null}
              <span>{s.keep ? "kept" : "until its last session is deleted"}</span>
              <Dot />
              <span>{s.kind}</span>
              {s.owner ? (
                <>
                  <Dot />
                  <span>owner {s.owner}</span>
                </>
              ) : null}
              {Object.entries(s.metadata).map(([key, value]) => (
                <span key={key} className="rounded-full border px-2 font-mono text-xs text-foreground">
                  {key}={value}
                </span>
              ))}
            </p>
          ) : null}
        </div>
        {s ? (
          <div className="flex items-center gap-2">
            {name !== undefined ? (
              <Button
                disabled={unavailable !== undefined}
                title={unavailable}
                onClick={() => startSession({ agent: name, workspace: id })}
              >
                <Plus />
                New session
              </Button>
            ) : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button disabled={unavailable !== undefined || !agentsToRun?.length} title={unavailable}>
                    <Plus />
                    New session
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-48">
                  {(agentsToRun ?? []).map((agent) => (
                    <DropdownMenuItem
                      key={agent.name}
                      onSelect={() => startSession({ agent: agent.name, workspace: id })}
                    >
                      {agent.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <ActionMenu label="More actions" actions={actions} bordered />
          </div>
        ) : null}
      </div>
      {actionError ? (
        <p role="alert" className="px-4 pb-3 text-sm break-words text-destructive">
          {actionError}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="px-4 pb-3 text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}
      <ReadState {...read} onRetry={read.reload} />
      {s && tabProps ? (
        <TabsPrimitive.Root value={tab} onValueChange={openTab}>
          <TabsPrimitive.List
            aria-label="Workspace tabs"
            className="flex gap-6 overflow-x-auto border-y px-4 pt-3"
          >
            {tabs.map((key) => (
              <TabsPrimitive.Trigger
                key={key}
                value={key}
                className={tabTrigger + (key === "vault" ? " ml-auto" : "")}
              >
                {TAB_LABELS[key]}
              </TabsPrimitive.Trigger>
            ))}
          </TabsPrimitive.List>
          <TabsPrimitive.Content key={`sessions:${tabRevision}`} value="sessions">
            <AgentSessionsTab agent={s} known={sessions} />
          </TabsPrimitive.Content>
          <TabsPrimitive.Content key={`artifacts:${tabRevision}`} value="artifacts">
            <AgentArtifacts tenantId={tenantId} agent={s} />
          </TabsPrimitive.Content>
          {s.kind === "none" ? null : (
            <TabsPrimitive.Content key={`disk:${tabRevision}`} value="disk">
              <AgentDisk {...tabProps} />
            </TabsPrimitive.Content>
          )}
          <TabsPrimitive.Content key={`activity:${tabRevision}`} value="activity">
            <AgentActivity tenantId={tenantId} agent={s} />
          </TabsPrimitive.Content>
          <TabsPrimitive.Content key={`vault:${tabRevision}`} value="vault">
            <AgentVault {...tabProps} manifest={manifest?.manifest} />
          </TabsPrimitive.Content>
        </TabsPrimitive.Root>
      ) : null}
      {editing && s ? (
        <EditAgentSheet
          tenantId={tenantId}
          agent={s}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            changed();
          }}
        />
      ) : null}
    </section>
  );
}

function Dot() {
  return (
    <span aria-hidden className="text-muted-foreground/60">
      ·
    </span>
  );
}

/** Changes a workspace's metadata and owner guard (`PATCH /v1/workspaces/{id}`). */
function EditAgentSheet({
  tenantId,
  agent,
  onClose,
  onSaved,
}: {
  tenantId: string;
  agent: WorkspaceView;
  onClose: () => void;
  onSaved: (agent: WorkspaceView) => void;
}) {
  const sdk = useMemo(() => createTenantClient(tenantId), [tenantId]);
  const [labels, setLabels] = useState(() => labelsText(agent.metadata));
  const [owner, setOwner] = useState(agent.owner ?? "");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      onSaved(await sdk.workspaces.patch(agent.id, editRequest({ labels, owner })));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Edit {agent.id}</SheetTitle>
          <SheetDescription>
            Its metadata and owner guard. Its sandbox follows the agent version of the sessions that
            run in it.
          </SheetDescription>
        </SheetHeader>
        <form className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4" onSubmit={(event) => void submit(event)}>
          <Field label="Metadata" hint="One key=value per line.">
            <textarea
              aria-label="Metadata"
              className="min-h-16 rounded-md border bg-background p-2 font-mono text-sm"
              value={labels}
              onChange={(event) => setLabels(event.target.value)}
            />
          </Field>
          <Field
            label="Owner (optional)"
            hint="The owner guard: only this owner's sessions may run in it. Empty: any owner's."
          >
            <Input value={owner} onChange={(event) => setOwner(event.target.value)} placeholder={STUDIO_OWNER} />
          </Field>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <SheetFooter className="px-0">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving" : "Save metadata and owner"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
