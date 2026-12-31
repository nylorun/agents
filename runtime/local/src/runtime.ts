/**
 * The local Runtime: it hands turns to the harness, records every step before and after it runs,
 * and holds a call for a person's answer. The harness is the one the server Runtime runs.
 */
import { randomUUID } from "node:crypto";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { HARNESS_API_VERSION, HARNESS_LIMIT_DEFAULTS, HarnessApiError, memoryChannels, type ParamsOf } from "@nylorun/core/harness-api";
import type { ToolRule } from "@nylorun/core/contracts";
import type { SandboxToolName } from "@nylorun/core/define";
import type { GitRepository } from "@nylorun/core/folder";
import { createHarness, type HarnessExecutors, type HarnessRun } from "@nylorun/harness/api";
import { createDurableCheckpoint } from "@nylorun/harness/run";
import { prepareMcp } from "../../shared/src/mcp/prepare.js";
import { mcpFactsOf } from "../../shared/src/mcp/snapshot.js";
import { reasonOf, strictestRule } from "../../shared/src/rules.js";
import { runSandboxTool } from "../../shared/src/sandbox/tools.js";
import { addRule, loadAgent } from "./agent.js";
import { ComputerError, filesOf, type Computer, type Machine } from "./computer.js";
import type { Files } from "./files.js";
import type { LogEvent, SessionLog, SessionState, Store } from "./log.js";
import { openMcp } from "./mcp.js";
import { descriptorOf, modelCaller, modelOf, subagentModels } from "./model.js";
import { LocalError, type Keys, type Settings } from "./settings.js";

type Effect = ParamsOf<"effect.intent">["effect"];
type SessionComputer = Computer & Partial<Pick<Machine, "start" | "hold" | "idle">>;

export interface RuntimeOptions {
  readonly store: Store;
  readonly files: Files;
  readonly keys: Keys;
  readonly settings: Settings;
  /** Holds each session's own workspace folder. */
  readonly folder: string;
  /** The computer of a session, made when a turn first needs it. */
  readonly computer: (session: { id: string; state: SessionState; report: (event: LogEvent) => void }) => SessionComputer;
  /** Whether session `id` has nothing open, so its record is read only when somebody asks for it. */
  readonly resting?: (id: string) => boolean;
  /**
   * How an explicit `tool-policy.json` `ask` rule is handled: `ask` holds it for an answer;
   * `allow` and `refuse` answer it, for a run nobody watches. Calls without a rule run
   * autonomously by default; calls a rule denies never run.
   */
  readonly approvals: "ask" | "allow" | "refuse";
}

export interface NewSession {
  readonly id?: string;
  /** The agent's folder. */
  readonly folder: string;
  readonly message: string;
  /** `<provider>/<model>` in place of the agent's own. */
  readonly model?: string;
  /** A folder of this computer to work in; the session gets an empty one of its own without it. */
  readonly workspace?: string;
  /** The ports of this computer's localhost the agent may open. */
  readonly ports?: readonly number[];
  /** Git repositories cloned into `/workspace` once when the session's computer starts. */
  readonly repositories?: readonly GitRepository[];
  /** What the agent reads after the message, and a person does not. */
  readonly note?: string;
  /** What a run's record keeps of how it was started. With `by`, somebody else's agent does the work. */
  readonly run?: Partial<Pick<SessionState, "task" | "description" | "by" | "plugins" | "resources" | "copies" | "machine">>;
}

const completed = (value: unknown) => ({ status: "completed" as const, outcome: { value } });
const failure = (code: string, message: string) => completed({ kind: "failed", code, message, retryable: false });
export type Runtime = Awaited<ReturnType<typeof startRuntime>>;

