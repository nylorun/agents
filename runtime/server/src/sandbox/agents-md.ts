/**
 * AGENTS.md in the session's workspace: after a sandbox tool call of our engine, the files that
 * apply to the folders the call touched, which the model reads right after the call's result.
 *
 * The folders a call touches: a file tool's path (`read`, `write`, `edit`; `grep` and `glob` the
 * path they search), and for `bash`, which always runs in the workspace, the words of its
 * command that name a file or folder there (so `git clone … shop && cd shop` touches `shop/`).
 * The workspace itself always counts. For each folder, every `AGENTS.md` from the workspace down
 * to it applies, broadest first. One helper command on the call's own sandbox finds them, so it
 * works on every backend; the engine sends the files its conversation already holds
 * (`known`, path to sha256), and only new, changed or removed ones come back.
 *
 * Only regular files named `AGENTS.md` inside the workspace count: a symlink is followed only
 * when its real path stays inside, `/workspace/inputs` (the person's uploads) is left out, and
 * empty or binary files are skipped. Block HTML comments outside code fences and Unicode tag
 * characters are dropped before the model reads a file. The operator's limits
 * (`harness.agentsMdFileBytes`, `agentsMdCallBytes`, `agentsMdFolders`) cut a file at a line, stop
 * adding files once a call holds enough (the rest come at the next touch), and bound the folders
 * one command names.
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { AgentsMdFile } from "@nylorun/core/define";
import { SANDBOX_WORKSPACE, type SandboxToolName } from "@nylorun/core/define";
import type { SandboxHandle } from "./types.js";

/** The operator's limits (`harness.agentsMd*`). */
export interface AgentsMdLimits {
  readonly fileBytes: number;
  readonly callBytes: number;
  readonly folders: number;
}

const NAME = "AGENTS.md";
/** The person's uploads, mounted read-only in the workspace: data, not instructions. */
const INPUTS = "inputs";

/**
 * The words of a shell command that may name a path, in order: quotes removed, split at blanks
 * and at `; & | ( ) < >`. Words that are flags, or hold a variable, a command substitution or a
 * glob, are left out, since the shell would change them.
 */
