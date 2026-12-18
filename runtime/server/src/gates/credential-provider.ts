/**
 * The credential provider: a service outside the Runtime that holds a person's keys
 * and adds them to the requests their Agents' sandboxes send, so the Runtime never sees a value.
 * The Host's operator names it with `NYLORUN_CREDENTIAL_PROVIDER_URL` and
 * `NYLORUN_CREDENTIAL_PROVIDER_TOKEN` (Host feature `credential-provider`); without them nothing
 * here runs.
 *
 * Three calls, each with `Authorization: Bearer <token>`:
 * - `POST <url>/v1/hosts` `{ agentId, owner }` → `{ hosts: (string | { host, header?, format? })[] }`:
 *   the hosts the owner's keys are bound to, each an exact host name or a `*.<suffix>` pattern
 *   (`*.googleapis.com`), with the header the key goes in (v2). A pattern matches as `network.allow`'s do: `run.googleapis.com` and
 *   `a.b.googleapis.com`, never `googleapis.com` itself. An IP literal or a malformed entry is
 *   dropped. egress-gate lets a pod Agent's sandbox reach them (inside the Tenant's egress
 *   ceiling), terminates TLS for them on 443 and hands each request on;
 * - `POST <url>/v1/environment` `{ agentId, owner }` → `{ variables: Entry[] }`: the variables each
 *   of a pod Agent's segments sets, under the vault's own. An entry is a name (`"X"`,
 *   set to the stand-in `nylorun_managed`, as before v0.26), `{ name, standIn }` (set to that
 *   stand-in, shaped like the vendor's keys) or `{ name, value }` (set to that plain value, a
 *   setting beside a key and never a secret). A `standIn` or `value` is 1 to 1,024 printable
 *   characters, with no control character or line break; an entry with anything else, or a name
 *   a shell can't set, is dropped, and the first entry for a name wins;
 * - `ANY <url>/v1/forward/<path and query>`: one request of the sandbox's, with its headers as it
 *   sent them (its own `Authorization` or inject header included, which the provider replaces),
 *   plus `nylorun-provider-host`, `-agent`, `-owner` and, in place of a bearer the sandbox's own
 *   `Authorization` would clash with, `nylorun-provider-token`. The provider sends it on to
 *   `https://<host>/<path>` and streams the answer back (`egress-credentials.ts`). Retires with
 *   egress-gate;
 * - `POST <url>/v1/fetch` `{ agentId, owner, host }` → `{ value }` (v2): the whole header
 *   value of the owner's key for `host`, asked by the keys provider beside Agent Substrate's
 *   egress after the Tenant allowed it, never by the Runtime. `404` when there is no such key.
 *
 * With `NYLORUN_CREDENTIAL_PROVIDER_SESSIONS=on` (Host feature `session-credentials`), two more
 * calls ask for one session's credentials, whoever owns it:
 * - `POST <url>/v1/session/variables` `{ tenantId, sessionId, agent? }` →
 *   `{ variables: { name, hosts, header?, format? }[], unavailable?: { name, hosts, header?, reason,
 *   vault? }[] }`: the variables the session's sandbox sees, each set to the stand-in
 *   `nylorun_managed`, and the hosts egress may set its value on (in `header`, `Authorization`
 *   when not named; `format` is the provider's own business). A variable with no hosts is set but
 *   never released. `unavailable` names the variables the session's sandbox can't use, with why:
 *   `reason` `none` (an org vault holds it, but none the sandbox attaches), or `needs_value` or
 *   `needs_sign_in` with the `vault` (the first attached vault holding it has no value). Each is
 *   set to the same stand-in, so a script runs as if it were there, and egress-gate refuses a
 *   request that sends that stand-in to one of its hosts (`credential.missing`). An entry with
 *   another `reason`, or a name `variables` holds, is dropped; a `vault` that is not a short name
 *   is left out. Names, hosts and header only: never a value;
 * - `POST <url>/v1/session/credential` `{ tenantId, sessionId, agent?, target }`, where `target` is
 *   `{ kind: "mcp", url }`, `{ kind: "model", provider }` or `{ kind: "variable", name, host,
 *   header? }` (`header`: the request carried the stand-in in that header, not the variable's own,
 *   so the value is for it: `Bearer {value}` in `authorization`, the bare value in any other) →
 *   `{ headers }`, `{ apiKey }` or `{ value }` (the whole header value), each with an optional
 *   `expiresAt` (ISO 8601); `404 { code: "not_found", reason?, vault? }` when there is none, where
 *   `reason` (`none`, `needs_sign_in` or `needs_value`) and `vault` say why, passed on as they are
 *   to the session's events (`credential.missing`, `tool.completed` `error.credential`); either is
 *   dropped when it is not one of those, or not a short name.
 * `agent` is `{ name, version }`, the agent manifest the session pinned, when the Host can read it
 * (`sessionAgent`): a provider can then answer with the agent's own credentials for a session it
 * never saw opened, such as one an agent's A2A, MCP or AG-UI endpoint started. A provider that
 * doesn't read it ignores it; a failed read leaves it out and is logged.
 * Their answers are kept per Tenant, session and target for `credentialProvider.sessionCacheMs`
 * (30 s), or until `expiresAt` when that comes first, in at most `cacheEntries` entries (the least
 * recently used go first); concurrent asks for one entry share one call; a failure is kept for
 * `retryMs`; an entry past its time is never answered. A caller whose upstream refused a credential
 * drops its entry (`dropSessionCredential`) and asks again.
 *
 * Only an Agent with an owner (its owner guard) is asked about by the first three; one without
 * gets nothing and no call. An answer is kept per Agent and owner for `credentialProvider.cacheMs` (15 s). A call
 * that fails (unreachable, slow past `timeoutMs`, a non-2xx answer, a body of another shape)
 * answers nothing, kept for `retryMs`, so the gate refuses what it refused before; it is logged
 * once until a call succeeds again. The token is never logged.
 */
