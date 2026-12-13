/**
 * The text fields Studio's forms share: metadata as `key=value` lines, and an agent version as
 * its name and a version number typed apart. The Runtime checks every field again; these helpers
 * say which field is wrong before the request. No React here, so `node --test` covers it.
 */

/** As `isAgentManifestName` checks it. */
const MANIFEST_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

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

/** `key=value` for each metadata entry, in key order. */
export function labelsOf(metadata: Readonly<Record<string, string>>): string[] {
  return Object.entries(metadata)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`);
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
