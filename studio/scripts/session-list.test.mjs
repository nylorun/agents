import assert from "node:assert/strict";
import test from "node:test";
import {
  agentRefParts,
  filterSessions,
  loadSessions,
  needsPerson,
  sessionFilter,
  sessionTone,
  sessionsPath,
  sortSessions,
} from "../web/src/session-list.ts";
import { fullTime, shortTime } from "../web/src/time-format.ts";

const row = (session, lastEventAt, createdAt = null) => ({ session, lastEventAt, createdAt });

test("sortSessions orders by last activity, falling back to when a session opened", () => {
  const sessions = [
    row("a", "2026-10-15T10:00:00.000Z"),
    row("b", null, "2026-10-15T12:00:00.000Z"),
    row("c", null, null),
    row("d", "2026-10-15T11:00:00.000Z"),
  ];
  assert.deepEqual(
    sortSessions(sessions, "newest").map((s) => s.session),
    ["b", "d", "a", "c"],
  );
  // A session with no time goes last in either order.
  assert.deepEqual(
    sortSessions(sessions, "oldest").map((s) => s.session),
    ["a", "d", "b", "c"],
  );
});

test("sortSessions breaks ties by id and leaves its input as it was", () => {
  const sessions = [row("z", "2026-10-15T10:00:00Z"), row("y", "2026-10-15T10:00:00Z"), row("x", null)];
  assert.deepEqual(sortSessions(sessions, "newest").map((s) => s.session), ["y", "z", "x"]);
  assert.deepEqual(sessions.map((s) => s.session), ["z", "y", "x"]);
});

test("loadSessions reads every page when the Runtime offers session reads", async () => {
  const cursors = [];
  const client = {
    hostFeatures: async () => ["session-reads"],
    sessions: {
      page: async ({ limit, cursor }) => {
        assert.equal(limit, 200);
        cursors.push(cursor);
        const item = (id) => ({
          id,
          agent: { name: "orders", version: 2, hash: "h" },
          workspace: "ws_1",
          metadata: {},
          ownerUserId: "u",
          status: "idle",
          activeTurnId: null,
          lastTurnId: null,
          createdAt: "2026-10-15T10:00:00.000Z",
          lastEventAt: "2026-10-15T11:00:00.000Z",
        });
        return cursor === undefined
          ? { sessions: [item("s1")], nextCursor: "next" }
          : { sessions: [item("s2")], nextCursor: null };
      },
    },
    listSessions: async () => assert.fail("the plain list is not read"),
  };
  const sessions = await loadSessions(client);
  assert.deepEqual(cursors, [undefined, "next"]);
  assert.deepEqual(sessions[1], {
    session: "s2",
    workspace: "ws_1",
    agent: "orders@2",
    ownerUserId: "u",
    status: "idle",
    createdAt: "2026-10-15T10:00:00.000Z",
    lastEventAt: "2026-10-15T11:00:00.000Z",
  });
});

test("loadSessions falls back to the plain list, with no times, without session reads", async () => {
  const client = {
    hostFeatures: async () => [],
    sessions: { page: async () => assert.fail("no pages without the feature") },
    listSessions: async () => ({
      sessions: [{ id: "s1", workspace: "ws_1", agent: null, ownerUserId: "u", status: "idle", activeTurnId: null }],
    }),
  };
  assert.deepEqual(await loadSessions(client), [
    { session: "s1", workspace: "ws_1", agent: null, ownerUserId: "u", status: "idle", createdAt: null, lastEventAt: null },
  ]);
});

test("shortTime shows the time today, the day this year, and the date before", () => {
  const now = new Date(2026, 9, 16, 15, 0);
  assert.equal(shortTime(new Date(2026, 9, 16, 9, 5).toISOString(), now), "09:05");
  assert.equal(shortTime(new Date(2026, 9, 15, 23, 59).toISOString(), now), "Oct 15, 23:59");
  assert.equal(shortTime(new Date(2025, 0, 2, 8, 0).toISOString(), now), "Jan 2, 2025");
  assert.equal(shortTime("not a time", now), "");
  assert.equal(fullTime(new Date(2026, 9, 16, 9, 5, 7).toISOString()), "2026-10-16 09:05:07");
});

