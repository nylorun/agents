/**
 * The Tenant's own harness: `@nylorun/harness/api` in this process, attached to the
 * Tenant's Harness API server over a memory channel, with the Tenant's model gate, MCP pool
 * and SandboxManager as its executors. It uses the same seams and gates as a remote one
 * (protocol 15): every model call goes through the Model Gate, every MCP server opens through
 * the Tool Gate, and skill bytes come over `definition.file`. `json` sends every frame through
 * JSON and validates it, as a socket will (tests).
 *
 * `startLoopbackHarness` (tests, `harness: "ws"`) runs a harness service in this process instead:
 * over a WebSocket to a Harness API listener on 127.0.0.1, with its own MCP pool and
 * SandboxManager and no store, as `--service harness` runs one.
 */
import { randomBytes } from "node:crypto";
import { DEFAULT_HARNESS, memoryChannels, type MemoryPortsOptions } from "@nylorun/core/harness-api";
import { sandboxToolLimitsOf } from "@nylorun/harness";
import { createHarness, type HarnessRun } from "@nylorun/harness/api";
import type { ModelRoute } from "../harness/calls.js";
import { harnessExecutors } from "../harness/executors.js";
import { engineOptionsOf, startHarnessService } from "../harness/service.js";
import type { McpPool } from "../shared/mcp/pool.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { SandboxBackend } from "../shared/sandbox/types.js";
import type { TenantContext } from "../tenant/context.js";
import { startHarnessListener } from "./ws-server.js";
import { hostTuning } from "../tuning.js";

/** Where the Tenant's model calls go. */
export function modelRouteOf(ctx: TenantContext): ModelRoute {
  return {
    tenantId: ctx.config.tenantId,
    modelGate: ctx.modelGate,
  };
}

export interface InProcessHarness {
  /** Aborts its runs with `shutdown`, waits for them at most `waitMs`, and detaches. */
  stop(waitMs?: number): Promise<void>;
}

export async function startInProcessHarness(
  ctx: TenantContext,
  tools: {
    mcp: McpPool;
    sandbox: SandboxManager;
    /** The manager of a computer's run (`routing.sandbox.computer`), on a Runtime whose pods are computers. */
    computer?: (environmentId: string) => SandboxManager;
  },
  options: MemoryPortsOptions = {}
): Promise<InProcessHarness> {
  const channels = memoryChannels(options);
  const detach = ctx.harness.attach(channels.core, { name: "in-process" });
  // Our engine's settings from the Host tuning (`engine`), and one configuration of the sandbox
  // tools: what our engine's schemas name, and what runs them.
  const engine = engineOptionsOf(hostTuning().engine);
  const sandboxTools = sandboxToolLimitsOf(engine.sandboxTools);
  const harness = createHarness({
    ...engine,
    channel: channels.harness,
    executors: harnessExecutors({
      model: modelRouteOf(ctx),
      toolGate: ctx.toolGate,
      mcp: tools.mcp,
      sandbox: () => tools.sandbox,
      ...(tools.computer
        ? {
            computer: (run: HarnessRun) => {
              const environmentId = run.start.routing.sandbox?.environmentId;
              if (environmentId === undefined) throw new Error("A computer's run names its Environment");
              return tools.computer!(environmentId);
            },
          }
        : {}),
      sandboxTools,
    }),
    sandboxTools,
    logger: ctx.config.logger,
    // Our harness: its hello names our harness id.
    name: DEFAULT_HARNESS,
  });
  await harness.start();
  return {
    async stop(waitMs) {
      await harness.stop(waitMs);
      channels.harness.close("stopped");
      detach();
    },
  };
}

/**
 * A harness service over a loopback WebSocket (tests): what `--service harness` runs, in this
 * process. Its workspaces live under the Tenant's `sandboxes` directory, and its MCP servers
 * open through the Tenant's Tool Gate.
 */
export async function startLoopbackHarness(
  ctx: TenantContext,
  options: { sandboxBackends?: readonly SandboxBackend[] } = {}
): Promise<InProcessHarness> {
  const token = randomBytes(32).toString("hex");
  const listener = await startHarnessListener({
    host: "127.0.0.1",
    port: 0,
    allowedHosts: [],
    token,
    attach: async () => (ctx.closed ? undefined : (channel, peer) => ctx.harness.attach(channel, peer)),
    logger: ctx.config.logger,
  });
  const route = modelRouteOf(ctx);
  const service = startHarnessService({
    url: listener.url,
    token,
    paths: { sandboxes: ctx.config.paths.sandboxes },
    modelGate: route.modelGate,
    toolGate: ctx.toolGate,
    ...(options.sandboxBackends ? { sandboxBackends: options.sandboxBackends } : {}),
    logger: quietLogger(ctx),
    ephemeral: ctx.config.mode === "ephemeral",
    backoff: hostTuning().harnessApi.loopbackBackoff,
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      service.client.ready,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The loopback harness did not connect")),
          hostTuning().harnessApi.loopbackConnectTimeoutMs,
        );
      }),
    ]);
  } catch (error) {
    await service.stop(0);
    await listener.close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return {
    async stop(waitMs) {
      await service.stop(waitMs);
      await listener.close();
    },
  };
}

/** The Tenant's logger, which never throws: a harness may log after the Tenant's log is gone. */
function quietLogger(ctx: TenantContext) {
  const quiet =
    (level: "info" | "warn") =>
    (message: string, fields?: Record<string, unknown>) => {
      try {
        ctx.config.logger[level](message, fields);
      } catch {
        /* nowhere to log */
      }
    };
  return { info: quiet("info"), warn: quiet("warn") };
}
