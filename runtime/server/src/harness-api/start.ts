/**
 * What a segment starts from: in one transaction the session's state is rebased onto
 * the turn's manifest, a transcript still on the row is recorded, and the segment's completed
 * outcomes are read; then the transcript is folded from the record. `buildTurnStart`
 * turns that into the run's `turn.start`: the checkpoint goes without its transcript, which the
 * harness holds at the fold's cursor or reads once.
 *
 * A pod Agent's sandbox variables are its vault's, then, with an outside credential
 * provider (`gates/credential-provider.ts`), each variable the provider names for the person whose
 * session owns the sandbox, set to the value it gives (the stand-in `nylorun_managed`, a stand-in of
 * its own or a plain value) and never over a vault variable; then, when the provider answers
 * sessions' credentials, each variable it names for the session, set to `nylorun_managed`.
 * The provider is asked after the transaction, and one that fails adds nothing.
 */
import {
  ENVIRONMENT_SECRET_SENTINEL,
  currentEvent,
  harnessLimitsOf,
  type LiveEvent,
  type SessionModelChoice,
} from "@nylorun/core/contracts";
import type {
  ModelDescriptor,
  RecordedOutcome,
  RuntimeLimits,
  TurnAgent,
  TurnInput,
  TurnMemory,
  TurnStart,
} from "@nylorun/core/harness-api";
import { SANDBOX_WORKSPACE, type SandboxManifest } from "@nylorun/core/define";
import type { DurableCheckpoint } from "@nylorun/harness/run";
import { isWorkflowManifest } from "../core/flow-host.js";
import { sandboxWorkspaceOf } from "../sandbox/share.js";
import { ownedTx } from "../store/ownership.js";
import type { SandboxPodState, Tx } from "../store/types.js";
import { harnessOf, type Lease, type Session, type TenantContext } from "../tenant/context.js";
import { noteSessionModel, sessionModelRecordOf, subagentModelChoicesOf } from "../tenant/session-model.js";
import { HARNESS_ID } from "../sandbox/placement.js";
import {
  checkParity,
  foldTranscriptWithCursor,
  leanState,
  transcriptOf,
  transcriptUpdates,
  withTranscript,
  type TranscriptUpdate,
} from "../tenant/history.js";
import { usesFixtureModel } from "../tenant/model-setting.js";
import { currentModelDescriptor, FIXTURE_DESCRIPTOR } from "../model/descriptor.js";
import { readRuntimeLimits } from "../tenant/runtime-limits.js";
import { turnManifestOf } from "../tenant/session.js";
import { mcpFactsOf } from "../mcp/snapshot.js";
import { runtimeServerFacts, type RuntimeServerTurn } from "@nylorun/core/engine";
import type { McpFacts } from "@nylorun/core/harness-api";
import { bulkOutcomes } from "./record.js";
import { turnInputsOf } from "../artifacts/inputs.js";
import { renderMemoryIndex } from "../memory/service.js";
import { memorySettingsOf } from "../memory/tool.js";
import { traceKey } from "../traces/key.js";
import { hostTuning } from "../tuning.js";
import {
  traceparentOf,
  turnSpanOf,
  turnTraceIdOf,
  type TraceContext,
  type TraceKey,
} from "../traces/ids.js";

