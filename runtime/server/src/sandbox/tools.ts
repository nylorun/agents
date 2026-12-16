/**
 * The six sandbox operations, implemented once over `SandboxHandle` so every backend behaves the
 * same, held to the harness's sandbox tool limits (`SandboxToolLimits`, the numbers its tools'
 * schemas name). Expected problems are returned as failed outcomes; only infrastructure errors
 * throw.
 */
import type { ProgramToolCalls } from "@nylorun/harness/api";
import { posix } from "node:path";
import type { SandboxToolOutcome } from "@nylorun/core/contracts";
import { SANDBOX_WORKSPACE, type SandboxToolName } from "@nylorun/core/define";
import { DEFAULT_SANDBOX_TOOL_LIMITS, type SandboxToolLimits } from "@nylorun/harness";
import type { ExecResult, SandboxHandle } from "./types.js";
import { hostTuning } from "../tuning.js";
import { discoverAgentsMd, type AgentsMdLimits } from "./agents-md.js";

export type { SandboxToolOutcome };

/** What the Runtime reports about a tool call on the session stream. */
export interface SandboxToolReport {
  readonly command?: string;
  readonly path?: string;
  readonly exitCode?: number;
  readonly killed?: boolean;
}

/**
 * How long a command the Runtime runs for itself in a sandbox may take (making a file's folder,
 * mounting a skill, a tool's own helper command): `harness.helperCommandTimeoutMs`.
 */
export const helperCommandTimeoutMs = (): number => hostTuning().harness.helperCommandTimeoutMs;

/**
 * Whether decoded file content is binary: a NUL among its first 8000 characters, or a run of
 * replacement characters where invalid UTF-8 was (more than 1 in 10). Text never has NULs.
 */
export function looksBinary(content: string): boolean {
  const head = content.slice(0, 8000);
  if (head.includes("\u0000")) return true;
  let replaced = 0;
  for (const char of head) if (char === "\ufffd") replaced += 1;
  return head.length > 0 && replaced / head.length > 0.1;
}

export function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * An absolute path inside the sandbox. Relative paths are relative to the sandbox; on a backend
 * whose workspace is not `/workspace`, `/workspace/…` still names it.
 */
export function resolveSandboxPath(path: string, workspace: string = SANDBOX_WORKSPACE): string {
  if (workspace !== SANDBOX_WORKSPACE && (path === SANDBOX_WORKSPACE || path.startsWith(`${SANDBOX_WORKSPACE}/`)))
    path = workspace + path.slice(SANDBOX_WORKSPACE.length);
  return posix.normalize(path.startsWith("/") ? path : posix.join(workspace, path));
}

/** Keep the head and tail of long output so the model sees both the start and the error. */
export function truncateMiddle(
  value: string,
  limit = DEFAULT_SANDBOX_TOOL_LIMITS.outputChars
): { text: string; truncated: boolean } {
  if (value.length <= limit) return { text: value, truncated: false };
  const half = Math.floor(limit / 2);
  const omitted = value.length - half * 2;
  return {
    text: `${value.slice(0, half)}\n… [${omitted} characters omitted] …\n${value.slice(-half)}`,
    truncated: true,
  };
}

const failed = (code: string, message: string): SandboxToolOutcome => ({
  kind: "failed",
  code,
  message,
});

/** The operator's AGENTS.md limits (`harness.agentsMd*`). */
export function agentsMdLimits(): AgentsMdLimits {
  const tuning = hostTuning().harness;
  return { fileBytes: tuning.agentsMdFileBytes, callBytes: tuning.agentsMdCallBytes, folders: tuning.agentsMdFolders };
}

/** The tools that change nothing, whose AGENTS.md lookup runs beside them. */
const LOOKS_ONLY: ReadonlySet<SandboxToolName> = new Set(["read", "grep", "glob"]);

/**
 * Runs one sandbox tool. With `agentsMd` (our engine's call, naming the files its conversation
 * holds), a completed outcome also carries the AGENTS.md files the call's folders bring
 * (`./agents-md.ts`); a lookup that fails leaves the outcome as it is.
 */
