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
