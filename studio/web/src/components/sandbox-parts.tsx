import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { SandboxView } from "@nylorun/agents";
import { FileJson, LoaderCircle } from "lucide-react";
import { agentPath } from "@/agent-path";
import { stateLabel } from "@/sandbox-list";
import { STATUS_DOT } from "@/lib/status";

/**
 * The parts a session's sandbox (protocol 21) and Studio's forms share: a titled section, a form
 * field, the sandbox's state, and the agent version it was last pointed at.
 */

export const date = (value?: string) =>
  value ? new Date(value).toLocaleString() : "—";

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

/** A sandbox's state with a dot, or a spinner while it works. */
export function SandboxState({ state, title }: Readonly<{ state: string; title?: string }>) {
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

/** The agent version a sandbox was last pointed at (`triage@3`), or a dash before any. */
export function AgentVersionLink({ sandbox }: Readonly<{ sandbox: Pick<SandboxView, "agent"> }>) {
  const pin = sandbox.agent;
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
