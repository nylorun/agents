/**
 * `nylorun migrate pod [<dir|file>]`: kind `virtual` was removed, and every sandbox is a pod. It
 * rewrites `"kind": "virtual"` to `"kind": "pod"` in the JSON files under the path (an agent
 * folder's `runtime.json` and its subagents', a `runtime.manifest.json`, an agent manifest's
 * runtime section), keeping everything else in each file as it was, and names the source files
 * that set the kind in code, to change by hand. It reads no Runtime: an Agent made with kind
 * `virtual` moves to a pod with `nylorun agents put <id> --manifest <name>` once the manifest is
 * saved again.
 */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type { StackDeps } from "../stack/commands.js";
import { usageError } from "./runtime.js";

export const migratePodUsage = `nylorun migrate pod [<dir|file>]

Kind virtual was removed: every sandbox runs as a pod on Kubernetes. Rewrites "kind": "virtual"
to "kind": "pod" in the JSON files under <dir> (default .), or in <file>: runtime.json, a
runtime.manifest.json, an agent manifest's runtime section. Names the source files that set the
kind in code, to change by hand. Then save the agents again (nylorun apply, npm run dev), and move
each Agent made with kind virtual: nylorun agents put <id> --manifest <name>. Reads no Runtime.`;

/** Folders never read: dependencies, build output and version control. */
const SKIPPED = new Set(["node_modules", ".git", "dist", ".nylorun"]);
/** The kind, as JSON writes it. */
const JSON_KIND = /("kind"\s*:\s*)"virtual"/g;
/** The kind, as code sets it. */
const CODE_KIND = /\bkind\s*:\s*["']virtual["']/;
const CODE = /\.(?:[cm]?[jt]sx?)$/;

async function* files(path: string): AsyncGenerator<string> {
  if (!(await stat(path)).isDirectory()) {
    yield path;
    return;
  }
  for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIPPED.has(entry.name)) continue;
    const child = join(path, entry.name);
    if (entry.isDirectory()) yield* files(child);
    else if (entry.isFile()) yield child;
  }
}

/** Whether `text` is JSON whose runtime kind is `virtual`: a runtime file's, or a manifest's. */
function namesVirtual(text: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return false;
  }
  if (typeof value !== "object" || value === null) return false;
  const record = value as { kind?: unknown; runtime?: { kind?: unknown } };
  return record.kind === "virtual" || record.runtime?.kind === "virtual";
}

/** `nylorun migrate pod [<dir|file>]` */
export async function migratePodCommand(deps: StackDeps, args: readonly string[]): Promise<number> {
  if (args.length > 1 || args.some((arg) => arg.startsWith("-"))) throw usageError(`Usage: ${migratePodUsage.split("\n")[0]}`);
  const cwd = deps.cwd ?? process.cwd();
  const root = resolve(cwd, args[0] ?? ".");
  try {
    await stat(root);
  } catch {
    throw usageError(`${args[0] ?? "."} does not exist.`);
  }
  const rewritten: string[] = [];
  const byHand: string[] = [];
  for await (const file of files(root)) {
    const shown = relative(cwd, file) || file;
    if (file.endsWith(".json")) {
      const text = await readFile(file, "utf8");
      if (!namesVirtual(text)) continue;
      await writeFile(file, text.replace(JSON_KIND, '$1"pod"'));
      rewritten.push(shown);
    } else if (CODE.test(file) && CODE_KIND.test(await readFile(file, "utf8"))) byHand.push(shown);
  }
  for (const file of rewritten) deps.out(`Rewrote ${file}: kind pod.`);
  for (const file of byHand) deps.err(`  change by hand: ${file} sets kind "virtual" in code; set it to "pod".`);
  if (rewritten.length === 0 && byHand.length === 0) {
    deps.out(`Nothing under ${relative(cwd, root) || "."} names kind virtual.`);
    return 0;
  }
  deps.err(
    "Every sandbox is a pod now: the Tenant needs a cluster (nylorun local sandbox enable). Save the agents again, then move each Agent made with kind virtual: nylorun agents put <id> --manifest <name>.",
  );
  return 0;
}
