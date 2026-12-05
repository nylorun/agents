import { useCallback, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { AgentManifestView, WorkspaceView } from "@nylorun/agents";
import { FileJson, LoaderCircle } from "lucide-react";
import { createTenantClient } from "@/proxy-client";
import { messageOf, useRead } from "@/resources/reads";
import { EMPTY_AGENT_FORM, agentRequest, manifestRef, type AgentForm } from "@/workspace-form";
import { agentPath } from "@/agent-path";
import { stateLabel } from "@/workspace-list";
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
import { STATUS_DOT } from "@/lib/status";

/**
 * The parts of a workspace (protocol 19) that its header on the sessions list, a session's
 * Workspace view and an agent's page share: its state, its sandbox's agent version, the form
 * fields, and the sheet that makes one.
 */

/** A workspace. */
type AgentView = WorkspaceView;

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
export function ManifestVersion({ agent }: Readonly<{ agent: Pick<AgentView, "sandboxAgent"> }>) {
  const pin = agent.sandboxAgent;
  if (!pin) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <Link
      to={agentPath(pin.name, pin.version)}
      className="inline-flex max-w-full min-w-0 items-center gap-2 underline-offset-4 hover:underline"
    >
      <FileJson className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate font-mono text-xs">
        {pin.name}@{pin.version}
      </span>
    </Link>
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
