/**
 * The Runtime API client classes, with no Node-only imports. `client.ts` adds `createClient`,
 * which resolves the connection from the environment or the Project link.
 */
import type { JsonValue, SandboxToolName } from "@nylorun/core/define";
import { SANDBOX_TOOL_NAMES, isSandboxToolName } from "@nylorun/core/define";
import { z } from "zod";
import { SCOPES_HEADER, SUBJECT_HEADER } from "@nylorun/core/compatibility";
import {
  SessionManifestViewSchema,
  SessionModelViewSchema,
  DeleteSessionResponseSchema,
  DeleteSessionsResponseSchema,
  ListSessionsResponseSchema,
  type ListSessionsResponse,
  type SessionAgent,
  type SessionModelChoice,
  type SessionModelRecord,
  SessionUsageTotalsSchema,
  ModelCallsPageSchema,
  ToolCallsPageSchema,
  TurnTraceSchema,
  type SessionItemsResponse,
  parseSessionEvent,
  parseSubjectHeaders,
  type SubjectScope,
  type CommandResponse,
  type MessageDelivery,
  type MessageContextItem,
  type LiveEvent,
  type MessagePart,
  type SessionCommand,
  type SandboxComputer,
  type SessionSetupStep,
  type SessionView as CoreSessionView,
} from "@nylorun/core/contracts";
import { SessionsReadClient } from "./reads.js";
import { AccessClient } from "./access.js";
import { SandboxesClient, SessionSecretsClient } from "./sandboxes.js";
import { AgentDefinitionsClient, type AgentSource } from "./agent-definitions.js";
import { FilesClient } from "./files.js";
import { DefinitionFilesClient } from "./definition-files.js";
import { Transport, id, segment, type Destination } from "./http.js";
import { observeSSE } from "./sse.js";

/** Application-principal access to a session's sandbox built-ins. */
export type SessionSandbox = {
  readonly [K in SandboxToolName]: (
    args: Record<string, unknown>,
  ) => Promise<unknown>;
};

function sessionSandboxOf(transport: Transport, sessionId: string): SessionSandbox {
  const call = (tool: SandboxToolName, args: Record<string, unknown>) =>
    transport.json(
      `/v1/sessions/${segment(sessionId)}/sandbox/${segment(tool)}`,
      "POST",
      args,
    );
  const sandbox = {} as Record<SandboxToolName, SessionSandbox[SandboxToolName]>;
  for (const tool of SANDBOX_TOOL_NAMES) {
    if (!isSandboxToolName(tool)) continue;
    sandbox[tool] = (args) => call(tool, args);
  }
  return sandbox as SessionSandbox;
}