/** A segment ready to run: the session as it starts, and its transcript folded from the record. */
export interface SegmentStart {
  readonly current: Session;
  readonly fixtureModel: boolean;
  /** The Tenant's Runtime limits as the segment starts: what `turn.start.limits` hands the harness. */
  readonly limits: RuntimeLimits;
  /** The transcript the engine resumes from (agents with state; empty otherwise). */
  readonly transcript: unknown[];
  /** The record position of `transcript` (`foldTranscriptWithCursor`). */
  readonly cursor: number;
  readonly outcomes: RecordedOutcome[];
  /** The session's sandbox workspace: the session, and the Agent whose workspace it is. */
  readonly sandbox: {
    readonly ownerId: string;
    readonly environmentId?: string;
    /** Variables every sandbox command gets: secret names set to the sentinel, plain values. */
    readonly environment?: Readonly<Record<string, string>>;
    /** The sandbox spec the session pinned when it opened; absent without a sandbox. */
    readonly spec?: SandboxManifest;
  };
  /**
   * The Agent the session runs on, as `TurnStart.agent` states it (Harness API 5): its id and
   * kind, and its sandbox's workspace when the session has a sandbox.
   */
  readonly agent?: TurnAgent;
  /**
   * The Agent is a pod: its engine runs the segment. Its lifecycle state, and whether its
   * new volume is still being seeded from a disk version.
   */
  readonly pod?: {
    readonly id: string;
    readonly pod: SandboxPodState;
    readonly seeding?: boolean;
  };
  /** The turn's span context: what `TurnStart.trace` hands the harness. */
  readonly trace?: TraceContext;
  /**
   * The model the turn's calls use (protocol 15), as the segment starts: what `TurnStart.model`
   * hands an agent's harness. Absent for a flow, and when the Tenant has no model.
   */
  readonly model?: ModelDescriptor;
  /** The Agent's memory: its access, instructions and the index the harness pins. */
  readonly memory?: TurnMemory;
  /**
   * The session's inputs (protocol 22): the files given to the session whose sandbox it runs on,
   * as `turn.start.inputs` lists them. Absent for a flow and when there are none.
   */
  readonly inputs?: readonly TurnInput[];
  /**
   * The models of the subagents that name their own and can use it now (Host feature
   * `subagent-model`), by their path: what `TurnStart.agentModels` hands our harness.
   */
  readonly agentModels?: Readonly<Record<string, ModelDescriptor>>;
}

