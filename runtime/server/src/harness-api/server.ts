/**
 * The Harness API's server, one per Tenant. Harnesses attach a channel each and
 * keep `lease` requests waiting; an advance that took a session's lease *offers* its segment
 * (`offer`), and the first waiting harness takes it as a run. Offers are served in order; one
 * no harness takes within `offerWaitMs` ends `unavailable`.
 *
 * A run is bound to the connection that leased it: any other gets `run_not_held`. Core's abort
 * of the advance reaches the harness as `cancel` with the abort's reason. The run ends with an
 * output (answered once core has settled it, with the transcript's new cursor), a release, or
 * the connection's loss (`connection.lost`).
 *
 * A harness readies the session's MCP servers itself and records what it found
 * (`session.mcp`), and a harness that declared `workspace` in `hello` serves the Tenant's
 * workspaces (`workspace`, the `workspace.*` requests). A harness claims `sandbox.*` events
 * only for a run it holds (its session, or the session owning the run's sandbox) or a session a
 * workspace request it is serving acts for; a `sandbox.state` claim's record becomes the
 * workspace's row in the `sandboxes` table.
 *
 * Protocol 15: a harness reads and writes its run's session's artifacts over the artifact seam
 * (`artifact.read`, `artifact.write`, `./artifacts.ts`); a run's open uploads end with it.
 *
 * A pod sandbox's engine connects as that sandbox's *host* (`HarnessPeer.host`, from its
 * host token): it leases only runs whose session is attached to its sandbox (`RunOffer.pod`),
 * serves only that sandbox's workspace (`workspace(..., { pod })`), and claims events only for
 * those. Every other connection (the harness container, the in-process harness) never leases a
 * pod sandbox's run and never serves its workspace. A connection whose host epoch is older than
 * the sandbox's (`revokeHost`: a new join, a stop, a loss) is closed; its runs end as
 * `connection.lost`.
 */
import { currentComputerUrl, openComputer } from "../sandbox/computer.js";
import { HttpError } from "../tenant/http.js";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_HARNESS,
  HARNESS_API_VERSION,
  HARNESS_CLAIMS,
  isHarnessId,
  HarnessApiError,
  type CoreMethod,
  type EffectIntent,
  type HarnessChannel,
  type HarnessClaim,
  type OutputMethod,
  type ParamsOf,
  type ReleaseReason,
  type ResultOf,
  type RunGrant,
  type TurnOutput,
  type TurnStart,
  type WorkspaceRecord,
} from "@nylorun/core/harness-api";
import { definitionFilesOf, limitExceededMessage, type EventWriter } from "@nylorun/core/contracts";
import { isOwnershipLost } from "../store/ownership.js";
import { harnessOf, ownedSession, type Lease, type Session, type TenantContext } from "../tenant/context.js";
import {
  fitSnapshot,
  isSnapshot,
  mcpDiscovered,
  type McpDiagnostic,
  type McpSnapshot,
} from "../mcp/snapshot.js";
import { readRuntimeLimits } from "../tenant/runtime-limits.js";
import { sandboxWorkspaceKey, workspacePrefix } from "../sandbox/records.js";
import type { RunOf } from "../tenant/run-grants.js";
import { abortKind } from "../tenant/worker.js";
import { BlobRangeError } from "../blob/index.js";
import { openDefinitionFile, readDefinitionFile } from "../tenant/definition-files.js";
import { recordIntent, recordOutcome } from "./record.js";
import { runtimeServerTurnOf, turnMcpOf } from "./start.js";
import { createArtifactSeam, type ArtifactScope } from "./artifacts.js";
import { RecordEntryTooLargeError } from "../record/index.js";
import { redactTokens } from "./redact.js";
import { beat, renewEveryMs, tokenOf } from "./renew.js";
import { hostTuning } from "../tuning.js";
import { passStartCheck } from "../tenant/agent-versions.js";

/** Who is on the other end of a connection. */
export interface HarnessPeer {
  /** For logs. */
  readonly name: string;
  /**
   * The harness id its credential is for: `nylorun` for the harness token, a custom
   * harness's id for its own token. Its `hello` must name it. Absent for an in-process
   * harness, which may name any id; a pod's host is checked against its Environment's harness.
   */
  readonly harness?: string;
  /** A pod sandbox's engine: the sandbox it hosts, at the host epoch of its token. */
  readonly host?: { readonly sandboxId: string; readonly epoch: number };
}

