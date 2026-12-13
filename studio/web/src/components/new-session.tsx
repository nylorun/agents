import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Link, useNavigate } from "react-router-dom";
import { ChevronRight, Paperclip, Plus } from "lucide-react";
import { createTenantClient } from "@/proxy-client";
import { rejectionOf, useRead } from "@/resources/reads";
import type { AgentCatalog } from "@/resources/agents";
import type { SessionSummary } from "@/studio-types";
import { newSessionState, STUDIO_OWNER } from "@/session-open";
import { agentPath, sessionPath } from "@/agent-path";
import type { ComposerAttachment } from "@/attachments";
import { sendMessage } from "@/send-message";
import { cn } from "@/lib/utils";
import { labelsOf } from "@/metadata-form";
import { sortSessions } from "@/session-list";
import {
  advancedSummary,
  presetForm,
  presetShowsAdvanced,
  sessionRequest,
  type NewSessionForm,
  type NewSessionPreset,
  type DiskChoice,
} from "@/session-form";
import { Field } from "@/components/sandbox-parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AttachmentChip } from "@/components/session-composer";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

/**
 * Starts a new session on `agent` (`name` or `name@n`, protocol 21) with no questions: a new
 * session id, opened with Studio's own New session state, so the session page creates it
 * (`PUT /v1/sessions/{id} { agent }`) on a sandbox of its own. The session pins the agent version.
 */
