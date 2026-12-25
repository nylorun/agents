/**
 * Setup and input files (Host feature `environment-setup`): what a pod Environment's
 * engine runs and copies when its disk is made or reset, before it takes any turn. The plan is
 * the applied recipe's `setup` and `files`, handed to the engine with its host token (the join
 * answer, and `GET host/setup` while it waits to retry, or, on a fork onto other setup, for its
 * disk version to be written); the engine keeps a marker on the volume
 * (`/harness/setup.json`), so a resume never runs it again and a reset (a new volume) does.
 *
 * Input files come only through the routes here, indexed into the applied recipe's `files`:
 * a pod reads the artifact versions and the definition files by hash its own recipe names,
 * and nothing else of the Object store.
 *
 * The plan's `setupHash` names its commands and files: the engine runs the setup again on a volume
 * whose marker names another (a new version's setup).
 *
 * A failed command fails the pod (`observed: failed`, a reason that starts `setup:`, and
 * `agent.failed` with the command, its exit code and the end of its output): the turn that
 * waits for it fails with that reason (`podUnusable`, `tenant/advance.ts`), the failure stays
 * until a turn start asks the pod to run again (`wantRunning`), and the engine, polling, runs the
 * setup again then.
 */
import {
  ENVIRONMENT_SETUP_TIMEOUT_DEFAULT,
  SetupStepSchema,
  type EnvironmentRecipe,
  type EventPayload,
  type FolderManifest,
  type SetupStep,
} from "@nylorun/core/contracts";
import { createHash } from "node:crypto";
import { parseSandboxDuration } from "@nylorun/core/define";
import { canonical } from "../shared/canonical.js";
import { contentKey, readManifest } from "../artifacts/folders.js";
import { contentTypeFor } from "@nylorun/core/contracts";
import { definitionFileKey } from "../tenant/definition-files.js";
import type { Environment, Tx } from "../store/types.js";
import type { TenantContext } from "../tenant/context.js";
import { SETUP_FAILED } from "./pods/lifecycle.js";
import { readRuntimeLimits } from "../tenant/runtime-limits.js";
import { withSessionStandIns } from "./session-variables.js";
import { plannedSteps, type PlannedStep } from "./steps.js";

export { SETUP_FAILED };


/** What the engine runs on a new disk. */
export interface SetupPlan {
  /** The applied recipe's version: written into the volume's marker. */
  readonly recipeVersion: number;
  /** The sha256 of the commands and files: a marker with another runs the setup again. */
  readonly setupHash: string;
  readonly commands: readonly { readonly command: string; readonly cwd: string; readonly timeoutMs: number }[];
  /** Each input file by its index into the recipe's `files`, and where it goes. */
  readonly files: readonly { readonly index: number; readonly path: string }[];
  /** Variables every command gets: secrets as the sentinel, plain values. */
  readonly environment: Readonly<Record<string, string>>;
  /**
   * The session's own setup steps, in order (`sandbox/steps.ts`): each runs once per disk, after
   * the input files and before the commands (after them with `after`), whether or not the rest
   * runs. Not in `setupHash`.
   * Absent when the session has none.
   */
  readonly steps?: readonly PlannedStep[];
}

/** The setup of `recipe`, or undefined when it has neither commands nor files. */
export async function setupPlanOf(
  ctx: TenantContext,
  t: Tx,
  environment: Environment,
): Promise<SetupPlan | undefined> {
  const recipe = environment.applied;
  if (!recipe.setup?.length && !recipe.files?.length && !environment.steps?.length) return undefined;
  // A command's own timeout, else the default, within the Tenant's `setupCommandMs` as it is now.
  const { setupCommandMs } = await readRuntimeLimits(t);
  const timeoutOf = (timeout: string | undefined) =>
    Math.min(parseSandboxDuration(timeout ?? ENVIRONMENT_SETUP_TIMEOUT_DEFAULT)!, setupCommandMs);
  return {
    recipeVersion: environment.appliedVersion,
    setupHash: createHash("sha256").update(canonical({ setup: recipe.setup ?? [], files: recipe.files ?? [] })).digest("hex"),
    commands: (recipe.setup ?? []).map((command) => ({
      command: command.command,
      cwd: command.cwd ?? "/workspace",
      timeoutMs: timeoutOf(command.timeout),
    })),
    files: (recipe.files ?? []).map((file, index) => ({ index, path: file.path })),
    // The recipe's plain variables, under the vault's, as a turn's commands get them.
    environment: { ...(recipe.env ?? {}), ...(await ctx.vault.environmentVariables(t, environment.id)) },
    ...(environment.steps?.length ? { steps: plannedSteps(environment.steps, setupCommandMs) } : {}),
  };
}

