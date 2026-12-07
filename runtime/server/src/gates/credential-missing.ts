/**
 * `credential.missing`: a session event egress-gate writes when a sandbox's request to a host one
 * of the session's provider variables may be set on goes without it, since the credential provider
 * had no value (`404 not_found`). It names the variable and the host, with the provider's `reason`
 * and `vault` when it gave them: never a value. Once per session, turn, variable and host in a
 * process, so a command retrying in a loop records it once.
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

/**
 * Writes `credential.missing` on the session's record, in its running turn, once per turn,
 * variable and host; a session that is gone gets nothing.
 */
export function credentialMissingRecorder(store: SessionStore, logger?: Logger): CredentialMissingReport {
  const recorded = new Set<string>();
  return (sessionId, facts) => {
    void (async () => {
      const session = await store.tx((t) => t.get<Session>("sessions", sessionId));
      if (!session) return;
      const turn = typeof session.activeTurnId === "string" ? session.activeTurnId : null;
      const key = JSON.stringify([sessionId, turn, facts.name, facts.host]);
      if (recorded.has(key)) return;
      recorded.add(key);
      if (recorded.size > RECORDED_MAX) recorded.delete(recorded.values().next().value!);
      try {
        await store.tx((t) =>
          t.event(sessionId, turn, "credential.missing", facts, { source: { kind: "egress-gate", id: "runtime" } }),
        );
      } catch (error) {
        // Not written: the next request may write it.
        recorded.delete(key);
        throw error;
      }
    })()
      .catch((error: unknown) =>
        logger?.warn("credential_missing_record_failed", {
          sessionId,
          host: facts.host,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
  };
}
