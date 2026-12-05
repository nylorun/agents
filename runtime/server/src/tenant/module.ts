import type { HarnessStatus, HostTenant, TenantEnvelope } from "@nylorun/core/contracts";
import { openError, TenantOpenError, type TenantCause } from "./cause.js";
import { TimeoutError, withTimeout } from "./pool.js";
import { hostTuning } from "../tuning.js";
import type { HostedTenants } from "./hosted.js";
import {
  TenantUnavailableError,
  type Logger,
  type TenantHandle,
  type TenantModule,
  type TenantOpener,
  type TenantResolution,
} from "./types.js";

export interface CreateTenantModuleOptions {
  /** Opens the Host's Tenant (`store-pg.ts`). */
  open: TenantOpener;
  logger: Logger;
  /**
   * Bound on opening the Tenant; a slower open fails with `open-timeout`. Default the Host
   * tuning's `tenant.openTimeoutMs` (30 s).
   */
  openTimeoutMs?: number;
  /**
   * Runs once the Tenant is open, at start or on a later retry: the Host starts what needs the
   * Tenant's id (its stream relay). A failure is logged; the Tenant stays open.
   */
  onOpen?: (handle: TenantHandle) => void | Promise<void>;
  /**
   * The database's hosted Tenants (`hosted.ts`): opened, all of them, once the Host's own is,
   * and each on first use.
   */
  hosted?: HostedTenants;
}

type State =
  | { kind: "idle" }
  | { kind: "open"; handle: TenantHandle }
  /** Opening failed for a reason in the Tenant: reported until the Host restarts. */
  | { kind: "failed"; cause: TenantCause; envelope: TenantEnvelope | null }
  /** Opening failed outside the Tenant: retried. */
  | { kind: "unavailable"; error: TenantUnavailableError }
  | { kind: "closed" };

/**
 * Deep Tenant module: the Host's own Tenant over an injected opener, and its hosted Tenants.
 *
 * `start` opens it once, even when requests or Worker calls ask at the same time. An open that
 * fails for a reason in the Tenant (a `TenantOpenError`, or a timeout) is kept as the Tenant's
 * cause: the Host is not ready, `nylorun-operate status` names it, requests get the opaque 404.
 * One that fails outside the Tenant (`TenantUnavailableError`) is retried in the background
 * with backoff, and by the next request, which gets 503 meanwhile.
 */
