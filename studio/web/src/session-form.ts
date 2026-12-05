/**
 * The new-session picker's form (protocol 19): what `PUT /v1/sessions/{id}` takes, from what was
 * picked. A session runs an agent version (`name`, its latest now, or `name@n`) in a workspace:
 * one of its own (the default, `keep: false`), an existing one, or an earlier session's. No React
 * here, so `node --test` covers it.
 */
import { manifestRef, parseLabels } from "./workspace-form.ts";

/** Where the new session runs: a workspace of its own, an existing one, or an earlier session's. */
export type WorkspaceChoice = "own" | "existing" | "session";

/** The picker's fields, as picked and typed. */
export interface NewSessionForm {
  readonly agent: string;
  /** A version number as text; empty for the latest. */
  readonly version: string;
  readonly choice: WorkspaceChoice;
  /** The existing workspace's id, when `choice` is `existing`. */
  readonly workspace: string;
  /** The earlier session's id, when `choice` is `session`. */
  readonly session: string;
  /** The session's metadata: one `key=value` per line. */
  readonly metadata: string;
}

export const EMPTY_SESSION_FORM: NewSessionForm = {
  agent: "",
  version: "",
  choice: "own",
  workspace: "",
  session: "",
  metadata: "",
};

/** What a picker opens on: an agent and version, a workspace or an earlier session picked first. */
export type NewSessionPreset = { agent?: string; version?: number; workspace?: string; session?: string };

/** The form a preset opens: its own workspace unless a workspace or a session is named. */
export function presetForm(preset: NewSessionPreset, firstAgent = ""): NewSessionForm {
  return {
    ...EMPTY_SESSION_FORM,
    agent: preset.agent ?? firstAgent,
    version: preset.version === undefined ? "" : String(preset.version),
    ...(preset.workspace !== undefined
      ? { choice: "existing" as const, workspace: preset.workspace }
      : preset.session !== undefined
        ? { choice: "session" as const, session: preset.session }
        : {}),
  };
}

/**
 * The session's `agent`, `workspace` and `metadata`. The `workspace` field takes a workspace id or
 * a session id, meaning that session's workspace; without one, the session gets its own.
 */
export function sessionRequest(form: NewSessionForm): {
  agent: string;
  workspace?: string;
  metadata?: Record<string, string>;
} {
  const agent = manifestRef(form.agent, form.version);
  const workspace =
    form.choice === "existing" ? form.workspace.trim() : form.choice === "session" ? form.session.trim() : "";
  if (form.choice === "existing" && !workspace) throw new Error("Pick the workspace.");
  if (form.choice === "session" && !workspace) throw new Error("Pick the session whose workspace it runs in.");
  const metadata = form.metadata.trim() ? parseLabels(form.metadata) : undefined;
  return {
    agent,
    ...(workspace ? { workspace } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

/**
 * Whether the picker opens with Advanced options shown: when a preset picked where the session
 * runs or its version (a workspace's New session here, a session's ⋯, a version's New session on
 * vN), so that choice is in sight. An agent alone keeps them folded.
 */
export function presetShowsAdvanced(preset: NewSessionPreset): boolean {
  return preset.workspace !== undefined || preset.session !== undefined || preset.version !== undefined;
}

/**
 * What folded Advanced options hold, said on their header so no choice hides: the defaults
 * (`Its own workspace · Latest version`), or only what differs from them.
 */
export function advancedSummary(form: NewSessionForm): string {
  const notes: string[] = [];
  if (form.choice === "existing") notes.push(form.workspace ? `Workspace ${form.workspace}` : "An existing workspace");
  if (form.choice === "session") notes.push(form.session ? `Where ${form.session} runs` : "An earlier session's workspace");
  if (form.version) notes.push(`v${form.version}`);
  const keys = form.metadata.split("\n").filter((line) => line.trim()).length;
  if (keys) notes.push(keys === 1 ? "1 metadata key" : `${keys} metadata keys`);
  return notes.length ? notes.join(" · ") : "Its own workspace · Latest version";
}