import { CREDENTIAL_MISSING_REASONS, ENVIRONMENT_SECRET_SENTINEL, type CredentialMissingReason } from "@nylorun/core/contracts";
import { isSandboxHostPattern } from "@nylorun/core/define";
import type { SessionAgent, SessionAgentOf } from "../store/postgres/session-agent.js";
import type { Logger } from "../tenant/types.js";
import { hostTuning } from "../tuning.js";

/** The headers the engine adds to a request it hands to the provider's forward route. */
export const PROVIDER_HEADERS = {
  /** The host the sandbox addressed, e.g. `api.vercel.com`. */
  host: "nylorun-provider-host",
  /** The Agent (the egress sandbox) the request comes from. */
  agent: "nylorun-provider-agent",
  /** The Agent's owner, e.g. `u:<org>:<user>`. */
  owner: "nylorun-provider-owner",
  /** The provider's token: the sandbox's own `Authorization` header is left as it sent it. */
  token: "nylorun-provider-token",
} as const;

/** Every header of this prefix a sandbox sends is dropped before the engine sets its own. */
export const PROVIDER_HEADER_PREFIX = "nylorun-provider-";

/** The most host names, or variables, one answer may hold; the rest are ignored. */
const ANSWER_MAX = 256;

/** A variable name a shell can set. */
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** A stand-in or plain value: 1 to 1,024 printable characters, no control character or line break. */
const VALUE = /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]{1,1024}$/u;

/** A host an owner's key is bound to, and the header the key goes in. */
export interface ProviderHost {
  readonly host: string;
  readonly header: string;
}

/** One variable a pod Agent's segments set: its name and the value the sandbox sees. */
export interface ProviderVariable {
  readonly name: string;
  /** The stand-in (`nylorun_managed` unless the provider names another) or a plain value. */
  readonly value: string;
}