export async function runSandboxTool(
  handle: SandboxHandle,
  name: SandboxToolName,
  input: Record<string, any>,
  signal: AbortSignal,
  report: (value: SandboxToolReport) => void,
  limits: SandboxToolLimits = DEFAULT_SANDBOX_TOOL_LIMITS,
  /** Variables every command gets: secret names set to the sentinel, plain values. */
  environment?: Readonly<Record<string, string>>,
  agentsMd?: { readonly known: Readonly<Record<string, string>> },
  /** A `bash` command's program may call the agent's tools, each answered here. */
  toolCalls?: ProgramToolCalls
): Promise<SandboxToolOutcome> {
  const lookup = agentsMd && agentsMdLimits().callBytes > 0
    ? () => discoverAgentsMd(handle, name, input, agentsMd.known, agentsMdLimits(), helperCommandTimeoutMs(), signal)
    : undefined;
  // A tool that changes nothing doesn't change what the lookup finds: both run at once.
  const early = lookup && LOOKS_ONLY.has(name) ? lookup() : undefined;
  const outcome = await runTool(handle, name, input, signal, report, limits, environment, toolCalls);
  if (!lookup || outcome.kind !== "completed") return outcome;
  const files = await (early ?? lookup());
  return files.length > 0 ? { ...outcome, agentsMd: { files } } : outcome;
}

