/**
 * The workspace feature: what core does with the Tenant's sandbox workspaces outside a
 * run. `ctx.sandbox` is a `WorkspacePort`: the sandbox tool route (`POST
 * /v1/sessions/:id/sandbox/:tool`), Tenant status, the Tenant sweep, a sandbox resource's deletion and a sandboxes reset.
 *
 * - **In process** (`localWorkspace`): the Tenant's own SandboxManager, which its in-process
 *   harness also runs sandbox tools with.
 * - **Remote** (`remoteWorkspace`): the harness that declared `workspace` in its `hello` holds
 *   the workspaces. `bash` becomes `sandbox.exec`, `read`/`grep`/`glob` `sandbox.read`,
 *   `write`/`edit` `sandbox.write`; a request is aborted when its HTTP client leaves. With no
 *   such harness connected a tool call is `503 request_rejected`. The sweep asks the harness to
 *   stop idle workspaces and list them (`sandbox.sweep`), decides which owners are gone, and
 *   removes theirs (`sandbox.remove`); it also keeps the `sandboxes` table in step with the
 *   list.
 * - **Computers**: a pod Agent's workspace when the Tenant's pod Agents are computers,
 *   through a SandboxManager on the computer backend (`sandbox/computer.ts`).
 * - **Pod sandboxes** (`withPodWorkspaces`): a session attached to a pod sandbox has its
 *   workspace in the pod, served by the sandbox's engine (its host connection). Its tool calls
 *   and disk operations go there whatever serves the other workspaces; with the pod stopped or
 *   starting they are `409 sandbox_unavailable`.
 */
import { HarnessApiError, type CoreMethod, type HostedSandbox } from "@nylorun/core/harness-api";
import type { SandboxManifest, SandboxToolName } from "@nylorun/core/define";
import type { SandboxManager, SandboxSessionRef } from "../sandbox/manager.js";
import { fromWireAnswer, toWireOp, type DiskOp } from "../sandbox/disk-fs.js";
import { DEFAULT_SANDBOX_IMAGE } from "../sandbox/policy.js";
import type { SandboxSelectionReport } from "../sandbox/select.js";
import type { SandboxToolOutcome } from "../shared/sandbox/tools.js";
import type { SessionStore } from "../store/types.js";
import { fail } from "../tenant/http.js";
import type { Logger } from "../tenant/types.js";
import { NoSandboxHarness, type HarnessApiServer } from "./server.js";

/** The sandbox selection, as `GET /v1/tenant/sandbox` and Tenant status report it. */
export type WorkspaceReport = SandboxSelectionReport & { readonly defaultImage: string };

type Exists = (id: string) => boolean | Promise<boolean>;

export interface WorkspacePort {
  /** Runs one sandbox tool in the workspace of `session`. */
  run(
    session: SandboxSessionRef,
    sandbox: SandboxManifest | undefined,
    toolName: SandboxToolName,
    input: unknown,
    signal: AbortSignal
  ): Promise<SandboxToolOutcome>;
  /** One operation on the disk of the workspace of `session`. */
  disk(
    session: SandboxSessionRef,
    sandbox: SandboxManifest | undefined,
    op: DiskOp,
    signal: AbortSignal
  ): ReturnType<SandboxManager["disk"]>;
  report(): Promise<WorkspaceReport>;
  /** One Tenant sweep pass: stop idle workspaces, remove those whose owner is gone. */
  sweep(options: { now?: number; sessionExists: Exists; sandboxExists: Exists }): Promise<void>;
  /** Deletes sandbox resource `environmentId`'s workspace (the resource was deleted). */
  removeSandbox(environmentId: string): Promise<void>;
  /** Deletes every workspace with its files (a sandboxes reset). */
  removeAll(): Promise<void>;
  close(): Promise<void>;
}

/** The Tenant's own SandboxManager. */
export function localWorkspace(manager: SandboxManager): WorkspacePort {
  return {
    run: (session, sandbox, toolName, input, signal) =>
      manager.run(session, sandbox, toolName, input, signal),
    disk: (session, sandbox, op, signal) => manager.disk(session, sandbox, op, signal),
    report: () => manager.report(),
    sweep: (options) => manager.sweep(options),
    removeSandbox: (environmentId) => manager.removeSandbox(environmentId),
    removeAll: () => manager.reconcile(() => false, () => false),
    close: () => manager.close(),
  };
}

const METHODS: Readonly<Record<SandboxToolName, CoreMethod>> = {
  bash: "sandbox.exec",
  read: "sandbox.read",
  grep: "sandbox.read",
  glob: "sandbox.read",
  write: "sandbox.write",
  edit: "sandbox.write",
};

export interface RemoteWorkspaceOptions {
  readonly server: HarnessApiServer;
  readonly store: SessionStore;
  readonly logger: Logger;
  /** The pod sandbox whose host serves these workspaces. */
  readonly pod?: string;
  /** With `pod`: the oldest host epoch that may serve them (`SandboxSessionRef.hostEpoch`). */
  readonly minEpoch?: number;
}

function sessionOf(session: SandboxSessionRef) {
  return {
    ownerId: session.id,
    ...(session.environmentId === undefined ? {} : { environmentId: session.environmentId }),
    activeTurnId: session.activeTurnId,
  };
}