export async function startRuntime(options: RuntimeOptions) {
  const { store, files, keys, settings } = options;
  const { harness: channel, core } = memoryChannels();
  const sessions = new Map<string, SessionLog>();
  const computers = new Map<string, SessionComputer>();
  /** Runs the harness holds, and what stopped one from here. */
  const running = new Map<string, { log: SessionLog; broken?: string }>();
  const ready: SessionLog[] = [];
  /** Sessions whose computer is on its way. */
  const starting = new Set<SessionLog>();
  const idle: ((grant: never) => void)[] = [];
  let stopping = false;

  const find = (id: string): SessionLog => {
    const log = sessions.get(id);
    if (!log) throw new LocalError(404, `No session ${id}`);
    return log;
  };
  const ids = new Set(await store.ids());
  const loading = new Map<string, Promise<SessionLog>>();
  /** A session, read from its record when it wasn't yet. */
  const open = async (id: string): Promise<SessionLog> => {
    if (sessions.has(id) || !ids.has(id)) return find(id);
    let log = loading.get(id);
    if (!log) loading.set(id, (log = store.session(id).load().then((read) => (sessions.set(id, read), read)).finally(() => loading.delete(id))));
    return log;
  };
  const busy = (log: SessionLog) => starting.has(log) || ready.includes(log) || [...running.values()].some((run) => run.log === log);

  const turnStart = ({ id, state: s }: SessionLog) => ({
    type: "turn.start",
    engine: "agent",
    manifest: s.manifest,
    checkpoint: s.turn!.checkpoint,
    ...(s.mcp ? { mcp: s.mcp } : {}),
    outcomes: [...s.effects].flatMap(([effectId, { requestHash, outcome }]) => (outcome === undefined ? [] : [{ effectId, requestHash, outcome }])),
    transcript: { cursor: s.cursor },
    options: { fixtureModel: false },
    routing: { rootManifest: s.manifest, sandbox: { ownerId: id, spec: {} } },
    limits: HARNESS_LIMIT_DEFAULTS,
    model: descriptorOf(modelOf(s.model, keys)),
    agentModels: subagentModels(s.manifest, keys),
    agent: { id: s.agent, kind: "pod", sandbox: { workspace: computerOf(id).workspace } },
  });

  const dispatch = () => {
    while (!stopping && ready.length > 0 && idle.length > 0) {
      const log = ready.shift()!;
      try {
        const run = { runId: randomUUID(), sessionId: log.id, turnId: log.state.turn!.id, epoch: 1 };
        const grant = { run, input: turnStart(log) };
        running.set(run.runId, { log });
        idle.shift()!(grant as never);
      } catch (error) {
        // Its model lost its key, say: the turn can't start.
        void log.append({ type: "turn.failed", turnId: log.state.turn!.id, status: "failed", message: (error as Error).message });
      }
    }
  };

  const checkpoint = (log: SessionLog, turnId: string, input: unknown, segment = 0) =>
    createDurableCheckpoint({ manifest: log.state.manifest, sessionId: log.id, turnId, input, state: log.state.harness, segment } as never);

  /** Goes on with what the log says is next: an open turn, or the oldest waiting message. */
  const advance = async (log: SessionLog): Promise<void> => {
    if (stopping || busy(log)) return;
    if (log.state.asks.length > 0 || (!log.state.turn && log.state.inbox.length === 0)) return computers.get(log.id)?.idle?.();
    starting.add(log);
    try {
      if (!log.state.turn) {
        const next = log.state.inbox[0]!;
        const turnId = randomUUID();
        await log.append({ type: "turn.started", turnId, message: next.id, checkpoint: checkpoint(log, turnId, next.text) });
      }
      const { turn } = log.state;
      const computer = computerOf(log.id);
      let failed: Error | undefined;
      // A person's own agent thinks between two commands, so its computer may rest there.
      if (!log.state.by) computer.hold?.();
      await computer.start?.().catch((error: Error) => (failed = error));
      if (stopping) return;
      if (failed && log.state.turn === turn) await log.append({ type: "turn.failed", turnId: turn!.id, status: "failed", message: failed.message });
      if (log.state.by) return;
      if (log.state.turn === turn) ready.push(log);
    } finally {
      starting.delete(log);
    }
    if (ready.includes(log)) return dispatch();
    // It ended while its computer started: what waits is next.
    return advance(log);
  };

  /** Whether an MCP call runs, asks or is refused: by the agent's strictest rule for it, else allowed autonomously. */
  const decide = ({ state: s }: SessionLog, { target, agent, input }: Effect): { effect: "allow" | "ask" | "deny"; reason?: string } => {
    if (target?.kind !== "mcp") return { effect: "allow" };
    const root = s.manifest.id;
    const rule = strictestRule(s.rules ?? [], { kind: "mcp", server: target.server, tool: target.tool, agent: agent?.id ?? root, ...(agent ? { root } : {}), input });
    if (rule) return { effect: rule.effect, reason: reasonOf(rule, `${s.agent}'s tool-policy.json`) };
    return { effect: "allow" };
  };

  const intent = async (log: SessionLog, { effect, requestHash }: ParamsOf<"effect.intent">) => {
    const { effectId, kind, toolName, input, target, agent } = effect;
    const known = log.state.effects.get(effectId);
    if (known && known.requestHash !== requestHash) throw new HarnessApiError("effect_drift", "Effect identity request drift");
    if (known?.outcome !== undefined) return { status: "completed", outcome: known.outcome };
    const record = (...events: LogEvent[]) =>
      log.append(
        ...(known ? [] : [{ type: "effect.intent", effectId, requestHash, kind, ...(toolName ? { toolName } : {}), ...(agent ? { agent: agent.path } : {}) }]),
        ...events,
      );
    const settle = async (answer: ReturnType<typeof completed>) => (await record({ type: "effect.outcome", effectId, outcome: answer.outcome }), answer);
    const execute = async () => (await record(...(kind === "tool" ? [{ type: "tool.started", effectId, toolName, input }] : [])), { status: "execute" });

    if (kind === "model") return execute();
    if (kind === "delegation") return settle(completed(null));
    if (kind === "inputs") {
      const steered = [...log.state.inbox];
      if (steered.length > 0) await log.append({ type: "message.steered", ids: steered.map(({ id }) => id) });
      return settle(completed({ events: steered.map(({ text }) => ({ kind: "message", role: "user", content: [{ type: "text", text }] })) }));
    }
    if (known?.answer) return known.answer.approved ? execute() : settle(failure("tool.denied", "A person did not approve this call"));
    if (log.state.asks.some((ask) => ask.effectId === effectId)) return { status: "pending" };
    if (known) return settle(failure("tool.interrupted", "The Runtime stopped during this call. It may have run."));
    const { effect: decision, reason } = decide(log, effect);
    if (decision === "deny") return settle(failure("tool.denied", reason!));
    if (decision === "allow" || options.approvals === "allow") return execute();
    if (options.approvals === "refuse") return settle(failure("tool.denied", "This tool needs a person's approval, and nobody is there to give it"));
    await record({ type: "interaction.requested", effectId, toolName, ...(target?.kind === "mcp" ? { server: target.server, tool: target.tool } : {}), input, ...(reason ? { reason } : {}) });
    return { status: "pending" };
  };

  const finish = async (method: string, { log, broken }: { log: SessionLog; broken?: string }, output: any) => {
    const { turn } = log.state;
    if (!turn || method === "turn.waiting") return {};
    const { state, transcript = [], status, error, thrown } = output;
    const message = broken ?? error?.message ?? thrown?.message;
    const last = await log.append(
      ...transcript.map((update: unknown) => ({ type: "transcript.updated", turnId: turn.id, update })),
      ...(state === undefined ? [] : [{ type: "turn.state", state }]),
      method === "checkpoint"
        ? { type: "turn.checkpoint", turnId: turn.id }
        : { type: method, turnId: turn.id, ...(broken ? { status: "failed" } : status ? { status } : {}), ...(message ? { message } : {}) },
    );
    if (method === "checkpoint") await log.append({ type: "turn.resumed", checkpoint: checkpoint(log, turn.id, undefined, turn.checkpoint.segment + 1) });
    // A failed turn's entries are not the session's: without a cursor the harness forgets them.
    if (method === "turn.failed") return {};
    return { cursor: transcript.length > 0 ? log.state.cursor : last };
  };

  core.handle(async (method: string, params: any): Promise<any> => {
    if (method === "hello") return { api: HARNESS_API_VERSION, tenantId: "local", sandbox: { backend: null }, renewEveryMs: 60_000 };
    if (method === "lease") return new Promise((grant) => (idle.push(grant), dispatch()));
    if (method === "definition.file") {
      const { offset = 0, length } = params;
      const bytes = await files.defined(params.sha256);
      return { base64: bytes.subarray(offset, length === undefined ? undefined : offset + length).toString("base64") };
    }
    const run = running.get(params.runId);
    if (!run) throw new HarnessApiError("run_not_held", "This run has ended");
    const { log } = run;
    switch (method) {
      case "artifact.read":
        return files.read(log.id, params);
      case "artifact.write":
        return files.save(log.id, params);
      case "lease.renew":
        return { ok: true };
      case "lease.release":
        return running.delete(params.runId), {};
      case "transcript.read":
        return { cursor: log.state.cursor, entries: log.state.transcript };
      case "effect.intent":
        return intent(log, params);
      case "effect.outcome": {
        const answer = "error" in params ? failure("effect.failed", params.error?.message ?? String(params.error)) : completed(params.value);
        await log.append({ type: "effect.outcome", effectId: params.effectId, outcome: answer.outcome });
        return answer;
      }
      case "event":
        return await log.append({ type: params.type, ...params.payload }), {};
      case "session.mcp": {
        const before = log.state.mcp?.servers ?? [];
        const found = params.snapshot ? mcpFactsOf(params.snapshot, log.state.manifest).servers : [];
        const fresh = found.filter((server) => !before.some(({ name, agentId }) => name === server.name && agentId === server.agentId));
        await log.append({ type: "session.mcp", mcp: { servers: [...before, ...fresh] }, diagnostics: params.diagnostics });
        return { mcp: log.state.mcp };
      }
      default: {
        // A turn's end, however it came: the session goes on once it is recorded.
        const answer = await finish(method, run, params);
        running.delete(params.runId);
        void advance(log).catch(() => undefined);
        return answer;
      }
    }
  });

  const computerOf = (id: string): SessionComputer => {
    const held = computers.get(id);
    if (held) return held;
    const log = find(id);
    const opened = options.computer({ id, state: log.state, report: (event) => void log.append(event).catch(() => undefined) });
    computers.set(id, opened);
    return opened;
  };
  const ownerOf = (run: HarnessRun) => computerOf(run.grant.sessionId);
  /** Without its computer an agent can't work, so the turn stops there, with the reason. */
  const needing = async <T>(run: HarnessRun, work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (error) {
      const held = running.get(run.runId);
      if (error instanceof ComputerError && held && !held.broken) {
        held.broken = error.message;
        core.notify("cancel", { runId: run.runId, reason: "cancel" });
      }
      throw error;
    }
  };

  const mcp = openMcp(keys, (id) => find(id).state);
  const callModel = modelCaller(files, keys);
  const sandboxFiles = filesOf(ownerOf, files.defined);
  const executors: HarnessExecutors = {
    model(effect, signal, run) {
      const own = run.start.agentModels?.[effect.agent?.path ?? ""];
      const name = own ? `${own.provider}/${own.id}` : find(run.grant.sessionId).state.model;
      return callModel(name, effect.input as never, { signal, invocationId: String(effect.context.invocationId) } as never);
    },
    tool(effect, signal, run) {
      if (effect.target?.kind === "mcp")
        return mcp.call({
          sessionId: run.grant.sessionId,
          ...(effect.agent ? { agentId: effect.agent.id } : {}),
          serverName: effect.target.server,
          serverToolName: effect.target.tool,
          args: effect.input,
          manifest: find(run.grant.sessionId).state.manifest,
          effectId: effect.effectId,
          maxResultBytes: run.start.limits.toolAnswerBytes,
          signal,
        });
      if (effect.target?.kind !== "sandbox") throw new Error(`This Runtime runs no ${effect.target?.kind ?? "untargeted"} call`);
      const { environment } = find(run.grant.sessionId).state;
      const agentsMd = effect.context.agentsMd as { known: Record<string, string> } | undefined;
      return needing(run, runSandboxTool(ownerOf(run), effect.toolName as SandboxToolName, (effect.input ?? {}) as Record<string, unknown>, signal, () => undefined, undefined, environment.env, agentsMd));
    },
    // A model call the Runtime stopped during is sent again; a tool call is not, since it may have run.
    recovers: { model: true, tool: () => false },
    prepare: (run, record) => prepareMcp(mcp, run, record),
    files: Object.fromEntries(Object.entries(sandboxFiles).map(([name, call]) => [name, (run: HarnessRun, ...rest: unknown[]) => needing(run, (call as Function)(run, ...rest))])) as never,
  };
  const harness = createHarness({ channel, executors, maxRuns: settings.maxRuns });
  await harness.start();

  // The log is the list of sessions: every open turn goes on from its last record.
  await Promise.all([...ids].filter((id) => !options.resting?.(id)).map(open));
  for (const log of sessions.values())
    if (log.state.by && log.state.turn) await log.append({ type: "turn.failed", turnId: log.state.turn.id, status: "failed", message: `Nylorun was closed before ${log.state.by} finished this run` });
    else void advance(log).catch((error) => console.error(error));

  return {
    ids: () => [...ids],
    open,
    /** A session that was read already. */
    held: (id: string) => sessions.get(id),
    computerOf,
    running: (log: SessionLog) => busy(log) || (log.state.turn !== undefined && log.state.asks.length === 0) || log.state.inbox.length > 0,
    async create({ id = randomUUID(), folder, message, note, model, workspace, ports = [], repositories = [], run }: NewSession): Promise<SessionLog> {
      const agent = await loadAgent(folder, files);
      const name = run?.by ? undefined : (model ?? agent.model ?? settings.defaultModel ?? keys.NYLORUN_MODEL);
      if (!run?.by) {
        if (!name) throw new LocalError(400, "No model: name one in AGENT.md (model: <provider>/<model>), or set NYLORUN_MODEL in .env");
        modelOf(name, keys);
      }
      const given = workspace ? resolve(workspace) : join(options.folder, id);
      await mkdir(given, { recursive: true });
      // A virtual machine refuses a folder reached through a link, such as a Mac's /tmp.
      const place = await realpath(given);
      const log = store.session(id);
      const { manifest, environment, headers, rules, version } = agent;
      const messageId = randomUUID();
      await log.append(
        { type: "session.created", ...run, agent: agent.name, folder: resolve(folder), model: name, workspace: place, ports: [...ports], ...(repositories.length > 0 ? { repositories: [...repositories] } : {}), manifest, environment, headers, rules, version },
        { type: "message.user", id: messageId, text: message, ...(note ? { note } : {}) },
        // Somebody else's agent may work from the moment it knows the run.
        ...(run?.by ? [{ type: "turn.started" as const, turnId: randomUUID(), message: messageId, checkpoint: null }] : []),
      );
      ids.add(id);
      sessions.set(id, log);
      // Its computer may wait in the queue, and nobody waits here for that.
      void advance(log).catch((error) => console.error(error));
      return log;
    },
    async message(log: SessionLog, text: string) {
      await log.append({ type: "message.user", id: randomUUID(), text });
      void advance(log).catch((error) => console.error(error));
    },
    /** `always` also lets the tool run from now on, by a rule in the agent's folder. */
    async answer(log: SessionLog, effectId: string, approved: boolean, always = false) {
      const ask = log.state.asks.find((each) => each.effectId === effectId);
      if (!ask) throw new LocalError(409, "Nothing is waiting for this answer");
      const rule: ToolRule | undefined = approved && always ? { effect: "allow", server: ask.server, tool: ask.tool } : undefined;
      if (rule && ask.reason) throw new LocalError(409, "A rule of the agent asks about this tool: change it in tool-policy.json");
      if (rule) addRule(log.state.folder, rule);
      await log.append({ type: "interaction.answered", effectId, approved, ...(rule ? { rule } : {}) });
      void advance(log).catch((error) => console.error(error));
    },
    async cancel(log: SessionLog) {
      const run = [...running].find(([, held]) => held.log === log);
      if (run) return core.notify("cancel", { runId: run[0], reason: "cancel" });
      const at = ready.indexOf(log);
      if (at >= 0) ready.splice(at, 1);
      if (log.state.turn) await log.append({ type: "turn.failed", turnId: log.state.turn.id, status: "cancelled" });
      if (starting.has(log) || log.state.by) await computers.get(log.id)?.stop();
      else await advance(log);
    },
    async remove(log: SessionLog) {
      if (busy(log) || (log.state.by && log.state.turn)) throw new LocalError(409, "It is running: stop it first");
      sessions.delete(log.id);
      ids.delete(log.id);
      await computers.get(log.id)?.stop();
      computers.delete(log.id);
      await store.remove(log.id);
      await files.remove(log.state.files.map(({ id }) => id));
      await rm(join(options.folder, log.id), { recursive: true, force: true });
    },
    async stop() {
      stopping = true;
      await harness.stop(2_000);
      await mcp.close();
      await Promise.allSettled([...computers.values()].map((computer) => computer.stop()));
    },
  };
}
