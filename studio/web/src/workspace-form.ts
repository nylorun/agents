/**
 * The forms that make and change a workspace (protocol 19): what `PUT /v1/workspaces/{id}` and
 * `PATCH /v1/workspaces/{id}` take, from the forms' text fields. A workspace names no agent: its
 * sandbox follows the agent version of the sessions that run in it. The Runtime checks every
 * field again; these helpers say which field is wrong before the request. No React here, so
 * `node --test` covers it.
 */
import type { WorkspaceInput, WorkspacePatch } from "@nylorun/agents";

/** The create form's fields, as typed. */
export interface AgentForm {
  readonly id: string;
  /** The owner guard: only this owner's sessions may run in it. Empty: none. */
  readonly owner: string;
  /** Its metadata: one `key=value` per line. */
  readonly labels: string;
}

export const EMPTY_AGENT_FORM: AgentForm = { id: "", owner: "", labels: "" };

/** As the Runtime checks it: `/`-separated segments of letters, digits, `.`, `_` and `-`. */
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;
/** As `isAgentManifestName` checks it. */
const MANIFEST_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const AGENT_ID_HINT =
  "A workspace id is up to 200 characters: /-separated segments of letters, digits, '.', '_' and '-', such as users/alice/triage.";

/** True when `id` can name a workspace. */
export function isAgentIdText(id: string): boolean {
  return id.length <= 200 && AGENT_ID.test(id);
}

/** `key=value` lines as metadata; refuses a line without a key. */
export function parseLabels(text: string): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const entry = line.trim();
    if (!entry) continue;
    const at = entry.indexOf("=");
    if (at <= 0) throw new Error(`“${entry}” is not a metadata entry: use one key=value per line.`);
    labels[entry.slice(0, at).trim()] = entry.slice(at + 1).trim();
  }
  return labels;
}

/** Metadata as the form shows it. */
export function labelsText(labels: Readonly<Record<string, string>>): string {
  return Object.entries(labels)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

/** `name` (its latest version) or `name@n` from an agent's name and a version as typed. */
export function manifestRef(name: string, version: string): string {
  const manifest = name.trim();
  if (!MANIFEST_NAME.test(manifest)) throw new Error("Pick the agent.");
  const text = version.trim();
  if (!text) return manifest;
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error("The version is a whole number from 1.");
  return `${manifest}@${n}`;
}

/** The id and body of `PUT /v1/workspaces/{id}` that makes a workspace from the form. */
export function agentRequest(form: AgentForm): { id: string; input: WorkspaceInput } {
  const id = form.id.trim();
  if (!isAgentIdText(id)) throw new Error(AGENT_ID_HINT);
  const owner = form.owner.trim();
  return {
    id,
    input: {
      ...(owner ? { owner } : {}),
      ...(form.labels.trim() ? { metadata: parseLabels(form.labels) } : {}),
    },
  };
}

/** The body of `PATCH /v1/workspaces/{id}` that changes a workspace's metadata and owner guard. */
export function editRequest(form: Pick<AgentForm, "labels" | "owner">): WorkspacePatch {
  const owner = form.owner.trim();
  return { metadata: parseLabels(form.labels), owner: owner || null };
}