/**
 * `setup` with the owner session's vault variables as stand-ins, under the ones it sets, so a
 * setup command can use a session's key as a turn's commands can. Asked outside a transaction
 * (the provider may answer over HTTP), and not part of `setupHash`: a key's value or its vault
 * changing doesn't run setup again.
 */
export async function withSessionSetupVariables(
  ctx: TenantContext,
  sessionId: string | undefined,
  setup: SetupPlan,
): Promise<SetupPlan> {
  const environment = await withSessionStandIns(ctx, sessionId, setup.environment);
  return environment === setup.environment ? setup : { ...setup, environment };
}

/** Why a disk's setup ran: a new disk, a changed setup, or a fork onto other setup. */
export type SetupReason = "new_disk" | "setup_changed" | "forked" | "added";
const SETUP_REASONS: readonly string[] = ["new_disk", "setup_changed", "forked", "added"];

/** What the engine reports after running a setup. */
export interface SetupReport {
  readonly status: "ok" | "failed";
  /** The failed command's index into the plan's commands; absent for an input file or a session step. */
  readonly index?: number;
  /** The id of the session setup step that failed. */
  readonly step?: string;
  readonly exitCode?: number;
  /** The end of the failed command's output, or why an input file could not be copied. */
  readonly output?: string;
  /**
   * The steps that ran, in order, the failed one last; with `reason` and `durationMs`. An engine
   * from before the session's setup event reports none, and a success without them records
   * no event (nothing says it ran).
   */
  readonly steps?: readonly SetupStep[];
  readonly reason?: SetupReason;
  readonly durationMs?: number;
}

/** The most steps a report may list: more than any recipe holds. */
const MAX_REPORT_STEPS = 1000;

