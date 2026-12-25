/**
 * The Tenant sweep ("Timers"): one self-re-arming pass per Tenant, armed
 * with `DurableExecution.armSweep` when the Tenant opens. It replaces every in-process timer
 * and startup scan the Tenant runtime used to keep. It reconciles the Session Store with what
 * Durable Session Execution was asked to do; it never decides when a session advances:
 *
 * 1. **Outbox.** Outbox rows (`Tx.wake`, `Tx.signalSandbox`) are delivered again and deleted:
 *    a delivery after commit that failed, or that a crash between the commit and the send cut
 *    off. The first pass on this process takes every row, so a previous process's are not
 *    left waiting; later passes take those whose delivery after commit failed and those older
 *    than `sweep.outboxGraceMs` (Host tuning) (the database's clock), batch after batch within
 *    `sweep.drainBudgetMs`. Each row carries the idempotency key it was first sent with, so a
 *    request the execution did accept before the crash, or one still being sent after its
 *    commit, runs once. Rows are delivered one by one: a row that fails is retried with
 *    backoff and parked after `sweep.outboxAttempts` (`deliverOutbox`), and no delivery fails
 *    the step.
 * 2. **Flow calls.** Flows are no longer supported: a call of one that an older Runtime left
 *    waiting on its linked session (a pending `agent` effect) fails, and its turn is woken.
 * 3. **Orphaned sessions.** On this process's first pass for the Tenant, then at most every
 *    `sweep.orphanScanMs`: `running` or `runnable` sessions with no owner, or an owner whose lease
 *    expired, are woken with reason `recover`, page by page within `sweep.drainBudgetMs`; a scan
 *    the budget cut short goes on at the next pass. Neither a lost wake (step 1) nor a Worker
 *    that died mid-advance (the execution retries that advance, which takes over)
 *    needs it: it is the backstop for what the execution itself lost or ended without an
 *    advance, such as an in-process execution's queue when its process stopped, an advance
 *    for a Tenant not open on its Worker, an invocation an operator killed, Restate's state
 *    wiped, or a parked outbox row.
 * 4. **Sandboxes.** Idle sandboxes are stopped, records of compute no longer held are marked
 *    stopped, and sandboxes whose session or Environment is gone are removed, by the
 *    workspace feature (`harness-api/workspace.ts`: here, or in the harness that serves
 *    workspaces). Idle MCP connections of the in-process harness are closed. As often as the
 *    orphan scan, pod Environments whose change stalled get a reconcile (`reconcileStalePods`).
 *    Workspaces with `keep: false` unused for the Tenant's `lifecycle.deleteAfter` are deleted
 *    with their sessions (`sweepUnusedAgents`).
 *    Object store keys and session streams that deletes queued (`deletions.ts`) and whose delete
 *    after the commit failed, or has not run, are deleted.
 * 5. **Control signals.** Signals on the control bus older than `sweep.signalRetentionMs` are
 *    deleted: followers read back only the last two minutes (`store/postgres/control.ts`).
 * 6. **A2A pushes** (`api/a2a/push.ts`): every session with a push config still following its
 *    task is pumped (its new events become `push` outbox rows, which step 1 of the next pass, or
 *    the delivery after commit, sends), and configs of tasks long finished are deleted. A push
 *    row that fails is retried with the Host tuning's `a2a.pushRetry` and dropped once it is
 *    `a2a.pushMaxAgeMs` old, never parked: the change feed covers what it said.
 * 7. **Queued messages** (Host feature `queue-recovery`): at most every `sweep.queueRetryMs`, the
 *    turn start of every session queue an Agent's refusal left waiting is tried again
 *    (`retryQueuedStarts`); a message past the Runtime limit `queuedStartMs` fails
 *    (`queue.failed`). The end of a disk copy tries its Agent's sessions at once.
 * 8. **Turn ends.** At most every `sweep.turnEndPruneMs`, the turn ends a session's delete kept
 *    for the turn-end export are deleted once older than `sweep.turnEndRetentionMs`.
 * 9. **Hooks.** Callbacks registered with `ctx.onSweep`.
 *
 * Every step runs one transaction per session it changes (a linked agent and its workflow
 * share one, child first), so the sweep follows the lock order in `store/types.ts`. A failing
 * step does not stop the others; the first error is rethrown at the end so the execution
 * reports it.
 */
