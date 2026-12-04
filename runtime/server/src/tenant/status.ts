import type {
  HarnessStatus,
  SeedTenantConfigRequest,
  SeedTenantConfigResponse,
  TenantStatus,
  TenantStatusV19,
} from "@nylorun/core/contracts";
import type { SessionStore } from "../store/types.js";
import type { VaultService } from "../vault/service.js";
import { podSandboxReport } from "../sandbox/placement.js";
import type { TenantConfig } from "./types.js";
import type { AuthScope, TenantContext } from "./context.js";
import { apiActor } from "./audit.js";
import { vaultActorOf } from "./agents.js";
import type { TenantEnvelope } from "@nylorun/core/contracts";
import type { StuckInvocation } from "../execution/types.js";
import type { StreamsStatus } from "./streams.js";
import { FIXTURE_MODEL_SETTING, seedFixtureModel } from "./model-setting.js";
import { ENVIRONMENTS_CONFIG_SETTING, writeSandboxConfig } from "../sandbox/tenant-config.js";
import type { Keys } from "../keys/keys.js";
import { hostTuning } from "../tuning.js";

export interface TenantStatusContext {
  envelope: TenantEnvelope;
  config: TenantConfig;
  store: SessionStore;
  vault: VaultService;
  /** Its sandbox pods (`TenantContext.pods`): what its sandbox backend is. */
  pods: TenantContext["pods"];
  closing: boolean;
  modelConfigured: boolean;
  /**
   * This Tenant's execution invocations that need an operator (`TenantExecution`). Absent
   * when the execution cannot report them.
   */
  stuckInvocations?: () => Promise<StuckInvocation[]>;
  /** This Tenant's Durable Streams status (`streamsStatus` in `streams.ts`). */
  streamsStatus?: () => Promise<StreamsStatus>;
  /** The Tenant's harnesses. */
  harness?: HarnessStatus;
}

/** The Tenant's harnesses, for its status and the Host's. */
export function harnessStatusOf(ctx: Pick<TenantContext, "mcp" | "harness">): HarnessStatus {
  return { mode: ctx.mcp ? "in-process" : "remote", ...ctx.harness.status() };
}

/** `TenantStatus.execution`: paused and backing-off invocations, or why they are unknown. */
async function executionStatus(
  stuckInvocations: () => Promise<StuckInvocation[]>,
): Promise<NonNullable<TenantStatus["execution"]>> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const stuck = await Promise.race([
      stuckInvocations(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Timed out listing stuck invocations")),
          // How long status waits for the execution to list stuck invocations.
          hostTuning().tenant.statusTimeoutMs,
        );
      }),
    ]);
    return {
      stuckInvocations: stuck.map((invocation) => ({
        id: invocation.id,
        status: invocation.status,
        service: invocation.service,
        handler: invocation.handler,
        key: invocation.key,
        retryCount: invocation.retryCount,
        ...(invocation.lastFailure !== undefined
          ? { lastFailure: invocation.lastFailure }
          : {}),
        ...(invocation.modifiedAt !== undefined
          ? { modifiedAt: invocation.modifiedAt }
          : {}),
      })),
    };
  } catch (error) {
    return {
      stuckInvocations: [],
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Build `TenantStatusSchema` with secrets redacted. */
export async function buildTenantStatus(ctx: TenantStatusContext): Promise<TenantStatus>;
/** Protocol 19: the Tenant's workspaces, by id, in place of its Agents. */
export async function buildTenantStatus(ctx: TenantStatusContext, protocol: 18 | 19): Promise<TenantStatus | TenantStatusV19>;
export async function buildTenantStatus(
  ctx: TenantStatusContext,
  protocol: 18 | 19 = 18,
): Promise<TenantStatus | TenantStatusV19> {
  const health = await ctx.store.health();
  const { counts, rows } = await ctx.store.tx(async (t) => ({
    counts: await t.counts(),
    rows: await t.listEnvironments(),
  }));
  const [modelView, sandboxReport, execution, streams] = await Promise.all([
    ctx.vault.getHostModel(),
    podSandboxReport(ctx.pods),
    ctx.stuckInvocations ? executionStatus(ctx.stuckInvocations) : undefined,
    ctx.streamsStatus?.(),
  ]);

  // The Tenant's Agents; a pod Agent being deleted is none.
  const agents = rows
    .filter((row) => row.pod?.desired !== "deleted")
    .map((row) => row.id)
    .sort()
    .map((agentId) => ({ agentId }));

  const status: TenantStatus = {
    tenant: ctx.envelope,
    path: ctx.config.paths.root,
    checks: {
      store: health.schemaVersion > 0,
      scheduler: !ctx.closing,
      model: ctx.modelConfigured || modelView.configured,
      schema: health.ok,
    },
    model: modelView,
    agents,
    counts: {
      sessions: counts.sessions,
      runningSessions: counts.runningSessions,
      uncertainEffects: counts.uncertainEffects,
    },
    sandbox: {
      backend: sandboxReport.backend,
      retained: counts.sandboxes,
    },
    ...(ctx.harness ? { harness: ctx.harness } : {}),
    ...(execution ? { execution } : {}),
    ...(streams ? { streams } : {}),
  };
  if (protocol === 18) return status;
  const { agents: _agents, ...rest } = status;
  return { ...rest, workspaces: agents.map(({ agentId }) => ({ workspaceId: agentId })) };
}

/**
 * Insert-if-absent Tenant configuration seed.
 * Response lists field names only; never secret values.
 */
export async function seedTenantConfig(
  ctx: {
    store: SessionStore;
    vault: VaultService;
    /** Seals the seeded model credential. */
    keys: Pick<Keys, "putHostModel">;
  },
  body: SeedTenantConfigRequest,
  /** Who seeds: each setting it sets is `settings.changed` on the Tenant's stream, as them. */
  scope: AuthScope,
): Promise<SeedTenantConfigResponse> {
  const by = apiActor(scope);
  const applied: string[] = [];
  const kept: string[] = [];

  // `sandbox.backend` is ignored: every sandbox is a pod, on the Tenant's cluster.

  const sandboxConfig = body.sandbox?.config;
  if (sandboxConfig) {
    const inserted = await ctx.store.tx(async (t) => {
      if ((await t.getSetting(ENVIRONMENTS_CONFIG_SETTING)) !== undefined) return false;
      await writeSandboxConfig(t, sandboxConfig);
      await t.tenantEvent("settings.changed", { key: ENVIRONMENTS_CONFIG_SETTING }, by);
      return true;
    });
    (inserted ? applied : kept).push(ENVIRONMENTS_CONFIG_SETTING);
  }

  if (body.fixtureModel) {
    const inserted = await ctx.store.tx(async (t) => {
      const seeded = await seedFixtureModel(t);
      if (seeded) await t.tenantEvent("settings.changed", { key: FIXTURE_MODEL_SETTING }, by);
      return seeded;
    });
    (inserted ? applied : kept).push(FIXTURE_MODEL_SETTING);
  }

  if (body.model) {
    const current = await ctx.vault.getHostModel();
    if (current.configured) {
      kept.push("model");
    } else {
      await ctx.keys.putHostModel(
        {
          requestId: body.requestId,
          idempotencyKey: `seed-model:${body.requestId}`,
          ...body.model,
        },
        vaultActorOf(scope),
      );
      applied.push("model");
    }
  }

  return { applied, kept };
}
