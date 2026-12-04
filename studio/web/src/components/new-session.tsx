import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useNavigate } from "react-router-dom";
import { createTenantClient } from "@/proxy-client";
import { rejectionOf, useRead } from "@/resources/reads";
import type { AgentCatalog } from "@/resources/agents";
import type { SessionSummary } from "@/studio-types";
import { newSessionState, STUDIO_OWNER } from "@/session-open";
import { sessionPath } from "@/agent-path";
import { labelsOf, manifestVersionOf } from "@/workspace-list";
import { sortSessions } from "@/session-list";
import {
  presetForm,
  sessionRequest,
  type NewSessionForm,
  type NewSessionPreset,
  type WorkspaceChoice,
} from "@/session-form";
import { fullTime, shortTime } from "@/time-format";
import { Field } from "@/components/workspaces";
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

/**
 * Starts a new session on `agent` (`name` or `name@n`, protocol 19) with no questions: a new
 * session id, opened with Studio's own New session state, so the session page creates it
 * (`PUT /v1/sessions/{id} { agent, workspace }`). With `workspace` the session runs there: its
 * sandbox and its vault's credentials; without one it gets a workspace of its own. The session
 * pins the agent version.
 */
export function useStartSession(): (target: { agent: string; workspace?: string }) => void {
  const navigate = useNavigate();
  return useCallback(
    (target: { agent: string; workspace?: string }) => {
      void navigate(sessionPath(crypto.randomUUID()), { state: newSessionState(target) });
    },
    [navigate],
  );
}

const NewSessionContext = createContext<(preset?: NewSessionPreset) => void>(() => {});

/** Opens the new-session picker, on what `preset` picks first. */
export function useNewSession(): (preset?: NewSessionPreset) => void {
  return useContext(NewSessionContext);
}

/** Holds the new-session picker for the pages under it, which open it with `useNewSession`. */
export function NewSessionProvider({
  tenantId,
  catalog,
  sessions,
  onCreated,
  children,
}: Readonly<{
  tenantId: string;
  catalog: AgentCatalog;
  sessions: readonly SessionSummary[];
  /** A session was made, maybe with a workspace of its own: the lists read again. */
  onCreated: () => void;
  children: ReactNode;
}>) {
  const [preset, setPreset] = useState<NewSessionPreset>();
  const open = useCallback((next: NewSessionPreset = {}) => setPreset(next), []);
  return (
    <NewSessionContext.Provider value={open}>
      {children}
      {preset ? (
        <NewSessionSheet
          tenantId={tenantId}
          catalog={catalog}
          sessions={sessions}
          preset={preset}
          onClose={() => setPreset(undefined)}
          onCreated={onCreated}
        />
      ) : null}
    </NewSessionContext.Provider>
  );
}

const select = "h-8 w-full min-w-0 rounded-md border bg-transparent px-3 text-sm";

const CHOICES: readonly { value: WorkspaceChoice; label: string; hint: string }[] = [
  {
    value: "own",
    label: "A workspace of its own",
    hint: "Made for this session and not kept: it goes with the session, or once unused for the Tenant's retention.",
  },
  { value: "existing", label: "An existing workspace", hint: "Its sandbox, its disk and its vault's credentials." },
  { value: "session", label: "An earlier session's workspace", hint: "The workspace that session runs in." },
];

/**
 * The new-session picker: the agent and its version (the latest by default), where the session
 * runs (a workspace of its own by default, an existing workspace, or an earlier session's) and its
 * metadata. It opens the session (`PUT /v1/sessions/{id}`, owner `local-developer`) and then its
 * page. A refusal, such as `409 workspace_sandbox_mismatch` while another session in the
 * workspace runs other sandbox settings, shows the Runtime's message and its fix.
 */