function linkedSessionId(event: LiveEvent): string | undefined {
  if (event.type !== "flow.stage_session_opened") return undefined;
  const payload = event.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return undefined;
  const sessionId = (payload as { sessionId?: unknown }).sessionId;
  return typeof sessionId === "string" && sessionId.length > 0
    ? sessionId
    : undefined;
}
export interface SessionView {
  id: string;
  /** The agent version it pinned when it opened; `null` for a session closed before it could pin one. */
  agent: SessionAgent | null;
  /** The session whose sandbox it runs on: its own id, or its root's for a subagent or a flow's session. */
  sandboxOf: string;
  metadata: Record<string, string>;
  ownerUserId: string;
  status: string;
  activeTurnId: string | null;
  waits?: unknown;
  /**
   * The model the session's turns call and why: `source` `manifest` (its agent version's
   * `harness.model`), `role` (the model `harness.roles` names for the role it was opened with,
   * named in `role`), `session` (its own, `setModel`) or `tenant`, with `reason` and `requested`
   * when it falls back to the Tenant's. Null for a flow and while the Tenant has no model; absent
   * from an older Runtime. Each change is a `session.model_changed` event.
   */
  model?: SessionModelRecord | null;
  [key: string]: unknown;
}
/** `AgentsClient.createSession`'s options. */
export interface CreateSessionOptions {
  /** The session's id, which the app chooses. Default: a new UUID. */
  id?: string;
  /**
   * The agent it runs (`client.agents`): `name`, its latest version now, or `name@n`. The
   * session keeps that version for its life.
   */
  agent: string;
  /**
   * `true` keeps the session and its sandbox past the Tenant's retention (`patchSession` changes
   * it). Default `false`.
   */
  keep?: boolean;
  /**
   * Start its sandbox's disk as a copy of another session's disk version (`version`: a number,
   * or `latest`; Host feature `environment-disk-versions`).
   */
  from?: { session: string; version: number | "latest" };
  /** The session's own computer settings (`SandboxComputer`), in place of its agent version's. */
  computer?: SandboxComputer;
  /**
   * The session's own setup steps (Host feature `session-setup-steps`): commands, or input files
   * by hash, each run once on each disk by its `id`, before the agent version's setup commands.
   * `client.sandboxes.addSteps` adds more later.
   */
  steps?: SessionSetupStep[];
  metadata?: Record<string, string>;
  /** Whose session it is. Required of a client acting for a person; an application key's default is `application`. */
  ownerUserId?: string;
  info?: Record<string, unknown>;
  /**
   * The model role the session runs on (Host feature `model-roles`): the model its agent
   * version names for it in `harness.roles` (`roles:` in `AGENT.md`), checked as `harness.model`
   * is. A role the version does not declare is refused (`400 unknown_role`). Fixed once the
   * session exists; without one, the session runs on the version's `harness.model`.
   */
  role?: string;
  /** A first message: sent once the session exists, starting its first turn. */
  message?: string;
  requestId?: string;
}
/** Which sessions `listSessions` answers: those of the agent, with the status and every metadata entry given. */
export interface SessionFilter {
  /** The agent's name. */
  agent?: string;
  status?: string;
  metadata?: Readonly<Record<string, string>>;
}
function sessionQuery(filter: SessionFilter, query = new URLSearchParams()): URLSearchParams {
  if (filter.agent !== undefined) query.set("agent", filter.agent);
  if (filter.status !== undefined) query.set("status", filter.status);
  for (const [key, value] of Object.entries(filter.metadata ?? {})) query.set(`metadata.${key}`, value);
  return query;
}
export interface ActAsOptions {
  /** What the subject may do; the Runtime grants nothing else. Default `["sessions:own"]`. */
  scopes?: readonly SubjectScope[];
}

