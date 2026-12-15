/**
 * The session's inputs in its sandbox (protocol 22): before a `sandbox` call, the files the user
 * gave the session (`turn.start.inputs`) are written read-only at `/workspace/inputs`, each at
 * the path the Runtime gave it, so the agent's commands read them as files. The folder is written
 * again, whole, when the session gains an input; the host answers `present` for one it holds.
 */
import { INPUTS_MOUNT } from "@nylorun/core/define";
import {
  HarnessApiError,
  readArtifact,
  type ArtifactRequester,
  type TurnInput,
} from "@nylorun/core/harness-api";
import type { FailedFileOutcome, HarnessFiles, HarnessRun } from "../api/executors.js";

/** The inputs' files, by their path under `/workspace/inputs`, as `HarnessFiles.mount` takes them. */
export function inputFilesOf(inputs: readonly TurnInput[]): Record<string, string> {
  const files: Record<string, string> = {};
  for (const input of inputs) {
    if (!input.path.startsWith(`${INPUTS_MOUNT}/`)) continue;
    files[input.path.slice(INPUTS_MOUNT.length + 1)] = `sha256:${input.sha256}`;
  }
  return files;
}

/**
 * Mounts the session's inputs at `/workspace/inputs` before a `sandbox` call. A failed outcome
 * (the call's, then) when they cannot be put there; nothing when the session has none.
 */
export async function mountInputs(
  files: HarnessFiles,
  channel: ArtifactRequester,
  run: HarnessRun,
  signal: AbortSignal,
): Promise<FailedFileOutcome | undefined> {
  const inputs = run.start.inputs ?? [];
  const mounted = inputFilesOf(inputs);
  if (Object.keys(mounted).length === 0) return undefined;
  const bySha = new Map(inputs.map((input) => [`sha256:${input.sha256}`, input]));
  const outcome = await files.mount(
    run,
    INPUTS_MOUNT,
    mounted,
    (sha256) =>
      chunksOf(
        channel,
        run,
        bySha.get(sha256.startsWith("sha256:") ? sha256 : `sha256:${sha256}`),
        signal,
      ),
    signal,
  );
  return outcome.kind === "failed" ? outcome : undefined;
}

async function* chunksOf(
  channel: ArtifactRequester,
  run: HarnessRun,
  input: TurnInput | undefined,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  if (input === undefined)
    throw new HarnessApiError("not_found", "The input is not one of the session's");
  const opened = await readArtifact(channel, {
    runId: run.runId,
    artifactId: input.artifactId,
    version: input.version,
    chunkBytes: run.start.limits.chunkBytes,
    signal,
  });
  yield* opened.chunks();
}
