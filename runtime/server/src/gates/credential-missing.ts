/**
 * Session events about a provider variable on a sandbox's request, never a value:
 * - `credential.missing`: egress-gate's request to a host one of the session's provider variables
 *   may be set on goes without it, since the credential provider had no value (`404 not_found`).
 *   It names the variable and the host, with the provider's `reason` and `vault` when it gave them.
 *   Once per session, turn, variable and host in a process, so a command retrying in a loop
 *   records it once.
 * - `credential.used`: a value went out where egress can't report the request (the keys provider's
 *   decide route on Agent Substrate). Once per session, turn, variable, host and header.
 *
 * Written after the request, never waited for: a failed write is logged and never fails it.
 */
import type { EventPayload } from "@nylorun/core/contracts";
import type { SessionStore } from "../store/types.js";
import type { Session } from "../tenant/context.js";
import type { Logger } from "../tenant/types.js";

/** One missing variable's facts: `credential.missing`'s payload. */
export type CredentialMissingFacts = EventPayload<"credential.missing">;

/** Records that `sessionId`'s variable had no value for a request. */
export type CredentialMissingReport = (sessionId: string, facts: CredentialMissingFacts) => void;

/** The most (session, turn, variable, host) keys remembered; past it, the oldest are forgotten. */
const RECORDED_MAX = 4096;

/** One variable that went out on a request: `credential.used`'s payload. */
export type CredentialUsedFacts = EventPayload<"credential.used">;

/** Records that `sessionId`'s variable went out on a request. */
export type CredentialUsedReport = (sessionId: string, facts: CredentialUsedFacts) => void;

/**
 * Writes `credential.missing` on the session's record, in its running turn, once per turn,
 * variable and host; a session that is gone gets nothing.
 */
export function credentialMissingRecorder(store: SessionStore, logger?: Logger): CredentialMissingReport {
  return oncePerTurn(store, "credential.missing", (facts) => [facts.name, facts.host], logger);
}

/**
 * Writes `credential.used` on the session's record, in its running turn, once per turn,
 * variable, host and header: a command calling an API in a loop records it once.
 */
export function credentialUsedRecorder(store: SessionStore, logger?: Logger): CredentialUsedReport {
  return oncePerTurn(store, "credential.used", (facts) => [facts.name, facts.host, facts.header], logger);
}

function oncePerTurn<T extends "credential.missing" | "credential.used">(
  store: SessionStore,
  type: T,
  keyOf: (facts: EventPayload<T>) => readonly string[],
  logger?: Logger,
): (sessionId: string, facts: EventPayload<T>) => void {
  const recorded = new Set<string>();
  return (sessionId, facts) => {
    void (async () => {
      const session = await store.tx((t) => t.get<Session>("sessions", sessionId));
      if (!session) return;
      const turn = typeof session.activeTurnId === "string" ? session.activeTurnId : null;
      const key = JSON.stringify([sessionId, turn, ...keyOf(facts)]);
      if (recorded.has(key)) return;
      recorded.add(key);
      if (recorded.size > RECORDED_MAX) recorded.delete(recorded.values().next().value!);
      try {
        await store.tx((t) => t.event(sessionId, turn, type, facts, { source: { kind: "egress-gate", id: "runtime" } }));
      } catch (error) {
        // Not written: the next request may write it.
        recorded.delete(key);
        throw error;
      }
    })().catch((error: unknown) =>
      logger?.warn(`${type.replace(".", "_")}_record_failed`, {
        sessionId,
        host: facts.host,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  };
}