export class AgentsClient {
  readonly transport: Transport;
  /** The subject this client acts for (`as`), or `undefined` for the principal itself. */
  readonly subject: string | undefined;
  constructor(destination: Destination = {}) {
    this.transport = new Transport(destination);
    this.subject = undefined;
  }
  /**
   * A client that acts for `subject`: every call sends `Nylorun-Subject` and
   * `Nylorun-Scopes`, and the Runtime limits it to the scopes and to the subject's own sessions
   * (Host feature `subject-headers`). For app servers, which authenticate the person
   * themselves and hold the key; nothing is minted, cached or refreshed.
   */
  as(subject: string, options: ActAsOptions = {}): AgentsClient {
    if (this.subject !== undefined)
      throw new Error(`This client already acts for ${this.subject}`);
    const scopes = [...(options.scopes ?? ["sessions:own"])].join(" ");
    const parsed = parseSubjectHeaders(subject, scopes);
    if (!parsed.ok) throw new TypeError(parsed.message);
    const client = Object.create(AgentsClient.prototype) as AgentsClient;
    return Object.assign(client, {
      transport: this.transport.withHeaders({
        [SUBJECT_HEADER]: subject,
        [SCOPES_HEADER]: [...parsed.scopes].join(" "),
      }),
      subject,
    });
  }
  /** The public keys that verify the tokens the Tenant signs. */
  get access(): AccessClient {
    return new AccessClient(this.transport);
  }
  /**
   * Agents (protocol 19): `publish` an agent's next version (a v8 document, what
   * `composeManifest` read, or a built agent with its runtime section), `plan` a publish, read
   * their versions. Sessions run them.
   */
  get agents(): AgentDefinitionsClient {
    return new AgentDefinitionsClient(this.transport);
  }
  /**
   * Each session's sandbox (protocol 21), by session id: read it, change its computer, follow its
   * events, `stop`, `reset`, `snapshot` and `restore` it.
   */
  get sandboxes(): SandboxesClient {
    return new SandboxesClient(this.transport);
  }
  /** Each session's secrets (protocol 21), by session id: write them before a turn needs them. */
  get secrets(): SessionSecretsClient {
    return new SessionSecretsClient(this.transport);
  }
  /** Session files (`/v1/files`): inputs and outputs; upload, list, download with Range, capability links. */
  get files(): FilesClient {
    return new FilesClient(this.transport);
  }
  /** Definition files (`/v1/definition-files`): the skill files a definition names, by content hash. `agents.publish` uploads them itself. */
  get definitionFiles(): DefinitionFilesClient {
    return new DefinitionFilesClient(this.transport);
  }
  /** The Runtime's protocol features, including optional ones such as `transcript-events`. */
  hostFeatures(options: { signal?: AbortSignal } = {}): Promise<readonly string[]> {
    return this.transport.hostFeatures(options.signal);
  }
  get sessions(): SessionsReadClient {
    return new SessionsReadClient(this.transport);
  }
  /** The sessions this client reaches, of the agent, with the status and metadata given. */
  async listSessions(options: SessionFilter & { signal?: AbortSignal } = {}): Promise<ListSessionsResponse> {
    const search = sessionQuery(options).toString();
    return ListSessionsResponseSchema.parse(
      await this.transport.json(`/v1/sessions${search ? `?${search}` : ""}`, "GET", undefined, options.signal),
    );
  }
  /**
   * Opens a session on an agent (`PUT /v1/sessions/{id}`), with a sandbox of its own. With
   * `message`, it then sends it, starting the session's first turn. Answers the session's client.
   */
  async createSession(options: CreateSessionOptions): Promise<SessionClient> {
    const sessionId = options.id ?? id();
    await this.transport.json(`/v1/sessions/${segment(sessionId)}`, "PUT", {
      requestId: options.requestId ?? id(),
      agent: options.agent,
      ...(options.keep === undefined ? {} : { keep: options.keep }),
      ...(options.from === undefined ? {} : { from: options.from }),
      ...(options.computer === undefined ? {} : { computer: options.computer }),
      ...(options.steps === undefined ? {} : { steps: options.steps }),
      ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
      ...(options.ownerUserId === undefined ? {} : { ownerUserId: options.ownerUserId }),
      ...(options.info ? { info: options.info } : {}),
      ...(options.role === undefined ? {} : { role: options.role }),
    });
    const session = this.session(sessionId);
    if (options.message !== undefined) await session.input(options.message, { idempotencyKey: `${sessionId}:first` });
    return session;
  }
  /**
   * Deletes every session with all of `metadata` (`DELETE /v1/sessions?metadata.<key>=<value>`),
   * with its history; a session whose turn runs is skipped. Answers the ids deleted.
   */
  async deleteSessions(options: { metadata: Readonly<Record<string, string>>; signal?: AbortSignal }) {
    const query = sessionQuery({ metadata: options.metadata });
    if (query.size === 0) throw new TypeError("deleteSessions: name at least one metadata entry");
    return DeleteSessionsResponseSchema.parse(
      await this.transport.json(`/v1/sessions?${query}`, "DELETE", undefined, options.signal),
    );
  }
  /**
   * Changes a session (`PATCH /v1/sessions/{id}`): `metadata` replaces its metadata, and `keep`
   * keeps it and its sandbox past the Tenant's retention.
   */
  async patchSession(
    sessionId: string,
    patch: { metadata?: Record<string, string>; keep?: boolean },
    options: { signal?: AbortSignal } = {},
  ): Promise<CoreSessionView> {
    return this.transport.json(`/v1/sessions/${segment(sessionId)}`, "PATCH", { requestId: id(), ...patch }, options.signal);
  }
  session(sessionId: string): SessionClient {
    return new SessionClient(this.transport, sessionId);
  }
}
export type CommandOptions = {
  idempotencyKey: string;
  requestId?: string;
  signal?: AbortSignal;
};
/**
 * A message's options. `delivery` says what a message to a busy session does (protocol 17):
 * `queue` (the default) waits for the running turn to end, `reject` is refused with
 * `409 session_busy`, and `steer` (Host feature `steer`) joins the running turn before its next
 * step; the queued answer's `delivery` says which applied. `removeTools` names the tools the message's turn may not use (Host feature
 * `remove-tools`): a declared tool or an agent used as a tool by its name (in the agent and in
 * the agents it uses as tools), an MCP server's tool as `<server>__<tool>`, a whole MCP server by
 * its name. It applies to the version the session pinned; names that version does not have are ignored. `context` (Host feature
 * `message-context`) holds facts for the message's own turn only: the model reads them
 * after the history on every call of that turn, and later turns leave them out.
 */