import { sweepUnusedAgents } from "./agents.js";
import { drainDeletions } from "./deletions.js";
import { retryQueuedStarts } from "./commands.js";
import { sweepPendingSeeds } from "../artifacts/disk.js";
import { flowCallFailed } from "./effects.js";
import { resumeTurn } from "./turn-timing.js";
import type { EffectDoc, PendingRequest, SandboxPodState } from "../store/types.js";
import type { Session, TenantContext } from "./context.js";
import { hostTuning } from "../tuning.js";
import { idleMsOf } from "./agent-versions.js";
import { readSandboxConfig } from "../sandbox/tenant-config.js";
import { pumpPushes, pushRetry } from "../api/a2a/push.js";
import { pruneWebhookLog, webhookRetry } from "./webhooks.js";
import type { OutboxRequest } from "../store/types.js";

/*
 * The sweep's timings are the Host tuning's `sweep` group (`tuning.ts`):
 * - `outboxGraceMs`: how old an outbox row is before the sweep delivers it, unless its delivery
 *   after commit already failed (then it is due at once): longer than that delivery can take with
 *   its retries, so the sweep does not send again, and double the load on, an execution that is
 *   only slow. Sending one twice is harmless either way (the idempotency key).
 * - `orphanScanMs`: how often the orphan scan, and the stale pod sandbox check, run after the
 *   first pass of a Tenant opened on this process.
 * - `drainBudgetMs`: how long one pass may spend draining the outbox, and paging through
 *   orphaned sessions. A backlog is worked off over several passes rather than holding one (and
 *   with it the Tenant's sweep object in the execution) for long.
 * - `queueRetryMs`: how often the queues an Agent's refusal left waiting are tried again.
 * - `batchSize`, `signalRetentionMs`, `outboxAttempts`, `outboxRetry`, `stalePodMs`.
 */

/**
 * Each open Tenant's sweep state on this process: when its last orphan scan finished, the
 * last session id of one that ran out of budget, which the next pass goes on from, and when
 * the stale pod sandbox check last ran.
 */
const passes = new WeakMap<
  TenantContext,
  { orphansAt?: number; orphansAfter?: string; podsAt?: number; queuesAt?: number; turnEndsAt?: number }
>();

type Step = [name: string, run: () => Promise<unknown>];