/** The segment's starting transaction and fold. */
export async function startSegment(
  ctx: TenantContext,
  lease: Lease,
  /** For a harness: also the segment's outcomes and the sandbox's owner. */
  options: { harness?: boolean } = {}
): Promise<SegmentStart> {
  const id = lease.sessionId;
  // Read before the transaction: the first read of the Tenant may create the key.
  const key = options.harness ? await traceKey(ctx.store) : undefined;
  // The pod Agent and its owner the credential provider is asked about, once the transaction ends.
  let providerAsk: { agentId: string; owner: string } | undefined;
  // The subagents' own models, by path, that our harness's subagents run on.
  let subagentChoices: ReadonlyMap<string, SessionModelChoice> = new Map();
  const opened = await ownedTx<Omit<SegmentStart, "transcript" | "cursor" | "model" | "agentModels">, Session>(
    ctx.store,
    id,
    lease.epoch,
    async (t, current) => {
      // A session keeps the version it pinned when it opened: no segment re-pins it.
      // The model the segment's calls use, and why: `session.model_changed` when it changed since.
      if (
        options.harness &&
        !isWorkflowManifest(current.manifest) &&
        (await noteSessionModel(t, current, await sessionModelRecordOf(t, current)))
      )
        await t.put("sessions", id, current);
      // A transcript left on our engine's state by an older Runtime is recorded once; another
      // harness's state is its own.
      const limits = await readRuntimeLimits(t);
      if (!isWorkflowManifest(current.manifest) && current.checkpoint && harnessOf(current) === HARNESS_ID) {
        await adoptStoredTranscript(t, current, limits.recordEntryBytes);
        const cp = current.checkpoint as DurableCheckpoint;
        current.checkpoint = { ...cp, state: current.state };
        await t.put("sessions", id, current);
      }
      const fixtureModel = await usesFixtureModel(t);
      if (!options.harness) return { current, fixtureModel, limits, outcomes: [], sandbox: { ownerId: id } };
      const workspace = sandboxWorkspaceOf(current);
      const resource = workspace.environmentId === undefined ? undefined : await t.environment(workspace.environmentId);
      // The sandbox's plain variables, under its vault's (a vault variable of the same name wins).
      const environment = {
        ...(resource?.recipe.env ?? {}),
        ...(await ctx.vault.environmentVariables(t, current.environmentId)),
      };
      // The owner the provider is asked about: the person whose session owns the sandbox (a
      // subagent's or a flow's session runs on its root session's sandbox).
      const owner =
        resource?.kind !== "pod" || !ctx.credentialProvider
          ? undefined
          : resource.sessionId === undefined || resource.sessionId === id
            ? current.ownerUserId
            : (await t.get<{ ownerUserId?: string }>("sessions", resource.sessionId))?.ownerUserId;
      providerAsk = resource && owner ? { agentId: resource.id, owner } : undefined;
      const sandbox = {
        ...workspace,
        ...(Object.keys(environment).length > 0 ? { environment } : {}),
        ...(current.sandbox === undefined ? {} : { spec: current.sandbox }),
        // A pod Agent's sandbox is a computer when the Tenant's are.
        ...(resource?.kind === "pod" && ctx.pods?.computer ? { computer: true as const } : {}),
      };
      const turnId = current.activeTurnId;
      if (!isWorkflowManifest(current.manifest) && (await marksInteractions(t, current)))
        await t.put("sessions", id, current);
      const noted = current.memoryIndex;
      const memory = isWorkflowManifest(current.manifest) ? undefined : await turnMemoryOf(t, current, limits);
      if (current.memoryIndex !== noted) await t.put("sessions", id, current);
      // A subagent's session reads the inputs of the session whose sandbox it shares.
      const inputs = isWorkflowManifest(current.manifest) ? [] : await turnInputsOf(t, resource?.sessionId ?? id);
      if (options.harness && !isWorkflowManifest(current.manifest) && harnessOf(current) === HARNESS_ID)
        subagentChoices = usableChoices(await subagentModelChoicesOf(t, current.manifest));
      return {
        current,
        fixtureModel,
        limits,
        ...(memory ? { memory } : {}),
        ...(inputs.length > 0 ? { inputs } : {}),
        outcomes: current.checkpoint ? await bulkOutcomes(t, current, current.checkpoint) : [],
        sandbox,
        ...(resource ? { agent: agentOf(resource, current.sandbox, await pinnedEngineFacts(t, current)) } : {}),
        ...(key && turnId ? { trace: turnContextOf(key, ctx.store.tenantId, current, turnId) } : {}),
        ...(resource?.pod
          ? {
              pod: {
                id: resource.id,
                pod: resource.pod,
                ...(resource.diskSeed ? { seeding: true } : {}),
              },
            }
          : {}),
      };
    }
  );
  // The model an agent's harness decides files by, read outside the session's transaction.
  const model =
    options.harness && !isWorkflowManifest(opened.current.manifest)
      ? await currentModelDescriptor(ctx, opened.current.model)
      : undefined;
  const provided = await withSessionVariables(
    ctx,
    await withProviderVariables(ctx, opened, providerAsk),
    options.harness ? id : undefined,
  );
  const agentModels = model && model.provider !== FIXTURE_DESCRIPTOR.provider ? await agentModelsOf(ctx, subagentChoices) : {};
  const started = {
    ...provided,
    ...(model ? { model } : {}),
    ...(Object.keys(agentModels).length > 0 ? { agentModels } : {}),
  };
  // One history: the engine resumes from the transcript folded from the record.
  const { current } = started;
  const cp = current.checkpoint as DurableCheckpoint | undefined;
  if (isWorkflowManifest(current.manifest)) return { ...started, transcript: [], cursor: -1 };
  // Another harness's state says nothing about its transcript: fold it every segment.
  if (harnessOf(current) !== HARNESS_ID) {
    const { transcript, cursor } = await foldSession(ctx, current);
    return { ...started, transcript, cursor };
  }
  if (!cp?.state) return { ...started, transcript: [], cursor: -1 };
  const { transcript, cursor } = await foldSession(ctx, current);
  checkParity(id, transcript, transcriptOf(cp.state));
  return { ...started, transcript, cursor };
}

/** The subagent models the Tenant can use now, by path. */
function usableChoices(
  resolved: Awaited<ReturnType<typeof subagentModelChoicesOf>>,
): ReadonlyMap<string, SessionModelChoice> {
  const usable = new Map<string, SessionModelChoice>();
  for (const [path, entry] of resolved) if ("choice" in entry) usable.set(path, entry.choice);
  return usable;
}