/** Where the provider is and its token (`StackConfig.credentialProvider`). */
export interface CredentialProviderSettings {
  /** `NYLORUN_CREDENTIAL_PROVIDER_URL`, without a trailing slash. */
  readonly url: string;
  /** `NYLORUN_CREDENTIAL_PROVIDER_TOKEN`. */
  readonly token: string;
  /** `NYLORUN_CREDENTIAL_PROVIDER_SESSIONS=on`: the session calls are made. */
  readonly sessions?: boolean;
}

/** What one session's credential is asked for (`POST <url>/v1/session/credential`). */
export type SessionCredentialTarget =
  | { readonly kind: "mcp"; readonly url: string }
  | { readonly kind: "model"; readonly provider: string }
  | {
      readonly kind: "variable";
      readonly name: string;
      readonly host: string;
      /**
       * The request header the value goes in, lowercase, when it isn't the variable's own: the
       * provider answers the value for that header (`Bearer {value}` for `authorization`, the bare
       * value for any other), not in the variable's format.
       */
      readonly header?: string;
    };

/** One variable a session's sandbox sees, and the hosts its value may be set on. */
export interface SessionVariable {
  readonly name: string;
  /** Lowercase exact host names or `*.<suffix>` patterns; none: the variable is never released. */
  readonly hosts: readonly string[];
  /** The header the value goes in. */
  readonly header: string;
}

/**
 * A variable the session's sandbox can't use: an org vault holds it, but none the sandbox
 * attaches (`none`), or the first attached vault holding it has no value (`needs_value`,
 * `needs_sign_in`, with that `vault`).
 */
export interface UnavailableSessionVariable extends SessionVariable {
  readonly reason: CredentialMissingReason;
  /** The attached vault without a value. */
  readonly vault?: string;
}

/** A `/v1/session/variables` answer: the variables a session may use, and those it can't. */
export interface SessionVariables {
  readonly variables: readonly SessionVariable[];
  readonly unavailable: readonly UnavailableSessionVariable[];
}

/**
 * The provider's answer for one target: `found` with the target's own field (`headers` for an MCP
 * server, `apiKey` for a model, `value` for a variable), `none` (`404 not_found`, with the
 * `reason` and `vault` it gave), or `unavailable` (any other answer, none in time, or a body of
 * another shape).
 */
export type SessionCredential =
  | {
      readonly status: "found";
      readonly headers?: Readonly<Record<string, string>>;
      readonly apiKey?: string;
      readonly value?: string;
      readonly expiresAt?: string;
    }
  | ({ readonly status: "none" } & CredentialMissing)
  | { readonly status: "unavailable"; readonly reason: string };

/** Why the provider has no credential for a target, as its `404 not_found` said, when it did. */
export interface CredentialMissing {
  readonly reason?: CredentialMissingReason;
  /** The vault whose credential is not ready. */
  readonly vault?: string;
}

export interface CredentialProvider {
  /** The provider's base URL, without a trailing slash. */
  readonly url: string;
  /**
   * The variables session `sessionId` of Tenant `tenantId` sees, with their hosts, and those its
   * workspace can't use; none of either when the provider fails. Present with
   * `NYLORUN_CREDENTIAL_PROVIDER_SESSIONS=on` only.
   */
  sessionVariables?(tenantId: string, sessionId: string): Promise<SessionVariables>;
  /** One credential of the session. Present with `NYLORUN_CREDENTIAL_PROVIDER_SESSIONS=on` only. */
  sessionCredential?(tenantId: string, sessionId: string, target: SessionCredentialTarget): Promise<SessionCredential>;
  /** Forgets the kept answer for `target`, so the next ask calls the provider: its upstream refused it. */
  dropSessionCredential?(tenantId: string, sessionId: string, target: SessionCredentialTarget): void;
  /**
   * The variables `agentId`'s sessions set, each with its stand-in or plain value; none without
   * an owner.
   */
  environment(agentId: string, owner: string | undefined): Promise<readonly ProviderVariable[]>;
  /**
   * The hosts `owner`'s keys are bound to (lowercase): exact names and `*.<suffix>` patterns, to
   * match as `network.allow`'s do (`egressAllows`); none without an owner.
   */
  hosts(agentId: string, owner: string | undefined): Promise<readonly string[]>;
  /**
   * The same hosts, each with the header its key goes in (contract v2). Optional for a
   * provider an embedder supplies: without it every host's key goes in `Authorization`.
   */
  keyedHosts?(agentId: string, owner: string | undefined): Promise<readonly ProviderHost[]>;
  /** Where one request to `path` (origin form, `/v2/projects?x=1`) is handed. */
  forwardUrl(path: string): URL;
  /** The headers that go with it, the provider's token among them. */
  forwardHeaders(at: { readonly host: string; readonly agentId: string; readonly owner: string }): Record<string, string>;
}

