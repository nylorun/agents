/**
 * Our engine's file tools (`nylorun-files`, protocol 22), which run here, in the harness, over
 * the Harness API's artifact seam (`artifact.read`, `artifact.write`) and the run's sandbox files:
 *
 * - `share_file` shares files with the user: sandbox files by path (up to 20 a call), or text the
 *   model passes with a name. Each write's key is the call's effect id with the file's index, so a
 *   call the harness repeats answers the versions it wrote; the Runtime links each to the call.
 *   A path, or a name without one, shared before in the session is a new version of that file.
 * - `read_result` reads a record the session keeps for the model: a tool result too large to
 *   show, a file a tool returned. `read_input` reads one of the user's files when the agent has no
 *   sandbox tools (with them, the inputs are mounted at `/workspace/inputs`). A text file comes
 *   back a page of at most `artifactPageBytes` at a time (escaped as JSON); any other file goes to
 *   the model beside the result when the turn's model reads it (`fileView`), and is
 *   `file.unsupported` when it does not. With a sandbox, `path` copies the file into it instead.
 *
 * The model's tools are ours to name, describe and instruct; the Runtime decides what a run may
 * read and write, and holds the limits. Expected problems (no such file, too large, not a file)
 * are failed outcomes the model sees; only the run's own failures throw.
 */
import {
  READ_INPUT_TOOL,
  READ_RESULT_TOOL,
  SANDBOX_WORKSPACE,
  SHARE_FILE_TOOL,
} from "@nylorun/core/define";
import {
  ARTIFACTS_READ_TEXT,
  ARTIFACTS_SAVE_TEXT,
  SHARE_FILE_MAX_PATHS,
  fileTools,
} from "@nylorun/core/engine";
import {
  DEFAULT_CONTENT_TYPE,
  contentTypeFor,
  essence,
  isText,
  normalizeContentType,
} from "@nylorun/core/contracts";
import {
  HarnessApiError,
  fromBase64,
  openArtifactWrite,
  readArtifact,
  writeArtifactBytes,
  type ArtifactMeta,
  type ArtifactRequester,
  type ArtifactWriteOptions,
} from "@nylorun/core/harness-api";
import type { DurableSessionTool, HostEffect } from "../run/durable.js";
import type { FailedFileOutcome, HarnessFiles, HarnessRun } from "../api/executors.js";
import { textPage } from "./text-page.js";
import { fileView } from "../loop/model/files.js";

/** The harness's configuration of its file tools. */
export interface FileToolOptions {
  /** The most bytes one `read_result` or `read_input` page holds, escaped as JSON. */
  readonly pageBytes: number;
}

/** True when `name` is one of our engine's file tools. */
export function isFileTool(name: string | undefined): boolean {
  return name === SHARE_FILE_TOOL || name === READ_RESULT_TOOL || name === READ_INPUT_TOOL;
}

/**
 * The file tools our engine offers an agent that declares nothing (`agent-folder/1`):
 * `share_file`, `read_result`, and `read_input` when the session has no sandbox. Each runs here
 * (`harness`). One that declares its engine features gets them too (`engineProjection`).
 */
export function fileToolsFor(sandboxed: boolean, options: FileToolOptions): DurableSessionTool[] {
  return fileTools({ read: true, share: true, sandboxed }, options);
}

/** What the model reads with the file tools, in their order, for an agent that declares nothing. */
export function fileInstructions(): string[] {
  return [ARTIFACTS_SAVE_TEXT, ARTIFACTS_READ_TEXT];
}

/** What a file tool runs with. */
export interface FileToolContext extends FileToolOptions {
  readonly channel: ArtifactRequester;
  readonly run: HarnessRun;
  /** The run's sandbox files; undefined where the harness has none. */
  readonly files?: HarnessFiles;
  readonly signal: AbortSignal;
}

type Outcome =
  | {
      readonly kind: "completed";
      readonly output: Record<string, unknown>;
      readonly files?: readonly unknown[];
    }
  | FailedFileOutcome;

const failed = (code: string, message: string): FailedFileOutcome => ({
  kind: "failed",
  code,
  message,
});

/** Runs a call of one of our engine's file tools, as its outcome. */
export async function runFileTool(effect: HostEffect, context: FileToolContext): Promise<Outcome> {
  try {
    return effect.toolName === SHARE_FILE_TOOL
      ? await share(effect, context)
      : await read(
          effect,
          context,
          effect.toolName === READ_INPUT_TOOL ? READ_INPUT_TOOL : READ_RESULT_TOOL,
        );
  } catch (error) {
    // The seam's refusals are the model's to see; anything else is the run's.
    if (error instanceof HarnessApiError) {
      if (error.code === "not_found") return failed("file.not_found", error.message);
      if (error.code === "limit_exceeded") return failed("file.too_large", error.message);
      if (error.code === "invalid") return failed("file.invalid_input", error.message);
    }
    throw error;
  }
}