/** The workspaces of the harness that serves them. */
export function remoteWorkspace(options: RemoteWorkspaceOptions): WorkspacePort {
  const { store } = options;
  const target =
    options.pod === undefined
      ? undefined
      : { pod: options.pod, ...(options.minEpoch === undefined ? {} : { minEpoch: options.minEpoch }) };
  const unavailable = (error: NoSandboxHarness): never =>
    error.pod === undefined
      ? fail(503, error.message, { code: "request_rejected" })
      : fail(409, error.message, { code: "sandbox_unavailable" });
  /** The harness's answer, or `undefined` when none serves workspaces. */
  const ask = async <M extends CoreMethod>(
    method: M,
    params: Parameters<HarnessApiServer["workspace"]>[1] & object,
    signal?: AbortSignal
  ) => {
    try {
      return await options.server.workspace(method, params as never, signal);
    } catch (error) {
      if (error instanceof NoSandboxHarness) return undefined;
      throw error;
    }
  };
  const sweep = async (sessionExists: Exists, sandboxExists: Exists, now?: number) => {
    const answer = await ask("sandbox.sweep", now === undefined ? {} : { now });
    if (!answer) return;
    const { sandboxes: workspaces } = answer as { sandboxes: HostedSandbox[] };
    const gone: string[] = [];
    for (const record of workspaces) {
      const kept =
        record.environmentId === undefined
          ? await sessionExists(record.sessionId)
          : await sandboxExists(record.environmentId);
      if (!kept) gone.push(record.key);
    }
    if (gone.length > 0) await ask("sandbox.remove", { keys: gone });
    // The `sandboxes` table follows the harness: what it no longer runs is stopped, what it
    // removed is gone.
    const listed = new Map(workspaces.map((record) => [record.key, record]));
    await store.tx(async (t) => {
      for (const row of await t.listSandboxes<HostedSandbox>()) {
        const record = listed.get(row.key);
        if (!record || gone.includes(row.key)) await t.delete("sandboxes", row.key);
        else if (record.state !== row.state) await t.put("sandboxes", row.key, { ...row, state: record.state });
      }
    });
  };
  return {
    async run(session, sandbox, toolName, input, signal) {
      try {
        return (await options.server.workspace(
          METHODS[toolName],
          {
            session: sessionOf(session),
            spec: sandbox ?? {},
            tool: toolName,
            input: input ?? {},
          },
          signal,
          target
        )) as unknown as SandboxToolOutcome;
      } catch (error) {
        if (error instanceof NoSandboxHarness) return unavailable(error);
        if (error instanceof HarnessApiError && error.code === "unavailable" && !signal.aborted)
          return fail(503, `The harness serving sandboxes went away: ${error.message}`, {
            code: "request_rejected",
          });
        throw error;
      }
    },
    async disk(session, sandbox, op, signal) {
      try {
        const answer = (await options.server.workspace(
          "list" in op || "read" in op ? "sandbox.read" : "sandbox.write",
          { session: sessionOf(session), spec: sandbox ?? {}, disk: toWireOp(op) as never },
          signal,
          target
        )) as Record<string, unknown>;
        return answer.kind === "failed"
          ? { kind: "failed", code: String(answer.code), message: String(answer.message) }
          : fromWireAnswer(answer);
      } catch (error) {
        if (error instanceof NoSandboxHarness) return unavailable(error);
        throw error;
      }
    },
    async report() {
      const answer = await ask("sandbox.report", {}).catch(() => undefined);
      if (answer) return answer as unknown as WorkspaceReport;
      return {
        preference: "auto",
        backend: null,
        isolation: null,
        reason: "No harness serving workspaces is connected",
        probes: [],
        defaultImage: DEFAULT_SANDBOX_IMAGE,
      };
    },
    sweep: (pass) => sweep(pass.sessionExists, pass.sandboxExists, pass.now),
    async removeSandbox(environmentId) {
      // With no harness connected, the next sweep removes it: its resource is gone.
      await ask("sandbox.remove", { environmentIds: [environmentId] });
      await store.tx(async (t) => {
        for (const row of await t.listSandboxes<HostedSandbox>())
          if (row.environmentId === environmentId) await t.delete("sandboxes", row.key);
      });
    },
    async removeAll() {
      await ask("sandbox.remove", { all: true });
    },
    async close() {},
  };
}

/**
 * Routes the workspaces of sessions attached to a pod sandbox to that sandbox's engine;
 * everything else goes to `base`. `podOf` says whether a sandbox resource is a pod sandbox.
 */
export function withPodWorkspaces(
  base: WorkspacePort,
  options: Omit<RemoteWorkspaceOptions, "pod"> & {
    readonly isPod: (environmentId: string) => Promise<boolean>;
    /**
     * Computers: a pod Agent's workspace, reached through the sandbox gateway rather
     * than a pod's host connection.
     */
    readonly computer?: (environmentId: string) => WorkspacePort;
  }
): WorkspacePort {
  const routed = async (session: SandboxSessionRef): Promise<WorkspacePort> =>
    session.environmentId !== undefined && (await options.isPod(session.environmentId))
      ? options.computer
        ? options.computer(session.environmentId)
        : remoteWorkspace({
          ...options,
          pod: session.environmentId,
          ...(session.hostEpoch === undefined ? {} : { minEpoch: session.hostEpoch }),
        })
      : base;
  return {
    ...base,
    run: async (session, sandbox, toolName, input, signal) =>
      (await routed(session)).run(session, sandbox, toolName, input, signal),
    disk: async (session, sandbox, op, signal) =>
      (await routed(session)).disk(session, sandbox, op, signal),
  };
}