type Call = "hosts" | "environment" | "session/variables" | "session/credential";

export function createCredentialProvider(
  settings: CredentialProviderSettings,
  options: {
    readonly logger: Logger;
    /** Tests replace the HTTP client. */
    readonly fetch?: typeof fetch;
    /** The agent a session runs, sent with each session call when known. */
    readonly sessionAgent?: SessionAgentOf;
  },
): CredentialProvider {
  const url = settings.url.replace(/\/+$/, "");
  const { logger } = options;
  const fetchImpl = options.fetch ?? fetch;
  const cache = new Map<string, { readonly until: number; readonly value: readonly unknown[] }>();
  const pending = new Map<string, Promise<readonly unknown[]>>();
  /** The calls failing now: each is logged once, until one succeeds. */
  const failing = new Set<Call>();

  /** What a call answers: the list, and whether it failed. */
  type Answer = { readonly ok: boolean; readonly value: readonly unknown[] };

  function fail(call: Call, agentId: string, reason: string, fields: Record<string, unknown> = {}): Answer {
    logFailure(call, reason, { agentId, ...fields });
    return { ok: false, value: [] };
  }

  /** Logs a failing call once, until one succeeds. */
  function logFailure(call: Call, reason: string, fields: Record<string, unknown>): void {
    if (failing.has(call)) return;
    failing.add(call);
    logger.warn("credential_provider_failed", { call, reason, ...fields });
  }

  async function ask(call: Call, agentId: string, owner: string): Promise<Answer> {
    let response: Response;
    try {
      response = await fetchImpl(`${url}/v1/${call}`, {
        method: "POST",
        headers: { authorization: `Bearer ${settings.token}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ agentId, owner }),
        signal: AbortSignal.timeout(hostTuning().credentialProvider.timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "Error";
      return fail(call, agentId, name === "TimeoutError" ? "timeout" : "unreachable", {
        code: (error as { cause?: { code?: unknown } })?.cause?.code ?? name,
      });
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return fail(call, agentId, "status", { status: response.status });
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return fail(call, agentId, "not_json");
    }
    const list = (body as Record<string, unknown> | null)?.[call === "hosts" ? "hosts" : "variables"];
    if (!Array.isArray(list)) return fail(call, agentId, "shape");
    if (failing.delete(call)) logger.info("credential_provider_recovered", { call });
    return { ok: true, value: call === "hosts" ? hostsOf(list) : variablesOf(list) };
  }

  function answer(call: Call, agentId: string, owner: string | undefined): Promise<readonly unknown[]> {
    if (owner === undefined || owner === "") return Promise.resolve([]);
    const key = `${call}\u0000${agentId}\u0000${owner}`;
    const cached = cache.get(key);
    if (cached && Date.now() < cached.until) return Promise.resolve(cached.value);
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;
    const tuning = hostTuning().credentialProvider;
    const asked = ask(call, agentId, owner)
      .catch(() => fail(call, agentId, "failed"))
      .then(({ ok, value }) => {
        // A failure is kept for `retryMs`, an answer for `cacheMs`.
        const ttl = ok ? tuning.cacheMs : tuning.retryMs;
        cache.delete(key);
        cache.set(key, { until: Date.now() + ttl, value });
        if (cache.size > tuning.cacheEntries) cache.delete(cache.keys().next().value!);
        return value;
      })
      .finally(() => pending.delete(key));
    pending.set(key, asked);
    return asked;
  }

  /** One session call's answer: its status and JSON body, or why it failed. */
  async function post(
    call: Extract<Call, `session/${string}`>,
    body: Record<string, unknown>,
  ): Promise<{ readonly status: number; readonly body: unknown } | { readonly failed: string; readonly fields?: Record<string, unknown> }> {
    let response: Response;
    try {
      response = await fetchImpl(`${url}/v1/${call}`, {
        method: "POST",
        headers: { authorization: `Bearer ${settings.token}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(hostTuning().credentialProvider.timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "Error";
      return {
        failed: name === "TimeoutError" ? "timeout" : "unreachable",
        fields: { code: (error as { cause?: { code?: unknown } })?.cause?.code ?? name },
      };
    }
    let answer: unknown;
    try {
      answer = await response.json();
    } catch {
      answer = undefined;
    }
    return { status: response.status, body: answer };
  }

  /** Session answers: per key, until their time, the least recently used dropped first. */
  const sessionCache = new Map<string, { readonly until: number; readonly value: unknown }>();
  const sessionPending = new Map<string, Promise<unknown>>();

  /**
   * The kept answer for `key` while its time lasts, else `load`'s, shared by concurrent asks and
   * kept for the time it names (none for 0). An answer dropped while it was asked is not kept.
   */
  function kept<T>(key: string, load: () => Promise<{ readonly value: T; readonly ttl: number }>): Promise<T> {
    const hit = sessionCache.get(key);
    if (hit) {
      sessionCache.delete(key);
      if (Date.now() < hit.until) {
        sessionCache.set(key, hit);
        return Promise.resolve(hit.value as T);
      }
    }
    const inFlight = sessionPending.get(key);
    if (inFlight) return inFlight as Promise<T>;
    const asked: Promise<T> = load()
      .then(({ value, ttl }) => {
        if (ttl > 0 && sessionPending.get(key) === asked) {
          sessionCache.set(key, { until: Date.now() + ttl, value });
          if (sessionCache.size > hostTuning().credentialProvider.cacheEntries)
            sessionCache.delete(sessionCache.keys().next().value!);
        }
        return value;
      })
      .finally(() => {
        if (sessionPending.get(key) === asked) sessionPending.delete(key);
      });
    sessionPending.set(key, asked);
    return asked;
  }

  /** What names a session to the provider: its Tenant, its id and, when known, its agent. */
  async function sessionOf(tenantId: string, sessionId: string): Promise<Record<string, unknown>> {
    let agent: SessionAgent | undefined;
    try {
      agent = await options.sessionAgent?.(tenantId, sessionId);
    } catch (error) {
      logger.warn("credential_provider_session_agent_failed", {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { tenantId, sessionId, ...(agent ? { agent: { name: agent.name, version: agent.version } } : {}) };
  }

  const sessionKey = (kind: string, tenantId: string, sessionId: string, target?: SessionCredentialTarget) =>
    JSON.stringify([kind, tenantId, sessionId, ...(target ? [targetKey(target)] : [])]);

  async function askVariables(tenantId: string, sessionId: string): Promise<{ value: SessionVariables; ttl: number }> {
    const tuning = hostTuning().credentialProvider;
    const call = "session/variables";
    const failed = (reason: string, fields: Record<string, unknown> = {}) => {
      logFailure(call, reason, { sessionId, ...fields });
      return { value: { variables: [], unavailable: [] }, ttl: tuning.retryMs };
    };
    const answer = await post(call, await sessionOf(tenantId, sessionId));
    if ("failed" in answer) return failed(answer.failed, answer.fields);
    if (answer.status < 200 || answer.status > 299) return failed("status", { status: answer.status });
    const body = answer.body as Record<string, unknown> | null | undefined;
    if (!Array.isArray(body?.variables)) return failed("shape");
    if (failing.delete(call)) logger.info("credential_provider_recovered", { call });
    return { value: sessionVariablesOf(body.variables, body.unavailable), ttl: tuning.sessionCacheMs };
  }

  async function askCredential(
    tenantId: string,
    sessionId: string,
    target: SessionCredentialTarget,
  ): Promise<{ value: SessionCredential; ttl: number }> {
    const tuning = hostTuning().credentialProvider;
    const call = "session/credential";
    const failed = (reason: string, fields: Record<string, unknown> = {}) => {
      logFailure(call, reason, { sessionId, kind: target.kind, ...fields });
      return { value: { status: "unavailable" as const, reason }, ttl: tuning.retryMs };
    };
    const answer = await post(call, { ...(await sessionOf(tenantId, sessionId)), target });
    if ("failed" in answer) return failed(answer.failed, answer.fields);
    const body = answer.body as Record<string, unknown> | null | undefined;
    // Only the provider's own `not_found` means none: a route that isn't there is a failure.
    if (answer.status === 404 && body?.code === "not_found") {
      if (failing.delete(call)) logger.info("credential_provider_recovered", { call });
      return { value: { status: "none", ...missingOf(body) }, ttl: tuning.sessionCacheMs };
    }
    if (answer.status < 200 || answer.status > 299) return failed("status", { status: answer.status });
    const found = sessionCredentialOf(target, body);
    if (!found) return failed("shape");
    if (failing.delete(call)) logger.info("credential_provider_recovered", { call });
    // Kept until `expiresAt` when that comes first; an answer already past it is used once.
    const left = found.expiresAt === undefined ? Infinity : Date.parse(found.expiresAt) - Date.now();
    return { value: found, ttl: Math.max(0, Math.min(tuning.sessionCacheMs, left)) };
  }

  const sessionCalls: Pick<CredentialProvider, "sessionVariables" | "sessionCredential" | "dropSessionCredential"> =
    settings.sessions
      ? {
          sessionVariables: (tenantId, sessionId) =>
            kept(sessionKey("variables", tenantId, sessionId), () => askVariables(tenantId, sessionId)),
          sessionCredential: (tenantId, sessionId, target) =>
            kept(sessionKey("credential", tenantId, sessionId, target), () => askCredential(tenantId, sessionId, target)),
          dropSessionCredential(tenantId, sessionId, target) {
            const key = sessionKey("credential", tenantId, sessionId, target);
            sessionCache.delete(key);
            sessionPending.delete(key);
          },
        }
      : {};

  return {
    url,
    ...sessionCalls,
    environment: (agentId, owner) => answer("environment", agentId, owner) as Promise<readonly ProviderVariable[]>,
    hosts: async (agentId, owner) => ((await answer("hosts", agentId, owner)) as readonly ProviderHost[]).map((entry) => entry.host),
    keyedHosts: (agentId, owner) => answer("hosts", agentId, owner) as Promise<readonly ProviderHost[]>,
    forwardUrl: (path) => new URL(`${url}/v1/forward${path.startsWith("/") ? path : `/${path}`}`),
    forwardHeaders: ({ host, agentId, owner }) => ({
      [PROVIDER_HEADERS.host]: host,
      [PROVIDER_HEADERS.agent]: agentId,
      [PROVIDER_HEADERS.owner]: owner,
      [PROVIDER_HEADERS.token]: settings.token,
    }),
  };
}

/** An HTTP header name (RFC 9110 token). */
const HEADER = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;

/**
 * The hosts of a `/v1/hosts` answer (contract v2): each entry is a host name or a
 * `*.<suffix>` pattern, or `{ host, header?, format? }` naming the header the key goes in
 * (`Authorization` by default; `format` is the source's own business). Lowercase, without a
 * trailing root dot, once each, the first entry for a host winning; an IP literal or a malformed
 * entry is dropped.
 */
function hostsOf(list: readonly unknown[]): readonly ProviderHost[] {
  const hosts = new Map<string, ProviderHost>();
  for (const item of list) {
    if (hosts.size >= ANSWER_MAX) break;
    const entry =
      typeof item === "string"
        ? { host: item, header: undefined }
        : item !== null && typeof item === "object" && typeof (item as { host?: unknown }).host === "string"
          ? { host: (item as { host: string }).host, header: (item as { header?: unknown }).header }
          : undefined;
    if (!entry) continue;
    const host = entry.host.toLowerCase().replace(/\.$/, "");
    if (!isSandboxHostPattern(host) || hosts.has(host)) continue;
    if (entry.header !== undefined && (typeof entry.header !== "string" || !HEADER.test(entry.header))) continue;
    hosts.set(host, { host, header: (entry.header as string | undefined) ?? "Authorization" });
  }
  return [...hosts.values()];
}

/**
 * The variables of a `/v1/environment` answer, each with the value the sandbox sees: a bare name is
 * the stand-in `nylorun_managed`, `{ name, standIn }` that stand-in, `{ name, value }` that value.
 * Any other entry is dropped, and the first entry for a name wins.
 */
function variablesOf(list: readonly unknown[]): readonly ProviderVariable[] {
  const variables = new Map<string, ProviderVariable>();
  for (const item of list) {
    if (variables.size >= ANSWER_MAX) break;
    const variable = variableOf(item);
    if (variable && !variables.has(variable.name)) variables.set(variable.name, variable);
  }
  return [...variables.values()];
}

function variableOf(item: unknown): ProviderVariable | undefined {
  if (typeof item === "string") return VARIABLE.test(item) ? { name: item, value: ENVIRONMENT_SECRET_SENTINEL } : undefined;
  if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
  const { name, standIn, value } = item as Record<string, unknown>;
  if (typeof name !== "string" || !VARIABLE.test(name)) return undefined;
  // Exactly one of the two: an entry naming both, or neither, is not one the engine can read.
  if ((standIn === undefined) === (value === undefined)) return undefined;
  const set = standIn ?? value;
  return typeof set === "string" && VALUE.test(set) ? { name, value: set } : undefined;
}

/** A header value, a key or a variable's value: 1 to 8,192 characters, no control character. */
const SECRET = /^[^\p{Cc}\p{Zl}\p{Zp}]{1,8192}$/u;

/** A vault the provider names: 1 to 256 printable characters, no control character or line break. */
const VAULT = /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]{1,256}$/u;

/**
 * The `reason` and `vault` of a `404 not_found` body, each kept only when it is one the
 * contract names (a reason) or a short name (a vault).
 */
function missingOf(body: Record<string, unknown> | null | undefined): CredentialMissing {
  const reason = body?.reason;
  const vault = body?.vault;
  return {
    ...(typeof reason === "string" && (CREDENTIAL_MISSING_REASONS as readonly string[]).includes(reason)
      ? { reason: reason as CredentialMissingReason }
      : {}),
    ...(typeof vault === "string" && VAULT.test(vault) ? { vault } : {}),
  };
}

/** A target as one cache key: its fields in a fixed order. */
function targetKey(target: SessionCredentialTarget): string {
  switch (target.kind) {
    case "mcp":
      return JSON.stringify(["mcp", target.url]);
    case "model":
      return JSON.stringify(["model", target.provider]);
    case "variable":
      return JSON.stringify(["variable", target.name, target.host.toLowerCase(), target.header?.toLowerCase() ?? null]);
  }
}

/**
 * The variables of a `/v1/session/variables` answer: each `{ name, hosts, header? }` with a name a
 * shell can set; its hosts lowercase, malformed ones and IP literals dropped; its header
 * `Authorization` when not named. Any other entry is dropped, and the first entry for a name wins.
 * `unavailable` (optional: an older provider sends none, and anything but a list is read as none)
 * is read the same way, each entry also with a `reason` the contract names, else dropped, and its
 * `vault` when that is a short name; a name `variables` holds is dropped from it.
 */
export function sessionVariablesOf(list: readonly unknown[], unavailableList?: unknown): SessionVariables {
  const variables = new Map<string, SessionVariable>();
  for (const item of list) {
    if (variables.size >= ANSWER_MAX) break;
    const variable = sessionVariableOf(item);
    if (variable && !variables.has(variable.name)) variables.set(variable.name, variable);
  }
  const unavailable = new Map<string, UnavailableSessionVariable>();
  for (const item of Array.isArray(unavailableList) ? unavailableList : []) {
    if (unavailable.size >= ANSWER_MAX) break;
    const variable = sessionVariableOf(item);
    if (!variable || variables.has(variable.name) || unavailable.has(variable.name)) continue;
    const { reason, vault } = missingOf(item as Record<string, unknown>);
    if (reason === undefined) continue;
    unavailable.set(variable.name, { ...variable, reason, ...(vault === undefined ? {} : { vault }) });
  }
  return { variables: [...variables.values()], unavailable: [...unavailable.values()] };
}

/** One `{ name, hosts, header? }` entry of a `/v1/session/variables` answer, or undefined. */
function sessionVariableOf(item: unknown): SessionVariable | undefined {
  if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
  const { name, hosts, header } = item as Record<string, unknown>;
  if (typeof name !== "string" || !VARIABLE.test(name)) return undefined;
  if (hosts !== undefined && !Array.isArray(hosts)) return undefined;
  if (header !== undefined && (typeof header !== "string" || !HEADER.test(header))) return undefined;
  const named = new Set<string>();
  for (const host of (hosts ?? []) as unknown[]) {
    if (typeof host !== "string" || named.size >= ANSWER_MAX) continue;
    const lower = host.toLowerCase().replace(/\.$/, "");
    if (isSandboxHostPattern(lower)) named.add(lower);
  }
  return { name, hosts: [...named], header: (header as string | undefined) ?? "Authorization" };
}

/**
 * The credential of a `/v1/session/credential` answer for `target`, or undefined for a body of
 * another shape: `headers` (names lowercased) for an MCP server, `apiKey` for a model, `value` for
 * a variable, and an optional `expiresAt` that is a time.
 */
function sessionCredentialOf(
  target: SessionCredentialTarget,
  body: Record<string, unknown> | null | undefined,
): Extract<SessionCredential, { status: "found" }> | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const { expiresAt } = body;
  if (expiresAt !== undefined && (typeof expiresAt !== "string" || !Number.isFinite(Date.parse(expiresAt)))) return undefined;
  const expiry = expiresAt === undefined ? {} : { expiresAt: expiresAt as string };
  switch (target.kind) {
    case "mcp": {
      const { headers } = body;
      if (!headers || typeof headers !== "object" || Array.isArray(headers)) return undefined;
      const entries = Object.entries(headers as Record<string, unknown>);
      if (entries.length === 0 || entries.length > 32) return undefined;
      const sent: Record<string, string> = {};
      for (const [name, value] of entries) {
        if (!HEADER.test(name) || typeof value !== "string" || !SECRET.test(value)) return undefined;
        sent[name.toLowerCase()] = value;
      }
      return { status: "found", headers: sent, ...expiry };
    }
    case "model":
      return typeof body.apiKey === "string" && SECRET.test(body.apiKey)
        ? { status: "found", apiKey: body.apiKey, ...expiry }
        : undefined;
    case "variable":
      return typeof body.value === "string" && SECRET.test(body.value)
        ? { status: "found", value: body.value, ...expiry }
        : undefined;
  }
}