/** Each usable subagent model's descriptor, by path; one the catalog does not know is left out. */
async function agentModelsOf(
  ctx: TenantContext,
  choices: ReadonlyMap<string, SessionModelChoice>,
): Promise<Record<string, ModelDescriptor>> {
  const described: Record<string, ModelDescriptor> = {};
  for (const [path, choice] of choices) {
    const descriptor = await currentModelDescriptor(ctx, choice);
    if (descriptor?.provider === choice.provider && descriptor.id === choice.model) described[path] = descriptor;
  }
  return described;
}

/**
 * `opened` with the credential provider's variables for `ask` added to its sandbox's environment,
 * each with the value the provider gives (a stand-in or a plain value), under the vault's own;
 * `opened` itself when there are none.
 */
async function withProviderVariables<T extends Pick<SegmentStart, "sandbox">>(
  ctx: TenantContext,
  opened: T,
  ask: { agentId: string; owner: string } | undefined,
): Promise<T> {
  if (!ask || !ctx.credentialProvider) return opened;
  const variables = await ctx.credentialProvider.environment(ask.agentId, ask.owner);
  const vault = opened.sandbox.environment ?? {};
  const added = variables.filter(({ name }) => !Object.hasOwn(vault, name));
  if (added.length === 0) return opened;
  const environment = { ...Object.fromEntries(added.map(({ name, value }) => [name, value])), ...vault };
  return { ...opened, sandbox: { ...opened.sandbox, environment } };
}

/**
 * `opened` with the variables the credential provider names for session `sessionId` (when it
 * answers sessions') added to its sandbox's environment, each set to the stand-in
 * `nylorun_managed`, under the ones already set (the vault's own, then the Agent owner's); egress-gate
 * sets their values on the hosts the provider names. The ones it names as unavailable (the session's
 * workspace can't use them) are set to the same stand-in, so a script runs as if they were there and
 * egress-gate sees a request send one, refuses it and names the variable. `opened` itself when there
 * are none.
 */
async function withSessionVariables<T extends Pick<SegmentStart, "sandbox">>(
  ctx: TenantContext,
  opened: T,
  sessionId: string | undefined,
): Promise<T> {
  const ask = ctx.credentialProvider?.sessionVariables;
  if (sessionId === undefined || !ask) return opened;
  const { variables, unavailable } = await ask(ctx.store.tenantId, sessionId);
  const set = opened.sandbox.environment ?? {};
  const added = [...variables, ...unavailable].filter(({ name }) => !Object.hasOwn(set, name));
  if (added.length === 0) return opened;
  const environment = {
    ...Object.fromEntries(added.map(({ name }) => [name, ENVIRONMENT_SECRET_SENTINEL])),
    ...set,
  };
  return { ...opened, sandbox: { ...opened.sandbox, environment } };
}

/**
 * The run's `turn.start`: always an agent's (`engine: "agent"`). A workflow session's segment
 * never reaches a harness: the Runtime runs flows itself (`tenant/advance.ts`), and the
 * schema's `engine: "flow"` is never sent.
 */
