import { describe, expect, it } from "vitest";
import { newWorkspaceId } from "../src/compatibility.js";
import {
  AgentVersionRefSchema,
  AgentViewSchema,
  DeleteSessionResponseSchema,
  DeleteSessionsResponseSchema,
  DeleteWorkspaceResponseSchema,
  ListSessionsResponseV19Schema,
  ListWorkspaceEventsResponseSchema,
  ListWorkspacesResponseSchema,
  PatchWorkspaceRequestSchema,
  PutSessionRequestSchema,
  PutSessionRequestV19Schema,
  PutWorkspaceRequestSchema,
  SessionPageV19Schema,
  SessionViewSchema,
  SessionViewV19Schema,
  WORKSPACE_EVENT_PAYLOADS,
  WORKSPACE_EVENT_TYPES,
  WorkspaceEventSchema,
  WorkspaceIdSchema,
  WorkspacePageSchema,
  WorkspaceViewSchema,
  isWorkspaceId,
  parseAgentRef,
  workspaceGranted,
} from "../src/contracts.js";

const now = "2026-12-04T00:00:00.000Z";

const workspace = {
  id: "ws_01jd8x3k5v4m2q7r9t0w6y8z1a",
  keep: true,
  metadata: { team: "billing" },
  owner: null,
  state: "sleeping",
  attention: [],
  desired: "on",
  compute: { state: "stopped" },
  kind: "pod",
  sandbox: { harness: "nylorun", lifecycle: {} },
  sandboxAgent: { name: "triage", version: 3 },
  limits: {
    artifacts: { fileBytes: 1, totalBytes: 2 },
    skills: { totalBytes: 3 },
    disk: { versionBytes: 4, versionEntries: 5 },
  },
  sessions: [{ id: "s1", ownerUserId: "application", status: "idle", activeTurnId: null }],
  disk: { latestVersion: null, operation: null },
  deleteAt: null,
  lastUsedAt: now,
  createdAt: now,
  updatedAt: now,
};

const session = {
  id: "s1",
  agent: { name: "triage", version: 3, hash: "sha256:abc" },
  workspace: workspace.id,
  metadata: { ticket: "T-1" },
  ownerUserId: "application",
  manifestHash: "sha256:def",
  status: "idle",
  activeTurnId: null,
  queuedMessages: 0,
  harness: "nylorun",
  mcpSnapshot: null,
  mcpDiagnostics: [],
  model: null,
  uncertainEffects: [],
};