/** Whether the run's session has a sandbox (`turn.start.agent.sandbox`): its agents share it. */
function sandboxed(context: FileToolContext): boolean {
  return context.files !== undefined && context.run.start.agent?.sandbox !== undefined;
}

function about(artifact: ArtifactMeta) {
  return {
    fileId: artifact.artifactId,
    version: artifact.version,
    name: artifact.name,
    contentType: artifact.contentType,
    size: artifact.size,
  };
}

interface ReadInput {
  fileId?: unknown;
  version?: unknown;
  offset?: unknown;
  length?: unknown;
  path?: unknown;
}

const isCount = (value: unknown, min: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min;

async function read(effect: HostEffect, context: FileToolContext, tool: string): Promise<Outcome> {
  const { channel, run, pageBytes, signal } = context;
  const input = (effect.input ?? {}) as ReadInput;
  const artifactId = typeof input.fileId === "string" ? input.fileId : "";
  const wanted = input.version;
  const offset = input.offset ?? 0;
  const length = input.length ?? pageBytes;
  const path = typeof input.path === "string" && input.path !== "" ? input.path : undefined;
  if (
    artifactId === "" ||
    (wanted !== undefined && !isCount(wanted, 1)) ||
    !isCount(offset, 0) ||
    !isCount(length, 1) ||
    length > pageBytes
  )
    return failed(
      "file.invalid_input",
      `Give fileId, a version of 1 or more if any, an offset of 0 or more, and a length of 1 to ${pageBytes}.`,
    );
  const chunkBytes = run.start.limits.chunkBytes;
  const version = typeof wanted === "number" ? { version: wanted } : {};
  if (path !== undefined) {
    if (!sandboxed(context))
      return failed("file.no_sandbox", "This session has no sandbox to copy a file into.");
    const opened = await readArtifact(channel, {
      runId: run.runId,
      artifactId,
      ...version,
      chunkBytes,
      signal,
    });
    if (opened.artifact.kind !== "file")
      return failed("file.not_text", `${opened.artifact.name} is a folder; ${tool} reads a file.`);
    const written = await context.files!.write(run, path, opened.chunks(), signal);
    if (written.kind === "failed") return written;
    return { kind: "completed", output: { ...about(opened.artifact), path: written.path } };
  }
  const answer = await channel.request(
    "artifact.read",
    { runId: run.runId, artifactId, ...version, offset, length: Math.min(length, chunkBytes) },
    signal,
  );
  const { artifact } = answer;
  if (artifact.kind !== "file")
    return failed("file.not_text", `${artifact.name} is a folder; ${tool} reads a file.`);
  if (!isText(artifact.contentType)) {
    // A file the turn's model reads goes to it beside the result (protocol 12); for one it does
    // not, the model is told why (protocol 15).
    const file = {
      mediaType: artifact.contentType,
      reference: {
        artifactId: artifact.artifactId,
        version: artifact.version,
        name: artifact.name,
        size: artifact.size,
      },
    };
    const view = fileView(file, run.start.model, run.start.limits);
    if (view.kind === "note")
      return failed(
        "file.unsupported",
        `${artifact.name} is ${essence(artifact.contentType)}: ${view.why}.`,
      );
    return { kind: "completed", output: about(artifact), files: [file] };
  }
  if (offset > artifact.size || (offset === artifact.size && artifact.size > 0))
    return failed(
      "file.invalid_input",
      `Offset ${offset} is past the end of ${artifact.name}, which is ${artifact.size} bytes.`,
    );
  const bytes = fromBase64(answer.base64);
  const page = textPage(bytes, offset + bytes.byteLength >= artifact.size, pageBytes);
  const next = offset + page.bytes;
  return {
    kind: "completed",
    output: {
      ...about(artifact),
      offset,
      content: page.text,
      ...(next < artifact.size ? { nextOffset: next } : {}),
    },
  };
}

interface ShareInput {
  paths?: unknown;
  content?: unknown;
  name?: unknown;
  title?: unknown;
  contentType?: unknown;
}

/** One file a `share_file` call could not share, and why. */
interface NotShared {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

async function share(effect: HostEffect, context: FileToolContext): Promise<Outcome> {
  const { channel, run, signal } = context;
  const input = (effect.input ?? {}) as ShareInput;
  const paths = Array.isArray(input.paths) ? input.paths : undefined;
  const content = typeof input.content === "string" ? input.content : undefined;
  const name = typeof input.name === "string" && input.name !== "" ? input.name : undefined;
  const title =
    typeof input.title === "string" && input.title !== "" ? input.title.slice(0, 200) : undefined;
  if ((paths === undefined) === (content === undefined))
    return failed("file.invalid_input", "Give paths or content, not both.");
  if (content !== undefined && name === undefined)
    return failed("file.invalid_input", "Give the content a name, e.g. report.md.");
  let declared: string | undefined;
  if (typeof input.contentType === "string") {
    declared = normalizeContentType(input.contentType);
    if (declared === undefined)
      return failed("file.invalid_input", `${input.contentType} is not a media type.`);
  }
  const base = {
    runId: run.runId,
    effectId: effect.effectId,
    ...(title === undefined ? {} : { title }),
    chunkBytes: run.start.limits.chunkBytes,
    signal,
  };
  if (content !== undefined) {
    let contentType = declared ?? contentTypeFor(name!);
    if (contentType === DEFAULT_CONTENT_TYPE) contentType = "text/plain; charset=utf-8";
    // The call is the write: a repeat of it answers the version it wrote.
    const written = await writeArtifactBytes(
      channel,
      { ...base, key: `${effect.effectId}:0`, name: name!, contentType },
      new TextEncoder().encode(content),
    );
    return { kind: "completed", output: { files: [shared(written.artifact)] } };
  }
  if (!sandboxed(context))
    return failed("file.no_sandbox", "This session has no sandbox to read a path from.");
  if (
    paths!.length === 0 ||
    paths!.length > SHARE_FILE_MAX_PATHS ||
    !paths!.every((path): path is string => typeof path === "string" && path !== "")
  )
    return failed("file.invalid_input", `Give 1 to ${SHARE_FILE_MAX_PATHS} paths.`);
  const unique = [...new Set(paths!.map(absolute))];
  const files: Record<string, unknown>[] = [];
  const notShared: NotShared[] = [];
  for (const [index, path] of unique.entries()) {
    const fileName = unique.length === 1 && name !== undefined ? name : basename(path);
    const options: ArtifactWriteOptions = {
      ...base,
      // Each file of the call is its own write: a repeat answers the version it wrote.
      key: `${effect.effectId}:${index}`,
      name: fileName,
      path,
      contentType: declared ?? contentTypeFor(fileName),
    };
    const outcome = await shareFromSandbox(context, path, options);
    if (outcome.kind === "shared") files.push(shared(outcome.artifact));
    else notShared.push({ path, code: outcome.code, message: outcome.message });
  }
  if (files.length === 0) {
    const first = notShared[0]!;
    return failed(first.code, notShared.map((item) => item.message).join(" "));
  }
  return { kind: "completed", output: { files, ...(notShared.length > 0 ? { notShared } : {}) } };
}

async function shareFromSandbox(
  context: FileToolContext,
  path: string,
  options: ArtifactWriteOptions,
): Promise<{ readonly kind: "shared"; readonly artifact: ArtifactMeta } | FailedFileOutcome> {
  const { channel, run, signal } = context;
  const upload = await openArtifactWrite(channel, options);
  if (upload.kind === "written") return { kind: "shared", artifact: upload.artifact };
  try {
    const file = await context.files!.read(run, path, upload.maxBytes, signal);
    if (file.kind !== "read") {
      await upload.abort().catch(() => undefined);
      return file.kind === "missing"
        ? failed("file.not_found", `${file.path} does not exist in the sandbox.`)
        : file;
    }
    await upload.write(file.bytes);
    return { kind: "shared", artifact: (await upload.commit()).artifact };
  } catch (error) {
    await upload.abort().catch(() => undefined);
    if (error instanceof HarnessApiError && error.code === "limit_exceeded")
      return failed("file.too_large", `${path}: ${error.message}`);
    throw error;
  }
}

function shared(artifact: ArtifactMeta): Record<string, unknown> {
  return {
    fileId: artifact.artifactId,
    version: artifact.version,
    name: artifact.name,
    contentType: artifact.contentType,
    size: artifact.size,
  };
}

/** A sandbox path made absolute: a relative one resolves under the workspace. */
function absolute(path: string): string {
  const full = path.startsWith("/") ? path : `${SANDBOX_WORKSPACE}/${path}`;
  const parts: string[] = [];
  for (const part of full.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** The last segment of a POSIX path. */
function basename(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || trimmed;
}