export function buildTurnStart(ctx: TenantContext, segment: SegmentStart): TurnStart {
  const { current } = segment;
  const cp = current.checkpoint as DurableCheckpoint;
  const input = (cp as { input?: { kind?: unknown } }).input;
  return {
    type: input?.kind === "approve" || input?.kind === "respond" ? "approval.answer" : "turn.start",
    engine: "agent",
    manifest: turnManifestOf(current),
    checkpoint: cp.state && harnessOf(current) === HARNESS_ID ? { ...cp, state: withTranscript(cp.state, []) } : cp,
    // The session's MCP discovery as the turn's manifest sees it (a variant may disable tools),
    // and the Runtime's own server, `nylorun`.
    ...mcpOf(turnMcpOf(current, runtimeServerTurn(segment))),
    outcomes: segment.outcomes,
    transcript: { cursor: segment.cursor },
    options: {
      yieldAfter: yieldAfterOf(ctx),
      fixtureModel: segment.fixtureModel,
    },
    routing: {
      rootManifest: current.manifest,
      sandbox: segment.sandbox,
    },
    ...(segment.trace ? { trace: segment.trace } : {}),
    limits: harnessLimitsOf(segment.limits),
    ...(segment.model ? { model: segment.model } : {}),
    ...(segment.agent ? { agent: segment.agent } : {}),
    // The agent manifest version the session pinned, and its harness's own settings (protocol 16).
    ...(current.definition === undefined ? {} : { definition: current.definition }),
    ...(current.loop === undefined ? {} : { loop: current.loop }),
    // The session's role: only our harness is sent it, as another v5 harness's schema
    // may not know the field.
    ...(current.role === undefined || harnessOf(current) !== HARNESS_ID ? {} : { role: current.role }),
    ...(segment.memory ? { memory: segment.memory } : {}),
    // The session's input files (Harness API 6.1): only our harness is sent them.
    ...(segment.inputs && harnessOf(current) === HARNESS_ID ? { inputs: segment.inputs } : {}),
    // The subagents' own models (Harness API 6.2, Host feature subagent-model): only our harness
    // is sent them; it names each as its subagent's calls' model.
    ...(segment.agentModels && harnessOf(current) === HARNESS_ID ? { agentModels: segment.agentModels } : {}),
    // The turn starts on a version the session moved to: our harness summarizes the history first.
    ...(compactsFirst(current) ? { compact: "agent_changed" as const } : {}),
  };
}

/** A turn's first segment, on a version the session moved to at its start, run by our harness. */
function compactsFirst(s: Session): boolean {
  const checkpoint = s.checkpoint as { segment?: number; turnId?: string } | undefined;
  return (
    s.agentChangedTurnId !== undefined &&
    s.agentChangedTurnId === s.activeTurnId &&
    checkpoint?.segment === 0 &&
    checkpoint.turnId === s.activeTurnId &&
    harnessOf(s) === HARNESS_ID
  );
}

/** `{ mcp }` when there are facts, else nothing. */
function mcpOf(mcp: McpFacts | undefined): { mcp?: McpFacts } {
  return mcp === undefined ? {} : { mcp };
}

/** What decides the `nylorun` server's tools at a segment: the facts its `turn.start` states. */
function runtimeServerTurn(segment: Pick<SegmentStart, "memory" | "agent" | "current">): RuntimeServerTurn {
  return {
    ...(segment.memory ? { memory: { access: segment.memory.access } } : {}),
    triggers: segment.agent?.triggers === true,
    ...interactionsOf(segment.current),
  };
}

/**
 * The same, read in a transaction outside a segment's start (`session.mcp`): the Agent's memory
 * when the version sets one, the triggers the version declares when the session runs on an
 * Agent, and its loop settings, as `turn.start.memory`, `turn.start.agent.triggers` and
 * `turn.start.loop` state them.
 */
export async function runtimeServerTurnOf(t: Tx, s: Session): Promise<RuntimeServerTurn> {
  if (isWorkflowManifest(s.manifest)) return { triggers: false };
  const settings = await memorySettingsOf(t, s);
  const environmentId = sandboxWorkspaceOf(s).environmentId;
  const onAgent = environmentId !== undefined && (await t.environment(environmentId)) !== undefined;
  const triggers = onAgent && (await pinnedEngineFacts(t, s)).triggers;
  return { ...(settings ? { memory: { access: settings.access ?? "read_write" } } : {}), triggers, ...interactionsOf(s) };
}

/**
 * The version's loop settings, and whether the Runtime serves `update_plan`, `ask` and
 * `request_connection` in the active turn: only in one whose first segment started here
 * (`marksInteractions`). A turn that started before keeps them in the harness that runs it, as
 * a call's target is in its request hash.
 */
function interactionsOf(s: Pick<Session, "loop" | "activeTurnId" | "runtimeInteractions">): Pick<RuntimeServerTurn, "loop" | "interactions"> {
  const interactions = s.activeTurnId !== null && s.runtimeInteractions === s.activeTurnId;
  return { ...(s.loop === undefined ? {} : { loop: s.loop }), interactions };
}

