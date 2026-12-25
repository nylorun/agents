/**
 * Composition root of an open Tenant: validates the config, opens the Session Store and the
 * vault key, builds the services and the `TenantContext`, wires the seams, registers the
 * Tenant's Worker handlers and arms its sweep, and implements `TenantHandle` (handle,
 * summary, drain, close) by delegating to the Tenant modules.
 *
 * Seams wired here: `wireStreams()` connects the store's commits to Durable Streams (the
 * relay, and the history and SSE readers); `wireControl()` follows the control bus on
 * Postgres (cancels and resets from other processes); `wake` goes to the
 * `DurableExecution`, whose handlers (`worker.ts`) call `advance` and `sweep`; `abortLocal`
 * aborts an advance running on this process.
 *
 * Execution: the Host passes its `TenantExecution` (`TenantOpenHooks.execution`); without
 * one, the Tenant runs its own in-process `MemoryExecution`. No lock file: several processes may open a Tenant, and ownership of each
 * session keeps its advances apart.
 */
import { computerManagers, openComputer } from "../sandbox/computer.js";
import { mkdirSync } from "node:fs";
import type { HarnessStatus, TenantEnvelope } from "@nylorun/core/contracts";
import {
  scriptedModel,
  toolFixtureModel,
  type ModelProvider,
} from "../core/provider.js";
import type { ModelGate } from "../gates/model-gate.js";
import { tenantModelGate } from "../gates/in-process.js";
import type { SessionStore } from "../store/types.js";
import { createKekFile, readVaultKek } from "../vault/kek.js";
import { SIGNING_ALG, SigningKeys } from "./signing-keys.js";
import { readRuntimeLimits } from "./runtime-limits.js";
import { VaultService, type AuthorizeResult } from "../vault/service.js";
import { McpPool } from "../shared/mcp/pool.js";
import { SandboxManager } from "../sandbox/manager.js";
import { storeSandboxRecords } from "../sandbox/records.js";
import { MemoryExecution } from "../execution/memory.js";
import { openError } from "./cause.js";
import { MemoryStreams } from "../streams/memory.js";
import { closeControl, wireControl } from "./control.js";
import type { DurableStreams } from "../streams/types.js";
import type {
  NodeBindings,
  OpenedTenant,
  TenantConfig,
  TenantHandle,
  TenantSummary,
} from "./types.js";
import type { TenantContext } from "./context.js";
import {
  createSessionStreams,
  endAllStreams,
} from "./session-streams.js";
import {
  closeStreams,
  streamsStatus,
  wireStreams,
  type StreamsStatus,
  type StreamsWiring,
} from "./streams.js";
import {
  abortAll,
  abortLocal,
  createWorkState,
  drain,
  waitForIdle,
} from "./scheduler.js";
import { advance } from "./advance.js";
import { outboxFields, sweep } from "./sweep.js";
import { deliverPush } from "../api/a2a/push.js";
import { deliverWebhook } from "./webhooks.js";
import { recordTurnEnds } from "../telemetry/core.js";
import {
  TenantWorkers,
  WORKER_ID,
  type TenantExecution,
  type TenantWorker,
} from "./worker.js";
import { authorize } from "./effects.js";
import { sessionEgressRecorder } from "../gates/egress-request.js";
import { inProcessToolGate, openMcpThrough, type ToolGate } from "../gates/tool-gate.js";
import { providerModelGate } from "../gates/provider-gate.js";
import { inProcessKeys, type Keys } from "../keys/keys.js";
import type { RunGrants } from "./run-grants.js";
import { tenantApi } from "../api/http/app.js";
import { createFsBlobStore, type BlobStore } from "../blob/index.js";
import type { HarnessChannel, MemoryPortsOptions } from "@nylorun/core/harness-api";
import {
  createHarnessApiServer,
  type HarnessApiServer,
  type HarnessPeer,
} from "../harness-api/server.js";
import { harnessStatusOf } from "./status.js";
import {
  startInProcessHarness,
  startLoopbackHarness,
  type InProcessHarness,
} from "../harness-api/in-process.js";
import {
  localWorkspace,
  remoteWorkspace,
  withPodWorkspaces,
  type WorkspacePort,
} from "../harness-api/workspace.js";
import { hostAuthority, type HostAuthority } from "../sandbox/join.js";
import { harnessOfToken } from "./harness-tokens.js";
import { reconcileSandbox } from "../sandbox/pods/reconcile.js";
import type { TenantPods } from "./context.js";
import type { TraceOptions } from "../traces/options.js";
import { hostTuning } from "../tuning.js";
import type { CredentialProvider } from "../gates/credential-provider.js";

