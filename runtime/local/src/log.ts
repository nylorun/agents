/**
 * The record of every session: one S2 stream each, on this computer. A session's state is a fold
 * of its stream, so nothing else is stored and a stopped Runtime goes on from the last record.
 */
import { S2, AppendInput, AppendRecord } from "@s2-dev/streamstore";
import type { AgentManifest, ToolRule } from "@nylorun/core/contracts";
import { applyUpdate, type McpFacts } from "@nylorun/core/harness-api";
import type { AgentEnvironment, GitRepository } from "@nylorun/core/folder";
import type { Resource, RunFile } from "@nylorun/core/runtime-api";
import { sha256, type Files } from "./files.js";

const BASIN = "nylorun-local";
const PREFIX = "sessions/";
/** S2 takes 1 MiB in one append; what is past this goes to a file the record names. */
const APPEND_BYTES = 768 * 1024;

export interface LogEvent {
  readonly type: string;
  readonly [field: string]: any;
}

export interface Ask {
  readonly effectId: string;
  readonly toolName: string;
  readonly server?: string;
  /** The tool's own name on its server. */
  readonly tool?: string;
  readonly input: unknown;
  /** What the agent's rule says of it. */
  readonly reason?: string;
}

interface Effect {
  readonly requestHash: string;
  readonly toolName?: string;
  outcome?: unknown;
  answer?: { readonly approved: boolean };
}

export interface SessionState {
  agent: string;
  folder: string;
  createdAt: string;
  model: string;
  manifest: AgentManifest;
  environment: AgentEnvironment;
  headers: Record<string, Record<string, string>>;
  /** The agent's own when the session began, and those a person added in it. */
  rules?: readonly ToolRule[];
  /** The agent's version. A session of an earlier release has none. */
  version?: string;
  workspace: string;
  ports: number[];
  /** Session-level Git repositories cloned into `/workspace`. */
  repositories?: readonly GitRepository[];
  /** Whether its computer was made before. */
  computer: boolean;
  /** The task it is a run of, and what the run was started with. */
  task?: string;
  description?: string;
  /** Who does the work, when it isn't Nylorun's own agent. */
  by?: string;
  plugins?: readonly string[];
  resources?: readonly Resource[];
  /** The name of each resource's copy in `/workspace`. */
  copies?: readonly string[];
  machine?: string;
  /** What the person's own agent said at the end. */
  said?: string;
  /** What it does now, in a few words. */
  doing?: string;
  files: RunFile[];
  changed?: number;
  appliedAt?: string;
  cleared?: boolean;
  title?: string;
  inbox: { id: string; text: string }[];
  effects: Map<string, Effect>;
  asks: Ask[];
  transcript: any[];
  /** Where `transcript` last changed: the harness keeps its own copy for as long as this stays the same. */
  cursor: number;
  /** The entries a failed turn left behind. nylorun 0.45 and earlier could save the next turn on top of them. */
  dropped?: any[];
  mcp?: McpFacts;
  harness?: unknown;
  turn?: { id: string; checkpoint: any; before: any[] };
  /** How the last turn ended. */
  last?: { status: "completed" | "failed" | "cancelled"; error?: string; at: string };
}

/** A tool call in a few words. */
function doingOf(tool: string, input: any): string {
  const detail = input?.command ?? input?.path ?? input?.url;
  return (typeof detail === "string" ? (tool === "bash" ? detail : `${tool} ${detail}`) : tool).replaceAll(/\s+/g, " ").slice(0, 160);
}