export async function sweep(ctx: TenantContext): Promise<void> {
  if (ctx.closing || ctx.closed) return;
  const now = new Date();
  const first = !passes.has(ctx);
  const pass = passes.get(ctx) ?? {};
  passes.set(ctx, pass);
  const scanOrphans =
    pass.orphansAt === undefined ||
    pass.orphansAfter !== undefined ||
    now.getTime() - pass.orphansAt >= hostTuning().sweep.orphanScanMs;
  const checkPods = pass.podsAt === undefined || now.getTime() - pass.podsAt >= hostTuning().sweep.orphanScanMs;
  const pruneTurnEnds =
    pass.turnEndsAt === undefined || now.getTime() - pass.turnEndsAt >= hostTuning().sweep.turnEndPruneMs;
  const retryQueues = pass.queuesAt === undefined || now.getTime() - pass.queuesAt >= hostTuning().sweep.queueRetryMs;
  const steps: Step[] = [
    ["outbox", () => deliverOutbox(ctx, first ? 0 : hostTuning().sweep.outboxGraceMs)],
    ["flows", () => failPendingFlowCalls(ctx)],
    ...(scanOrphans
      ? [
          [
            "orphans",
            async () => {
              const scan = await wakeOrphanedSessions(ctx, now, pass.orphansAfter);
              pass.orphansAfter = scan.next;
              if (scan.next === undefined) pass.orphansAt = now.getTime();
            },
          ] satisfies Step,
        ]
      : []),
    [
      "sandboxes",
      () =>
        ctx.sandbox.sweep({
          now: now.getTime(),
          sessionExists: async (id) =>
            !!(await ctx.store.tx((t) => t.get("sessions", id))),
          sandboxExists: async (id) =>
            (await ctx.store.tx((t) => t.environment(id))) !== undefined,
        }),
    ],
    ...(checkPods
      ? [
          [
            "pods",
            async () => {
              await reconcileStalePods(ctx, now);
              pass.podsAt = now.getTime();
            },
          ] satisfies Step,
        ]
      : []),
    // Sandboxes with `keep: false` unused for the Tenant's `lifecycle.deleteAfter`.
    ["agents", () => sweepUnusedAgents(ctx, now.getTime())],
    // What deletes left in the Object store and in streams (`deletions.ts`).
    ["deletions", () => drainDeletions(ctx)],
    // Seeds of new volumes whose engine is connected and no process copies.
    ["seeds", () => sweepPendingSeeds(ctx)],
    // A harness elsewhere closes its own idle MCP connections.
    ["mcp", async () => ctx.mcp?.sweep()],
    // A2A pushes: new events of sessions with push configs become push outbox rows.
    ["a2a-push", () => pumpPushes(ctx)],
    // Agent webhooks: the delivery log past its retention.
    ["webhooks", () => pruneWebhookLog(ctx, now.getTime())],
    [
      "signals",
      () =>
        ctx.store.tx((t) => t.pruneSignals(new Date(now.getTime() - hostTuning().sweep.signalRetentionMs))),
    ],
    ...(pruneTurnEnds
      ? [
          [
            "turn-ends",
            async () => {
              pass.turnEndsAt = now.getTime();
              const before = new Date(now.getTime() - hostTuning().sweep.turnEndRetentionMs);
              const batch = hostTuning().sweep.batchSize;
              // Batch after batch, within the pass's budget.
              const until = Date.now() + hostTuning().sweep.drainBudgetMs;
              while ((await ctx.store.tx((t) => t.pruneTurnEnds(before, batch))) === batch && Date.now() < until);
            },
          ] satisfies Step,
        ]
      : []),
    ...(retryQueues
      ? [
          [
            "queues",
            async () => {
              pass.queuesAt = now.getTime();
              await retryQueuedStarts(ctx, { now, batchSize: hostTuning().sweep.batchSize });
            },
          ] satisfies Step,
        ]
      : []),
    ...[...ctx.sweepHooks].map((hook): Step => ["hook", hook]),
  ];
  let failure: { error: unknown } | undefined;
  for (const [step, run] of steps) {
    if (ctx.closing || ctx.closed) return;
    try {
      await run();
    } catch (error) {
      ctx.config.logger.warn("tenant sweep step failed", {
        step,
        message: error instanceof Error ? error.message : String(error),
      });
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}

/**
 * Deliver the outbox rows that are due (`Tx.pendingOutbox`: older than `graceMs`, or whose
 * delivery failed), oldest first, batch after batch until none is left or `budgetMs` is
 * spent, and delete the delivered ones. Each row is delivered on its own: one that fails
 * (Restate refuses it, or a Runtime that does not know a wake's reason) is tried again later,
 * with backoff, so it never holds back the rows behind it, and after `sweep.outboxAttempts`
 * failures it is parked: logged once, at error, and kept in the outbox for an operator. A
 * parked wake's session is still re-woken by the orphan scan while it is runnable, and a
 * parked sandbox signal's pod by the stale pod check. A row the Tenant declines (it is
 * closing) stays as it is, and ends the drain. Never throws for a delivery; returns the rows
 * delivered.
 */
export async function deliverOutbox(
  ctx: Pick<TenantContext, "store" | "send" | "config">,
  graceMs = 0,
  budgetMs = hostTuning().sweep.drainBudgetMs
): Promise<PendingRequest[]> {
  const deadline = Date.now() + budgetMs;
  const delivered: PendingRequest[] = [];
  const batchSize = hostTuning().sweep.batchSize;
  for (;;) {
    const pending = await ctx.store.tx((t) => t.pendingOutbox(graceMs, batchSize));
    const batch: PendingRequest[] = [];
    let done = pending.length < batchSize;
    try {
      for (const row of pending) {
        if (Date.now() >= deadline) {
          done = true;
          break;
        }
        let accepted: boolean;
        try {
          accepted = await ctx.send(row.request);
        } catch (error) {
          await failed(ctx, row, error);
          continue;
        }
        if (accepted) batch.push(row);
        else done = true;
      }
    } finally {
      // Delivered ones go even when a later step fails, so they are not sent again.
      if (batch.length > 0) await ctx.store.tx((t) => t.deleteOutbox(batch));
    }
    delivered.push(...batch);
    if (done) return delivered;
  }
}

/** What a log says of an outbox request: which session, sandbox or push, never a body. */
export function outboxFields(request: OutboxRequest): Record<string, unknown> {
  return request.kind === "wake"
    ? { sessionId: request.sessionId, reason: request.wake.reason }
    : request.kind === "push"
      ? { sessionId: request.push.sessionId, taskId: request.push.taskId, pushId: request.push.id }
      : request.kind === "webhook"
        ? { sessionId: request.webhook.sessionId, webhookId: request.webhook.webhookId, deliveryId: request.webhook.id }
        : { sandboxId: request.sandboxId, signal: request.signal.kind };
}

/**
 * Records a failed delivery of `row`: retried with backoff, parked after the last attempt. An
 * A2A push is retried on its own backoff until it is too old, then deleted (`pushRetry`).
 */
async function failed(
  ctx: Pick<TenantContext, "store" | "config">,
  row: PendingRequest,
  error: unknown
): Promise<void> {
  const attempts = row.attempts + 1;
  const fields = {
    rowId: row.id,
    ...outboxFields(row.request),
    attempts,
    message: error instanceof Error ? error.message : String(error),
  };
  if (row.kind === "push") {
    const retry = pushRetry(attempts, row.createdAt);
    if (retry === "drop") {
      await ctx.store.tx((t) => t.deleteOutbox([row]));
      ctx.config.logger.warn("a2a push dropped after its last retry; the change feed covers it", fields);
    } else {
      await ctx.store.tx((t) => t.failOutbox(row, { retryInMs: retry.retryInMs, park: false }));
      ctx.config.logger.warn("a2a push failed; the sweep sends it again", fields);
    }
    return;
  }
  if (row.kind === "webhook") {
    // Given up on (parked, kept in the delivery log) once too old, else tried again.
    const retry = webhookRetry(attempts, row.createdAt);
    await ctx.store.tx((t) =>
      t.failOutbox(row, retry === "park" ? { retryInMs: 0, park: true } : { retryInMs: retry.retryInMs, park: false }),
    );
    ctx.config.logger.warn(
      retry === "park" ? "webhook delivery given up after its last retry" : "webhook delivery failed; the sweep sends it again",
      fields,
    );
    return;
  }
  // Parked after `sweep.outboxAttempts` failed deliveries (`Tx.failOutbox`); tried again after
  // `outboxRetry.minMs`, doubled each time.
  const { outboxAttempts, outboxRetry } = hostTuning().sweep;
  const park = attempts >= outboxAttempts;
  const retryInMs = Math.min(outboxRetry.minMs * 2 ** (attempts - 1), outboxRetry.maxMs);
  await ctx.store.tx((t) => t.failOutbox(row, { retryInMs, park }));
  if (park) ctx.config.logger.error("outbox row parked: its delivery keeps failing", fields);
  else ctx.config.logger.warn("outbox delivery failed; the sweep tries it again", fields);
}

/** Fails the calls of a flow an older Runtime left pending, and wakes the turns waiting on them. */
export async function failPendingFlowCalls(ctx: Pick<TenantContext, "store">): Promise<void> {
  const pending = await ctx.store.tx((t) => t.effectsWithStatus<EffectDoc>(["pending", "queued"], { kinds: ["agent"] }));
  for (const { request } of pending)
    await ctx.store.tx(async (t) => {
      const session = await t.lockSession<Session>(request.sessionId);
      const effect = await t.get<EffectDoc>("effects", request.effectId);
      if (!session || !effect || effect.status === "completed") return;
      await t.put("effects", request.effectId, { ...effect, status: "completed", outcome: flowCallFailed(request) });
      if (session.activeTurnId !== request.turnId) return;
      resumeTurn(session);
      session.status = "runnable";
      session.waits = undefined;
      await t.put("sessions", session.id, session);
      await t.wake(session.id, { reason: "recover", dedupeKey: `flow:${request.effectId}` });
    });
}

/**
 * Wake `running`/`runnable` sessions without a live owner, page after page from the first id
 * after `after`, until none is left or `budgetMs` is spent. Returns the ids woken, and the last
 * id when the budget ran out first (`next`, where the next scan goes on).
 */
export async function wakeOrphanedSessions(
  ctx: Pick<TenantContext, "store" | "wake">,
  now = new Date(),
  after?: string,
  budgetMs = hostTuning().sweep.drainBudgetMs
): Promise<{ woken: string[]; next?: string }> {
  const deadline = Date.now() + budgetMs;
  const woken: string[] = [];
  const batchSize = hostTuning().sweep.batchSize;
  let cursor = after;
  for (;;) {
    const page = await ctx.store.tx((t) => t.orphanedSessions(now, batchSize, cursor));
    for (const session of page) {
      await ctx.wake(session.id, { reason: "recover" });
      woken.push(session.id);
      cursor = session.id;
    }
    if (page.length < batchSize) return { woken };
    if (Date.now() >= deadline) return { woken, next: cursor! };
  }
}

/**
 * Pod sandboxes whose change has not finished (creating, deleting, an old volume still
 * to delete, an expiry not yet recorded), that should run but whose engine is not connected, or
 * that run past their idle limit (a wake that armed no idle timer: the reconcile arms it),
 * and whose row has not moved for `sweep.stalePodMs` (a minute), get a reconcile: a pod or volume deleted outside
 * the Runtime is found, and a change goes on whose reconcile the execution itself lost (its
 * retry timer, an invocation an operator killed, Restate's state wiped) or whose outbox row
 * was parked. A reconcile a commit asked for is never lost: it is in the outbox.
 */
async function reconcileStalePods(ctx: TenantContext, now: Date): Promise<void> {
  if (!ctx.pods) return;
  const computer = ctx.pods.computer !== undefined;
  const stale = await ctx.store.tx(async (t) => {
    const config = await readSandboxConfig(t);
    return (await t.listEnvironments()).filter((row) =>
      podWantsReconcile(row, {
        now: now.getTime(),
        staleMs: hostTuning().sweep.stalePodMs,
        idleMs: idleMsOf(config, row),
        computer,
        hosting: ctx.harness.hosting(row.id),
      }),
    );
  });
  for (const row of stale) await ctx.sandboxSignal(row.id, { kind: "reconcile" });
}

/**
 * Whether the sweep asks for a reconcile of `row`'s pod (`reconcileStalePods`): its row has not
 * moved for `staleMs`, and its change is unfinished, its engine is not connected, or it runs
 * past its idle limit. A computer the Runtime wants running qualifies on every pass,
 * whatever its row says: nothing else looks at it while a harness holds a ticket (its row's
 * `observed` doesn't follow a resume), so the sweep is what finds it drained to another worker
 * (`drainedAt`, recorded once) or deleted outside the Runtime.
 */
export function podWantsReconcile(
  row: { readonly updatedAt: string; readonly createdAt: string; readonly pod?: SandboxPodState },
  facts: { now: number; staleMs: number; idleMs: number; computer: boolean; hosting: boolean },
): boolean {
  const pod = row.pod;
  if (!pod) return false;
  if (facts.computer && pod.desired === "running") return true;
  if (facts.now - Date.parse(row.updatedAt) < facts.staleMs) return false;
  const running = pod.desired === "running" && pod.observed === "running";
  return (
    pod.desired === "deleted" ||
    pod.retiring !== undefined ||
    pod.observed === "creating" ||
    pod.observed === "deleting" ||
    (pod.desired === "suspended" && pod.observed !== "suspended") ||
    // Running, but its engine is not connected: the pod may be gone, or its volume. A computer
    // has no engine connection: look at it every time.
    (running && (facts.computer || !facts.hosting)) ||
    // Running past its idle limit: its idle timer is missing (or a turn holds it, which the
    // reconcile leaves alone).
    (running && facts.now - Date.parse(pod.lastActiveAt ?? row.createdAt) > facts.idleMs + facts.staleMs)
  );
}