/** TENANTS-CCR: test/injection hooks until TenantConfig gains them. */
export type TenantOpenHooks = {
  modelProvider?: ModelProvider;
  /**
   * Serves the Tenant's vault-backed model calls (the gates service's client). Without one,
   * the Tenant calls the model in this process.
   */
  modelGate?: ModelGate;
  /**
   * Serves the Tenant's remote MCP servers (the gates service's client).
   * Without one, the Tenant opens and calls them in this process.
   */
  toolGate?: ToolGate;
  /**
   * Runs vault writes and token signing (the `keys` service's client). With one, this
   * process never reads, creates or holds the vault key. Without one, it does them here.
   */
  keys?: Keys;
  /**
   * The run grants the gates service's clients read: each advance mints its session's
   * run token into them. Give the same object to `modelGate` and `toolGate`.
   */
  runGrants?: RunGrants;
  vaultKek?: Buffer | string | null;
  /** When true, create the KEK file on first vault write (tests / new Tenants). */
  createKekIfMissing?: boolean;
  /**
   * The Host's Durable Session Execution and the registry its handlers dispatch through.
   * The Host starts it; the Tenant registers its worker and arms its sweep. Without one,
   * the Tenant starts and stops its own in-process `MemoryExecution`.
   */
  execution?: TenantExecution;
  /** The Worker id written as session owner. Defaults to this process's `WORKER_ID`. */
  workerId?: string;
  /**
   * Durable Streams for this Tenant, owned by the caller (the Host's S2 streams). Without
   * them the Tenant creates its own in-process `MemoryStreams`, whose history does not
   * survive a restart (tests, and a Host without S2).
   */
  streams?: DurableStreams;
  /**
   * The Host's stream relay feeds `streams` from the record. Without it the
   * Tenant relays its own commits.
   */
  hostRelay?: boolean;
  /** How long a retired stream basin is kept after a reset (tests). Default 60 s. */
  retireGraceMs?: number;
  /**
   * The Object store, owned by the caller (the Host's `s3` BlobStore). Without one the
   * Tenant keeps blobs on disk under `paths.blobs` (the `fs` adapter: embedding, tests).
   */
  blobs?: BlobStore;
  /**
   * The Tenant's harness: `memory` (default) runs one in this process over a memory
   * channel, with the Tenant's MCP pool and SandboxManager; `json` the same through JSON with
   * every frame validated (tests). `remote` runs none: harnesses attach with
   * `TenantHandle.attachHarness` (the Harness API listener, `NYLORUN_HARNESS=remote`), and the
   * one that declares `workspace` holds the workspaces; this process has no MCP pool and no
   * SandboxManager. `ws` is `remote` with a harness service in this process over a loopback
   * WebSocket (tests).
   */
  harness?: "memory" | "json" | "ws" | "remote";
  /** Sees each frame of the in-process harness's channel (tests and benchmarks). */
  harnessTap?: MemoryPortsOptions["tap"];
  /**
   * Sandbox pods: the sandboxes service (`NYLORUN_SANDBOXES_URL`) and the Runtime image
   * pods copy the engine from. Without it, kind `pod` is `sandbox_unavailable`.
   */
  pods?: TenantPods;
  /**
   * The outside credential provider (`NYLORUN_CREDENTIAL_PROVIDER_*`): a pod Agent's segments set
   * the variables it names for the Agent's owner to the stand-in, under the vault's own.
   */
  credentialProvider?: CredentialProvider;
  /** How the trace route makes spans: the Host's `OTEL_*` resource and content opt-ins. */
  traces?: TraceOptions;
  /** Optional clock (ms since epoch) used for new turn timestamps. */
  turnClock?: () => number;
} & OpenedTenant;