describe("protocol 19: agent references", () => {
  it("names an agent and, optionally, its version", () => {
    expect(parseAgentRef("triage")).toEqual({ name: "triage" });
    expect(parseAgentRef("triage@3")).toEqual({ name: "triage", version: 3 });
    expect(AgentVersionRefSchema.parse("triage@3")).toBe("triage@3");
    for (const bad of ["", "triage@", "triage@0", "triage@latest", "-triage", "a/b"]) {
      expect(parseAgentRef(bad)).toBeUndefined();
      expect(AgentVersionRefSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("protocol 19: workspaces", () => {
  it("takes the Runtime's ws_ ids and hierarchical ids, and grants by prefix", () => {
    expect(isWorkspaceId(newWorkspaceId())).toBe(true);
    expect(WorkspaceIdSchema.parse("users/alice/build")).toBe("users/alice/build");
    for (const bad of ["", "/build", "a//b", "a b", "x".repeat(201)]) expect(isWorkspaceId(bad)).toBe(false);
    expect(workspaceGranted(["users/alice/*"], "users/alice/build")).toBe(true);
    expect(workspaceGranted(["users/alice/*"], "users/bob/build")).toBe(false);
    expect(workspaceGranted(undefined, "build")).toBe(false);
  });

  it("parses a workspace put and patch, and refuses an agent or unknown fields", () => {
    expect(
      PutWorkspaceRequestSchema.parse({
        idempotencyKey: "k1",
        metadata: { team: "billing" },
        keep: false,
        owner: null,
        from: { workspace: "ws_other", version: "latest" },
      }),
    ).toMatchObject({ keep: false, from: { version: "latest" } });
    expect(PutWorkspaceRequestSchema.parse({})).toEqual({});
    expect(PutWorkspaceRequestSchema.safeParse({ manifest: "triage" }).success).toBe(false);
    expect(PutWorkspaceRequestSchema.safeParse({ metadata: { "-bad": "x" } }).success).toBe(false);
    expect(PutWorkspaceRequestSchema.safeParse({ from: { agent: "x", version: 1 } }).success).toBe(false);
    expect(PatchWorkspaceRequestSchema.parse({ keep: true, metadata: {} })).toEqual({ keep: true, metadata: {} });
    expect(PatchWorkspaceRequestSchema.safeParse({ from: { workspace: "x", version: 1 } }).success).toBe(false);
  });

  it("reads a workspace with its sandbox and retention, and no manifest", () => {
    expect(WorkspaceViewSchema.parse(workspace)).toEqual(workspace);
    expect(WorkspaceViewSchema.parse({ ...workspace, kind: "none", sandbox: null, sandboxAgent: null, keep: false, deleteAt: now }))
      .toMatchObject({ kind: "none", keep: false, deleteAt: now });
    for (const removed of ["manifest", "resolvedVersion", "tracking", "slots", "forkedFrom", "nextWakeAt", "labels", "harness"])
      expect(WorkspaceViewSchema.safeParse({ ...workspace, [removed]: null }).success).toBe(false);
    expect(WorkspaceViewSchema.safeParse({ ...workspace, kind: "virtual" }).success).toBe(false);
    expect(ListWorkspacesResponseSchema.parse({ workspaces: [workspace] }).workspaces).toHaveLength(1);
    expect(WorkspacePageSchema.parse({ workspaces: [], nextCursor: null })).toEqual({ workspaces: [], nextCursor: null });
    expect(DeleteWorkspaceResponseSchema.parse({ id: workspace.id, deleted: true, sessions: 2 })).toMatchObject({ sessions: 2 });
    expect(DeleteWorkspaceResponseSchema.safeParse({ id: workspace.id, deleted: true }).success).toBe(false);
  });

  it("leaves the protocol 18 Agent view as it was", () => {
    expect(AgentViewSchema.safeParse(workspace).success).toBe(false);
    expect(AgentViewSchema.shape.manifest).toBeDefined();
  });

  it("types each workspace event's payload, with no trigger, memory, fork or move events", () => {
    expect(Object.keys(WORKSPACE_EVENT_PAYLOADS).sort()).toEqual([...WORKSPACE_EVENT_TYPES].sort());
    for (const type of WORKSPACE_EVENT_TYPES) expect(type).toMatch(/^workspace\./);
    for (const gone of ["run", "trigger_created", "memory_updated", "forked", "outdated", "version_changed", "start_failed"])
      expect(WORKSPACE_EVENT_TYPES).not.toContain(`workspace.${gone}`);
    expect(
      WORKSPACE_EVENT_PAYLOADS["workspace.repointed"].parse({ from: null, to: { name: "triage", version: 2 }, kept: true }),
    ).toMatchObject({ to: { version: 2 } });
    expect(WORKSPACE_EVENT_PAYLOADS["workspace.repointed"].safeParse({ from: null, to: { name: "t", version: 2 }, kept: false }).success).toBe(false);
    expect(WORKSPACE_EVENT_PAYLOADS["workspace.deleted"].parse({ reason: "session" })).toEqual({ reason: "session" });
    expect(
      WORKSPACE_EVENT_PAYLOADS["workspace.egress"].safeParse({
        workspaceId: workspace.id,
        host: "api.github.com",
        port: 443,
        outcome: "allowed",
        mode: "tunnel",
        credentialBound: false,
        bytesUp: 1,
        bytesDown: 2,
        durationMs: 3,
        startedAt: now,
        runningTurns: [],
      }).success,
    ).toBe(true);
    const event = {
      schema: "nylorun.workspace-event/1",
      eventId: "e1",
      tenantId: "tn_1",
      workspaceId: workspace.id,
      seq: 0,
      time: now,
      type: "workspace.created",
      payload: { keep: true, metadata: {} },
    };
    expect(ListWorkspaceEventsResponseSchema.parse({ events: [event] }).events[0]).toEqual(event);
    expect(WorkspaceEventSchema.safeParse({ ...event, schema: "nylorun.agent-event/1" }).success).toBe(false);
    expect(WorkspaceEventSchema.safeParse({ ...event, type: "agent.created" }).success).toBe(false);
  });
});

describe("protocol 19: sessions", () => {
  it("opens a session on an agent version, in a workspace or its own", () => {
    expect(PutSessionRequestV19Schema.parse({ requestId: "r1", agent: "triage" })).toEqual({ requestId: "r1", agent: "triage" });
    expect(
      PutSessionRequestV19Schema.parse({
        requestId: "r1",
        agent: "triage@3",
        workspace: workspace.id,
        metadata: { ticket: "T-1" },
        ownerUserId: "alice",
        info: { title: "x" },
        role: "builder",
      }),
    ).toMatchObject({ agent: "triage@3", workspace: workspace.id });
    // A session id in place of a workspace id: that session's workspace.
    expect(PutSessionRequestV19Schema.parse({ requestId: "r1", agent: "triage", workspace: "s1" }).workspace).toBe("s1");
    for (const bad of [
      { requestId: "r1" },
      { requestId: "r1", agent: "triage@latest" },
      { requestId: "r1", agent: "triage", workspace: "" },
      { requestId: "r1", agent: "triage", metadata: { k: "\n" } },
      { requestId: "r1", agent: "triage", keep: true },
    ])
      expect(PutSessionRequestV19Schema.safeParse(bad).success).toBe(false);
    // Protocol 18's request still names an Agent instance and an owner.
    expect(PutSessionRequestSchema.safeParse({ requestId: "r1", agent: "triage" }).success).toBe(false);
  });

  it("reads a session with its pinned agent, workspace and metadata in place of agentId", () => {
    expect(SessionViewV19Schema.parse(session)).toEqual(session);
    expect(SessionViewV19Schema.parse({ ...session, agent: null, deletedAt: now })).toMatchObject({ agent: null, deletedAt: now });
    expect(SessionViewV19Schema.safeParse({ ...session, agentId: "a" }).success).toBe(false);
    expect(SessionViewV19Schema.safeParse({ ...session, manifest: null }).success).toBe(false);
    expect(SessionViewV19Schema.safeParse({ ...session, agent: { name: "triage", version: 3 } }).success).toBe(false);
    expect(SessionViewSchema.safeParse(session).success).toBe(false);
    const summary = { id: "s1", agent: session.agent, workspace: workspace.id, metadata: {}, ownerUserId: "application", status: "idle", activeTurnId: null };
    expect(ListSessionsResponseV19Schema.parse({ sessions: [summary] }).sessions[0]).toEqual(summary);
    expect(
      SessionPageV19Schema.parse({
        sessions: [{ ...summary, lastTurnId: null, createdAt: now, lastEventAt: null }],
        nextCursor: "c",
      }).nextCursor,
    ).toBe("c");
    expect(ListSessionsResponseV19Schema.safeParse({ sessions: [{ ...summary, agentId: "a" }] }).success).toBe(false);
  });

  it("answers a delete, one or by metadata", () => {
    expect(DeleteSessionResponseSchema.parse({ id: "s1", deleted: true, workspaceDeleted: true })).toMatchObject({ workspaceDeleted: true });
    expect(DeleteSessionResponseSchema.safeParse({ id: "s1", deleted: true }).success).toBe(false);
    expect(DeleteSessionsResponseSchema.parse({ deleted: ["s1", "s2"] })).toEqual({ deleted: ["s1", "s2"] });
  });
});
