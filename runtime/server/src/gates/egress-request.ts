/**
 * `egress.request`: one session event per model call, and per outbound request that carries a
 * credential (an MCP server's, or one egress-gate set on a sandbox's request). It names the host,
 * the method, the answer's status and how long it took, where the credential came from (the
 * workspace's vault or the outside credential provider) and, when the gate could read it from its
 * socket, the TLS version, key exchange group and cipher. Never a header value, a path or a body.
 *
 * TLS facts come from the socket the request went on: for `https.request` (MCP servers through
 * `guardedFetch`, egress-gate's upstream) that socket itself; for `fetch` (the model providers'
 * clients) the last connection undici opened to the host, from its `undici:client:connected`
 * diagnostics channel, since a pooled connection serves many calls. A credentialed request whose
 * key exchange is not a post-quantum (ML-KEM) group logs `egress.classical_key_exchange` once per
 * host and group.
 *
 * Events are written after the request, never waited for: a failed write is logged and never
 * fails the request.
 */
import { subscribe } from "node:diagnostics_channel";
import type { TLSSocket } from "node:tls";
import type { EventPayload, EventSourceKind } from "@nylorun/core/contracts";
import type { SessionStore } from "../store/types.js";
import type { Session } from "../tenant/context.js";
import type { Logger } from "../tenant/types.js";

/** What TLS a request went over: `TLSv1.3`, the key exchange group, the cipher suite. */
export interface TlsFacts {
  readonly version: string;
  readonly group?: string;
  readonly cipher?: string;
}

/** One request's facts: `egress.request`'s payload. */
export type EgressRequestFacts = EventPayload<"egress.request">;

/** Records one request of `sessionId` (in turn `turnId`, else the session's running one). */
export type EgressRequestReport = (sessionId: string, facts: EgressRequestFacts, turnId?: string) => void;

/** The TLS facts of `socket`, or undefined when it is not a TLS socket that finished its handshake. */
export function tlsFactsOf(socket: unknown): TlsFacts | undefined {
  const tls = socket as Partial<TLSSocket> | null | undefined;
  if (!tls || typeof tls.getProtocol !== "function") return undefined;
  const version = tls.getProtocol();
  if (!version) return undefined;
  const cipher = tls.getCipher?.()?.standardName ?? tls.getCipher?.()?.name;
  // Node names a TLS 1.3 group (`X25519MLKEM768`) as `TLSGroup`, a classical one by its curve.
  const group = (tls.getEphemeralKeyInfo?.() as { name?: unknown } | null | undefined)?.name;
  return {
    version,
    ...(typeof group === "string" && group !== "" ? { group } : {}),
    ...(cipher ? { cipher } : {}),
  };
}

/** Whether a key exchange group is post-quantum: ML-KEM, alone or in a hybrid. */
export function isPostQuantumGroup(group: string | undefined): boolean {
  return group !== undefined && /MLKEM/i.test(group);
}

/** The most hosts whose last `fetch` connection is remembered. */
const FETCH_HOSTS_MAX = 1024;
const fetchConnections = new Map<string, TlsFacts>();
let listening = false;

/** Starts remembering the TLS facts of each connection `fetch` (undici) opens, once per process. */
function listen(): void {
  if (listening) return;
  listening = true;
  subscribe("undici:client:connected", (message) => {
    const { connectParams, socket } = message as { connectParams?: { hostname?: string }; socket?: unknown };
    const host = connectParams?.hostname?.toLowerCase();
    const facts = tlsFactsOf(socket);
    if (!host || !facts) return;
    fetchConnections.delete(host);
    fetchConnections.set(host, facts);
    if (fetchConnections.size > FETCH_HOSTS_MAX) fetchConnections.delete(fetchConnections.keys().next().value!);
  });
}
listen();

/** The TLS facts of the last connection `fetch` opened to `host`, if it opened one. */
export function fetchTls(host: string): TlsFacts | undefined {
  return fetchConnections.get(host.toLowerCase());
}

/** The hosts and groups already warned about: once each. */
const warned = new Set<string>();
const WARNED_MAX = 4096;

/** Warns once per host and group when a credentialed request's key exchange is not post-quantum. */
export function warnClassical(logger: Logger, facts: EgressRequestFacts): void {
  if (!facts.credential || !facts.tls || isPostQuantumGroup(facts.tls.group)) return;
  const key = `${facts.host}\u0000${facts.tls.group ?? ""}`;
  if (warned.has(key)) return;
  if (warned.size >= WARNED_MAX) warned.clear();
  warned.add(key);
  logger.warn("egress.classical_key_exchange", {
    host: facts.host,
    kind: facts.kind,
    version: facts.tls.version,
    ...(facts.tls.group ? { group: facts.tls.group } : {}),
  });
}

/**
 * Writes each request as `egress.request` on its session's record, as `source` (the gate that
 * sent it), in the turn named or else the session's running one; a session that is gone gets
 * nothing. Never waited for: a failure is logged.
 */
export function sessionEgressRecorder(
  store: SessionStore,
  logger: Logger,
  source: Extract<EventSourceKind, "model-gate" | "tool-gate" | "egress-gate">,
): EgressRequestReport {
  return (sessionId, facts, turnId) => {
    warnClassical(logger, facts);
    void store
      .tx(async (t) => {
        const session = await t.get<Session>("sessions", sessionId);
        if (!session) return;
        const turn = turnId ?? (typeof session.activeTurnId === "string" ? session.activeTurnId : null);
        await t.event(sessionId, turn, "egress.request", facts, { source: { kind: source, id: "runtime" } });
      })
      .catch((error: unknown) =>
        logger.warn("egress_request_record_failed", {
          sessionId,
          host: facts.host,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
  };
}
