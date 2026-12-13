import type { SessionSummary } from "@/studio-types";

/** The agent version a session pinned, as Studio shows it: `triage@3`; null before it pinned one. */
export function agentRefOf(agent: { name: string; version: number } | null): string | null {
  return agent ? `${agent.name}@${agent.version}` : null;
}

/** The page size Studio reads the session list in (the Runtime's most). */
const SESSION_PAGE = 200;

/** What `loadSessions` needs of the SDK client. */
export type SessionLister = {
  hostFeatures(): Promise<readonly string[]>;
  sessions: {
    page(options: { limit: number; cursor?: string }): Promise<{
      sessions: readonly (Omit<SessionSummary, "session" | "agent"> & {
        id: string;
        agent: { name: string; version: number } | null;
      })[];
      nextCursor: string | null;
    }>;
  };
  listSessions(): Promise<{
    sessions: readonly {
      id: string;
      sandboxOf: string;
      metadata: Record<string, string>;
      agent: { name: string; version: number } | null;
      ownerUserId: string;
      status: string;
    }[];
  }>;
};

/**
 * Every session of the Tenant. With `session-reads` the Runtime's pages carry when each session
 * opened and when its last event was committed; without it the plain list has no times.
 */
export async function loadSessions(client: SessionLister): Promise<SessionSummary[]> {
  if ((await client.hostFeatures()).includes("session-reads")) {
    const sessions: SessionSummary[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.sessions.page({
        limit: SESSION_PAGE,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const s of page.sessions)
        sessions.push({
          session: s.id,
          sandboxOf: s.sandboxOf,
          metadata: s.metadata,
          agent: agentRefOf(s.agent),
          ownerUserId: s.ownerUserId,
          status: s.status,
          createdAt: s.createdAt,
          lastEventAt: s.lastEventAt,
        });
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return sessions;
  }
  const listed = await client.listSessions();
  return listed.sessions.map((s) => ({
    session: s.id,
    sandboxOf: s.sandboxOf,
    metadata: s.metadata,
    agent: agentRefOf(s.agent),
    ownerUserId: s.ownerUserId,
    status: s.status,
    createdAt: null,
    lastEventAt: null,
  }));
}

/** A session's last activity: its last event, else when it opened; null when neither is known. */
export function lastActivity(
  session: Pick<SessionSummary, "createdAt" | "lastEventAt">,
): string | null {
  return session.lastEventAt ?? session.createdAt;
}

export type SessionOrder = "newest" | "oldest";

/**
 * Sessions by last activity, newest or oldest first. A session with no known time goes last in
 * either order; ties keep a stable order by id.
 */
export function sortSessions<T extends Pick<SessionSummary, "session" | "createdAt" | "lastEventAt">>(
  sessions: readonly T[],
  order: SessionOrder,
): T[] {
  const time = (session: T): number | undefined => {
    const at = lastActivity(session);
    const ms = at === null ? Number.NaN : Date.parse(at);
    return Number.isNaN(ms) ? undefined : ms;
  };
  return [...sessions].sort((a, b) => {
    const x = time(a);
    const y = time(b);
    if (x !== y) {
      if (x === undefined) return 1;
      if (y === undefined) return -1;
      return order === "newest" ? y - x : x - y;
    }
    return a.session < b.session ? -1 : a.session > b.session ? 1 : 0;
  });
}

/** An agent version as Studio shows it (`triage@3`), split into its name and version. */
export function agentRefParts(ref: string | null): { name: string; version: number } | undefined {
  if (ref === null) return undefined;
  const at = ref.lastIndexOf("@");
  const version = Number(ref.slice(at + 1));
  return at > 0 && Number.isSafeInteger(version) && version > 0 ? { name: ref.slice(0, at), version } : undefined;
}

/** True when a session waits on a person: an approval, a question, or an uncertain effect. */
export function needsPerson(status: string): boolean {
  return status === "waiting" || status === "paused" || status === "uncertain";
}

/**
 * What the sessions list is filtered on (`/sessions?agent=&status=&metadata=&opened=`): the agent
 * (by name), the status, one metadata entry (`key=value`: how an application groups its sessions,
 * by user or by project), and whether it shows the sessions subagents and flows opened (`opened=1`;
 * by default only the sessions that own their sandbox).
 */
export type SessionFilter = { agent?: string; status?: string; metadata?: string; opened?: true };

const SESSION_FILTERS = ["agent", "status", "metadata"] as const;

/** The filter `search` names. */
export function sessionFilter(search: string): SessionFilter {
  const query = new URLSearchParams(search);
  const filter: SessionFilter = {};
  for (const key of SESSION_FILTERS) {
    const value = query.get(key);
    if (value) filter[key] = value;
  }
  if (query.get("opened") === "1") filter.opened = true;
  return filter;
}

/** `/sessions`, filtered as given. */
export function sessionsPath(filter: SessionFilter = {}): string {
  const query = new URLSearchParams();
  for (const key of SESSION_FILTERS) {
    const value = filter[key];
    if (value !== undefined) query.set(key, value);
  }
  if (filter.opened) query.set("opened", "1");
  const text = query.toString();
  return text ? `/sessions?${text}` : "/sessions";
}

/** A `key=value` metadata filter as its key and value; undefined without a `=`. */
function metadataEntry(text: string): [string, string] | undefined {
  const at = text.indexOf("=");
  return at > 0 ? [text.slice(0, at), text.slice(at + 1)] : undefined;
}

/**
 * The sessions the filter keeps, in the order given: of the agent (by name), with the status and
 * the metadata entry, and, unless `opened`, only those that own their sandbox.
 */
export function filterSessions<T extends Pick<SessionSummary, "session" | "agent" | "sandboxOf" | "metadata" | "status">>(
  sessions: readonly T[],
  filter: SessionFilter,
): T[] {
  const entry = filter.metadata === undefined ? undefined : metadataEntry(filter.metadata);
  return sessions.filter(
    (session) =>
      (filter.agent === undefined || agentRefParts(session.agent)?.name === filter.agent) &&
      (filter.status === undefined || session.status === filter.status) &&
      (filter.metadata === undefined || (entry !== undefined && session.metadata[entry[0]] === entry[1])) &&
      (filter.opened === true || session.sandboxOf === session.session),
  );
}

/** How each session status reads: what runs, what waits on someone, what ended badly. */
export function sessionTone(status: string): "ok" | "warn" | "error" | "busy" | "idle" {
  return status === "running" || status === "runnable"
    ? "busy"
    : needsPerson(status)
      ? "warn"
      : status === "failed"
        ? "error"
        : status === "completed"
          ? "ok"
          : "idle";
}
