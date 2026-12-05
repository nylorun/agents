/**
 * The deletion outbox: what a committed transaction deleted outside Postgres.
 *
 * - **Queued in the transaction.** A delete puts the Object store keys it frees (`blob`) and the
 *   session streams it ends (`stream`, `<generation>/<sessionId>`) in `deletions` in the same
 *   transaction (`queueDeletions`), so a commit never loses them and a rollback never deletes.
 * - **Deleted after the commit.** The request that deleted them drains its own rows at once
 *   (`drainDeletions` with `keys`); the Tenant sweep drains the rest. A row goes once its delete
 *   succeeds; a failure is logged and tried again with the sweep's outbox backoff
 *   (`sweep.outboxRetry`), and after `sweep.outboxAttempts` failures it is logged as an error
 *   and tried again only at the longest wait.
 * - **Streams wait for the relay.** A session stream is deleted only once nothing committed
 *   before its row can still reach it: once the Host's stream relay has confirmed past the WAL
 *   position the row recorded, and, for a Tenant that relays its own commits, once that relay
 *   is idle. Until then a session with that id is not opened again (`refuseDeletedSession`).
 */
import type { BlobStore } from "../blob/types.js";
import type { DeletionItem, Tx } from "../store/types.js";
import { basinOf } from "../streams/basin.js";
import { RELAY_SLOT } from "../streams/relay/types.js";
import { sessionStream, type DurableStreams } from "../streams/types.js";
import { hostTuning } from "../tuning.js";
import type { TenantContext } from "./context.js";
import { failRetryLater } from "./http.js";

/** The outbox key of session `sessionId`'s stream in basin generation `generation`. */
export function sessionStreamKey(generation: number, sessionId: string): string {
  return `${generation}/${sessionId}`;
}

/** Queues Object store keys for deletion after the transaction commits. */
export async function queueBlobDeletions(t: Tx, keys: readonly string[]): Promise<DeletionItem[]> {
  const items = [...new Set(keys)].map((key): DeletionItem => ({ kind: "blob", key }));
  await t.queueDeletions(items);
  return items;
}

/**
 * Queues session `sessionId`'s stream in the Tenant's current basin generation for deletion:
 * its history, once the session's record rows are gone.
 */
export async function queueStreamDeletion(t: Tx, sessionId: string): Promise<DeletionItem> {
  const generation = (await t.basinGenerations()).current;
  const item: DeletionItem = { kind: "stream", key: sessionStreamKey(generation, sessionId) };
  await t.queueDeletions([item]);
  return item;
}

/**
 * Refuses (`409 session_busy`, try again later) to open session `id` again while its deleted
 * history is still being deleted: a session opened with its id now would lose its first events
 * to that delete.
 */
export async function refuseDeletedSession(t: Tx, id: string): Promise<void> {
  const generation = (await t.basinGenerations()).current;
  if (await t.deletionQueued({ kind: "stream", key: sessionStreamKey(generation, id) }))
    failRetryLater(
      `Session ${id} was deleted, and its history is still being deleted: open it again shortly.`,
      "session_busy",
    );
}

type DrainContext = Pick<TenantContext, "store" | "blobs" | "config" | "sessionStreams">;

/**
 * Deletes Object store keys no committed row names (an upload's staging, an aborted write's
 * object) now; one that fails is queued, and the sweep tries it again. Never throws, so it may
 * run on a failure's way out.
 */
export async function discardBlobs(
  ctx: Pick<TenantContext, "store" | "blobs" | "config">,
  keys: readonly string[],
): Promise<void> {
  for (const key of keys) {
    try {
      await ctx.blobs.delete(key);
    } catch (error) {
      ctx.config.logger.warn("blob delete failed; the sweep tries it again", {
        key,
        message: error instanceof Error ? error.message : String(error),
      });
      await ctx.store
        .tx((t) => t.queueDeletions([{ kind: "blob", key }]))
        .catch((queueError: unknown) =>
          ctx.config.logger.error("blob_delete_failed", {
            key,
            message: queueError instanceof Error ? queueError.message : String(queueError),
          }),
        );
    }
  }
}

/**
 * Deletes queued deletions whose time has come: `keys` only (a request's own, right after its
 * commit), or every due one (the sweep), batch after batch within `sweep.drainBudgetMs`. Never
 * throws: a failed delete stays queued.
 */
export async function drainDeletions(
  ctx: DrainContext,
  options: { keys?: readonly DeletionItem[] } = {},
): Promise<void> {
  const { batchSize, drainBudgetMs } = hostTuning().sweep;
  const until = Date.now() + drainBudgetMs;
  const wiring = ctx.sessionStreams?.wiring;
  let relayIdle = false;
  const tried = new Set<string>();
  while (Date.now() < until) {
    const due = await ctx.store.tx((t) =>
      t.dueDeletions({
        limit: batchSize,
        relaySlot: RELAY_SLOT,
        ...(options.keys === undefined ? {} : { keys: options.keys }),
      }),
    );
    const fresh = due.filter((row) => !tried.has(`${row.kind}:${row.key}`));
    if (fresh.length === 0) return;
    for (const row of fresh) {
      tried.add(`${row.kind}:${row.key}`);
      const item: DeletionItem = { kind: row.kind, key: row.key };
      try {
        if (row.kind === "blob") await deleteBlob(ctx.blobs, row.key);
        else {
          const streams = wiring?.streams;
          // Without streams there is nothing to delete.
          if (streams) {
            // A Tenant relaying its own commits: every row committed before has reached S2.
            if (wiring.relay && !relayIdle) relayIdle = await settles(wiring.relay.idle(), drainBudgetMs);
            // Not yet: the row stays queued for the next pass, with no failure counted.
            if (wiring.relay && !relayIdle) continue;
            await deleteStream(streams, ctx.config.tenantId, row.key);
          }
        }
        await ctx.store.tx((t) => t.deletionDone(item));
      } catch (error) {
        await failed(ctx, row, item, error);
      }
    }
  }
}

/** Whether `promise` settles within `ms`. */
async function settles(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
    timer.unref();
  });
  try {
    return await Promise.race([promise.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function deleteBlob(blobs: BlobStore, key: string): Promise<void> {
  await blobs.delete(key);
}

async function deleteStream(streams: DurableStreams, tenantId: string, key: string): Promise<void> {
  const slash = key.indexOf("/");
  const generation = Number(key.slice(0, slash));
  await streams.deleteStream(basinOf(tenantId, generation), sessionStream(key.slice(slash + 1)));
}

async function failed(
  ctx: DrainContext,
  row: { kind: string; key: string; attempts: number },
  item: DeletionItem,
  error: unknown,
): Promise<void> {
  const { outboxAttempts, outboxRetry } = hostTuning().sweep;
  const attempts = row.attempts + 1;
  const message = error instanceof Error ? error.message : String(error);
  const retryInMs = Math.min(outboxRetry.minMs * 2 ** (attempts - 1), outboxRetry.maxMs);
  await ctx.store.tx((t) => t.deletionFailed(item, message, retryInMs)).catch((recordError: unknown) =>
    ctx.config.logger.warn("deletion failure not recorded", {
      key: row.key,
      message: recordError instanceof Error ? recordError.message : String(recordError),
    }),
  );
  const fields = { kind: row.kind, key: row.key, attempts, message };
  if (attempts >= outboxAttempts) ctx.config.logger.error("blob_delete_failed", fields);
  else ctx.config.logger.warn("deletion failed; the sweep tries it again", fields);
}