function validateConfig(config: TenantConfig): void {
  for (const key of ["leaseMs", "ownerLeaseMs", "sweepIntervalMs"] as const) {
    const value = config[key];
    if (value !== undefined && (!Number.isFinite(value) || value <= 0))
      throw new Error(`${key} must be finite and positive`);
  }
  if (
    (config.model.kind === "fixture" || config.model.kind === "scripted") &&
    config.mode === "shared"
  )
    throw new Error("fixture/scripted models require ephemeral or test mode");
}

export class TenantRuntime implements TenantHandle {
  private constructor(
    private readonly ctx: TenantContext,
    readonly envelope: TenantEnvelope,
    /** This Tenant's Worker handlers, as registered with the execution. */
    readonly worker: TenantWorker,
    private readonly detach: () => Promise<void>,
    /** How long close waits for running advances: the execution's advance grace period. */
    private readonly closeGraceMs: number,
    private readonly harness?: InProcessHarness,
    private readonly hosts?: HostAuthority
  ) {}

  /** The Tenant's side of a sandbox pod's join. */
  hostAuthority(): HostAuthority | undefined {
    return this.ctx.closing || this.ctx.closed ? undefined : this.hosts;
  }

  /** The custom harness a per-harness token is for, or undefined. */
  harnessOfToken(token: string): Promise<string | undefined> {
    return harnessOfToken(this.ctx.store, token);
  }

