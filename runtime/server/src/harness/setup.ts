/**
 * The disk's setup in a pod Environment's engine: after it joins and before it takes
 * any turn, the engine copies the recipe's input files and runs its setup commands, once per
 * volume. A marker on the volume (`/harness/setup.json`, `{ volumeId, recipeVersion, setupHash,
 * status }`) says it was done: a resume finds it and skips, a reset (a new volume, a new volume
 * id) runs it again, and so does a start on a new version whose setup differs (`setupHash`).
 * A marker without a hash (written by an older Runtime) counts as this setup's. The session's own
 * setup steps run after the files and before the commands (after them with `after`), each once
 * per volume: the marker
 * records each one's hash by id (`steps`), and `status: pending` says the steps ran but the
 * version's setup didn't. Steps added while the engine runs wait for its next start. Commands run as the sandbox tools' do (`localExec`): `/bin/sh -c` in `cwd`, with the
 * Environment's variables and secrets (as the sentinel) and egress through egress-gate.
 *
 * A failure is reported to core, which fails the pod and the turn waiting for it; the engine then
 * polls until a turn start asks the pod to run again, and runs the setup again from the start.
 *
 * A volume seeded from a disk version skips it (the version holds what setup made), except on a
 * fork onto other setup: the engine connects first, waits until core has written the
 * version, then runs the setup on it as above. Turns wait until it reports the setup done.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, posix } from "node:path";
import type { ExecRequest, ExecResult } from "../shared/sandbox/types.js";
import type { DiskSetup, DiskSetupReport, DiskSetupStep, PodHost } from "./pod.js";
import { hostTuning } from "../tuning.js";
import type { SetupStep } from "@nylorun/core/contracts";

export interface DiskSetupOptions {
  readonly host: Pick<PodHost, "setup" | "setupState" | "reportSetup" | "setupFile"> & {
    /** The volume starts from a disk version: it holds what setup made. */
    readonly seeded?: boolean;
    /** A fork onto other setup: run it once core has written the version. */
    readonly afterSeed?: boolean;
  };
  /** Runs one command as the sandbox tools do (`localExec`). */
  readonly exec: (request: ExecRequest, signal: AbortSignal) => Promise<ExecResult>;
  /** The volume's id file (`/harness/volume-id`). */
  readonly volumeFile: string;
  /** The marker (`/harness/setup.json`). */
  readonly markerFile: string;
  readonly logger: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
  readonly pollMs?: number;
  readonly signal?: AbortSignal;
}

interface Marker {
  readonly volumeId: string;
  readonly recipeVersion: number;
  readonly setupHash?: string;
  /** `pending`: only session steps ran on this volume, not the version's setup. */
  readonly status: "ok" | "pending";
  /** Each session setup step that ran on this volume, by id: its hash. */
  readonly steps?: Readonly<Record<string, string>>;
}

/** The marker of `setup` on volume `volumeId`: done (`recipe`) or not, with the steps that ran. */
function markerOf(volumeId: string, setup: DiskSetup | undefined, recipe: boolean, steps: Readonly<Record<string, string>>): Marker {
  return {
    volumeId,
    recipeVersion: setup?.recipeVersion ?? 0,
    ...(setup?.setupHash === undefined ? {} : { setupHash: setup.setupHash }),
    status: recipe ? "ok" : "pending",
    ...(Object.keys(steps).length > 0 ? { steps } : {}),
  };
}

async function writeMarker(options: DiskSetupOptions, marker: Marker): Promise<void> {
  await writeAtomic(options.markerFile, new TextEncoder().encode(`${JSON.stringify(marker)}\n`));
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return (await readFile(path, "utf8")).trim();
  } catch {
    return undefined;
  }
}

/** Writes `bytes` at `path`, by way of a temporary name, creating its directory. */
async function writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const next = `${path}.${randomUUID()}.tmp`;
  await writeFile(next, bytes);
  await rename(next, path);
}

/** A folder entry's path joined under `base`, refused when it would leave it. */
function under(base: string, relative: string): string {
  const joined = posix.normalize(posix.join(base, relative));
  if (joined !== base && !joined.startsWith(`${base.replace(/\/$/, "")}/`))
    throw new Error(`${relative} would leave ${base}`);
  return joined;
}

/**
 * Copies input file `index` (`s{n}`: session step `n`'s files) to `path`: a file artifact at its
 * path, a folder under it.
 */