test("the sessions list filters by agent name, workspace and status, read from the query", () => {
  const sessions = [
    { session: "a", agent: "triage@2", workspace: "ws_1", status: "idle" },
    { session: "b", agent: "triage@3", workspace: "ws_2", status: "waiting" },
    { session: "c", agent: "review@1", workspace: "ws_1", status: "idle" },
    { session: "d", agent: null, workspace: "ws_3", status: "failed" },
  ];
  const ids = (filter) => filterSessions(sessions, filter).map((s) => s.session);
  assert.deepEqual(ids({}), ["a", "b", "c", "d"]);
  assert.deepEqual(ids({ agent: "triage" }), ["a", "b"]);
  assert.deepEqual(ids({ workspace: "ws_1" }), ["a", "c"]);
  assert.deepEqual(ids({ agent: "triage", status: "waiting" }), ["b"]);
  assert.deepEqual(sessionFilter("?agent=triage&workspace=&status=idle&x=1"), { agent: "triage", status: "idle" });
  assert.equal(sessionsPath(), "/sessions");
  assert.equal(sessionsPath({ agent: "team/triage", status: "idle" }), "/sessions?agent=team%2Ftriage&status=idle");
});

test("the Workspace filter is every workspace, the kept ones, or one by id", () => {
  const sessions = [
    { session: "a", agent: "triage@2", workspace: "team/build", status: "idle" },
    { session: "b", agent: "triage@3", workspace: "ws_own", status: "idle" },
    { session: "c", agent: "review@1", workspace: "kept", status: "idle" },
  ];
  const kept = new Set(["team/build"]);
  const ids = (filter) => filterSessions(sessions, filter, kept).map((s) => s.session);
  assert.deepEqual(ids({ workspaces: "kept" }), ["a"]);
  // A workspace may be named "kept": `?workspace=` names one, `?workspaces=kept` the kept ones.
  assert.deepEqual(ids({ workspace: "kept" }), ["c"]);
  assert.deepEqual(filterSessions(sessions, { workspaces: "kept" }).map((s) => s.session), []);
  assert.deepEqual(sessionFilter("?workspaces=kept"), { workspaces: "kept" });
  assert.deepEqual(sessionFilter("?workspaces=other"), {});
  // One workspace wins over the kept ones.
  assert.deepEqual(sessionFilter("?workspace=team%2Fbuild&workspaces=kept"), { workspace: "team/build" });
  assert.equal(sessionsPath({ workspaces: "kept" }), "/sessions?workspaces=kept");
  assert.equal(sessionsPath({ workspace: "team/build", workspaces: "kept" }), "/sessions?workspace=team%2Fbuild");
  assert.equal(sessionsPath({ agent: "triage", workspaces: "kept", status: "idle" }), "/sessions?agent=triage&workspaces=kept&status=idle");
});

test("a session's status reads as busy, waiting on a person, failed, done or idle", () => {
  assert.equal(sessionTone("running"), "busy");
  assert.equal(sessionTone("runnable"), "busy");
  for (const status of ["waiting", "paused", "uncertain"]) assert.equal(sessionTone(status), "warn");
  assert.equal(sessionTone("failed"), "error");
  assert.equal(sessionTone("completed"), "ok");
  assert.equal(sessionTone("idle"), "idle");
});

test("an agent version splits into its name and version; a person is needed while a session waits", () => {
  assert.deepEqual(agentRefParts("team@corp/triage@12"), { name: "team@corp/triage", version: 12 });
  assert.equal(agentRefParts(null), undefined);
  assert.equal(agentRefParts("triage"), undefined);
  assert.equal(agentRefParts("triage@x"), undefined);
  for (const status of ["waiting", "paused", "uncertain"]) assert.equal(needsPerson(status), true);
  for (const status of ["running", "idle", "failed", "completed"]) assert.equal(needsPerson(status), false);
});