/** A segment an advance offers to a harness. */
export interface RunOffer {
  readonly lease: Lease;
  readonly start: TurnStart;
  /** The advance's controller: its abort is the run's `cancel`. */
  readonly controller: AbortController;
  /** The transcript core folded at `start.transcript.cursor`, for `transcript.read`. */
  readonly transcript: readonly unknown[];
  /** What the run token names, for its re-mint on renewal. */
  readonly run: RunOf;
  /** Called when a harness takes the run. */
  readonly onTaken?: () => void;
  /**
   * The pod sandbox whose engine runs it: only that sandbox's host takes it. Absent,
   * only a harness that hosts no sandbox does.
   */
  readonly pod?: string;
  /** The session's harness: only a connection that said this id takes it. Default ours. */
  readonly harness?: string;
  /** How long to wait for a harness to take it. Default the server's `offerWaitMs`. */
  readonly waitMs?: number;
}

/** How a run ended. An output waits for `reply` (or `refuse`) before the harness hears back. */
export type RunEnd =
  | {
      readonly kind: "output";
      readonly method: OutputMethod;
      readonly output: TurnOutput;
      reply(answer: { cursor?: number }): void;
      refuse(error: unknown): void;
    }
  | { readonly kind: "released"; readonly reason: ReleaseReason }
  /** Core's controller aborted before any harness took the run. */
  | { readonly kind: "aborted" }
  /** No harness took the run within `offerWaitMs`. */
  | { readonly kind: "unavailable" };

export interface HarnessApiServer {
  /** Serves a harness's channel until it closes. Returns a function that detaches it. */
  attach(channel: HarnessChannel, peer: HarnessPeer): () => void;
  offer(offer: RunOffer): Promise<RunEnd>;
  /**
   * Sends a `workspace.*` request to a harness that serves workspaces: with `pod`, the host of
   * that pod sandbox (with `minEpoch`, one that joined at that host epoch or later, so a pod's
   * new volume is never written through its old host); otherwise one that hosts no sandbox.
   * Throws `NoWorkspaceHarness` when none is attached.
   */
  workspace<M extends CoreMethod>(
    method: M,
    params: ParamsOf<M>,
    signal?: AbortSignal,
    target?: { readonly pod?: string; readonly minEpoch?: number }
  ): Promise<ResultOf<M>>;
  /**
   * Pod sandbox `sandboxId`'s host epoch moved to `epoch`: connections hosting it at an
   * older epoch are closed.
   */
  revokeHost(sandboxId: string, epoch: number): void;
  /**
   * Whether a host of pod sandbox `sandboxId` is connected: with `minEpoch`, one that joined at
   * that host epoch or later. A restore or a lost volume moves the epoch before the old host's
   * connection is closed (`host.revoked` is delivered after the commit), so a caller that writes
   * the new volume passes the Environment's epoch.
   */
  hosting(sandboxId: string, minEpoch?: number): boolean;
  /** Harnesses attached now, and whether one serves workspaces. */
  status(): HarnessStatus;
  /** Harnesses attached now. */
  readonly connected: number;
  close(): void;
}

/** The Harness API's state, for Tenant status and `/ready`. */
export interface HarnessStatus {
  readonly connected: number;
  readonly workspace: boolean;
}

/** No attached harness serves workspaces (or, with `pod`, that pod sandbox's). */
export class NoWorkspaceHarness extends Error {
  override readonly name = "NoWorkspaceHarness";
  constructor(readonly pod?: string) {
    super(
      pod === undefined
        ? "No harness serving workspaces is connected"
        : `Sandbox ${pod} has no pod connected: it is stopped or starting`
    );
  }
}

