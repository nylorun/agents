import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { WorkspaceView } from "@nylorun/agents";
import { Tabs as TabsPrimitive } from "radix-ui";
import { Check, Copy, FileJson, Plus } from "lucide-react";
import { createTenantClient } from "@/proxy-client";
import { messageOf, rejectionOf, useRead } from "@/resources/reads";
import type { SessionSummary } from "@/studio-types";
import { workspaceTabOf, agentPath, type WorkspaceTab } from "@/agent-path";
import { editRequest, labelsText } from "@/workspace-form";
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
import { WorkspaceState, Field, attentionOf, otherSessionsNote } from "@/components/workspaces";
import { ActionMenu, type MenuAction } from "@/components/data-table";
import { useNewSession } from "@/components/new-session";
import { cascadeText, keepText, workspaceActivity } from "@/workspace-list";
import { fullTime, shortTime } from "@/time-format";
import { WorkspaceFiles } from "@/components/workspace-files";
import { WorkspaceDisk } from "@/components/workspace-disk";
import { WorkspaceActivity } from "@/components/workspace-activity";
import { WorkspaceVault } from "@/components/workspace-vault";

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
  files: "Files",
  disk: "Disk",
  activity: "Activity",
  vault: "Vault",
};

const tabTrigger =
  "shrink-0 border-b-2 border-transparent px-0 pb-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:text-foreground data-[state=active]:border-primary data-[state=active]:text-foreground";

/** The workspace's id; a click copies it. */
function CopyId({ id }: Readonly<{ id: string }>) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Copy workspace id"
      title="Copy workspace id"
      onClick={() =>
        void navigator.clipboard
          .writeText(id)
          .then(() => setCopied(true))
          .catch(() => undefined)
      }
    >
      {copied ? <Check /> : <Copy />}
    </Button>
  );
}

/**
 * One workspace, atop the sessions list filtered on it (`/sessions?workspace=<id>`): its id, whether
 * it is kept (and its `deleteAt` if not), when it was last used, its metadata and the agent version
 * its sandbox was last pointed at, with New session here and a ⋯ menu. Its tabs (`?tab=`) are
 * the sessions in it (`children`, the list), then its files, disk, activity and vault.
 */