export type MessageOptions = CommandOptions & {
  delivery?: MessageDelivery;
  removeTools?: readonly string[];
  context?: readonly MessageContextItem[];
  /**
   * The skill a person starts with this message: one of the agent's skills, offered to the model
   * for this turn even when only a person may start it. Needs the Host feature
   * `person-started-skills`; an unknown name is `400 unknown_skill`.
   */
  skill?: string;
};
export class SessionClient {
  readonly sandbox: SessionSandbox;
  constructor(private readonly transport: Transport, readonly id: string) {
    this.sandbox = sessionSandboxOf(transport, id);
  }
  private get path() {
    return `/v1/sessions/${segment(this.id)}`;
  }
  inspect(signal?: AbortSignal) {
    return this.transport.json<SessionView>(
      this.path,
      "GET",
      undefined,
      signal
    );
  }
  /** Pending waits / interactions from the session inspect view. */
  async pending(signal?: AbortSignal) {
    const view = await this.inspect(signal);
    return view.waits ?? [];
  }
  /** A message answers `queued` when it waits for the running turn (protocol 17). */
  command(command: SessionCommand, signal?: AbortSignal) {
    return this.transport.json<CommandResponse>(
      `${this.path}/commands`,
      "POST",
      command,
      signal
    );
  }
  /**
   * Start a turn. Strings become `message.content`; any other JSON value becomes
   * `message.data`.
   */
  async input(value: string | JsonValue, options: MessageOptions) {
    const base = {
      type: "message" as const,
      requestId: options.requestId ?? id(),
      idempotencyKey: options.idempotencyKey,
      ...(options.delivery ? { delivery: options.delivery } : {}),
      ...(await this.removeToolsOf(options)),
      ...(await this.contextOf(options)),
      ...(await this.skillOf(options)),
    };
    return this.command(
      typeof value === "string"
        ? { ...base, content: value }
        : { ...base, data: value },
      options.signal
    );
  }
  /**
   * Start a turn with text and file parts (protocol 6): a file part names an artifact (upload
   * it with `client.files.upload`), at a version or its latest, and the model reads it, an
   * image as an image and a text file as text.
   */
  async inputParts(parts: readonly MessagePart[], options: MessageOptions) {
    return this.command(
      {
        type: "message",
        requestId: options.requestId ?? id(),
        idempotencyKey: options.idempotencyKey,
        parts: [...parts],
        ...(options.delivery ? { delivery: options.delivery } : {}),
        ...(await this.removeToolsOf(options)),
        ...(await this.contextOf(options)),
        ...(await this.skillOf(options)),
      },
      options.signal
    );
  }
  /** A message's `removeTools`, when it names any; a Runtime without `remove-tools` refuses it. */
  private async removeToolsOf(options: MessageOptions): Promise<{ removeTools?: string[] }> {
    if (!options.removeTools?.length) return {};
    await this.transport.requireFeature("remove-tools", options.signal);
    return { removeTools: [...options.removeTools] };
  }
  /** A message's `context`, when it has any; a Runtime without `message-context` refuses it. */
  private async contextOf(options: MessageOptions): Promise<{ context?: MessageContextItem[] }> {
    if (!options.context?.length) return {};
    await this.transport.requireFeature("message-context", options.signal);
    return { context: options.context.map((item) => ({ ...item })) };
  }
  /** A message's `skill`, when it names one; a Runtime without `person-started-skills` refuses it. */
  private async skillOf(options: MessageOptions): Promise<{ skill?: string }> {
    if (options.skill === undefined) return {};
    await this.transport.requireFeature("person-started-skills", options.signal);
    return { skill: options.skill };
  }
  /** Approve (or deny) a held tool call. Without an idempotency key, a new one is made. */
  approve(interactionId: string, approved: boolean, options: Partial<CommandOptions> = {}) {
    return this.command(
      {
        type: "approve",
        interactionId,
        approved,
        requestId: options.requestId ?? id(),
        idempotencyKey: options.idempotencyKey ?? id(),
      },
      options.signal
    );
  }
  /** Answer a question the agent asked. Without an idempotency key, a new one is made. */
  respond(interactionId: string, value: JsonValue, options: Partial<CommandOptions> = {}) {
    return this.command(
      {
        type: "respond",
        interactionId,
        value,
        requestId: options.requestId ?? id(),
        idempotencyKey: options.idempotencyKey ?? id(),
      },
      options.signal
    );
  }
  cancel(options: CommandOptions & { reason?: string }) {
    return this.command(
      {
        type: "cancel",
        requestId: options.requestId ?? id(),
        idempotencyKey: options.idempotencyKey,
        ...(options.reason ? { reason: options.reason } : {}),
      },
      options.signal
    );
  }
  async manifest(options: { signal?: AbortSignal } = {}) {
    await this.transport.requireFeature("session-reads", options.signal);
    return SessionManifestViewSchema.parse(
      await this.transport.json(`${this.path}/manifest`, "GET", undefined, options.signal),
    );
  }
  /**
   * The model the session's next turn uses (Host feature `session-model`): its own while its
   * provider is connected, else the Tenant's.
   */
  async model(options: { signal?: AbortSignal } = {}) {
    await this.transport.requireFeature("session-model", options.signal);
    return SessionModelViewSchema.parse(
      await this.transport.json(`${this.path}/model`, "GET", undefined, options.signal),
    );
  }
  /**
   * Chooses one of a connected provider's models for this session's turns; the Tenant's model and
   * other sessions' stay as they are. Refused while a turn runs or waits (`409 session_busy`).
   */
  async setModel(choice: SessionModelChoice, options: { signal?: AbortSignal } = {}) {
    await this.transport.requireFeature("session-model", options.signal);
    return SessionModelViewSchema.parse(
      await this.transport.json(
        `${this.path}/model`,
        "PUT",
        { provider: choice.provider, model: choice.model },
        options.signal,
      ),
    );
  }
  /** Clears the session's own model: its next turns use the Tenant's. */
  async clearModel(options: { signal?: AbortSignal } = {}) {
    await this.transport.requireFeature("session-model", options.signal);
    return SessionModelViewSchema.parse(
      await this.transport.json(`${this.path}/model`, "DELETE", undefined, options.signal),
    );
  }
  /**
   * Deletes the session and its history (Host feature `session-delete`): its events and items,
   * turns, queued messages and artifacts, and the sessions of flows it opened. Refused while a
   * turn runs (`409 session_busy`). A session that is gone answers `deleted: false`.
   */
  async delete(options: { signal?: AbortSignal } = {}) {
    await this.transport.requireFeature("session-delete", options.signal);
    return DeleteSessionResponseSchema.parse(
      await this.transport.json(this.path, "DELETE", undefined, options.signal),
    );
  }
  async usage(options: { turnId?: string; signal?: AbortSignal } = {}) {
    await this.transport.requireFeature("session-reads", options.signal);
    const query = new URLSearchParams();
    if (options.turnId !== undefined) query.set("turnId", options.turnId);
    return SessionUsageTotalsSchema.parse(
      await this.transport.json(
        `${this.path}/usage${query.size ? `?${query}` : ""}`,
        "GET",
        undefined,
        options.signal,
      ),
    );
  }
  async modelCalls(
    options: { turnId?: string; limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ) {
    await this.transport.requireFeature("session-reads", options.signal);
    const query = new URLSearchParams({ limit: String(options.limit ?? 50) });
    if (options.turnId !== undefined) query.set("turnId", options.turnId);
    if (options.cursor !== undefined) query.set("cursor", options.cursor);
    return ModelCallsPageSchema.parse(
      await this.transport.json(
        `${this.path}/calls/model?${query}`,
        "GET",
        undefined,
        options.signal,
      ),
    );
  }
  /**
   * The session's tool calls (Host feature `tool-calls`), in the order they were first sent:
   * each one's tool, input, status and sends. `attempts` above 1: a crash re-sent it.
   */
  async toolCalls(
    options: { turnId?: string; limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ) {
    await this.transport.requireFeature("tool-calls", options.signal);
    const query = new URLSearchParams({ limit: String(options.limit ?? 50) });
    if (options.turnId !== undefined) query.set("turnId", options.turnId);
    if (options.cursor !== undefined) query.set("cursor", options.cursor);
    return ToolCallsPageSchema.parse(
      await this.transport.json(`${this.path}/calls/tool?${query}`, "GET", undefined, options.signal),
    );
  }
  /**
   * A turn's trace (Host feature `traces`): its spans as OTLP/HTTP JSON (`resourceSpans`), as
   * the Runtime posts them to an OTLP collector. Post it to a collector's `/v1/traces` to backfill
   * one, or read it without one.
   */
  async trace(turnId: string, options: { signal?: AbortSignal } = {}) {
    await this.transport.requireFeature("traces", options.signal);
    return TurnTraceSchema.parse(
      await this.transport.json(
        `${this.path}/turns/${encodeURIComponent(turnId)}/trace`,
        "GET",
        undefined,
        options.signal,
      ),
    );
  }
  /** `agent` narrows to one agent used as a tool: its delegationId or its path. */
  history(options: {
    cursor?: string;
    agent?: string;
    signal?: AbortSignal;
    limit: number;
  }): Promise<SessionItemsResponse & { tail: boolean }>;
  history(options?: {
    cursor?: string;
    agent?: string;
    signal?: AbortSignal;
  }): Promise<SessionItemsResponse>;
  async history(
    options: { cursor?: string; agent?: string; signal?: AbortSignal; limit?: number } = {},
  ) {
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.agent) query.set("agent", options.agent);
    if (options.limit !== undefined) {
      await this.transport.requireFeature("session-reads", options.signal);
      query.set("limit", String(options.limit));
    }
    const search = query.toString();
    const schema = z.object({ items: z.array(z.unknown()), cursor: z.string().nullable() });
    const page = (
      options.limit === undefined ? schema : schema.extend({ tail: z.boolean() })
    ).parse(
      await this.transport.json(
        `${this.path}/items${search ? `?${search}` : ""}`,
        "GET",
        undefined,
        options.signal,
      ),
    );
    // Typed when the catalog knows the type; a newer Runtime's type stays a bare envelope.
    return {
      items: page.items.map(parseSessionEvent),
      cursor: page.cursor,
      ...("tail" in page ? { tail: page.tail } : {}),
    };
  }
  /**
   * The session's events from `cursor` on, reconnecting from the last one when the connection
   * drops or sends nothing, keepalives included, for `idleTimeoutMs` (default 45 s; `0` never).
   * When `maxEmptyConnections` connections in a row (default 5; `0` never) end with no event and
   * no keepalive, it throws `SSEStreamClosedError` instead of reconnecting from the same cursor.
   */
  async *observe(
    options: {
      cursor?: string;
      signal?: AbortSignal;
      follow?: boolean;
      idleTimeoutMs?: number;
      maxEmptyConnections?: number;
    } = {},
  ) {
    if (!options.follow) {
      yield* this.observeOne(this.id, options);
      return;
    }
    yield* this.observeFollowing(options);
  }

  private async *observeOne(
    sessionId: string,
    options: {
      cursor?: string;
      signal?: AbortSignal;
      idleTimeoutMs?: number;
      maxEmptyConnections?: number;
    },
  ) {
    for await (const frame of observeSSE(
      this.transport,
      `/v1/sessions/${segment(sessionId)}/events`,
      options,
    )) {
      if (frame.event === "heartbeat" || frame.event === "ready") continue;
      yield parseSessionEvent(JSON.parse(frame.data));
    }
  }

  /**
   * Own session stream plus linked agent sessions announced in `flow.stage_session_opened`
   * events, merged by `time` then arrival order.
   */
  private async *observeFollowing(options: {
    cursor?: string;
    signal?: AbortSignal;
    idleTimeoutMs?: number;
    maxEmptyConnections?: number;
  }) {
    const signal = options.signal;
    const linked = new Set<string>();
    const queue: LiveEvent[] = [];
    let wait: (() => void) | undefined;
    let open = 1;
    let failed: unknown;

    const wake = () => {
      wait?.();
      wait = undefined;
    };
    const push = (event: LiveEvent) => {
      queue.push(event);
      queue.sort((a, b) => {
        const byTime = a.time.localeCompare(b.time);
        return byTime !== 0 ? byTime : a.cursor.localeCompare(b.cursor);
      });
      wake();
    };
    const pump = async (
      sessionId: string,
      cursor?: string,
    ): Promise<void> => {
      try {
        for await (const event of this.observeOne(sessionId, {
          cursor,
          signal,
          ...(options.idleTimeoutMs !== undefined ? { idleTimeoutMs: options.idleTimeoutMs } : {}),
          ...(options.maxEmptyConnections !== undefined
            ? { maxEmptyConnections: options.maxEmptyConnections }
            : {}),
        })) {
          push(event);
          const link = linkedSessionId(event);
          if (link && link !== this.id && !linked.has(link)) {
            linked.add(link);
            open += 1;
            void pump(link).finally(() => {
              open -= 1;
              wake();
            });
          }
        }
      } catch (error) {
        if (!signal?.aborted) failed = error;
      }
    };

    void pump(this.id, options.cursor).finally(() => {
      open -= 1;
      wake();
    });

    while (!signal?.aborted) {
      if (failed) throw failed;
      if (queue.length) {
        yield queue.shift()!;
        continue;
      }
      if (open <= 0) return;
      await new Promise<void>((resolve) => {
        wait = resolve;
      });
    }
  }
}

export { RuntimeError, IncompatibleRuntimeError } from "./http.js";
export { SSEIdleTimeoutError, SSEStreamClosedError, SSE_MAX_EMPTY_CONNECTIONS } from "./sse.js";
export type { Destination, IncompatibleReason } from "./http.js";
export type { LiveEvent } from "@nylorun/core/contracts";
export { AccessClient } from "./access.js";
export { SandboxesClient, SessionSecretsClient, runtimeFiles } from "./sandboxes.js";
export type { RuntimeFileBytes, SandboxPatch, SecretInput, SecretRouting } from "./sandboxes.js";
export { AgentDefinitionsClient, ManifestGapsError, agentManifest, requirementGaps } from "./agent-definitions.js";
export { AGENT_FOLDER_FILE, FolderError, FolderInvalidError, diagnosticLine } from "./folder.js";
export type { PackedFolder } from "./folder.js";
export type {
  AgentManifestDocument,
  AgentManifestFromAgent,
  AgentManifestInput,
  AgentManifestSaveOptions,
  AgentSource,
  ComposedManifest,
  DefinitionFiles,
} from "./agent-definitions.js";