async function copyFile(host: DiskSetupOptions["host"], index: number | `s${number}`, path: string): Promise<void> {
  const name = typeof index === "number" ? `input file ${index + 1}` : `setup step ${Number(index.slice(1)) + 1}'s files`;
  const first = await host.setupFile(index);
  if (!first.ok) throw new Error(`${name} answered ${first.status}`);
  if (first.headers.get("x-nylorun-artifact-kind") !== "folder") {
    await writeAtomic(path, new Uint8Array(await first.arrayBuffer()));
    return;
  }
  const { entries } = (await first.json()) as { entries: { path: string; size: number }[] };
  for (const entry of entries) {
    const answer = await host.setupFile(index, entry.path);
    if (!answer.ok) throw new Error(`${name}, ${entry.path}, answered ${answer.status}`);
    await writeAtomic(under(path, entry.path), new Uint8Array(await answer.arrayBuffer()));
  }
}

/** What a run takes: the version's files and commands (`recipe`), and the session steps to run. */
interface RunWhat {
  readonly recipe: boolean;
  readonly steps: readonly DiskSetupStep[];
  /** The steps done on this volume, by id: each step that runs is added. */
  readonly done: Record<string, string>;
  /** Set once the version's commands have all run, even when a step after them fails. */
  recipeRan?: boolean;
}

/**
 * Runs `setup` once: files first, then the session steps, then the commands, then the session
 * steps marked `after`, in order; the report of how it ended, with each step that ran and how long
 * it took.
 */
async function runOnce(
  options: DiskSetupOptions,
  setup: DiskSetup,
  what: RunWhat,
  reason: NonNullable<DiskSetupReport["reason"]>,
): Promise<DiskSetupReport> {
  const started = Date.now();
  const steps: SetupStep[] = [];
  const ended = (report: Omit<DiskSetupReport, "steps" | "reason" | "durationMs">): DiskSetupReport => ({
    ...report,
    steps,
    reason,
    durationMs: Date.now() - started,
  });
  const signal = options.signal ?? new AbortController().signal;
  const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const tail = (result: ExecResult) =>
    `${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}${result.timedOut ? "\n[timed out]" : ""}`.slice(
      -hostTuning().harness.setupReportTailChars,
    );
  for (const file of what.recipe ? setup.files : []) {
    const at = Date.now();
    try {
      await copyFile(options.host, file.index, file.path);
      steps.push({ kind: "file", path: file.path, durationMs: Date.now() - at });
    } catch (error) {
      steps.push({ kind: "file", path: file.path, durationMs: Date.now() - at });
      return ended({ status: "failed", output: failure(error) });
    }
  }
  const runSteps = async (list: readonly DiskSetupStep[]): Promise<DiskSetupReport | undefined> => {
    for (const step of list) {
      const at = Date.now();
      if ("path" in step) {
        try {
          await copyFile(options.host, `s${step.index}`, step.path);
          steps.push({ kind: "file", id: step.id, path: step.path, durationMs: Date.now() - at });
        } catch (error) {
          steps.push({ kind: "file", id: step.id, path: step.path, durationMs: Date.now() - at });
          return ended({ status: "failed", step: step.id, output: failure(error) });
        }
      } else {
        options.logger.info("environment_setup_step", { id: step.id, cwd: step.cwd });
        await mkdir(step.cwd, { recursive: true }).catch(() => undefined);
        let result: ExecResult;
        try {
          result = await options.exec({ command: step.command, cwd: step.cwd, timeoutMs: step.timeoutMs, env: setup.environment }, signal);
        } catch (error) {
          steps.push({ kind: "command", id: step.id, command: step.command, cwd: step.cwd, durationMs: Date.now() - at });
          return ended({ status: "failed", step: step.id, output: failure(error) });
        }
        steps.push({ kind: "command", id: step.id, command: step.command, cwd: step.cwd, exitCode: result.exitCode, durationMs: Date.now() - at });
        if (result.exitCode !== 0) return ended({ status: "failed", step: step.id, exitCode: result.exitCode, output: tail(result) });
      }
      what.done[step.id] = step.hash;
    }
    return undefined;
  };
  const before = await runSteps(what.steps.filter((step) => !("command" in step && step.after)));
  if (before) return before;
  for (const [index, command] of (what.recipe ? setup.commands : []).entries()) {
    options.logger.info("environment_setup_command", { index, cwd: command.cwd });
    await mkdir(command.cwd, { recursive: true }).catch(() => undefined);
    const at = Date.now();
    let result: ExecResult;
    try {
      result = await options.exec({ command: command.command, cwd: command.cwd, timeoutMs: command.timeoutMs, env: setup.environment }, signal);
    } catch (error) {
      steps.push({ kind: "command", command: command.command, cwd: command.cwd, durationMs: Date.now() - at });
      return ended({ status: "failed", index, output: failure(error) });
    }
    steps.push({ kind: "command", command: command.command, cwd: command.cwd, exitCode: result.exitCode, durationMs: Date.now() - at });
    if (result.exitCode !== 0) return ended({ status: "failed", index, exitCode: result.exitCode, output: tail(result) });
  }
  if (what.recipe) what.recipeRan = true;
  const after = await runSteps(what.steps.filter((step) => "command" in step && step.after));
  if (after) return after;
  return ended({ status: "ok" });
}