async function runTool(
  handle: SandboxHandle,
  name: SandboxToolName,
  input: Record<string, any>,
  signal: AbortSignal,
  report: (value: SandboxToolReport) => void,
  limits: SandboxToolLimits,
  environment?: Readonly<Record<string, string>>,
  toolCalls?: ProgramToolCalls
): Promise<SandboxToolOutcome> {
  const lineOf = (line: string) => (line.length > limits.lineChars ? `${line.slice(0, limits.lineChars)}…` : line);
  const workspace = handle.workspace ?? SANDBOX_WORKSPACE;
  const resolvePath = (path: string) => resolveSandboxPath(path, workspace);
  const exec = (command: string, timeoutMs = helperCommandTimeoutMs()): Promise<ExecResult> =>
    handle.exec({ command, cwd: workspace, timeoutMs, ...(environment ? { env: environment } : {}) }, signal);
  switch (name) {
    case "bash": {
      const command = String(input.command);
      const timeout = Math.min(input.timeout ?? limits.defaultTimeoutS, limits.maxTimeoutS) * 1000;
      const result = toolCalls
        ? await handle.exec({ command, cwd: workspace, timeoutMs: timeout, ...(environment ? { env: environment } : {}), toolCalls }, signal)
        : await exec(command, timeout);
      report({ command, exitCode: result.exitCode, killed: result.killed });
      const stdout = truncateMiddle(result.stdout, limits.outputChars);
      const stderr = truncateMiddle(result.stderr, limits.outputChars);
      return {
        kind: "completed",
        output: {
          exitCode: result.exitCode,
          stdout: stdout.text,
          stderr: result.timedOut
            ? `${stderr.text}${stderr.text && !stderr.text.endsWith("\n") ? "\n" : ""}Command timed out after ${timeout / 1000}s and was killed.`
            : stderr.text,
          ...(stdout.truncated || stderr.truncated ? { truncated: true } : {}),
          ...(result.timedOut ? { timedOut: true } : {}),
        },
      };
    }
    case "read": {
      const path = resolvePath(String(input.path));
      report({ path });
      const content = await handle.readFile(path);
      if (content === undefined) return failed("sandbox.not_found", `No file at ${path}`);
      // A binary file decodes to garbage the model can't tell from text: say so instead.
      if (looksBinary(content))
        return failed(
          "sandbox.binary_file",
          `${path} is a binary file, not text. read shows text files, and images, PDFs and other files your model reads by their extension; use bash to inspect this one.`,
        );
      const lines = content.split("\n");
      if (lines.at(-1) === "") lines.pop();
      const start = (input.offset ?? 1) - 1;
      const limit = Math.min(input.limit ?? limits.readLines, limits.maxReadLines);
      const slice = lines.slice(start, start + limit);
      const width = String(start + slice.length).length;
      const text = slice
        .map((line: string, index: number) => `${String(start + index + 1).padStart(width, " ")}\t${lineOf(line)}`)
        .join("\n");
      const remaining = lines.length - (start + slice.length);
      return {
        kind: "completed",
        output:
          lines.length === 0
            ? `${path} is empty.`
            : remaining > 0
              ? `${text}\n… ${remaining} more line(s); read again with offset ${start + slice.length + 1}.`
              : text,
      };
    }
    case "write": {
      const path = resolvePath(String(input.path));
      const content = String(input.content);
      report({ path });
      const parent = await exec(`mkdir -p ${quote(posix.dirname(path))}`);
      if (parent.exitCode !== 0)
        return failed("sandbox.write_failed", parent.stderr.trim() || `Could not create ${posix.dirname(path)}`);
      await handle.writeFile(path, content);
      return { kind: "completed", output: { path, bytes: Buffer.byteLength(content) } };
    }
    case "edit": {
      const path = resolvePath(String(input.path));
      report({ path });
      const content = await handle.readFile(path);
      if (content === undefined) return failed("sandbox.not_found", `No file at ${path}`);
      const oldString = String(input.old_string);
      const newString = String(input.new_string);
      if (oldString === newString)
        return failed("sandbox.edit_noop", "old_string and new_string are identical");
      const count = content.split(oldString).length - 1;
      if (count === 0)
        return failed("sandbox.edit_no_match", `old_string was not found in ${path}. Read the file and copy the text exactly.`);
      if (count > 1 && input.replace_all !== true)
        return failed(
          "sandbox.edit_not_unique",
          `old_string appears ${count} times in ${path}. Add surrounding context to make it unique, or set replace_all.`
        );
      await handle.writeFile(path, content.replaceAll(oldString, () => newString));
      return { kind: "completed", output: { path, replacements: input.replace_all === true ? count : 1 } };
    }
    case "grep": {
      const max = Math.min(input.max_results ?? limits.grepResults, limits.maxGrepResults);
      const target = input.path ? String(input.path) : ".";
      const flags = ["-rnE", ...(input.ignore_case ? ["-i"] : [])];
      const include = input.glob ? ` --include=${quote(String(input.glob))}` : "";
      const command = `grep ${flags.join(" ")}${include} -e ${quote(String(input.pattern))} -- ${quote(target)} | head -n ${max + 1}`;
      report({ command });
      const result = await exec(command);
      // The pipeline's exit code is head's, so a grep error shows up as stderr with no matches.
      const lines = result.stdout.split("\n").filter(Boolean);
      if (lines.length === 0)
        return result.stderr.trim()
          ? failed("sandbox.grep_failed", result.stderr.trim())
          : { kind: "completed", output: "No matches." };
      const shown = lines.slice(0, max).map(lineOf);
      return {
        kind: "completed",
        output: lines.length > max ? `${shown.join("\n")}\n… more matches omitted; narrow the search.` : shown.join("\n"),
      };
    }
    case "glob": {
      const root = resolvePath(input.path ? String(input.path) : ".");
      const pattern = String(input.pattern);
      const command = `find ${quote(root)} -type f -not -path '*/.git/*' 2>/dev/null | head -n ${limits.globScan}`;
      report({ command });
      const result = await exec(command);
      const byBasename = !pattern.includes("/");
      const matches: string[] = [];
      for (const file of result.stdout.split("\n")) {
        if (!file) continue;
        const relative = posix.relative(root, file);
        if (posix.matchesGlob(byBasename ? posix.basename(relative) : relative, pattern)) {
          matches.push(file);
          if (matches.length > limits.globResults) break;
        }
      }
      if (matches.length === 0) return { kind: "completed", output: "No files matched." };
      matches.sort();
      return {
        kind: "completed",
        output:
          matches.length > limits.globResults
            ? `${matches.slice(0, limits.globResults).join("\n")}\n… more files omitted; narrow the pattern.`
            : matches.join("\n"),
      };
    }
  }
}