export function createTenantModule(options: CreateTenantModuleOptions): TenantModule {
  const tuning = hostTuning().tenant;
  const { logger, openTimeoutMs = tuning.openTimeoutMs } = options;
  // Retries of an open that failed outside the Tenant: from `openRetry.minMs`, doubling, at most
  // `openRetry.maxMs` apart.
  const { minMs: firstRetryMs, maxMs: maxRetryMs } = tuning.openRetry;
  let state: State = { kind: "idle" };
  let opening: Promise<void> | undefined;
  let retry: NodeJS.Timeout | undefined;
  let nextDelayMs = firstRetryMs;
  const current = (): State => state;

  async function openOnce(): Promise<void> {
    let handle: TenantHandle;
    try {
      handle = await withTimeout(options.open(), openTimeoutMs, (late) => {
        void late.then((h) => h.close()).catch(() => undefined);
      });
    } catch (error) {
      if (current().kind === "closed") return;
      if (error instanceof TenantUnavailableError) {
        state = { kind: "unavailable", error };
        logger.warn("tenant unavailable", {
          message: error.cause instanceof Error ? error.cause.message : String(error.cause),
          retryMs: nextDelayMs,
        });
        scheduleRetry();
        return;
      }
      const failure =
        error instanceof TenantOpenError
          ? error
          : error instanceof TimeoutError
            ? openError("open-timeout", `Opening the Tenant timed out after ${openTimeoutMs}ms`)
            : openError(
                "open-failed",
                error instanceof Error ? error.message : "Opening the Tenant failed",
              );
      const failed = {
        kind: "failed" as const,
        cause: failure.toCause(),
        envelope: failure.envelope ?? null,
      };
      state = failed;
      logger.error("tenant not opened", {
        ...(failed.envelope ? { tenantId: failed.envelope.id } : {}),
        code: failed.cause.code,
        message: failed.cause.message,
        repair: failed.cause.repair,
      });
      return;
    }
    if (current().kind === "closed") {
      await handle.close().catch(() => undefined);
      return;
    }
    state = { kind: "open", handle };
    nextDelayMs = firstRetryMs;
    logger.info("tenant opened", { tenantId: handle.envelope.id });
    // Their sweeps and timers run without a request.
    void options.hosted?.openAll().catch((error: unknown) =>
      logger.warn("hosted tenants not opened", { message: error instanceof Error ? error.message : String(error) }),
    );
    try {
      await options.onOpen?.(handle);
    } catch (error) {
      logger.warn("tenant open step failed", {
        tenantId: handle.envelope.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Opens the Tenant unless it is open, failed or closed; one open at a time. */
  function load(): Promise<void> {
    const { kind } = current();
    if (kind !== "idle" && kind !== "unavailable") return Promise.resolve();
    clearTimeout(retry);
    retry = undefined;
    opening ??= openOnce().finally(() => {
      opening = undefined;
    });
    return opening;
  }

  function scheduleRetry(): void {
    if (retry) return;
    const delayMs = nextDelayMs;
    nextDelayMs = Math.min(delayMs * 2, maxRetryMs);
    retry = setTimeout(() => {
      retry = undefined;
      void load();
    }, delayMs);
    retry.unref();
  }

  const module: TenantModule = {
    get ready() {
      return current().kind === "open";
    },

    async start() {
      if (current().kind === "closed") throw new Error("Tenant module is closed");
      await load();
    },

    async resolve(tenantId?: string): Promise<TenantResolution> {
      await load();
      const now = current();
      switch (now.kind) {
        case "open": {
          if (tenantId === undefined || tenantId === now.handle.envelope.id)
            return { kind: "open", handle: now.handle };
          const hosted = await options.hosted?.resolve(tenantId).catch((error: unknown) => {
            throw error instanceof TenantUnavailableError ? error : new TenantUnavailableError({ cause: error });
          });
          return hosted ? { kind: "open", handle: hosted } : { kind: "unavailable" };
        }
        case "failed":
          return { kind: "unavailable", cause: now.cause };
        case "unavailable":
          throw now.error;
        default:
          return { kind: "unavailable" };
      }
    },

    async worker(id) {
      await load();
      const now = current();
      if (now.kind !== "open") return undefined;
      if (now.handle.envelope.id === id) return now.handle.worker;
      return (await options.hosted?.resolve(id).catch(() => undefined))?.worker;
    },

    hostedTenants() {
      return current().kind === "open" ? (options.hosted?.open() ?? []) : [];
    },

    tenant(): HostTenant {
      const now = current();
      switch (now.kind) {
        case "open": {
          const { envelope } = now.handle;
          return { id: envelope.id, name: envelope.name, state: "open", envelope };
        }
        case "failed":
          return {
            id: now.envelope?.id ?? null,
            name: now.envelope?.name ?? null,
            state: "unavailable",
            envelope: now.envelope,
            cause: now.cause,
          };
        default:
          return { id: null, name: null, state: "unavailable", envelope: null };
      }
    },

    harnessStatus(): HarnessStatus | undefined {
      const now = current();
      return now.kind === "open" ? now.handle.harnessStatus?.() : undefined;
    },

    async close() {
      const previous = current();
      state = { kind: "closed" };
      clearTimeout(retry);
      retry = undefined;
      // An open in progress sees `closed` and closes what it opened.
      await opening?.catch(() => undefined);
      await options.hosted?.close().catch(() => undefined);
      if (previous.kind === "open") await previous.handle.close().catch(() => undefined);
    },
  };

  return module;
}

export { TenantUnavailableError };
