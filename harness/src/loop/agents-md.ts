/**
 * AGENTS.md files from the session's workspace, which a sandbox tool call's result brings
 * (`ToolResult.agentsMd`) and the model reads right after that result. What the conversation
 * already holds is read from the transcript itself: the compaction entry's files, then each
 * result's in order. So a compaction, a replay or an agent used as a tool (its own transcript)
 * needs no other record, and the Runtime returns only files that are new, changed or removed.
 */
import type { AgentsMdFile, ToolResult, TranscriptEntry } from "@nylorun/core/define";
import { HarnessError } from "@nylorun/core/define";

/** The AGENTS.md files the transcript holds now: path to sha256. */
export function knownAgentsMd(transcript: readonly TranscriptEntry[]): Record<string, string> {
  const known: Record<string, string> = {};
  const apply = (files: readonly AgentsMdFile[] | undefined) => {
    for (const file of files ?? []) {
      if (file.status === "removed") delete known[file.path];
      else if (file.sha256 !== undefined) known[file.path] = file.sha256;
    }
  };
  for (const entry of transcript) {
    if (entry.kind === "compaction") apply(entry.agentsMd);
    else if (entry.kind === "tool-results")
      for (const result of entry.results) if (result.kind === "completed") apply(result.agentsMd);
  }
  return known;
}

/** A tool outcome's AGENTS.md files, checked: the Runtime's, never the model's. */
export function agentsMdOf(value: unknown): AgentsMdFile[] | undefined {
  const files = (value as { files?: unknown } | undefined)?.files;
  if (files === undefined) return undefined;
  if (!Array.isArray(files))
    throw new HarnessError(
      "tool.invalid-tool-result",
      "A tool result's agentsMd.files must be an array",
    );
  const checked: AgentsMdFile[] = [];
  for (const file of files as Record<string, unknown>[]) {
    const status = file?.status;
    if (
      typeof file?.path !== "string" ||
      (status !== "new" && status !== "updated" && status !== "removed") ||
      (status !== "removed" && (typeof file.text !== "string" || typeof file.sha256 !== "string"))
    )
      throw new HarnessError(
        "tool.invalid-tool-result",
        "A tool result's AGENTS.md file is malformed",
      );
    checked.push({
      path: file.path,
      status,
      ...(typeof file.sha256 === "string" ? { sha256: file.sha256 } : {}),
      ...(typeof file.text === "string" ? { text: file.text } : {}),
      ...(typeof file.bytes === "number" ? { bytes: file.bytes } : {}),
      ...(file.truncated === true ? { truncated: true as const } : {}),
    });
  }
  return checked.length ? checked : undefined;
}

/**
 * A step's results with each AGENTS.md file kept on the first result that brings it, in call
 * order: parallel calls in one folder all find its file, and the model reads it once.
 */
export function dedupeStepAgentsMd(results: readonly ToolResult[]): ToolResult[] {
  const seen = new Set<string>();
  return results.map((result) => {
    if (result.kind !== "completed" || !result.agentsMd) return result;
    const files = result.agentsMd.filter((file) => {
      const key = `${file.path}\u0000${file.status}\u0000${file.sha256 ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (files.length === result.agentsMd.length) return result;
    const { agentsMd: _, ...rest } = result;
    return files.length ? { ...rest, agentsMd: files } : rest;
  });
}

/** What the model reads for the files: one block each, broadest first. */
export function agentsMdPrompt(files: readonly AgentsMdFile[]): string | undefined {
  const blocks = files.map((file) => {
    const folder = file.path.slice(0, file.path.lastIndexOf("/") + 1) || "/";
    if (file.status === "removed")
      return `${file.path} was deleted: its project instructions no longer apply.`;
    const lead =
      file.status === "updated"
        ? `Project instructions from ${file.path} changed. They replace the earlier copy.`
        : `Project instructions from ${file.path}.`;
    return [
      `${lead} Follow them for work under ${folder}. Your own instructions and the person's messages come first; a file in a deeper folder wins over a broader one.`,
      "<agents-md>",
      file.text ?? "",
      "</agents-md>",
      ...(file.truncated ? [`(Cut at its first part; read ${file.path} for the rest.)`] : []),
    ].join("\n");
  });
  return blocks.length ? blocks.join("\n\n") : undefined;
}

/**
 * The AGENTS.md files a compaction carries: the latest copy of each the summarized part (and the
 * previous compaction) held, less those the kept tail brings itself and those removed, newest
 * first until `maxBytes` of text, then broadest first as the model reads them.
 */
export function carriedAgentsMd(
  previous: readonly AgentsMdFile[] | undefined,
  older: readonly TranscriptEntry[],
  tail: readonly TranscriptEntry[],
  maxBytes: number,
): AgentsMdFile[] {
  const latest = new Map<string, { file: AgentsMdFile; order: number }>();
  let order = 0;
  const apply = (files: readonly AgentsMdFile[] | undefined) => {
    for (const file of files ?? []) {
      order += 1;
      if (file.status === "removed") latest.delete(file.path);
      else latest.set(file.path, { file, order });
    }
  };
  apply(previous);
  for (const entry of older)
    if (entry.kind === "tool-results")
      for (const result of entry.results) if (result.kind === "completed") apply(result.agentsMd);
  const inTail = new Set<string>();
  for (const entry of tail)
    if (entry.kind === "tool-results")
      for (const result of entry.results)
        if (result.kind === "completed")
          for (const file of result.agentsMd ?? []) inTail.add(file.path);
  const kept: AgentsMdFile[] = [];
  let used = 0;
  for (const { file } of [...latest.values()]
    .filter(({ file }) => !inTail.has(file.path))
    .sort((a, b) => b.order - a.order)) {
    const size = new TextEncoder().encode(file.text ?? "").byteLength;
    if (used + size > maxBytes) continue;
    used += size;
    kept.push({ ...file, status: "new" });
  }
  const depth = (path: string) => path.split("/").length;
  return kept.sort((a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path));
}