export function commandWords(command: string): string[] {
  const words: string[] = [];
  let word = "";
  let raw = "";
  let quote: "'" | '"' | undefined;
  let started = false;
  const end = () => {
    if (started && !/[$`*?[]/.test(raw) && !word.startsWith("-") && !word.startsWith("~") && word.length <= 4096)
      words.push(word);
    word = "";
    raw = "";
    started = false;
  };
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === "\\" && i + 1 < command.length && '"\\$`'.includes(command[i + 1]!)) word += command[++i]!;
      else {
        if (char === "$" || char === "`") raw += char;
        word += char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      continue;
    }
    if (char === "\\" && i + 1 < command.length) {
      word += command[++i]!;
      started = true;
      continue;
    }
    if (/\s/.test(char) || ";&|()<>".includes(char)) {
      end();
      continue;
    }
    word += char;
    raw += char;
    started = true;
  }
  end();
  return words.filter((value) => value !== "");
}

/** The paths a call names, relative to the workspace or absolute, the workspace first. */
export function touchedPaths(tool: SandboxToolName, input: Record<string, unknown>, folders: number): string[] {
  const named: string[] = [];
  switch (tool) {
    case "read":
    case "write":
    case "edit":
      if (typeof input.path === "string") named.push(input.path);
      break;
    case "grep":
    case "glob":
      named.push(typeof input.path === "string" && input.path !== "" ? input.path : ".");
      break;
    case "bash":
      if (typeof input.command === "string") named.push(...commandWords(input.command));
      break;
  }
  const unique = [...new Set([".", ...named.filter((path) => !/[\t\n\r]/.test(path))])];
  return unique.slice(0, Math.max(1, folders));
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The helper command: prints `W\t<workspace's real path>`, then `D\t<folder>` for each folder
 * walked and `F\t<path>\t<size>\t<base64 of the first fileBytes + 1 bytes>` for each AGENTS.md.
 */
export function discoveryCommand(workspace: string, paths: readonly string[], fileBytes: number): string {
  return [
    `ws=$(cd ${quote(workspace)} 2>/dev/null && pwd -P) || exit 0`,
    `cd "$ws" || exit 0`,
    `printf 'W\\t%s\\n' "$ws"`,
    "seen='",
    "'",
    "visit() {",
    `  case "$seen" in *"\n$1\n"*) return ;; esac`,
    `  seen="$seen$1\n"`,
    `  case "$1" in "$ws/${INPUTS}"|"$ws/${INPUTS}/"*) return ;; esac`,
    `  printf 'D\\t%s\\n' "$1"`,
    `  f="$1/${NAME}"`,
    `  [ -f "$f" ] || return`,
    `  if [ -L "$f" ]; then r=$(readlink -f "$f" 2>/dev/null) || return; case "$r" in "$ws"/*) ;; *) return ;; esac; fi`,
    `  s=$(wc -c < "$f" 2>/dev/null | tr -d ' ') || return`,
    `  printf 'F\\t%s\\t%s\\t' "$f" "$s"`,
    `  head -c ${fileBytes + 1} "$f" 2>/dev/null | base64 | tr -d '\\n'`,
    `  printf '\\n'`,
    "}",
    "walk() {",
    `  d="$ws"; visit "$d"`,
    `  rest=\${1#"$ws"}; rest=\${rest#/}`,
    `  while [ -n "$rest" ]; do`,
    `    d="$d/\${rest%%/*}"; visit "$d"`,
    `    case "$rest" in */*) rest=\${rest#*/} ;; *) rest= ;; esac`,
    "  done",
    "}",
    `for c in ${paths.map(quote).join(" ")}; do`,
    `  [ -e "$c" ] || continue`,
    `  if [ -d "$c" ]; then t=$(cd "$c" 2>/dev/null && pwd -P) || continue`,
    `  else t=$(cd "$(dirname "$c")" 2>/dev/null && pwd -P) || continue; fi`,
    `  case "$t" in "$ws"|"$ws"/*) walk "$t" ;; esac`,
    "done",
    "exit 0",
  ].join("\n");
}

/** What the helper printed. */
export interface Discovered {
  readonly workspace: string;
  readonly folders: readonly string[];
  readonly files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[];
}

export function parseDiscovery(stdout: string): Discovered | undefined {
  let workspace: string | undefined;
  const folders: string[] = [];
  const files: { path: string; size: number; bytes: Uint8Array }[] = [];
  for (const line of stdout.split("\n")) {
    const [kind, ...rest] = line.split("\t");
    if (kind === "W" && rest.length === 1) workspace = rest[0];
    else if (kind === "D" && rest.length === 1) folders.push(rest[0]!);
    else if (kind === "F" && rest.length === 3)
      files.push({ path: rest[0]!, size: Number(rest[1]) || 0, bytes: new Uint8Array(Buffer.from(rest[2]!, "base64")) });
  }
  if (!workspace) return undefined;
  // Paths read as the model's: the workspace's real path (a local backend's temp folder) is `/workspace`.
  const shown = (path: string) =>
    path === workspace ? SANDBOX_WORKSPACE : path.startsWith(`${workspace}/`) ? SANDBOX_WORKSPACE + path.slice(workspace.length) : path;
  return {
    workspace,
    folders: folders.map(shown),
    files: files.map((file) => ({ ...file, path: shown(file.path) })),
  };
}

/** Whether decoded text is binary: a NUL, or many replacement characters where invalid UTF-8 was. */
function binary(text: string): boolean {
  const head = text.slice(0, 8000);
  if (head.includes("\u0000")) return true;
  let replaced = 0;
  for (const char of head) if (char === "�") replaced += 1;
  return head.length > 0 && replaced / head.length > 0.1;
}

/** Drops HTML comments until none is left: removing one can join the pieces of another. */
function withoutComments(text: string): string {
  let previous: string;
  do {
    previous = text;
    text = text.replace(/<!--[\s\S]*?-->/g, "");
  } while (text !== previous);
  return text;
}

/** Drops block HTML comments outside code fences, and Unicode tag characters. */
export function cleanAgentsMd(text: string): string {
  const out: string[] = [];
  let fence: string | undefined;
  let prose: string[] = [];
  const flush = () => {
    if (prose.length) out.push(withoutComments(prose.join("\n")));
    prose = [];
  };
  for (const line of text.split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === undefined && marker) {
      flush();
      fence = marker[0];
      out.push(line);
    } else if (fence !== undefined) {
      out.push(line);
      if (marker && marker[0] === fence) fence = undefined;
    } else prose.push(line);
  }
  flush();
  return out.join("\n").replace(/[\u{E0000}-\u{E007F}]/gu, "");
}

/**
 * The files the model reads after the call: new ones and changed ones (`updated`) with their
 * text, broadest first, up to `callBytes` of text; and `removed` for each known file in a folder
 * that was walked but that is gone.
 */
export function agentsMdFiles(
  found: Discovered,
  known: Readonly<Record<string, string>>,
  limits: AgentsMdLimits
): AgentsMdFile[] {
  const present = new Set<string>();
  const changed: AgentsMdFile[] = [];
  for (const file of found.files) {
    const all = file.bytes;
    const sha256 = createHash("sha256").update(all).digest("hex");
    const truncated = all.byteLength > limits.fileBytes;
    let text = new TextDecoder().decode(truncated ? all.subarray(0, limits.fileBytes) : all);
    if (binary(text)) continue;
    if (truncated && text.includes("\n")) text = text.slice(0, text.lastIndexOf("\n"));
    text = cleanAgentsMd(text).trim();
    if (text === "") continue;
    present.add(file.path);
    if (known[file.path] === sha256) continue;
    changed.push({
      path: file.path,
      status: known[file.path] === undefined ? "new" : "updated",
      sha256,
      text,
      bytes: file.size,
      ...(truncated ? { truncated: true as const } : {}),
    });
  }
  const walked = new Set(found.folders);
  const removed: AgentsMdFile[] = Object.keys(known)
    .filter((path) => walked.has(posix.dirname(path)) && !present.has(path))
    .map((path) => ({ path, status: "removed" as const }));
  const depth = (path: string) => path.split("/").length;
  const ordered = [...changed, ...removed].sort((a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path));
  const kept: AgentsMdFile[] = [];
  let used = 0;
  for (const file of ordered) {
    const size = file.text === undefined ? 0 : Buffer.byteLength(file.text);
    if (size > 0 && used + size > limits.callBytes) continue;
    used += size;
    kept.push(file);
  }
  return kept;
}

/**
 * Looks for the AGENTS.md files a call's folders bring, in its sandbox. Never throws: a lookup that
 * fails leaves the call's outcome as it is.
 */
export async function discoverAgentsMd(
  handle: SandboxHandle,
  tool: SandboxToolName,
  input: Record<string, unknown>,
  known: Readonly<Record<string, string>>,
  limits: AgentsMdLimits,
  timeoutMs: number,
  signal: AbortSignal
): Promise<AgentsMdFile[]> {
  if (limits.callBytes <= 0) return [];
  try {
    const workspace = handle.workspace ?? SANDBOX_WORKSPACE;
    const command = discoveryCommand(workspace, touchedPaths(tool, input, limits.folders), limits.fileBytes);
    const result = await handle.exec({ command, cwd: workspace, timeoutMs }, signal);
    if (result.exitCode !== 0) return [];
    const found = parseDiscovery(result.stdout);
    return found ? agentsMdFiles(found, known, limits) : [];
  } catch {
    return [];
  }
}
