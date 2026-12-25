/**
 * A session's own setup steps (Host feature `session-setup-steps`): commands, or input files by
 * hash, given when the session opens (`PUT /v1/sessions/{id}` `steps`) or added while it runs
 * (`POST /v1/sessions/{id}/sandbox/steps`). The sandbox keeps them in order and never changes or
 * removes one, so a step's index is stable: its files are served by it (`host/files/s{index}`).
 *
 * Each runs once on each disk: the disk's setup marker records each step's hash by id, and a run
 * takes only the steps whose hash it doesn't hold (`pendingSteps`). They run after the input
 * files and before the version's setup commands, a command with `after` (Host feature
 * `session-setup-after`) after those commands; a change to the version's setup doesn't run them
 * again. What a step is for is the caller's: the Runtime never reads it.
 */
import { createHash } from "node:crypto";
import { parseSandboxDuration } from "@nylorun/core/define";
import { ENVIRONMENT_SETUP_TIMEOUT_DEFAULT, type SessionSetupStep } from "@nylorun/core/contracts";
import { canonical } from "../shared/canonical.js";
import type { Tx } from "../store/types.js";
import { fileErrors } from "../tenant/agents.js";
import { fail } from "../tenant/http.js";
import { readRuntimeLimits } from "../tenant/runtime-limits.js";

/** One step as a run takes it: a command, or a folder of input files, with the hash its marker records. */
export type PlannedStep =
  | {
      readonly id: string;
      readonly hash: string;
      readonly index: number;
      readonly command: string;
      readonly cwd: string;
      readonly timeoutMs: number;
      /** Runs after the version's setup commands. */
      readonly after?: boolean;
    }
  | { readonly id: string; readonly hash: string; readonly index: number; readonly path: string };

/** The hash a disk's marker records for `step`: of everything it says. */
export function stepHash(step: SessionSetupStep): string {
  return createHash("sha256").update(canonical(step)).digest("hex");
}

/** `steps` as a run takes them, each command's timeout within the Tenant's `setupCommandMs`. */
export function plannedSteps(steps: readonly SessionSetupStep[] | undefined, setupCommandMs: number): PlannedStep[] {
  return (steps ?? []).map((step, index) =>
    "command" in step
      ? {
          id: step.id,
          hash: stepHash(step),
          index,
          command: step.command,
          cwd: step.cwd ?? "/workspace",
          timeoutMs: Math.min(parseSandboxDuration(step.timeout ?? ENVIRONMENT_SETUP_TIMEOUT_DEFAULT)!, setupCommandMs),
          ...(step.after ? { after: true } : {}),
        }
      : { id: step.id, hash: stepHash(step), index, path: step.files.path },
  );
}

/** The steps of `planned` the disk's marker (`done`: id → hash) doesn't hold, in order. */
export function pendingSteps<T extends { readonly id: string; readonly hash: string }>(
  planned: readonly T[] | undefined,
  done: Readonly<Record<string, string>> | undefined,
): T[] {
  return (planned ?? []).filter((step) => done?.[step.id] !== step.hash);
}

/**
 * `existing` with `adding` after it: a step whose id is already there is left out when it is the
 * same (a retry), and refused when it differs (`409 step_conflict`). Refuses (`400`) what the
 * Tenant's limits refuse, and files it doesn't hold. Answers `existing` itself when nothing is new.
 */
export async function withSteps(
  t: Tx,
  existing: readonly SessionSetupStep[],
  adding: readonly SessionSetupStep[],
): Promise<readonly SessionSetupStep[]> {
  const byId = new Map(existing.map((step) => [step.id, step]));
  const added: SessionSetupStep[] = [];
  for (const step of adding) {
    const had = byId.get(step.id);
    if (had !== undefined) {
      if (canonical(had) !== canonical(step))
        fail(409, `The sandbox already has a setup step ${step.id} that differs: a step is never changed.`, {
          code: "step_conflict",
          fix: "Add the step under a new id.",
        });
      continue;
    }
    byId.set(step.id, step);
    added.push(step);
  }
  if (added.length === 0) return existing;
  const limits = await readRuntimeLimits(t);
  const issues: string[] = [];
  const total = existing.length + added.length;
  if (total > limits.sessionSetupSteps)
    issues.push(`The sandbox would hold ${total} setup steps; the Runtime limit sessionSetupSteps allows at most ${limits.sessionSetupSteps} (PUT /v1/tenant/limits).`);
  for (const step of added) {
    if ("command" in step) {
      if (step.command.length > limits.setupCommandChars)
        issues.push(`Step ${step.id}'s command has ${step.command.length} characters; the Runtime limit setupCommandChars allows at most ${limits.setupCommandChars}.`);
      const ms = step.timeout === undefined ? undefined : parseSandboxDuration(step.timeout);
      if (ms !== undefined && ms > limits.setupCommandMs)
        issues.push(`Step ${step.id}'s timeout asks for ${ms} ms; the Runtime limit setupCommandMs allows at most ${limits.setupCommandMs}.`);
    } else {
      const count = Object.keys(step.files.files).length;
      if (count > limits.environmentFilesPerEntry)
        issues.push(`Step ${step.id} names ${count} files; the Runtime limit environmentFilesPerEntry allows at most ${limits.environmentFilesPerEntry}.`);
      issues.push(...(await fileErrors(t, [step.files])).map((error) => `Step ${step.id}: ${error}`));
    }
  }
  if (issues.length > 0) fail(400, issues.join(" "), { code: "invalid_request" });
  return [...existing, ...added];
}
