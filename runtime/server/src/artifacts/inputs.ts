/**
 * A session's inputs as `turn.start.inputs` lists them (protocol 22): the files given to the
 * session (role `input`), each latest version, with the path a computer has it at, read-only,
 * under `/workspace/inputs`. Paths are decided here, in the order the files were given, so each
 * turn names the same file at the same path; a second file of the same name is `name (2).ext`.
 */
import { posix } from "node:path";
import { INPUTS_MOUNT } from "@nylorun/core/define";
import type { TurnInput } from "@nylorun/core/harness-api";
import type { ArtifactRow, Tx } from "../store/types.js";

/** The session's inputs, oldest first. */
export async function turnInputsOf(t: Tx, sessionId: string): Promise<TurnInput[]> {
  const rows = (await t.listArtifacts({ sessionId, role: "input" }))
    .filter((row) => row.kind === "file")
    .sort((a, b) => (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt)));
  const taken = new Set<string>();
  const inputs: TurnInput[] = [];
  for (const row of rows) {
    const version = await t.artifactVersion(row.id, row.latestVersion);
    if (!version) continue;
    const name = uniqueName(baseName(row), taken);
    inputs.push({
      artifactId: row.id,
      version: version.version,
      name: row.name,
      path: `${INPUTS_MOUNT}/${name}`,
      contentType: version.contentType,
      size: version.size,
      sha256: version.sha256,
    });
  }
  return inputs;
}

/** A name safe as one path segment: no folders, never `.` or `..`. */
function baseName(row: ArtifactRow): string {
  const name = posix.basename(row.name.replaceAll("\\", "/")).replace(/[\u0000-\u001f]/g, "_");
  return name === "" || name === "." || name === ".." ? row.id : name;
}

/** `name`, or `stem (n).ext` with the first `n` from 2 not yet taken. */
export function uniqueName(name: string, taken: Set<string>): string {
  let candidate = name;
  if (taken.has(candidate)) {
    const dot = name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let n = 2; taken.has(candidate); n++) candidate = `${stem} (${n})${ext}`;
  }
  taken.add(candidate);
  return candidate;
}
