/**
 * The new-session picker's form (protocol 21): what `PUT /v1/sessions/{id}` takes, from what was
 * picked. A session runs an agent version (`name`, its latest now, or `name@n`) on a sandbox of
 * its own: a new, empty disk (the default), or a copy of an earlier session's disk (`from`). It
 * is not kept unless asked (`keep`). No React here, so `node --test` covers it.
 */
import { manifestRef, parseLabels } from "./metadata-form.ts";

/** What the new session's disk starts from: empty, or a copy of an earlier session's. */
export type DiskChoice = "empty" | "copy";

/** The picker's fields, as picked and typed. */
export interface NewSessionForm {
  readonly agent: string;
  /** A version number as text; empty for the latest. */
  readonly version: string;
  readonly disk: DiskChoice;
  /** The earlier session whose disk it copies, when `disk` is `copy`. */
  readonly from: string;
  /** That session's disk version as text; empty for its latest. */
  readonly fromVersion: string;
  /** Whether it stays until it is deleted. */
  readonly keep: boolean;
  /** The session's metadata: one `key=value` per line. */
  readonly metadata: string;
}

export const EMPTY_SESSION_FORM: NewSessionForm = {
  agent: "",
  version: "",
  disk: "empty",
  from: "",
  fromVersion: "",
  keep: false,
  metadata: "",
};

/** What a picker opens on: an agent and version, or an earlier session whose disk it copies. */
export type NewSessionPreset = { agent?: string; version?: number; from?: string };

/** The form a preset opens: an empty disk unless an earlier session is named. */
export function presetForm(preset: NewSessionPreset, firstAgent = ""): NewSessionForm {
  return {
    ...EMPTY_SESSION_FORM,
    agent: preset.agent ?? firstAgent,
    version: preset.version === undefined ? "" : String(preset.version),
    ...(preset.from !== undefined ? { disk: "copy" as const, from: preset.from } : {}),
  };
}

/** The session's `agent`, and its `keep`, `from` and `metadata` when picked. */
export function sessionRequest(form: NewSessionForm): {
  agent: string;
  keep?: boolean;
  from?: { session: string; version: number | "latest" };
  metadata?: Record<string, string>;
} {
  const agent = manifestRef(form.agent, form.version);
  let from: { session: string; version: number | "latest" } | undefined;
  if (form.disk === "copy") {
    const session = form.from.trim();
    if (!session) throw new Error("Pick the session whose disk it copies.");
    const text = form.fromVersion.trim();
    const version = text ? Number(text) : "latest";
    if (version !== "latest" && (!Number.isSafeInteger(version) || version < 1))
      throw new Error("The disk version is a whole number from 1.");
    from = { session, version };
  }
  const metadata = form.metadata.trim() ? parseLabels(form.metadata) : undefined;
  return {
    agent,
    ...(form.keep ? { keep: true } : {}),
    ...(from ? { from } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

/**
 * Whether the picker opens with Advanced options shown: when a preset picked its disk or its
 * version (a session's ⋯, a version's New session on vN), so that choice is in sight. An agent
 * alone keeps them folded.
 */
export function presetShowsAdvanced(preset: NewSessionPreset): boolean {
  return preset.from !== undefined || preset.version !== undefined;
}

/**
 * What folded Advanced options hold, said on their header so no choice hides: the defaults
 * (`Empty disk · Latest version`), or only what differs from them.
 */
export function advancedSummary(form: NewSessionForm): string {
  const notes: string[] = [];
  if (form.disk === "copy")
    notes.push(
      form.from
        ? `A copy of ${form.from}'s disk${form.fromVersion ? ` v${form.fromVersion}` : ""}`
        : "A copy of an earlier session's disk",
    );
  if (form.version) notes.push(`v${form.version}`);
  if (form.keep) notes.push("Kept");
  const keys = form.metadata.split("\n").filter((line) => line.trim()).length;
  if (keys) notes.push(keys === 1 ? "1 metadata key" : `${keys} metadata keys`);
  return notes.length ? notes.join(" · ") : "Empty disk · Latest version";
}