  static async open(
    config: TenantConfig,
    hooks: TenantOpenHooks
  ): Promise<TenantRuntime> {
    const envelope = hooks.envelope;
    validateConfig(config);

    const paths = config.paths;
    mkdirSync(paths.root, { recursive: true });
    mkdirSync(paths.home, { recursive: true });
    mkdirSync(paths.sandboxes, { recursive: true });
    mkdirSync(paths.logs, { recursive: true });

    const store: SessionStore = hooks.store;
    // Turn durations for operators, from the turns this process's commits end.
    store.onCommit(recordTurnEnds);
    let wired: StreamsWiring | undefined;
    let control: TenantContext["control"];
    let detach: (() => Promise<void>) | undefined;
    let harness: InProcessHarness | undefined;
    try {
      // With the keys service the key lives in the gateway: this process never reads,
      // creates or holds it, and the gateway reports a missing key on its readiness.
      let kek = hooks.keys
        ? undefined
        : readVaultKek({
            vaultKek: hooks.vaultKek,
            vaultKekPath: paths.kek,
          });
      if (!hooks.keys) {
        const sealed = await store.tx(
          async (t) => (await t.countCredentials()) + (await t.countSigningKeys())
        );
        if (sealed > 0 && !kek) {
          throw openError(
            "kek-missing",
            "Vault key-encryption key is missing for ciphertext (vault credentials or signing keys) in this Tenant",
          );
        }
      }
      const createKekIfMissing = hooks.createKekIfMissing !== false;
      const ensureKek = (): Buffer => {
        if (hooks.keys)
          throw new Error(
            "The vault key lives in the gateway's keys service: this process never reads it"
          );
        if (kek) return kek;
        if (!createKekIfMissing)
          throw openError("kek-missing", "Vault key-encryption key is required");
        kek = createKekFile(paths.kek);
        return kek;
      };
      const opened = store;

      const vault = new VaultService({ store: opened, kek: ensureKek });
      // `ctx` is assigned below; these callbacks only run once the Tenant is open.
      let ctx!: TenantContext;
      const toolGate =
        hooks.toolGate ??
        inProcessToolGate(config.delivery ?? {}, {
          session: (sessionId) => opened.tx((t) => t.get<{ manifest: unknown }>("sessions", sessionId)),
          authorize: (sessionId, request) => authorize(ctx, sessionId, request),
          limits: () => opened.tx((t) => readRuntimeLimits(t)),
          logger: config.logger,
          report: sessionEgressRecorder(opened, config.logger, "tool-gate"),
        });
      const signingKeys = new SigningKeys({ tenantId: config.tenantId, kek: ensureKek });
      const keys =
        hooks.keys ??
        inProcessKeys({
          store: opened,
          vault,
          signingKeys,
          kek: ensureKek,
          policy: config.delivery ?? {},
        });
      const harnessMode = hooks.harness ?? "memory";
      const inProcess = harnessMode === "memory" || harnessMode === "json";
      // With a harness in this process, the Tenant's MCP pool and SandboxManager are its
      // executors; otherwise the harness holds both.
      // The pool opens every server through the Tool Gate: core never authorizes an MCP
      // connection outside a gate (protocol 15).
      const mcp = inProcess ? new McpPool({ openRemote: openMcpThrough(toolGate) }) : undefined;
      const ephemeral = config.mode === "ephemeral";
      const manager = inProcess
        ? new SandboxManager({
            scope: config.tenantId,
            records: storeSandboxRecords(opened),
            // Every sandbox is a pod: this process runs none unless a test gives it a backend.
            backends: config.sandbox?.backends ?? [],
            ephemeral,
            emit: async (sessionId, turnId, type, payload) => {
              if (ctx.closed) return;
              try {
                await opened.tx((t) => t.event(sessionId, turnId, type, payload));
              } catch {
                /* the session is gone (reset) or the store closed */
              }
            },
          })
        : undefined;
      let harnessServer!: HarnessApiServer;
      const workspaces: WorkspacePort = manager
        ? localWorkspace(manager)
        : remoteWorkspace({
            get server() {
              return harnessServer;
            },
            store: opened,
            logger: config.logger,
          });
      // A pod sandbox's workspace is in its pod, served by its engine.
      const sandbox: WorkspacePort = hooks.pods
        ? withPodWorkspaces(workspaces, {
            get server() {
              return harnessServer;
            },
            store: opened,
            logger: config.logger,
            isPod: async (sandboxId) =>
              (await opened.tx((t) => t.environment(sandboxId)))?.kind === "pod",
            ...(hooks.pods.computer
              ? {
                  computer: (() => {
                    const managerOf = computerManagers(
                      () => ctx,
                      async (sessionId, turnId, type, payload) => {
                        if (ctx.closed) return;
                        try {
                          await opened.tx((t) => t.event(sessionId, turnId, type, payload));
                        } catch {
                          /* the session is gone (reset) or the store closed */
                        }
                      }
                    );
                    return (environmentId: string) => localWorkspace(managerOf(environmentId));
                  })(),
                }
              : {}),
          })
        : workspaces;

      // A model that is not the vault's (scripted, the fixture, an embedder's provider) is
      // served by a gate over it, metered like any (protocol 15): no harness calls a provider.
      const scripted = config.model.kind !== "vault";
      let modelProvider: ModelProvider | undefined;
      if (!scripted) modelProvider = undefined;
      else if (hooks.modelProvider) modelProvider = hooks.modelProvider;
      else if (config.model.kind === "scripted")
        modelProvider = scriptedModel(config.model.output);
      else if (config.model.kind === "fixture")
        modelProvider = toolFixtureModel();
      else modelProvider = scriptedModel();
      const blobs = hooks.blobs ?? createFsBlobStore({ root: paths.blobs });
      // With the gates service the loop never reads a model credential: only a Runtime
      // without one (embedding, the ephemeral Runtime, tests) reads it here.
      const modelGate = modelProvider
        ? providerModelGate(modelProvider, { store: opened, logger: config.logger })
        : (hooks.modelGate ??
          tenantModelGate({
            store: opened,
            kek: ensureKek,
            root: paths.home,
            logger: config.logger,
            blobs,
            ...(hooks.credentialProvider?.sessionCredential ? { provider: hooks.credentialProvider } : {}),
          }));

      const sessionStreams = createSessionStreams();
      const workers = hooks.execution?.workers ?? new TenantWorkers();
      const local = hooks.execution
        ? undefined
        : new MemoryExecution({
            sweepIntervalMs:
              config.sweepIntervalMs ??
              Math.min(config.leaseMs ?? Infinity, hostTuning().sweep.intervalMs),
            // Close's `detach` step waits no longer for running work than for its advances.
            stopGraceMs: workers.graceMs,
            onError: (error) =>
              config.logger.error("tenant execution failed", {
                message: error instanceof Error ? error.message : String(error),
              }),
          });
      const execution = hooks.execution?.execution ?? local!;
      const sweepHooks = new Set<() => Promise<void>>();
      ctx = {
        config,
        envelope,
        reads: hooks.reads,
        store: opened,
        vault,
        ...(mcp ? { mcp } : {}),
        sandbox,
        scriptedModel: scripted,
        modelGate,
        toolGate,
        get harness() {
          return harnessServer;
        },
        closing: false,
        closed: false,
        work: createWorkState(),
        sessionStreams,
        signingKeys,
        keys,
        blobs,
        ...(hooks.traces ? { traces: hooks.traces } : {}),
        ...(hooks.runGrants ? { runGrants: hooks.runGrants } : {}),
        workerId: hooks.workerId ?? WORKER_ID,
        ownerLeaseMs: config.ownerLeaseMs ?? hostTuning().tenant.ownerLeaseMs,
        wake: async (sessionId, wake) => {
          if (ctx.closing || ctx.closed) return false;
          await execution.wake(config.tenantId, sessionId, wake);
          return true;
        },
        abortLocal: (sessionId, turnId) => abortLocal(ctx, sessionId, "cancel", turnId),
        ...(hooks.pods ? { pods: hooks.pods } : {}),
        ...(hooks.credentialProvider ? { credentialProvider: hooks.credentialProvider } : {}),
        sandboxSignal: async (sandboxId, signal) => {
          if (ctx.closing || ctx.closed) return false;
          await execution.sandbox?.(config.tenantId, sandboxId, signal);
          return true;
        },
        timer: async (key, at) => {
          if (ctx.closing || ctx.closed) return false;
          await execution.timer(config.tenantId, key, at);
          return true;
        },
        send: (request) =>
          request.kind === "wake"
            ? ctx.wake(request.sessionId, request.wake)
            : request.kind === "push"
              ? // An A2A push goes to the caller's URL, not to the execution (`api/a2a/push.ts`).
                deliverPush(ctx, request.push)
              : request.kind === "webhook"
                ? // So does an agent webhook's delivery (`tenant/webhooks.ts`).
                  deliverWebhook(ctx, request.webhook)
                : ctx.sandboxSignal(request.sandboxId, request.signal),
        ...(hooks.execution?.stuckInvocations
          ? {
              stuckInvocations: () =>
                hooks.execution!.stuckInvocations!(config.tenantId),
            }
          : {}),
        sweepHooks,
        onSweep: (hook) => {
          sweepHooks.add(hook);
          return () => sweepHooks.delete(hook);
        },
        ...(hooks.turnClock ? { turnClock: hooks.turnClock } : {}),
      };
      // What a commit asks of the execution goes without the request waiting; a send that
      // fails is the sweep's to send again, so it is only a warning here.
      opened.deliverTo(async (request) => {
        try {
          return await ctx.send(request);
        } catch (error) {
          config.logger.warn("outbox delivery after commit failed; the sweep sends it again", {
            ...outboxFields(request),
            message: error instanceof Error ? error.message : String(error),
          });
          return false;
        }
      });
      harnessServer = createHarnessApiServer(ctx);
      if (mcp && manager)
        harness = await startInProcessHarness(
          ctx,
          {
            mcp,
            sandbox: manager,
            // A computer's run reaches it through the gateway, as `computer.open` opens it.
            ...(hooks.pods?.computer
              ? {
                  computer: computerManagers(
                    () => ctx,
                    async (sessionId, turnId, type, payload) => {
                      if (ctx.closed) return;
                      try {
                        await opened.tx((t) => t.event(sessionId, turnId, type, payload));
                      } catch {
                        /* the session is gone (reset) or the store closed */
                      }
                    },
                    openComputer,
                  ),
                }
              : {}),
          },
          {
            json: harnessMode === "json",
            ...(hooks.harnessTap ? { tap: hooks.harnessTap } : {}),
          }
        );
      else if (harnessMode === "ws")
        harness = await startLoopbackHarness(ctx, {
          ...(config.sandbox?.backends ? { sandboxBackends: config.sandbox.backends } : {}),
        });
      wired = await wireStreams(ctx, {
        store: opened,
        streams: hooks.streams ?? new MemoryStreams(),
        ownsStreams: !hooks.streams,
        tenantId: config.tenantId,
        ...(hooks.hostRelay ? { hostRelay: true } : {}),
        ...(hooks.retireGraceMs !== undefined ? { retireGraceMs: hooks.retireGraceMs } : {}),
      });
      await wireControl(ctx);
      control = ctx.control;

      // Register the handlers, then arm the sweep: its first pass runs at once and re-wakes
      // sessions a previous process left runnable or running (takeover handles the rest).
      const worker: TenantWorker = {
        advance: (sessionId, signal) => advance(ctx, sessionId, signal),
        sweep: () => sweep(ctx),
        sandbox: (sandboxId, trigger) => reconcileSandbox(ctx, sandboxId, trigger),
        // Durable timers armed triggers, which this Runtime no longer runs: one still armed is dropped.
        fire: async () => {},
      };
      const unregister = workers.register(config.tenantId, worker);
      detach = async () => {
        unregister();
        await local?.stop();
      };
      if (local) await local.start(workers.handlers);
      await execution.armSweep(config.tenantId);
      // Signing keys made before ES384 move to it at open, not at the next signing.
      void upgradeSigningKeys(ctx);
      return new TenantRuntime(
        ctx,
        envelope,
        worker,
        detach,
        workers.graceMs,
        harness,
        hooks.pods ? hostAuthority(ctx) : undefined
      );
    } catch (error) {
      await detach?.().catch(() => undefined);
      await harness?.stop().catch(() => undefined);
      await wired?.close().catch(() => undefined);
      await control?.close().catch(() => undefined);
      await hooks.reads?.close().catch(() => undefined);
      await store.close().catch(() => undefined);
      throw error;
    }
  }