/**
 * Marks the active turn as one the Runtime serves `update_plan`, `ask` and `request_connection`
 * in (`Session.runtimeInteractions`; the caller saves it): at the turn's first segment, before it
 * journaled any effect, so no call of the turn ever named another target. True when it marked it.
 */
async function marksInteractions(t: Tx, s: Session): Promise<boolean> {
  const checkpoint = s.checkpoint as { segment?: number; turnId?: string } | undefined;
  const turnId = s.activeTurnId;
  if (turnId === null || s.runtimeInteractions === turnId) return false;
  if (checkpoint?.segment !== 0 || checkpoint.turnId !== turnId) return false;
  if ((await t.effectsForTurn(s.id, turnId)).length > 0) return false;
  s.runtimeInteractions = turnId;
  return true;
}

/**
 * A turn's MCP facts: the servers the session discovered, as the turn's manifest sees them, then
 * the Runtime's own server, `nylorun`, for each agent of the tree it serves tools to
 * (`runtimeServerFacts`). The `nylorun` server is never part of the session's MCP snapshot.
 * `undefined` when there is neither.
 */
export function turnMcpOf(current: Session, turn: RuntimeServerTurn): McpFacts | undefined {
  const manifest = turnManifestOf(current);
  const runtime = runtimeServerFacts(manifest, turn);
  if (!current.mcpSnapshot && runtime.length === 0) return undefined;
  const discovered = current.mcpSnapshot ? mcpFactsOf(current.mcpSnapshot, manifest).servers : [];
  return { servers: [...discovered, ...runtime] };
}

/**
 * The Agent's memory as the segment starts, when the version the session runs sets
 * `harness.memory`: its access (the same in every turn), the agent's instructions, and the index of
 * its memories, newest first, within the Tenant's index limits; no index when it sets
 * `harness.memory.index: false`. `refresh` at a turn's first segment when someone other than the
 * session wrote the memory since its last turn started (`memoryRefreshOf`); the harness then pins
 * this index in place of the one it pinned before. Only our harness is sent it: another v5
 * harness's schema may not know the field.
 */
async function turnMemoryOf(t: Tx, s: Session, limits: RuntimeLimits): Promise<TurnMemory | undefined> {
  const settings = await memorySettingsOf(t, s);
  if (!settings) return undefined;
  const base = {
    access: settings.access ?? "read_write",
    ...(settings.instructions === undefined ? {} : { instructions: settings.instructions }),
  } as const;
  // A version that sets `harness.memory.index: false` pins no index: none is rendered.
  if (settings.index === false) return { ...base, truncated: false };
  const { index, truncated } = await renderMemoryIndex(t, s.agentId, limits);
  // Within Harness API 5 only our harness, the Runtime's own version, is sent `refresh`.
  const refresh = (await memoryRefreshOf(t, s)) && harnessOf(s) === HARNESS_ID;
  return { ...base, index, truncated, ...(refresh ? { refresh: true as const } : {}) };
}

/**
 * Whether the harness pins the memory index again at this segment: only at a turn's first segment
 * (never mid-turn), when a memory version newer than the one the session's last turn saw was
 * written other than by this session (another session of the Agent, or the API). Notes the newest
 * version on the session (`Session.memoryIndex`; the caller saves it), and answers a first segment
 * that runs again as it was answered. The session's first turn pins the index anyway.
 */
async function memoryRefreshOf(t: Tx, s: Session): Promise<boolean> {
  const checkpoint = s.checkpoint as { segment?: number; turnId?: string } | undefined;
  const turnId = s.activeTurnId;
  if (turnId === null || checkpoint?.segment !== 0 || checkpoint.turnId !== turnId) return false;
  const before = s.memoryIndex;
  if (before?.turnId === turnId) return before.refresh;
  const writes = await t.memoryWritesSince(s.agentId, before?.seen, s.id);
  const refresh = before !== undefined && writes.others;
  const seen = writes.newest ?? before?.seen;
  s.memoryIndex = { turnId, ...(seen === undefined ? {} : { seen }), refresh };
  return refresh;
}