const FOLD: Record<string, (s: SessionState, e: LogEvent & { seq: number; at: string }) => unknown> = {
  "session.created": (s, { type: _type, seq: _seq, at, ...fields }) => Object.assign(s, fields, { createdAt: at }),
  "computer.started": (s) => (s.computer = true),
  "message.user": (s, e) => ((s.title ??= String(e.text).slice(0, 120)), s.inbox.push({ id: e.id, text: [e.text, e.note].filter(Boolean).join("\n\n") })),
  "message.steered": (s, e) => (s.inbox = s.inbox.filter(({ id }) => !e.ids.includes(id))),
  "turn.started": (s, e) => {
    s.inbox = s.inbox.filter(({ id }) => id !== e.message);
    s.turn = { id: e.turnId, checkpoint: e.checkpoint, before: s.transcript };
    s.effects = new Map();
  },
  "turn.resumed": (s, e) => (s.turn!.checkpoint = e.checkpoint),
  "effect.intent": (s, e) => s.effects.set(e.effectId, { requestHash: e.requestHash, toolName: e.toolName }),
  "effect.outcome": (s, e) => {
    const effect = s.effects.get(e.effectId);
    if (effect) effect.outcome = e.outcome;
    const shared = effect?.toolName === "share_file" ? e.outcome?.value?.output?.files : undefined;
    for (const { fileId: id, name, contentType, size } of Array.isArray(shared) ? shared : [])
      if (id) s.files = [...s.files.filter((file) => file.id !== id), { id, name, contentType, size }];
  },
  "interaction.requested": (s, e) => s.asks.push({ effectId: e.effectId, toolName: e.toolName, server: e.server, tool: e.tool, input: e.input, reason: e.reason }),
  "interaction.answered": (s, e) => {
    s.asks = s.asks.filter(({ effectId }) => effectId !== e.effectId);
    s.effects.get(e.effectId)!.answer = { approved: e.approved };
    if (e.rule) s.rules = [...(s.rules ?? []), e.rule];
  },
  // An approval is used once: a call it let run is not run again after a restart.
  "tool.started": (s, e) => {
    s.effects.get(e.effectId)!.answer = undefined;
    s.doing = doingOf(e.toolName, e.input);
  },
  "agent.message": (s, e) => (s.said = e.text),
  "changes.saved": (s, e) => (s.changed = e.files),
  "changes.applied": (s, e) => (s.appliedAt = e.at),
  "computer.deleted": (s) => (s.cleared = true),
  "session.mcp": (s, e) => (s.mcp = e.mcp),
  "transcript.updated": (s, e) => {
    const base = e.update.keep > s.transcript.length ? (s.dropped ?? s.transcript) : s.transcript;
    s.transcript = applyUpdate(base, e.update) as any[];
    s.cursor = e.seq;
  },
  "turn.state": (s, e) => (s.harness = e.state),
  "turn.completed": (s, e) => ((s.last = { status: "completed", at: e.at }), (s.turn = undefined), (s.asks = [])),
  "turn.failed": (s, e) => {
    if (s.turn) {
      s.dropped = s.transcript;
      s.transcript = s.turn.before;
      s.cursor = e.seq;
    }
    s.last = { status: e.status === "cancelled" ? "cancelled" : "failed", ...(e.message ? { error: e.message } : {}), at: e.at };
    s.asks = [];
    s.turn = undefined;
  },
};

/** `ended` hears of each turn's end, once it is recorded. */
export async function openStore(url: string, key: string, files: Files, ended: (log: SessionLog) => void = () => undefined) {
  const s2 = new S2({ accessToken: key, endpoints: { account: url, basin: url } });
  await s2.basins.ensure({ basin: BASIN, config: { createStreamOnAppend: true, defaultStreamConfig: { retentionPolicy: { infinite: {} } } } });
  const basin = s2.basin(BASIN);
  return {
    session: (id: string) => new SessionLog(id, basin.stream(PREFIX + id), files, ended),
    remove: (id: string) => basin.streams.delete({ stream: PREFIX + id }),
    async ids(): Promise<string[]> {
      const ids: string[] = [];
      for await (const { name, deletedAt } of basin.streams.listAll({ prefix: PREFIX })) if (!deletedAt) ids.push(name.slice(PREFIX.length));
      return ids;
    },
  };
}
export type Store = Awaited<ReturnType<typeof openStore>>;