interface Connection {
  readonly channel: HarnessChannel;
  readonly peer: HarnessPeer;
  /** The pod sandbox it hosts, if any. */
  readonly host?: { readonly sandboxId: string; readonly epoch: number };
  /** The harness id its `hello` named; undefined until then, when it takes no run. */
  harness?: string;
  /** Declared `workspace` in its `hello`. */
  workspace: boolean;
  /** Sessions its workspace requests in flight act for, with how many each. */
  readonly claims: Map<string, number>;
  /** `workspace.sweep` and `workspace.remove` requests in flight: they may stop any workspace. */
  sweeping: number;
}

interface Waiting {
  readonly connection: Connection;
  resolve(answer: { run: RunGrant; input: TurnStart }): void;
}

interface Run {
  grant: RunGrant;
  readonly offer: RunOffer;
  connection?: Connection;
  ended?: true;
  /** Outputs received, by method: a repeated one gets the same answer. */
  readonly outputs: Map<string, Promise<{ cursor?: number }>>;
  end(end: RunEnd): void;
}

/** What our harness said in `hello` before harness ids: refused, with the new id. */
const LEGACY_NAME = "@nylorun/harness";

const OUTPUTS: readonly string[] = [
  "turn.completed",
  "turn.paused",
  "turn.waiting",
  "turn.failed",
  "checkpoint",
];

export interface HarnessApiServerOptions {
  /** How long an offered run waits for a harness. Default `harnessApi.offerWaitMs` (Host tuning). */
  offerWaitMs?: number;
  /** The sandbox backend preference a harness that serves workspaces selects with. */
  sandboxPreference?: string;
}