function NewSessionSheet({
  tenantId,
  catalog,
  sessions,
  preset,
  onClose,
  onCreated,
}: Readonly<{
  tenantId: string;
  catalog: AgentCatalog;
  sessions: readonly SessionSummary[];
  preset: NewSessionPreset;
  onClose: () => void;
  onCreated: () => void;
}>) {
  const sdk = useMemo(() => createTenantClient(tenantId), [tenantId]);
  const navigate = useNavigate();
  const agents = [...catalog.manifests].sort((a, b) => a.name.localeCompare(b.name));
  const workspaces = [...catalog.agents].sort((a, b) => a.id.localeCompare(b.id));
  const earlier = sortSessions(sessions, "newest");
  const [form, setForm] = useState<NewSessionForm>(() => presetForm(preset, agents[0]?.name));
  const set = (patch: Partial<NewSessionForm>) => setForm((current) => ({ ...current, ...patch }));
  const [find, setFind] = useState("");
  const [error, setError] = useState<{ message: string; fix?: string }>();
  const [pending, setPending] = useState(false);
  const loadVersions = useCallback(
    (signal: AbortSignal) => (form.agent ? sdk.agents.versions(form.agent, { signal }) : Promise.resolve(undefined)),
    [sdk, form.agent],
  );
  const versions = useRead(loadVersions).data;
  const needle = find.trim().toLowerCase();
  const matching = workspaces.filter(
    (workspace) =>
      workspace.id === form.workspace ||
      needle === "" ||
      workspace.id.toLowerCase().includes(needle) ||
      labelsOf(workspace).some((label) => label.toLowerCase().includes(needle)),
  );
  const picked = workspaces.find((workspace) => workspace.id === form.workspace);
  const pickedSession = earlier.find((session) => session.session === form.session);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    let request: ReturnType<typeof sessionRequest>;
    try {
      request = sessionRequest(form);
    } catch (cause) {
      setError({ message: cause instanceof Error ? cause.message : String(cause) });
      return;
    }
    setPending(true);
    const id = crypto.randomUUID();
    try {
      await sdk.createSession({ id, ...request, ownerUserId: STUDIO_OWNER });
      onCreated();
      onClose();
      void navigate(sessionPath(id));
    } catch (cause) {
      setError(rejectionOf(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <Sheet open onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent className="w-full sm:max-w-md">
        <form className="flex min-h-full flex-col overflow-y-auto" onSubmit={(event) => void submit(event)}>
          <SheetHeader>
            <SheetTitle>New session</SheetTitle>
            <SheetDescription>
              A session runs one agent version, which it keeps for its life, in a workspace: its
              sandbox, its <code className="font-mono">/workspace</code> disk and its vault.
            </SheetDescription>
          </SheetHeader>
          <div className="grid gap-4 px-4">
            <Field label="Agent">
              <select
                aria-label="Agent"
                className={select}
                value={form.agent}
                onChange={(event) => set({ agent: event.target.value, version: "" })}
                required
              >
                {agents.length === 0 ? <option value="">No agents yet</option> : null}
                {form.agent && !agents.some((agent) => agent.name === form.agent) ? (
                  <option value={form.agent}>{form.agent}</option>
                ) : null}
                {agents.map((agent) => (
                  <option key={agent.name} value={agent.name}>
                    {agent.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Version" hint="A session keeps the version it opens on; a new one takes the latest.">
              <select
                aria-label="Version"
                className={select}
                value={form.version}
                onChange={(event) => set({ version: event.target.value })}
              >
                <option value="">The latest{versions ? ` (v${versions.latest})` : ""}</option>
                {(versions?.versions ?? [])
                  .slice()
                  .sort((a, b) => b.version - a.version)
                  .map((v) => (
                    <option key={v.version} value={String(v.version)}>
                      v{v.version}
                    </option>
                  ))}
                {form.version && !versions?.versions.some((v) => String(v.version) === form.version) ? (
                  <option value={form.version}>v{form.version}</option>
                ) : null}
              </select>
            </Field>
            <fieldset className="grid gap-2 text-sm">
              <legend className="mb-1">Runs in</legend>
              {CHOICES.map((choice) => (
                <label key={choice.value} className="flex items-start gap-2">
                  <input
                    type="radio"
                    name="workspace-choice"
                    className="mt-1"
                    value={choice.value}
                    checked={form.choice === choice.value}
                    onChange={() => set({ choice: choice.value })}
                  />
                  <span className="grid gap-0.5">
                    {choice.label}
                    <span className="text-xs text-muted-foreground">{choice.hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {form.choice === "existing" ? (
              <div className="grid gap-2">
                <Input
                  aria-label="Find a workspace"
                  placeholder="Find by id or metadata"
                  value={find}
                  onChange={(event) => setFind(event.target.value)}
                />
                <select
                  aria-label="Workspace"
                  className={select}
                  value={form.workspace}
                  onChange={(event) => set({ workspace: event.target.value })}
                >
                  <option value="">Pick a workspace</option>
                  {form.workspace && !picked ? <option value={form.workspace}>{form.workspace}</option> : null}
                  {matching.map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {[workspace.id, ...labelsOf(workspace)].join(" · ")}
                    </option>
                  ))}
                </select>
                {picked ? (
                  <p className="text-xs text-muted-foreground">
                    Its sandbox runs {manifestVersionOf(picked)} · {picked.kind} ·{" "}
                    {picked.sessions.length === 1 ? "1 session" : `${picked.sessions.length} sessions`} ·{" "}
                    {picked.keep ? (
                      "kept until deleted"
                    ) : picked.deleteAt ? (
                      <>
                        not kept: deleted if unused by{" "}
                        <time dateTime={picked.deleteAt} title={fullTime(picked.deleteAt)}>
                          {shortTime(picked.deleteAt)}
                        </time>
                      </>
                    ) : (
                      "not kept: it goes with its sessions"
                    )}
                  </p>
                ) : null}
              </div>
            ) : null}
            {form.choice === "session" ? (
              <div className="grid gap-2">
                <select
                  aria-label="Session"
                  className={select}
                  value={form.session}
                  onChange={(event) => set({ session: event.target.value })}
                >
                  <option value="">Pick a session</option>
                  {form.session && !pickedSession ? <option value={form.session}>{form.session}</option> : null}
                  {earlier.map((session) => (
                    <option key={session.session} value={session.session}>
                      {[session.session, session.agent ?? "no agent", session.workspace].join(" · ")}
                    </option>
                  ))}
                </select>
                {pickedSession ? (
                  <p className="text-xs text-muted-foreground">
                    Runs in <span className="font-mono">{pickedSession.workspace}</span>
                  </p>
                ) : null}
              </div>
            ) : null}
            <Field label="Metadata (optional)" hint="The session's own keys: one key=value per line.">
              <textarea
                aria-label="Metadata"
                className="min-h-16 rounded-md border bg-background p-2 font-mono text-sm"
                value={form.metadata}
                onChange={(event) => set({ metadata: event.target.value })}
                placeholder="ticket=4521"
              />
            </Field>
            {error ? (
              <div role="alert" className="grid gap-1 text-sm break-words">
                <p className="text-destructive">{error.message}</p>
                {error.fix ? (
                  <p>
                    <span className="font-medium">Fix: </span>
                    {error.fix}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
          <SheetFooter className="mt-auto flex-row justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || agents.length === 0}>
              {pending ? "Opening" : "Open session"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