export function parseSetupReport(value: unknown): SetupReport | undefined {
  if (!value || typeof value !== "object") return undefined;
  const report = value as Record<string, unknown>;
  if (report.status !== "ok" && report.status !== "failed") return undefined;
  const index = typeof report.index === "number" && Number.isInteger(report.index) ? report.index : undefined;
  const exitCode = typeof report.exitCode === "number" && Number.isInteger(report.exitCode) ? report.exitCode : undefined;
  const output = typeof report.output === "string" ? report.output : undefined;
  const step = typeof report.step === "string" && report.step.length <= 128 ? report.step : undefined;
  const steps =
    Array.isArray(report.steps) && report.steps.length <= MAX_REPORT_STEPS
      ? report.steps.map((step) => SetupStepSchema.safeParse(step)).every((parsed) => parsed.success)
        ? (report.steps as SetupStep[])
        : undefined
      : undefined;
  const reason = typeof report.reason === "string" && SETUP_REASONS.includes(report.reason) ? (report.reason as SetupReason) : undefined;
  const durationMs =
    typeof report.durationMs === "number" && Number.isFinite(report.durationMs) && report.durationMs >= 0 ? report.durationMs : undefined;
  return {
    status: report.status,
    ...(index === undefined ? {} : { index }),
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(output === undefined ? {} : { output }),
    ...(step === undefined ? {} : { step }),
    ...(steps === undefined ? {} : { steps }),
    ...(reason === undefined ? {} : { reason }),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
}

/** Why setup runs on a disk whose marker is `marker` (absent, or another setup's hash). */
export function setupReasonOf(
  marker: { readonly volumeId?: string; readonly setupHash?: string; readonly status?: string } | undefined,
  volumeId: string | undefined,
): SetupReason {
  // A `pending` marker: only session steps ran on the disk, never its setup.
  return marker && marker.volumeId === volumeId && marker.status !== "pending" ? "setup_changed" : "new_disk";
}

/**
 * The `sandbox.setup_completed` payload of `report`: each step's command cut to
 * `commandChars`, the output to `outputChars`, and the steps left out when the whole would pass
 * `maxBytes` (the Tenant's record entry limit), so the event is never refused for its size.
 */
export function setupCompletedPayload(
  report: SetupReport,
  limits: { readonly commandChars: number; readonly outputChars: number; readonly maxBytes: number },
): EventPayload<"sandbox.setup_completed"> {
  const steps = report.steps?.map((step) =>
    step.kind === "command" ? { ...step, command: step.command.slice(0, limits.commandChars) } : step,
  );
  const failedStep = report.status === "failed" && steps && steps.length > 0 ? steps.length - 1 : undefined;
  const output = report.status === "failed" && report.output !== undefined ? report.output.slice(-limits.outputChars) : undefined;
  const base = {
    status: report.status,
    ...(report.reason === undefined ? {} : { reason: report.reason }),
    ...(report.durationMs === undefined ? {} : { durationMs: Math.round(report.durationMs) }),
    ...(output === undefined ? {} : { output }),
  };
  const full = { ...base, ...(steps === undefined ? {} : { steps }), ...(failedStep === undefined ? {} : { failedStep }) };
  // Leave room for the envelope around the payload.
  return Buffer.byteLength(JSON.stringify(full)) <= limits.maxBytes - 1024 ? full : base;
}

/**
 * Records a failed setup on Environment `id` held at host epoch `epoch` (the reporting engine's):
 * the pod is `failed` with a reason that starts `setup:`, and `agent.failed` says which
 * command failed and how, with the end of its output (the Tenant's `setupOutputChars`; the reason
 * quotes `setupReasonChars` of it and `setupCommandExcerptChars` of the command). Either way the
 * owner session gets `sandbox.setup_completed`. A report from an older host changes nothing, and a
 * success changes nothing else.
 */
export async function recordSetup(
  ctx: TenantContext,
  id: string,
  epoch: number,
  report: SetupReport,
  /** A run of steps added to a running computer: its failure is its event alone, not the pod's. */
  options: { readonly live?: boolean } = {},
): Promise<void> {
  await ctx.store.tx(async (t) => {
    const environment = await t.environment(id, { lock: true });
    const pod = environment?.pod;
    if (!environment || !pod || pod.hostEpoch !== epoch || pod.desired !== "running") return;
    await recordSetupEvent(t, environment, report);
    if (options.live) return;
    if (report.status === "ok") {
      // A fork's setup ran on its written disk: its turns may start.
      if (environment.diskSeed?.setup && environment.diskSeed.written)
        await t.updateEnvironment(id, { diskSeed: null }, new Date().toISOString());
      return;
    }
    const { setupOutputChars, setupReasonChars, setupCommandExcerptChars } = await readRuntimeLimits(t);
    const output = (report.output ?? "").slice(-setupOutputChars);
    const command = report.index === undefined ? undefined : environment.applied.setup?.[report.index];
    const what =
      report.step !== undefined
        ? `setup step ${report.step} ${report.exitCode === undefined ? "failed" : `exited ${report.exitCode}`}`
        : command === undefined ? "copying the input files failed" : `command ${report.index! + 1} (${command.command.slice(0, setupCommandExcerptChars)}) exited ${report.exitCode ?? "abnormally"}`;
    const tail = output.trim().slice(-setupReasonChars);
    const reason = `${SETUP_FAILED} ${what}${tail ? `: ${tail}` : ""}`;
    await t.agentEvent(id, "agent.failed", {
      reason,
      setup: {
        ...(report.index === undefined ? {} : { index: report.index }),
        ...(report.exitCode === undefined ? {} : { exitCode: report.exitCode }),
        output,
      },
    });
    await t.updateEnvironmentPod(id, { observed: "failed", reason }, new Date().toISOString());
  });
  if (report.status === "failed")
    ctx.config.logger.warn("environment setup failed", { environmentId: id, index: report.index, exitCode: report.exitCode });
  else ctx.config.logger.info("environment setup done", { environmentId: id });
}

/**
 * `sandbox.setup_completed` on the session that owns sandbox `environment` (protocol 21), on its
 * running turn if it has one: for a failure, and for a success that lists the steps that ran. A
 * sandbox no session owns (a protocol 19–20 workspace, an Agent's) records none: its stream's
 * `sandbox.failed` stays its record of a failure.
 */
async function recordSetupEvent(t: Tx, environment: Environment, report: SetupReport): Promise<void> {
  if (!environment.sessionId) return;
  if (report.status === "ok" && report.steps === undefined) return;
  const session = await t.get<{ readonly activeTurnId?: string | null }>("sessions", environment.sessionId);
  if (!session) return;
  const { setupOutputChars, setupCommandExcerptChars, recordEntryBytes } = await readRuntimeLimits(t);
  const payload = setupCompletedPayload(report, {
    commandChars: setupCommandExcerptChars,
    outputChars: setupOutputChars,
    maxBytes: recordEntryBytes,
  });
  await t.event(environment.sessionId, session.activeTurnId ?? null, "sandbox.setup_completed", payload);
}

/**
 * Whether the engine of `id` should run its setup (again): the pod is no longer `failed`, and
 * the disk version a fork starts from is written.
 */
export async function setupState(
  ctx: TenantContext,
  id: string,
): Promise<{ retry: boolean; setup?: SetupPlan }> {
  const state = await ctx.store.tx(async (t) => {
    const environment = await t.environment(id);
    const pod = environment?.pod;
    if (!environment || !pod) return undefined;
    if (pod.observed === "failed") return undefined;
    if (environment.diskSeed && !environment.diskSeed.written) return undefined;
    return { sessionId: environment.sessionId, setup: await setupPlanOf(ctx, t, environment) };
  });
  if (!state) return { retry: false };
  if (!state.setup) return { retry: true };
  return { retry: true, setup: await withSessionSetupVariables(ctx, state.sessionId, state.setup) };
}

/** One input file's bytes, or a folder's listing (`path` absent). */
export type SetupFile =
  | { readonly kind: "file"; readonly contentType: string; readonly body: ReadableStream<Uint8Array> }
  | { readonly kind: "folder"; readonly entries: readonly { readonly path: string; readonly size: number }[] };

/** Which setup files: the applied recipe's entry at an index, or a session step's (`{ step }`). */
export type SetupFileRef = number | { readonly step: number };

/**
 * Input file `ref` of Environment `id`: an entry of its applied recipe or of its session's setup
 * steps. Its folder of definition files' listing, or (with `path`) one of them. Undefined when
 * there is no such file.
 */
export async function setupFile(
  ctx: TenantContext,
  id: string,
  ref: SetupFileRef,
  path: string | undefined,
): Promise<SetupFile | undefined> {
  const entry = await ctx.store.tx(async (t) => {
    const environment = await t.environment(id);
    if (typeof ref === "number")
      return environment?.applied.files?.[ref] as NonNullable<EnvironmentRecipe["files"]>[number] | undefined;
    const step = environment?.steps?.[ref.step];
    return step && "files" in step ? step.files : undefined;
  });
  if (!entry || !("files" in entry)) return undefined;
  // Files by hash: a folder of definition files.
  if (path === undefined) {
    const sizes = await ctx.store.tx(async (t) => {
      const found = new Map<string, number>();
      for (const sha256 of new Set(Object.values(entry.files))) {
        const row = await t.definitionFile(sha256);
        if (row) found.set(sha256, row.size);
      }
      return found;
    });
    return {
      kind: "folder",
      entries: Object.entries(entry.files).map(([item, sha256]) => ({ path: item, size: sizes.get(sha256) ?? 0 })),
    };
  }
  const sha256 = Object.hasOwn(entry.files, path) ? entry.files[path] : undefined;
  if (sha256 === undefined) return undefined;
  const got = await ctx.blobs.get(definitionFileKey(sha256));
  return got ? { kind: "file", contentType: contentTypeFor(path), body: got.body } : undefined;
}