  async fetch(request: Request, node: NodeBindings): Promise<Response> {
    return await tenantApi().fetch(request, { ...node, tenant: this.ctx });
  }


  authorize(
    sessionId: string,
    request: { url: string; serverName?: string; agentId?: string }
  ): Promise<AuthorizeResult> {
    return authorize(this.ctx, sessionId, request);
  }

  async summary(): Promise<TenantSummary> {
    const { store } = this.ctx;
    const counts = await store.tx((t) => t.counts());
    return {
      ready: !this.ctx.closing && !this.ctx.closed,
      runningSessions: counts.runningSessions,
      uncertainEffects: counts.uncertainEffects,
      harness: harnessStatusOf(this.ctx),
    };
  }

  drain(
    activeWork: "drain" | "cancel",
    timeoutMs = hostTuning().tenant.drainTimeoutMs
  ): Promise<void> {
    return drain(this.ctx, activeWork, timeoutMs);
  }

  /**
   * Aborts the advance of `sessionId` if it runs on this process. Cancel calls it after
   * committing `cancelled`; the control bus calls it for cancels made elsewhere.
   */
  abortLocal(sessionId: string): void {
    this.ctx.abortLocal(sessionId);
  }

  /**
   * The Durable Streams seam's status for Tenant status and readiness: S2 reachability, the
   * basin, its generation and the Tenant's relay (`streamsStatus` in `tenant/streams.ts`).
   */
  streamsStatus(): Promise<StreamsStatus> {
    return streamsStatus(this.ctx);
  }

