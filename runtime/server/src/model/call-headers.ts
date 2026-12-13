/**
 * A custom endpoint's per-call headers (#493): each `callHeaders` entry's value, from the calling
 * session, for a gateway that attributes or budgets each call, such as by the session's `org`
 * metadata. A source with no value (a missing or empty metadata value, a session whose owner is
 * no person) sends no header, never an empty one.
 */
import type { ModelCallHeaderSource } from "@nylorun/core/contracts";

/**
 * What a model call knows of who makes it, read for the call: the session that owns the
 * sandbox it runs on (a subagent's root), its metadata, and its owner when that is a person.
 */
export interface ModelCaller {
  readonly sessionId: string;
  readonly metadata: Readonly<Record<string, string>>;
  /** The session's owner, when it is a person. */
  readonly owner?: string;
}

export function callHeaders(
  sources: Readonly<Record<string, ModelCallHeaderSource>>,
  caller: ModelCaller,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, source] of Object.entries(sources)) {
    const value =
      source.from === "session.metadata"
        ? caller.metadata[source.key]
        : source.from === "session.id"
        ? caller.sessionId
        : caller.owner;
    if (value) headers[name] = value;
  }
  return headers;
}