export function WorkspaceHeader({
  tenantId,
  id,
  sessions,
  revision = 0,
  onChanged,
  onDeleted,
  children,
}: {
  tenantId: string;
  id: string;
  /** The Tenant's sessions as Studio read them, for when it was last used. */
  sessions: readonly SessionSummary[];
  /** Bumped by the header's Refresh: the workspace and its open tab read again. */
  revision?: number;
  /** The workspace was changed: the lists read again. */
  onChanged?: () => void;
  /** The workspace was deleted, with its sessions. */
  onDeleted: () => void;
  /** The sessions in it: its Sessions tab. */
  children: ReactNode;
}) {
  const sdk = useMemo(() => createTenantClient(tenantId), [tenantId]);
  const newSession = useNewSession();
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
  const [editing, setEditing] = useState(false);
  const [acting, setActing] = useState(false);
  const [actionError, setActionError] = useState<{ message: string; fix?: string }>();
  const [notice, setNotice] = useState("");
  // The header's Refresh reads the workspace again and remounts the open tab, which reads its own.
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
  const lastUsed = s ? workspaceActivity([s], sessions).get(s.id) : undefined;

  async function act(what: "stop" | "reset" | "delete" | "keep" | "release"): Promise<void> {
    if (!s) return;
    const others = otherSessionsNote(s);
    if (
      what === "release" &&
      !window.confirm(
        `Stop keeping ${id}? Once unused for the Tenant's retention, it is deleted${cascadeText(s.sessions.length)}.`,
      )
    )
      return;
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
        `Delete ${id}, its vault, its disk and its disk versions${cascadeText(s.sessions.length)}? This cannot be undone.`,
      )
    )
      return;
    setActing(true);
    setActionError(undefined);
    setNotice("");
    try {
      if (what === "delete") {
        await sdk.workspaces.delete(id);
        onDeleted();
        return;
      }
      if (what === "keep" || what === "release") {
        await sdk.workspaces.patch(id, { keep: what === "keep" });
        setNotice(what === "keep" ? `${id} is kept until it is deleted.` : `${id} is no longer kept.`);
        changed();
        return;
      }
      await (what === "stop" ? sdk.workspaces.stop(id) : sdk.workspaces.reset(id));
      setNotice(what === "stop" ? `Stopped ${id}.` : `Reset ${id}.`);
      changed();
    } catch (cause) {
      // Such as `409 workspace_busy` while a session in it runs a turn: cancel it first.
      const rejection = rejectionOf(cause);
      setActionError({ message: rejection.message, ...(rejection.fix ? { fix: rejection.fix } : {}) });
    } finally {
      setActing(false);
    }
  }

  const actions: MenuAction[] = s
    ? [
        { label: "Edit metadata and owner…", onSelect: () => setEditing(true), disabled: acting },
        s.keep
          ? { label: "Stop keeping it…", onSelect: () => void act("release"), disabled: acting }
          : { label: "Keep until deleted", onSelect: () => void act("keep"), disabled: acting },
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
    <>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b px-4 py-3">
        <div className="min-w-0 flex-[1_1_22rem] space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 font-mono text-base leading-tight font-semibold break-all">{id}</h2>
            <CopyId id={id} />
            {s ? (
              <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium">
                <WorkspaceState state={s.state} title={attentionOf(s)} />
              </span>
            ) : null}
          </div>
          {s ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              {/* Kept until deleted, or its sessions' own: "own: deleted if unused by 2027-01-01". */}
              <span title={s.deleteAt ? fullTime(s.deleteAt) : undefined}>{keepText(s).replace(/^not kept/u, "own")}</span>
              <Dot />
              <span>
                last used{" "}
                {lastUsed ? (
                  <time dateTime={lastUsed} title={fullTime(lastUsed)}>
                    {shortTime(lastUsed)}
                  </time>
                ) : (
                  "never"
                )}
              </span>
              {name !== undefined && version !== undefined ? (
                <>
                  <Dot />
                  <Link
                    to={agentPath(name, version)}
                    title="The agent version its sandbox was last pointed at"
                    className="inline-flex items-center gap-1 text-foreground underline-offset-[3px] hover:underline"
                  >
                    <FileJson className="size-3.5" />
                    <span className="font-mono">
                      {name} v{version}
                    </span>
                  </Link>
                </>
              ) : null}
              <Dot />
              <span>{s.kind}</span>
              {s.owner ? (
                <>
                  <Dot />
                  <span>owner {s.owner}</span>
                </>
              ) : null}
              {Object.entries(s.metadata).map(([key, value]) => (
                <span key={key} className="rounded-full border px-2 font-mono text-foreground">
                  {key}={value}
                </span>
              ))}
            </p>
          ) : null}
        </div>
        {s ? (
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              disabled={unavailable !== undefined}
              title={unavailable}
              onClick={() => newSession({ workspace: id, ...(name === undefined ? {} : { agent: name }) })}
            >
              <Plus />
              New session here
            </Button>
            <ActionMenu label="Workspace actions" actions={actions} bordered />
          </div>
        ) : null}
      </div>
      {actionError ? (
        <div role="alert" className="space-y-1 border-b px-4 py-2 text-sm break-words">
          <p className="text-destructive">{actionError.message}</p>
          {actionError.fix ? (
            <p>
              <span className="font-medium">Fix: </span>
              {actionError.fix}
            </p>
          ) : null}
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="border-b px-4 py-2 text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}
      <ReadState pending={read.pending} error={read.error} onRetry={read.reload} />
      {s && tabProps ? (
        <TabsPrimitive.Root value={tab} onValueChange={openTab}>
          <TabsPrimitive.List aria-label="Workspace tabs" className="flex gap-6 overflow-x-auto border-b px-4 pt-2.5">
            {tabs.map((key) => (
              <TabsPrimitive.Trigger key={key} value={key} className={tabTrigger}>
                {TAB_LABELS[key]}
              </TabsPrimitive.Trigger>
            ))}
          </TabsPrimitive.List>
          <TabsPrimitive.Content value="sessions">{children}</TabsPrimitive.Content>
          <TabsPrimitive.Content key={`files:${tabRevision}`} value="files">
            <WorkspaceFiles tenantId={tenantId} agent={s} />
          </TabsPrimitive.Content>
          {s.kind === "none" ? null : (
            <TabsPrimitive.Content key={`disk:${tabRevision}`} value="disk">
              <WorkspaceDisk {...tabProps} />
            </TabsPrimitive.Content>
          )}
          <TabsPrimitive.Content key={`activity:${tabRevision}`} value="activity">
            <WorkspaceActivity tenantId={tenantId} agent={s} />
          </TabsPrimitive.Content>
          <TabsPrimitive.Content key={`vault:${tabRevision}`} value="vault">
            <WorkspaceVault {...tabProps} manifest={manifest?.manifest} />
          </TabsPrimitive.Content>
        </TabsPrimitive.Root>
      ) : // Its sessions still show while it is read, and when it cannot be.
      tab === "sessions" ? (
        children
      ) : null}
      {editing && s ? (
        <EditWorkspaceSheet
          tenantId={tenantId}
          agent={s}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            changed();
          }}
        />
      ) : null}
    </>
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
function EditWorkspaceSheet({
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