export function createHarnessApiServer(
  ctx: TenantContext,
  options: HarnessApiServerOptions = {}
): HarnessApiServer {
  const offerWaitMs = options.offerWaitMs ?? hostTuning().harnessApi.offerWaitMs;
  const connections = new Set<Connection>();
  const waiting: Waiting[] = [];
  const queued: Run[] = [];
  const runs = new Map<string, Run>();
  const artifacts = createArtifactSeam(ctx);
  let closed = false;

  /**
   * A harness may take a run of its own harness id: a pod sandbox's host its sandbox's
   * runs, any other the rest.
   */
  const takes = (connection: Connection, run: Run) =>
    connection.harness === (run.offer.harness ?? DEFAULT_HARNESS) && connection.host?.sandboxId === run.offer.pod;

  /** Hands queued runs to waiting harnesses that may take them, in order. */
  const match = () => {
    for (let i = 0; i < queued.length; ) {
      const run = queued[i]!;
      const at = waiting.findIndex((entry) => takes(entry.connection, run));
      if (at < 0) {
        i += 1;
        continue;
      }
      queued.splice(i, 1);
      const lease = waiting.splice(at, 1)[0]!;
      run.connection = lease.connection;
      // The run token the advance holds now: the gate calls of this run present it.
      run.grant = { ...run.grant, ...tokenOf(ctx, run.offer.lease) };
      runs.set(run.grant.runId, run);
      lease.resolve({ run: run.grant, input: run.offer.start });
      run.offer.onTaken?.();
    }
  };

  const held = (connection: Connection, runId: string, output?: string): Run => {
    const run = runs.get(runId);
    if (!run || run.connection !== connection || (run.ended && !(output && run.outputs.has(output))))
      throw new HarnessApiError("run_not_held", `Run ${runId} is not held by this harness`);
    return run;
  };

  /** What a harness reports is its claim: its harness id and, in a run, the run. */
  const writerOf = (connection: Connection, runId?: string): EventWriter => ({
    source: { kind: "harness", id: connection.harness ?? connection.peer.name },
    evidence: "claimed",
    ...(runId === undefined ? {} : { runId }),
  });

  /** What the artifact seam serves a run: its session and turn, its limits, its signal. */
  const artifactScope = (run: Run): ArtifactScope => ({
    runId: run.grant.runId,
    sessionId: run.grant.sessionId,
    turnId: run.grant.turnId,
    limits: run.offer.start.limits,
    runSignal: run.offer.controller.signal,
  });

  const scope = (run: Run) => ({
    ctx,
    lease: run.offer.lease,
    signal: run.offer.controller.signal,
    ...(run.connection ? { writer: writerOf(run.connection, run.grant.runId) } : {}),
  });

  const serve = (connection: Connection) =>
    async (method: string, params: unknown, signal: AbortSignal): Promise<unknown> => {
      const p = params as Record<string, unknown>;
      if (method === "hello") {
        const { api, name, features } = p as ParamsOf<"hello">;
        // There is one supported version.
        if (api !== HARNESS_API_VERSION)
          throw new HarnessApiError(
            "invalid",
            `unsupported Harness API version ${api}: this Runtime speaks ${HARNESS_API_VERSION}`
          );
        connection.harness = await harnessIdOf(connection, name);
        connection.workspace = features.workspace !== undefined;
        return {
          api: HARNESS_API_VERSION,
          tenantId: ctx.config.tenantId,
          // A pod's engine runs its sandbox's backend, whatever the Tenant's preference.
          sandbox: { backend: connection.host ? null : (options.sandboxPreference ?? null) },
          renewEveryMs: renewEveryMs(ctx),
        };
      }
      // Our harness asks the Host's own Tenant which hosted Tenants to connect to as well.
      if (method === "tenants")
        return {
          tenants:
            connection.harness === DEFAULT_HARNESS && !connection.host ? [...(ctx.config.hostedTenantIds?.() ?? [])] : [],
        };
      if (method === "event") return claim(connection, p as ParamsOf<"event">);
      if (method === "lease" && connection.harness === undefined)
        throw new HarnessApiError("invalid", "Say hello first: a harness leases runs of the id it names");
      if (method === "lease")
        return new Promise((resolve, reject) => {
          const entry: Waiting = { connection, resolve };
          waiting.push(entry);
          signal.addEventListener("abort", () => {
            const index = waiting.indexOf(entry);
            if (index >= 0) waiting.splice(index, 1);
            reject(signal.reason);
          });
          match();
        });
      if (OUTPUTS.includes(method)) {
        const run = held(connection, String(p.runId), method);
        if (connection.harness !== DEFAULT_HARNESS) checkCustomOutput(run, method, p);
        return output(run, method, p);
      }
      const run = held(connection, String(p.runId));
      switch (method) {
        case "lease.renew":
          return beat(ctx, run.offer.lease, run.offer.controller, run.offer.run, () => !run.ended);
        case "lease.release":
          run.end({ kind: "released", reason: p.reason as ReleaseReason });
          return {};
        case "effect.intent": {
          const { effect, requestHash } = p as ParamsOf<"effect.intent">;
          if (effect.sessionId !== run.grant.sessionId || effect.turnId !== run.grant.turnId)
            throw new HarnessApiError("invalid", "The effect is not of this run's turn");
          return recordIntent(scope(run), effect as EffectIntent, requestHash);
        }
        case "effect.outcome": {
          const { effectId, ...result } = p as ParamsOf<"effect.outcome">;
          return recordOutcome(
            scope(run),
            effectId,
            "error" in result ? { error: result.error } : { value: result.value }
          );
        }
        case "transcript.read":
          return { cursor: run.offer.start.transcript.cursor, entries: [...run.offer.transcript] };
        case "session.mcp":
          return recordMcp(run, p as ParamsOf<"session.mcp">);
        case "definition.file":
          return definitionFile(run, p as ParamsOf<"definition.file">, signal);
        case "computer.open": {
          // Only the computer of the run's own session.
          const { environmentId } = p as ParamsOf<"computer.open">;
          const sandbox = run.offer.start.routing.sandbox;
          if (sandbox?.computer !== true || sandbox.environmentId !== environmentId)
            throw new HarnessApiError("invalid", "This run has no such computer");
          try {
            return await openComputer(ctx, environmentId, signal);
          } catch (error) {
            if (error instanceof HttpError)
              throw new HarnessApiError(error.status === 409 || error.status === 503 ? "unavailable" : "invalid", error.message);
            throw error;
          }
        }
        case "computer.current": {
          const { environmentId } = p as ParamsOf<"computer.current">;
          const sandbox = run.offer.start.routing.sandbox;
          if (sandbox?.computer !== true || sandbox.environmentId !== environmentId)
            throw new HarnessApiError("invalid", "This run has no such computer");
          try {
            return { url: await currentComputerUrl(ctx, environmentId) };
          } catch (error) {
            if (error instanceof HttpError) throw new HarnessApiError(error.status === 409 ? "unavailable" : "invalid", error.message);
            throw error;
          }
        }
        case "artifact.read":
          return artifacts.read(artifactScope(run), p as ParamsOf<"artifact.read">, signal);
        case "artifact.write":
          return artifacts.write(artifactScope(run), p as ParamsOf<"artifact.write">, signal);
        default:
          throw new HarnessApiError("invalid", `Unknown request ${method}`);
      }
    };

  /**
   * The harness id a `hello` names: a harness id, and the one the connection's credential
   * is for. A pod's host must be its Environment's harness, so an image that is not the harness
   * its recipe names never takes the Environment's runs.
   */
  const harnessIdOf = async (connection: Connection, name: string): Promise<string> => {
    if (!isHarnessId(name))
      throw new HarnessApiError(
        "invalid",
        name === LEGACY_NAME
          ? `A harness names its harness id in hello: ours is ${DEFAULT_HARNESS}. Update the harness image (it said ${LEGACY_NAME}).`
          : `hello.name ${JSON.stringify(name)} is not a harness id: lowercase letters, digits and dashes, starting with a letter`
      );
    const bound = connection.peer.harness;
    if (bound !== undefined && bound !== name)
      throw new HarnessApiError("invalid", `This credential is for the ${bound} harness, not ${name}`);
    if (connection.host) {
      const environment = await ctx.store.tx((t) => t.environment(connection.host!.sandboxId));
      const expected = environment?.applied.harness ?? DEFAULT_HARNESS;
      if (expected !== name)
        throw new HarnessApiError(
          "invalid",
          `Environment ${connection.host.sandboxId} runs the ${expected} harness, and this pod says ${name}`
        );
      // Its pod started on the version it switched to, setup done: the start check passed.
      if (environment?.startCheck) await passStartCheck(ctx, connection.host.sandboxId, connection.host.epoch);
    }
    return name;
  };

  /**
   * A `sandbox.*` event the harness claims: for a run it holds (the run's session, or the
   * session owning its sandbox), or a session one of its workspace requests acts for. A
   * `sandbox.state` record becomes the workspace's `sandboxes` row. Claims are best effort, as
   * the events of core's own SandboxManager are: a session gone since is skipped. One past the
   * Tenant's `recordEntryBytes` is refused (`limit_exceeded`).
   */
  const claim = async (connection: Connection, event: ParamsOf<"event">): Promise<Record<string, never>> => {
    if (!HARNESS_CLAIMS.includes(event.type as HarnessClaim))
      throw new HarnessApiError("invalid", `A harness may not claim ${event.type}`);
    let allowed = connection.sweeping > 0 || connection.claims.has(event.sessionId);
    if (event.runId !== undefined) {
      const run = held(connection, event.runId);
      allowed ||=
        event.sessionId === run.grant.sessionId || event.sessionId === run.offer.start.routing.sandbox?.ownerId;
    }
    if (!allowed) throw new HarnessApiError("run_not_held", `This harness may not claim events of ${event.sessionId}`);
    const record = event.record;
    if (
      record &&
      (event.type !== "environment.state" ||
        record.sessionId !== event.sessionId ||
        !record.key.startsWith(workspacePrefix(ctx.config.tenantId)) ||
        (connection.host !== undefined &&
          record.key !== sandboxWorkspaceKey(ctx.config.tenantId, connection.host.sandboxId)))
    )
      throw new HarnessApiError("invalid", "The workspace record is not this session's");
    try {
      await ctx.store.tx(async (t) => {
        if (record) await t.put("sandboxes", record.key, record satisfies WorkspaceRecord);
        await t.event(
          event.sessionId,
          event.turnId,
          event.type,
          redactTokens(event.payload) as never,
          writerOf(connection, event.runId)
        );
      });
    } catch (error) {
      // Past the record entry limit is the harness's to hear (`limit_exceeded`), not a lost claim.
      if (error instanceof RecordEntryTooLargeError) throw error;
      ctx.config.logger.warn("harness event claim not recorded", {
        sessionId: event.sessionId,
        type: event.type,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return {};
  };

  /**
   * What a harness found readying the run's MCP servers: the first snapshot recorded for the
   * session wins, pinned as it is within the Tenant's Runtime limit `mcpSnapshotBytes` (a server
   * past it is left out, with a diagnostic: `fitSnapshot`), with `mcp.discovered` in its log.
   * A later snapshot adds only servers the session's lacks (servers that failed at its first
   * discovery and answer now, `prepareMcp`), within the limit, with `mcp.discovered` naming them
   * (`rejoined`). Diagnostics replace those of the same server. Answers the session's facts as the
   * run's turn sees them (protocol 15).
   */
  const recordMcp = async (run: Run, params: ParamsOf<"session.mcp">) => {
    const snapshot = params.snapshot as McpSnapshot | undefined;
    if (snapshot !== undefined && !isSnapshot(snapshot))
      throw new HarnessApiError("invalid", "The MCP snapshot is malformed");
    return ctx.store.tx(async (t) => {
      const { lease } = run.offer;
      const current = await ownedSession(t, lease, lease.sessionId);
      let diagnostics = params.diagnostics as McpDiagnostic[];
      if (snapshot && !current.mcpSnapshot) {
        const fitted = fitSnapshot(snapshot, diagnostics, (await readRuntimeLimits(t)).mcpSnapshotBytes);
        diagnostics = fitted.diagnostics;
        current.mcpSnapshot = fitted.snapshot;
        current.mcpDiagnostics = diagnostics;
        await t.put("sessions", current.id, current);
        await t.event(
          current.id,
          run.grant.turnId,
          "mcp.discovered",
          mcpDiscovered(current.mcpSnapshot, diagnostics, current.manifest),
          run.connection ? writerOf(run.connection, run.grant.runId) : undefined
        );
      } else {
        const key = (agentId: string | undefined, name: string) => JSON.stringify([agentId ?? null, name]);
        // Servers the session's snapshot lacks, which answered now: they join it.
        let added = new Set<string>();
        if (snapshot && current.mcpSnapshot) {
          const pinned = current.mcpSnapshot.servers;
          const has = new Set(pinned.map((server) => key(server.agentId, server.name)));
          const fresh = snapshot.servers.filter((server) => !has.has(key(server.agentId, server.name)));
          if (fresh.length > 0) {
            const fitted = fitSnapshot(
              { ...current.mcpSnapshot, servers: [...pinned, ...fresh] },
              diagnostics,
              (await readRuntimeLimits(t)).mcpSnapshotBytes,
              pinned.length
            );
            diagnostics = fitted.diagnostics;
            current.mcpSnapshot = fitted.snapshot;
            added = new Set(fitted.snapshot.servers.slice(pinned.length).map((server) => key(server.agentId, server.name)));
          }
        }
        if (diagnostics.length > 0) {
          const prior = [...(current.mcpDiagnostics ?? [])];
          for (const item of diagnostics) {
            const index = prior.findIndex(
              (existing) => key(existing.agentId, existing.serverName) === key(item.agentId, item.serverName)
            );
            if (index >= 0) prior[index] = item;
            else prior.push(item);
          }
          current.mcpDiagnostics = prior;
        }
        if (diagnostics.length > 0 || added.size > 0) await t.put("sessions", current.id, current);
        if (added.size > 0 && current.mcpSnapshot)
          await t.event(
            current.id,
            run.grant.turnId,
            "mcp.discovered",
            {
              ...mcpDiscovered(
                current.mcpSnapshot,
                diagnostics.filter((item) => added.has(key(item.agentId, item.serverName))),
                current.manifest
              ),
              rejoined: true,
            },
            run.connection ? writerOf(run.connection, run.grant.runId) : undefined
          );
      }
      // The turn's manifest: a variant may have disabled tools. The Runtime's own server, `nylorun`,
      // as `turn.start.mcp` lists it.
      const mcp = turnMcpOf(current, await runtimeServerTurnOf(t, current));
      return mcp ? { mcp } : {};
    });
  };

  /**
   * A definition file the run's definition names (its skills', for its sandbox), base64: whole,
   * or the range `offset` and `length` name (none past the end), at most the run's
   * `limits.chunkBytes`, which is also the length when the harness names none.
   */
  const definitionFile = async (
    run: Run,
    { sha256, offset, length }: ParamsOf<"definition.file">,
    signal: AbortSignal
  ) => {
    if (!definitionFilesOf(run.offer.start.routing.rootManifest).has(sha256))
      throw new HarnessApiError("invalid", `The run's definition names no file ${sha256}`);
    const missing = () => new HarnessApiError("unavailable", `The Object store has no bytes for ${sha256}`);
    if (offset === undefined && length === undefined) {
      const bytes = await readDefinitionFile(ctx.blobs, sha256, signal);
      if (!bytes) throw missing();
      return { base64: Buffer.from(bytes).toString("base64") };
    }
    const { chunkBytes } = run.offer.start.limits;
    if (length !== undefined && length > chunkBytes)
      throw new HarnessApiError(
        "limit_exceeded",
        limitExceededMessage("The range asked for", length, "chunkBytes", chunkBytes)
      );
    const start = offset ?? 0;
    const end = start + (length ?? chunkBytes) - 1;
    let body: ReadableStream<Uint8Array> | undefined;
    try {
      body = await openDefinitionFile(ctx.blobs, sha256, { range: { start, end }, signal });
    } catch (error) {
      if (error instanceof BlobRangeError) return { base64: "" };
      throw error;
    }
    if (!body) throw missing();
    return { base64: Buffer.from(await new Response(body).arrayBuffer()).toString("base64") };
  };

  /**
   * A custom harness's output: its state is its own, stored as sent and never read, so it
   * must be JSON and at most the run's `limits.harnessStateBytes`; a larger one fails the turn
   * (`limit_exceeded`), as an engine that threw would. It cannot pause for approvals in v2:
   * approvals read our engine's plan.
   */
  const checkCustomOutput = (run: Run, method: string, params: Record<string, unknown>) => {
    if (method === "turn.paused")
      throw new HarnessApiError("invalid", "A custom harness cannot pause for approvals in Harness API 2");
    if (params.state === undefined || run.outputs.has(method)) return;
    const bytes = Buffer.byteLength(JSON.stringify(params.state) ?? "");
    const { harnessStateBytes } = run.offer.start.limits;
    if (bytes <= harnessStateBytes) return;
    const message = limitExceededMessage("The harness's state", bytes, "harnessStateBytes", harnessStateBytes);
    output(run, "turn.failed", {
      runId: run.grant.runId,
      status: "failed",
      thrown: { code: "limit_exceeded", message },
    }).catch(() => undefined);
    throw new HarnessApiError("limit_exceeded", `${message} The turn failed.`);
  };

  const output = (run: Run, method: string, params: Record<string, unknown>) => {
    const known = run.outputs.get(method);
    if (known) return known;
    const answer = new Promise<{ cursor?: number }>((reply, refuse) =>
      run.end({
        kind: "output",
        method: method as OutputMethod,
        output: params as unknown as TurnOutput,
        reply,
        refuse,
      })
    );
    run.outputs.set(method, answer);
    return answer;
  };

  return {
    get connected() {
      return connections.size;
    },
    status() {
      return {
        connected: connections.size,
        workspace: [...connections].some(
          (connection) =>
            connection.workspace &&
            !connection.host &&
            connection.harness === DEFAULT_HARNESS &&
            !connection.channel.closed
        ),
      };
    },
    hosting(sandboxId, minEpoch) {
      return [...connections].some(
        (connection) =>
          connection.host?.sandboxId === sandboxId &&
          connection.host.epoch >= (minEpoch ?? 0) &&
          !connection.channel.closed
      );
    },
    revokeHost(sandboxId, epoch) {
      for (const connection of [...connections])
        if (connection.host?.sandboxId === sandboxId && connection.host.epoch < epoch)
          connection.channel.close("the sandbox's host epoch moved");
    },
    async workspace(method, params, signal, target) {
      const pod = target?.pod;
      const session = (params as { session?: { ownerId?: string } }).session?.ownerId;
      // A pod's workspace is its host's, whatever harness it is. Any other session's is served
      // by its own harness, if that harness serves workspaces: our harness's workspaces are not
      // a custom harness's files. Sweeps and removes go to ours.
      const harness =
        pod !== undefined || session === undefined
          ? DEFAULT_HARNESS
          : harnessOf((await ctx.store.tx((t) => t.get<Session>("sessions", session))) ?? {});
      const connection = [...connections].find(
        (item) =>
          item.workspace &&
          !item.channel.closed &&
          item.host?.sandboxId === pod &&
          (item.host === undefined || item.host.epoch >= (target?.minEpoch ?? 0)) &&
          (pod !== undefined || item.harness === harness)
      );
      if (!connection) throw new NoWorkspaceHarness(pod);
      if (session) connection.claims.set(session, (connection.claims.get(session) ?? 0) + 1);
      else connection.sweeping += 1;
      try {
        return await connection.channel.request(method, params, signal);
      } finally {
        if (session) {
          const left = (connection.claims.get(session) ?? 1) - 1;
          if (left > 0) connection.claims.set(session, left);
          else connection.claims.delete(session);
        } else connection.sweeping -= 1;
      }
    },
    attach(channel, peer) {
      const connection: Connection = {
        channel,
        peer,
        ...(peer.host ? { host: { sandboxId: peer.host.sandboxId, epoch: peer.host.epoch } } : {}),
        workspace: false,
        claims: new Map(),
        sweeping: 0,
      };
      connections.add(connection);
      const handler = serve(connection);
      channel.handle(async (method, params, signal) => {
        try {
          return await handler(method, params, signal);
        } catch (error) {
          if (isOwnershipLost(error)) throw new HarnessApiError("ownership_lost", (error as Error).message);
          throw error;
        }
      });
      const detach = () => {
        if (!connections.delete(connection)) return;
        for (let i = waiting.length - 1; i >= 0; i -= 1)
          if (waiting[i]!.connection === connection) waiting.splice(i, 1);
        for (const run of runs.values())
          if (run.connection === connection) run.end({ kind: "released", reason: "connection.lost" });
      };
      channel.onClose(detach);
      return detach;
    },
    offer(offer) {
      const { lease, controller } = offer;
      return new Promise<RunEnd>((resolve) => {
        const checkpoint = offer.start.checkpoint as { turnId: string };
        let timer: NodeJS.Timeout | undefined;
        const onAbort = () => {
          const index = queued.indexOf(run);
          if (index >= 0) {
            queued.splice(index, 1);
            run.end({ kind: "aborted" });
            return;
          }
          if (run.ended || !run.connection) return;
          const reason = controller.signal.reason;
          run.connection.channel.notify("cancel", {
            runId: run.grant.runId,
            reason: abortKind(controller.signal)!,
            ...(reason instanceof Error ? { message: reason.message } : {}),
          });
        };
        const run: Run = {
          grant: { runId: randomUUID(), sessionId: lease.sessionId, turnId: checkpoint.turnId, epoch: lease.epoch },
          offer,
          outputs: new Map(),
          end(end) {
            if (run.ended) return;
            run.ended = true;
            clearTimeout(timer);
            // An upload the run left open commits nothing.
            artifacts.endRun(run.grant.runId);
            controller.signal.removeEventListener("abort", onAbort);
            // An output's run stays held until core answers it, so a repeat gets the same answer.
            if (end.kind === "output") {
              const forget = () => runs.delete(run.grant.runId);
              resolve({
                ...end,
                reply: (answer) => {
                  forget();
                  end.reply(answer);
                },
                refuse: (error) => {
                  forget();
                  end.refuse(error);
                },
              });
            } else {
              runs.delete(run.grant.runId);
              resolve(end);
            }
          },
        };
        if (closed) return run.end({ kind: "unavailable" });
        queued.push(run);
        if (controller.signal.aborted) return onAbort();
        controller.signal.addEventListener("abort", onAbort);
        timer = setTimeout(() => {
          const index = queued.indexOf(run);
          if (index < 0) return;
          queued.splice(index, 1);
          run.end({ kind: "unavailable" });
        }, offer.waitMs ?? offerWaitMs);
        timer.unref();
        match();
      });
    },
    close() {
      closed = true;
      for (const run of queued.splice(0)) run.end({ kind: "unavailable" });
    },
  };
}