export function useStartSession(): (target: { agent: string }) => void {
  const navigate = useNavigate();
  return useCallback(
    (target: { agent: string }) => {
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
  /** A session was made: the lists read again. */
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

const CHOICES: readonly { value: DiskChoice; label: string; hint: string }[] = [
  { value: "empty", label: "Empty", hint: "A new disk, with its agent version's setup and input files." },
  {
    value: "copy",
    label: "A copy of an earlier session's disk",
    hint: "One of its disk versions, copied: the earlier session's disk does not change.",
  },
];

/**
 * The new-session picker: the agent, the first message and any files, then Start. Advanced
 * options, folded unless the picker opened on an earlier session or a version, hold the rest
 * with their defaults: its disk (empty, or a copy of an earlier session's), whether it is kept
 * (no), the version (the latest) and metadata (none). Start opens the session
 * (`PUT /v1/sessions/{id}`, owner `local-developer`), uploads the files into it and sends the
 * message, then shows its page; with neither, the session opens waiting for one. A refusal, such
 * as a disk version that does not exist, shows the Runtime's message and its fix. With no agent yet the Agent field says how
 * to publish one, and the rest waits.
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
  // Only a session that owns its sandbox has a disk to copy.
  const earlier = sortSessions(
    sessions.filter((session) => session.sandboxOf === session.session),
    "newest",
  );
  const [form, setForm] = useState<NewSessionForm>(() => presetForm(preset, agents[0]?.name));
  const set = (patch: Partial<NewSessionForm>) => setForm((current) => ({ ...current, ...patch }));
  // Agents read after the picker opened: it picks the first, as it would have.
  const firstAgent = agents[0]?.name;
  useEffect(() => {
    if (firstAgent !== undefined) setForm((current) => (current.agent ? current : { ...current, agent: firstAgent }));
  }, [firstAgent]);
  const [advanced, setAdvanced] = useState(() => presetShowsAdvanced(preset));
  const [message, setMessage] = useState("");
  const [files, setFiles] = useState<readonly ComposerAttachment[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<{ message: string; fix?: string }>();
  const [pending, setPending] = useState(false);
  // The session once it opened: a retry after its message was refused sends only the message.
  const opened = useRef<string>(undefined);
  const loadVersions = useCallback(
    (signal: AbortSignal) =>
      advanced && form.agent ? sdk.agents.versions(form.agent, { signal }) : Promise.resolve(undefined),
    [sdk, advanced, form.agent],
  );
  const versions = useRead(loadVersions).data;
  const latest = versions?.latest ?? agents.find((agent) => agent.name === form.agent)?.version;
  const pickedSession = earlier.find((session) => session.session === form.from);
  const markFile = (id: string, change: Partial<ComposerAttachment>) =>
    setFiles((previous) => previous.map((item) => (item.id === id ? { ...item, ...change } : item)));

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (pending) return;
    setError(undefined);
    let request: ReturnType<typeof sessionRequest>;
    try {
      request = sessionRequest(form);
    } catch (cause) {
      setError({ message: cause instanceof Error ? cause.message : String(cause) });
      return;
    }
    setPending(true);
    try {
      let id = opened.current;
      if (id === undefined) {
        id = crypto.randomUUID();
        await sdk.createSession({ id, ...request, ownerUserId: STUDIO_OWNER });
        opened.current = id;
        onCreated();
      }
      if (message.trim() || files.length > 0) {
        try {
          await sendMessage(sdk, id, message, files, markFile);
        } catch (cause) {
          const rejection = rejectionOf(cause);
          setError({
            message: `The session opened, but its first message was not sent: ${rejection.message}`,
            fix: rejection.fix ?? "Start sends it again; Cancel leaves the session without it.",
          });
          return;
        }
      }
      onClose();
      void navigate(sessionPath(id));
    } catch (cause) {
      setError(rejectionOf(cause));
    } finally {
      setPending(false);
    }
  }

  const noAgents = agents.length === 0;
  return (
    <Sheet open onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent className="w-full sm:max-w-md">
        <form className="flex min-h-full flex-col overflow-y-auto" onSubmit={(event) => void submit(event)}>
          <SheetHeader>
            <SheetTitle>New session</SheetTitle>
            <SheetDescription>
              One conversation with a version of an agent. It stays on that version.
            </SheetDescription>
          </SheetHeader>
          <div className="grid gap-4 px-4">
            {noAgents ? (
              <div role="group" aria-label="Agent" className="grid gap-1 text-sm">
                Agent
                <div className="grid gap-2 rounded-md border border-dashed p-4">
                  {catalog.manifestsError ? (
                    <p role="alert" className="text-destructive">
                      The agents could not be read: {catalog.manifestsError}
                    </p>
                  ) : (
                    <>
                      <p className="font-medium">No agents yet</p>
                      <p className="text-xs text-muted-foreground">
                        A session runs a version of an agent. Publish one from its folder with Upload folder on
                        Agents, or with <code className="font-mono">nylorun apply</code>.
                      </p>
                    </>
                  )}
                  <Button asChild size="sm" className="justify-self-start">
                    <Link to={agentPath()} onClick={onClose}>
                      <Plus />
                      Create an agent
                    </Link>
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <Field label="Agent">
                  <select
                    aria-label="Agent"
                    className={select}
                    value={form.agent}
                    onChange={(event) => set({ agent: event.target.value, version: "" })}
                    required
                  >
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
                <Field label="Message" hint="⌘/Ctrl+Enter starts the session.">
                  <textarea
                    aria-label="Message"
                    rows={4}
                    className="min-h-20 rounded-md border bg-background p-2 text-sm"
                    value={message}
                    onChange={(event) => setMessage(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault();
                        void submit();
                      }
                    }}
                    placeholder="What should the agent do?"
                  />
                </Field>
                <div className="grid gap-1 text-sm">
                  <span>Files</span>
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    aria-label="Files"
                    className="sr-only"
                    tabIndex={-1}
                    onChange={(event) => {
                      const picked = Array.from(event.target.files ?? []);
                      setFiles((previous) => [...previous, ...picked.map((file) => ({ id: crypto.randomUUID(), file }))]);
                      event.target.value = "";
                    }}
                  />
                  {files.length > 0 ? (
                    <ul className="flex flex-wrap gap-2">
                      {files.map((file) => (
                        <AttachmentChip
                          key={file.id}
                          attachment={file}
                          disabled={pending}
                          onRemove={() => setFiles((previous) => previous.filter((item) => item.id !== file.id))}
                        />
                      ))}
                    </ul>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="justify-self-start"
                    onClick={() => fileInput.current?.click()}
                  >
                    <Paperclip />
                    Add files
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    Uploaded into the session and sent with its first message.
                  </span>
                </div>
                <Collapsible open={advanced} onOpenChange={setAdvanced} className="grid gap-4 border-t pt-4">
                  <CollapsibleTrigger
                    type="button"
                    className="flex flex-wrap items-center gap-x-2 gap-y-0.5 justify-self-start rounded-md text-left text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <ChevronRight
                      aria-hidden
                      className={cn("size-3.5 text-muted-foreground transition-transform", advanced && "rotate-90")}
                    />
                    Advanced options
                    {advanced ? null : (
                      <span className="text-xs font-normal text-muted-foreground">{advancedSummary(form)}</span>
                    )}
                  </CollapsibleTrigger>
                  <CollapsibleContent className="grid gap-4">
                    <fieldset className="grid gap-2 text-sm">
                      <legend className="mb-1">Disk</legend>
                      {CHOICES.map((choice) => (
                        <label key={choice.value} className="flex items-start gap-2">
                          <input
                            type="radio"
                            name="disk-choice"
                            className="mt-1"
                            value={choice.value}
                            checked={form.disk === choice.value}
                            onChange={() => set({ disk: choice.value })}
                          />
                          <span className="grid gap-0.5">
                            {choice.label}
                            <span className="text-xs text-muted-foreground">{choice.hint}</span>
                          </span>
                        </label>
                      ))}
                    </fieldset>
                    {form.disk === "copy" ? (
                      <div className="grid gap-2">
                        <select
                          aria-label="Session"
                          className={select}
                          value={form.from}
                          onChange={(event) => set({ from: event.target.value })}
                        >
                          <option value="">Pick a session</option>
                          {form.from && !pickedSession ? <option value={form.from}>{form.from}</option> : null}
                          {earlier.map((session) => (
                            <option key={session.session} value={session.session}>
                              {[session.session, session.agent ?? "no agent", ...labelsOf(session.metadata)].join(" · ")}
                            </option>
                          ))}
                        </select>
                        <Input
                          aria-label="Disk version"
                          placeholder="Its latest disk version"
                          inputMode="numeric"
                          value={form.fromVersion}
                          onChange={(event) => set({ fromVersion: event.target.value })}
                        />
                      </div>
                    ) : null}
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={form.keep}
                        onChange={(event) => set({ keep: event.target.checked })}
                      />
                      <span className="grid gap-0.5">
                        Keep until deleted
                        <span className="text-xs text-muted-foreground">
                          Otherwise it is deleted, with its sandbox, once unused for the Tenant's retention.
                        </span>
                      </span>
                    </label>
                    <Field label="Version" hint="A session stays on the version it started on.">
                      <select
                        aria-label="Version"
                        className={select}
                        value={form.version}
                        onChange={(event) => set({ version: event.target.value })}
                      >
                        <option value="">Latest{latest === undefined ? "" : ` (v${latest})`}</option>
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
                    <Field label="Metadata (optional)" hint="The session's own keys: one key=value per line.">
                      <textarea
                        aria-label="Metadata"
                        className="min-h-16 rounded-md border bg-background p-2 font-mono text-sm"
                        value={form.metadata}
                        onChange={(event) => set({ metadata: event.target.value })}
                        placeholder="ticket=4521"
                      />
                    </Field>
                  </CollapsibleContent>
                </Collapsible>
              </>
            )}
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
            {noAgents ? null : (
              <Button type="submit" disabled={pending}>
                {pending ? "Starting" : "Start"}
              </Button>
            )}
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