/**
 * Runs the disk's setup when this volume has not had it, and the session steps it hasn't run;
 * reports how it ended, and after a failure waits for core to ask for it again. Resolves once the
 * setup is done (or there is none).
 */
export async function prepareDisk(options: DiskSetupOptions): Promise<void> {
  let setup = options.host.setup;
  const volumeId = await readText(options.volumeFile);
  if (options.host.afterSeed) {
    // A fork onto other setup: wait until core has written the disk version, then run it.
    for (;;) {
      if (options.signal?.aborted) return;
      const state = await options.host.setupState().catch(() => undefined);
      if (state?.retry) {
        setup = state.setup;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? hostTuning().harness.setupAfterSeedPollMs));
    }
    if (!setup) {
      // Nothing to run: say so, so the fork's turns may start.
      await options.host.reportSetup({ status: "ok" }).catch(() => undefined);
      return;
    }
  }
  let previous: Marker | undefined;
  const raw = await readText(options.markerFile);
  if (raw) {
    try {
      previous = JSON.parse(raw) as Marker;
    } catch {
      /* a broken marker: run the setup again */
    }
  }
  const sameDisk = volumeId !== undefined && previous?.volumeId === volumeId;
  const done: Record<string, string> = { ...(sameDisk ? (previous?.steps ?? {}) : {}) };
  // A volume seeded from a disk version holds what setup made (but for a fork onto other setup).
  const seeded = options.host.seeded && !options.host.afterSeed;
  const recipeDoneFor = (plan: DiskSetup | undefined) =>
    seeded ||
    (sameDisk &&
      previous?.status === "ok" &&
      (previous.setupHash === undefined || plan?.setupHash === undefined || previous.setupHash === plan.setupHash));
  let recipeDone = recipeDoneFor(setup);
  if (seeded && pendingOf(setup, done).length === 0) {
    if (volumeId) await writeMarker(options, markerOf(volumeId, setup, true, done));
    options.logger.info("environment_setup_skipped", { reason: "seeded" });
    return;
  }
  if (!setup) return;
  if (recipeDone && pendingOf(setup, done).length === 0) return;
  const reason: NonNullable<DiskSetupReport["reason"]> = recipeDone
    ? seeded ? "forked" : "added"
    : options.host.afterSeed ? "forked" : sameDisk && previous?.status === "ok" ? "setup_changed" : "new_disk";
  for (;;) {
    if (options.signal?.aborted) return;
    options.logger.info("environment_setup_started", { recipeVersion: setup.recipeVersion });
    const what: RunWhat = { recipe: !recipeDone, steps: pendingOf(setup, done), done };
    const report = await runOnce(options, setup, what, reason);
    if (report.status === "ok" || what.recipeRan) recipeDone = true;
    if (volumeId) await writeMarker(options, markerOf(volumeId, setup, recipeDone, done));
    if (report.status === "ok") {
      await options.host.reportSetup(report).catch((error: unknown) =>
        options.logger.warn("environment_setup_report_failed", {
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      options.logger.info("environment_setup_done", { recipeVersion: setup.recipeVersion });
      return;
    }
    options.logger.warn("environment_setup_failed", { index: report.index, step: report.step, exitCode: report.exitCode });
    let reported = false;
    // Report it, then wait until a turn start asks the pod to run again, and run it again.
    for (;;) {
      if (!reported)
        reported = await options.host.reportSetup(report).then(
          () => true,
          () => false,
        );
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? hostTuning().harness.setupRetryPollMs));
      if (options.signal?.aborted) return;
      if (!reported) continue;
      const state = await options.host.setupState().catch(() => undefined);
      if (!state?.retry) continue;
      if (!state.setup) return;
      // Another version's setup runs again even where this one was done.
      if (recipeDone && state.setup.setupHash !== setup.setupHash) recipeDone = false;
      setup = state.setup;
      break;
    }
  }
}

/** The session steps of `setup` this volume hasn't run. */
function pendingOf(setup: DiskSetup | undefined, done: Readonly<Record<string, string>>): DiskSetupStep[] {
  return (setup?.steps ?? []).filter((step) => done[step.id] !== step.hash);
}