  /** Adds a callback to the Tenant sweep. Returns a function that removes it. */
  onSweep(hook: () => Promise<void>): () => void {
    return this.ctx.onSweep(hook);
  }

  attachHarness(channel: HarnessChannel, peer: HarnessPeer): () => void {
    const detach = this.ctx.harness.attach(channel, peer);
    // A pod's engine that (re)connects asks for its sandbox's reconcile: after a drain (Agent
    // Substrate's eviction contract) the restored engine redials with its host token and no join,
    // and this is what lets the Runtime see the move (`drainedAt`, `agent.suspended` reason
    // `drain`) at once rather than at the next turn or idle timer.
    const sandboxId = peer.host?.sandboxId;
    if (sandboxId !== undefined)
      void this.ctx.store
        .tx((t) => t.signalSandbox(sandboxId, { kind: "reconcile" }))
        .catch((error: unknown) =>
          this.ctx.config.logger.warn("sandbox reconcile after connect failed", {
            sandboxId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    return detach;
  }

  harnessStatus(): HarnessStatus {
    return harnessStatusOf(this.ctx);
  }



  async close(): Promise<void> {
    const ctx = this.ctx;
    ctx.closing = true;
    // A shutdown abort: the advances leave their sessions to the next advance, unsettled.
    abortAll(ctx, "shutdown");
    const idleBy = Date.now() + this.closeGraceMs;
    // Every step runs even when one before it fails, so nothing is left running; the first
    // error is rethrown at the end.
    const steps: [name: string, run: () => unknown][] = [
      ["detach", () => this.detach()],
      ["mcp", () => ctx.mcp?.close()],
      ["session streams", () => endAllStreams(ctx.sessionStreams)],
      // Bounded: an advance that ignores its abort is abandoned; its lease lapses.
      ["idle", () => waitForIdle(ctx, Math.max(0, idleBy - Date.now()))],
      [
        "harness",
        async () => {
          ctx.harness.close();
          // Advances still running were abandoned at "idle": their runs are left behind too.
          await this.harness?.stop(Math.max(0, idleBy - Date.now()));
        },
      ],
      ["sandbox", () => ctx.sandbox.close()],
      [
        "streams",
        () => {
          ctx.closed = true;
          return closeStreams(ctx);
        },
      ],
      ["control", () => closeControl(ctx)],
      ["reads", () => ctx.reads?.close()],
      ["store", () => ctx.store.close()],
    ];
    let failure: { error: unknown } | undefined;
    for (const [step, run] of steps) {
      try {
        await run();
      } catch (error) {
        ctx.config.logger.warn("tenant close step failed", {
          step,
          message: error instanceof Error ? error.message : String(error),
        });
        failure ??= { error };
      }
    }
    if (failure) throw failure.error;
  }
}

/**
 * Moves the Tenant's signing keys to ES384 when its current or standby key is older
 * (`SigningKeys.ensure`, through the keys service). A Tenant with no keys gets none here; one
 * that fails is moved at its next signing.
 */
async function upgradeSigningKeys(ctx: TenantContext): Promise<void> {
  try {
    const live = await ctx.store.tx((t) => t.signingKeys(["standby", "current"]));
    if (live.some((row) => row.alg !== SIGNING_ALG)) await ctx.keys.ensureSigningKeys();
  } catch (error) {
    if (ctx.closing || ctx.closed) return;
    ctx.config.logger.warn("signing keys move to ES384 at the next signing instead", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Open a Tenant Runtime from an explicit `TenantConfig`. No listen().
 * Implements `OpenTenantRuntime`.
 */
export async function openTenantRuntime(
  config: TenantConfig,
  hooks: TenantOpenHooks
): Promise<TenantHandle> {
  return TenantRuntime.open(config, hooks);
}