/**
 * The facts of the Agent a session runs on (Harness API 5): its id and kind, and, with the
 * session's sandbox, the sandbox its commands start in; whether the version it runs books its
 * own wakes and declares the triggers capability. The harness words them.
 */
function agentOf(
  resource: { readonly id: string; readonly kind: TurnAgent["kind"] },
  spec: SandboxManifest | undefined,
  facts: { readonly selfWake: boolean; readonly triggers: boolean },
): TurnAgent {
  return {
    id: resource.id,
    kind: resource.kind,
    ...(spec === undefined ? {} : { sandbox: { workspace: SANDBOX_WORKSPACE } }),
    ...(facts.selfWake ? { selfWake: true } : {}),
    ...(facts.triggers ? { triggers: true as const } : {}),
  };
}

/**
 * Whether the manifest version the session runs sets `runtime.selfWake` and
 * declares `harness.engine.triggers`.
 */
async function pinnedEngineFacts(t: Tx, s: Pick<Session, "definition">): Promise<{ selfWake: boolean; triggers: boolean }> {
  if (!s.definition) return { selfWake: false, triggers: false };
  const body = (await t.agentManifest(s.definition.name, s.definition.version))?.body;
  const harness = body?.harness as { engine?: { triggers?: unknown } } | undefined;
  return { selfWake: body?.runtime?.selfWake === true, triggers: harness?.engine?.triggers === true };
}

/**
 * The context of turn `turnId`'s span: its trace (the caller's when its message carried a
 * `traceparent`) and its span, as the trace projector derives them, with the caller's
 * `tracestate`.
 */
function turnContextOf(
  key: TraceKey,
  tenantId: string,
  s: Pick<Session, "id" | "turnTrace">,
  turnId: string,
): TraceContext {
  const traceId = turnTraceIdOf(key, { tenantId, sessionId: s.id, turnId }, s.turnTrace);
  return {
    traceparent: traceparentOf(traceId, turnSpanOf(key, turnId)),
    ...(s.turnTrace?.tracestate ? { tracestate: s.turnTrace.tracestate } : {}),
  };
}

/**
 * The engine's yield budget for a segment: the Tenant's `rollover`, else the Host tuning's
 * (`harnessApi.rolloverSteps`, `rolloverMs`), well inside the advance deadline.
 */
export function yieldAfterOf(ctx: TenantContext): { steps: number; ms: number } {
  return {
    steps: ctx.config.rollover?.steps ?? hostTuning().harnessApi.rolloverSteps,
    ms: ctx.config.rollover?.ms ?? hostTuning().harnessApi.rolloverMs,
  };
}

/**
 * A session written before transcripts were recorded keeps its transcript on its row: record
 * it once (the turn's starting transcript, then the turn so far), and store the row lean.
 */
async function adoptStoredTranscript(t: Tx, s: Session, recordEntryBytes: number): Promise<void> {
  if (s.history) return;
  const now = transcriptOf(s.state);
  const start = s.activeTurnId ? transcriptOf(s.turnStartState) : now;
  if (now.length === 0 && start.length === 0) return;
  let first: number | undefined;
  const write = async (turnId: string | null, updates: TranscriptUpdate[]) => {
    for (const update of updates) {
      const event = await t.event(s.id, turnId, "transcript.updated", update);
      first ??= event.seq;
    }
  };
  await write(null, transcriptUpdates([], start, recordEntryBytes));
  if (s.activeTurnId) await write(s.activeTurnId, transcriptUpdates(start, now, recordEntryBytes));
  s.history = { from: first ?? 0, snapshot: first ?? 0 };
  s.state = leanState(s.state);
  s.turnStartState = leanState(s.turnStartState);
}

/** The session's transcript, folded from its record from `history.from`, and its cursor. */
async function foldSession(
  ctx: TenantContext,
  s: Session
): Promise<{ transcript: unknown[]; cursor: number }> {
  const rows = await ctx.store
    .record()
    .readRange(ctx.store.tenantId, s.id, s.history?.from ?? 0, Number.MAX_SAFE_INTEGER);
  return foldTranscriptWithCursor(rows.map((row) => currentEvent(row.body as LiveEvent)));
}