export class SessionLog {
  readonly state = { inbox: [], effects: new Map(), asks: [], transcript: [], cursor: -1, computer: false, ports: [], files: [] } as unknown as SessionState;
  #next = 0;
  #writes: Promise<unknown> = Promise.resolve();

  constructor(
    readonly id: string,
    private readonly stream: ReturnType<ReturnType<S2["basin"]>["stream"]>,
    private readonly files: Files,
    private readonly ended: (log: SessionLog) => void = () => undefined,
  ) {}

  #apply(seq: number, event: LogEvent) {
    this.#next = seq + 1;
    FOLD[event.type]?.(this.state, { ...event, seq } as never);
  }

  async #parse(body: string): Promise<LogEvent> {
    const event = JSON.parse(body) as LogEvent;
    return event.type === "file" ? JSON.parse((await this.files.defined(event.sha256)).toString("utf8")) : event;
  }

  async load(): Promise<this> {
    const { tail } = await this.stream.checkTail();
    while (this.#next < tail.seqNum)
      for (const { seqNum, body } of (await this.stream.read({ start: { from: { seqNum: this.#next } } })).records) this.#apply(seqNum, await this.#parse(body));
    return this;
  }

  /**
   * Saves `events`, all or none, and then folds them. A second writer of the stream is refused by
   * its sequence number. Answers the last one's number.
   */
  append(...events: LogEvent[]): Promise<number> {
    const write = this.#writes.then(async () => {
      if (events.length === 0) return this.#next - 1;
      const at = new Date().toISOString();
      const stamped = events.map((event) => ({ ...event, at }));
      const bodies = stamped.map((event) => JSON.stringify(event));
      const sizes = bodies.map((body) => Buffer.byteLength(body));
      let total = sizes.reduce((sum, size) => sum + size, 0);
      for (const index of sizes.map((_, i) => i).sort((a, b) => sizes[b]! - sizes[a]!)) {
        if (total <= APPEND_BYTES) break;
        const hash = sha256(bodies[index]!);
        await this.files.define(hash, bodies[index]!);
        bodies[index] = JSON.stringify({ type: "file", sha256: hash });
        total -= sizes[index]! - bodies[index]!.length;
      }
      await this.stream.append(AppendInput.create(bodies.map((body) => AppendRecord.string({ body })), { matchSeqNum: this.#next }));
      for (const event of stamped) this.#apply(this.#next, event);
      if (stamped.some(({ type }) => type === "turn.completed" || type === "turn.failed")) this.ended(this);
      return this.#next - 1;
    });
    this.#writes = write.catch(() => undefined);
    return write;
  }

  /** Every event from `from`, then each new one, until the reader stops or the session is deleted. The state holds each before the reader gets it. */
  async *follow(from: number, signal?: AbortSignal): AsyncGenerator<{ seq: number; event: LogEvent }> {
    const session = await this.stream.readSession({ start: { from: { seqNum: from }, clamp: true } });
    signal?.addEventListener("abort", () => void session.cancel().catch(() => undefined), { once: true });
    for await (const { seqNum, body, headers } of session) {
      // The log's own mark at the end of a stream that was deleted: a header without a name.
      if (headers?.some(([name]) => name === "")) return;
      const event = await this.#parse(body);
      // The record can come before the append that wrote it has answered and been folded.
      if (seqNum >= this.#next) await this.#writes;
      yield { seq: seqNum, event };
    }
  }
}

/** The last answer the agent gave: its text, or as JSON what its output schema asks for. */
export function answerOf(log: SessionLog): string | undefined {
  const last = log.state.transcript.findLast((entry) => entry.kind === "candidate");
  const words = last?.candidate.output.flatMap((part: { type: string; text?: string; value?: unknown }) => (part.type === "text" ? [part.text!] : part.type === "json" ? [JSON.stringify(part.value)] : []));
  return words?.length ? words.join("") : undefined;
}
