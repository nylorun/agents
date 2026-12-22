import { describe, expect, it } from "vitest";
import { newSandboxId } from "../src/compatibility.js";
import {
  AgentVersionRefSchema,
  DeleteSessionResponseSchema,
  DeleteSessionsResponseSchema,
  ListSandboxEventsResponseSchema,
  ListSessionsResponseSchema,
  AddSandboxStepsRequestSchema,
  PatchSandboxRequestSchema,
  PatchSessionRequestSchema,
  PutSessionRequestSchema,
  SANDBOX_EVENT_PAYLOADS,
  SANDBOX_EVENT_TYPES,
  SandboxEventSchema,
  SandboxViewSchema,
  SessionPageSchema,
  SessionViewSchema,
  parseAgentRef,
} from "../src/contracts.js";

const now = "2026-12-04T00:00:00.000Z";

const sandbox = {
  id: "sbx_01kc0000000000000000000000",
  session: "s1",
  keep: true,
  state: "sleeping",
  attention: [],
  desired: "on",
  compute: { state: "stopped" },
  kind: "pod",
  recipe: { harness: "nylorun", lifecycle: {} },
  computer: null,
  agent: { name: "triage", version: 3 },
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
  sandboxOf: "s1",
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

describe("agent references", () => {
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

describe("protocol 21: a session's sandbox", () => {
  it("makes sandbox ids with the sbx_ prefix", () => {
    expect(newSandboxId(1_700_000_000_000)).toMatch(/^sbx_[0-9a-hjkmnp-tv-z]{26}$/);
  });

  it("reads a sandbox by its session, with its version, computer and retention", () => {
    expect(SandboxViewSchema.parse(sandbox)).toEqual(sandbox);
    expect(
      SandboxViewSchema.parse({ ...sandbox, kind: "none", recipe: null, agent: null, keep: false, deleteAt: now }),
    ).toMatchObject({ kind: "none", deleteAt: now });
    // A workspace's fields are gone.
    for (const removed of ["id", "owner", "metadata", "sandboxAgent", "sandbox", "manifest"])
      expect(SandboxViewSchema.safeParse({ ...sandbox, [removed]: null }).success).toBe(false);
    expect(SandboxViewSchema.safeParse({ ...sandbox, kind: "virtual" }).success).toBe(false);
  });

  it("changes a sandbox's computer settings, or clears them", () => {
    expect(PatchSandboxRequestSchema.parse({ computer: { image: "default" } })).toEqual({ computer: { image: "default" } });
    expect(PatchSandboxRequestSchema.parse({ computer: null })).toEqual({ computer: null });
    // Setup steps: a command or files by hash, each with an id.
    const clone = { id: "git:repo", command: "git clone https://example.com/r.git repo" };
    const data = { id: "data", files: { path: "/workspace/data", files: { "a.csv": `sha256:${"a".repeat(64)}` } } };
    expect(AddSandboxStepsRequestSchema.parse({ steps: [clone, data] })).toEqual({ steps: [clone, data] });
    expect(AddSandboxStepsRequestSchema.safeParse({ steps: [] }).success).toBe(false);
    expect(AddSandboxStepsRequestSchema.safeParse({ steps: [{ command: "true" }] }).success).toBe(false);
    expect(AddSandboxStepsRequestSchema.safeParse({ steps: [{ id: "bad id", command: "true" }] }).success).toBe(false);
    expect(AddSandboxStepsRequestSchema.safeParse({ steps: [{ ...clone, files: data.files }] }).success).toBe(false);
    // A command may run after the version's setup commands; a files step may not say so.
    expect(AddSandboxStepsRequestSchema.parse({ steps: [{ ...clone, after: true }] }).steps[0]).toMatchObject({ after: true });
    expect(AddSandboxStepsRequestSchema.safeParse({ steps: [{ ...data, after: true }] }).success).toBe(false);
    expect(PatchSandboxRequestSchema.safeParse({}).success).toBe(false);
    expect(PatchSandboxRequestSchema.safeParse({ computer: null, keep: true }).success).toBe(false);
  });

  it("types each sandbox event's payload", () => {
    expect(Object.keys(SANDBOX_EVENT_PAYLOADS).sort()).toEqual([...SANDBOX_EVENT_TYPES].sort());
    for (const type of SANDBOX_EVENT_TYPES) expect(type).toMatch(/^sandbox\./);
    expect(
      SANDBOX_EVENT_PAYLOADS["sandbox.repointed"].parse({ from: null, to: { name: "triage", version: 2 }, kept: true }),
    ).toMatchObject({ kept: true });
    expect(SANDBOX_EVENT_PAYLOADS["sandbox.deleted"].parse({ reason: "session" })).toEqual({ reason: "session" });
    const event = {
      schema: "nylorun.sandbox-event/1",
      eventId: "e1",
      tenantId: "t1",
      sessionId: "s1",
      seq: 0,
      time: now,
      type: "sandbox.created",
      payload: { keep: false },
    };
    expect(ListSandboxEventsResponseSchema.parse({ events: [event] }).events[0]).toEqual(event);
    expect(SandboxEventSchema.safeParse({ ...event, schema: "nylorun.workspace-event/1" }).success).toBe(false);
    expect(SandboxEventSchema.safeParse({ ...event, type: "workspace.created" }).success).toBe(false);
    expect(SandboxEventSchema.safeParse({ ...event, workspaceId: "ws_1" }).success).toBe(false);
  });
});

describe("protocol 21: sessions", () => {
  it("opens a session on an agent version, with its own sandbox", () => {
    expect(PutSessionRequestSchema.parse({ requestId: "r1", agent: "triage" })).toEqual({ requestId: "r1", agent: "triage" });
    expect(
      PutSessionRequestSchema.parse({
        requestId: "r1",
        agent: "triage@3",
        metadata: { ticket: "T-1" },
        keep: true,
        from: { session: "s0", version: "latest" },
        computer: { image: "default" },
        ownerUserId: "alice",
        info: { title: "x" },
        role: "builder",
      }),
    ).toMatchObject({ agent: "triage@3", keep: true, from: { session: "s0" } });
    for (const bad of [
      { requestId: "r1" },
      { requestId: "r1", agent: "triage@latest" },
      // A session no longer names a workspace.
      { requestId: "r1", agent: "triage", workspace: "ws_1" },
      { requestId: "r1", agent: "triage", metadata: { k: "\n" } },
      { requestId: "r1", agent: "triage", from: { workspace: "ws_1", version: 1 } },
    ])
      expect(PutSessionRequestSchema.safeParse(bad).success).toBe(false);
    expect(PutSessionRequestSchema.safeParse({ requestId: "r1", agent: "users/alice/triage" }).success).toBe(false);
  });

  it("changes a session's metadata and keep", () => {
    expect(PatchSessionRequestSchema.parse({ keep: true, metadata: {} })).toEqual({ keep: true, metadata: {} });
    expect(PatchSessionRequestSchema.safeParse({ agent: "triage" }).success).toBe(false);
  });

  it("reads a session with its pinned agent, the session whose sandbox it runs on, and metadata", () => {
    expect(SessionViewSchema.parse(session)).toEqual(session);
    expect(SessionViewSchema.parse({ ...session, agent: null, deletedAt: now })).toMatchObject({ agent: null, deletedAt: now });
    expect(SessionViewSchema.safeParse({ ...session, workspace: "ws_1" }).success).toBe(false);
    expect(SessionViewSchema.safeParse({ ...session, agentId: "a" }).success).toBe(false);
    const summary = { id: "s1", agent: session.agent, sandboxOf: "s1", metadata: {}, ownerUserId: "application", status: "idle", activeTurnId: null };
    expect(ListSessionsResponseSchema.parse({ sessions: [summary] }).sessions[0]).toEqual(summary);
    expect(
      SessionPageSchema.parse({
        sessions: [{ ...summary, lastTurnId: null, createdAt: now, lastEventAt: null }],
        nextCursor: "c",
      }).nextCursor,
    ).toBe("c");
  });

  it("answers a delete, one or by metadata", () => {
    expect(DeleteSessionResponseSchema.parse({ id: "s1", deleted: true, sandboxDeleted: true })).toMatchObject({ sandboxDeleted: true });
    expect(DeleteSessionResponseSchema.safeParse({ id: "s1", deleted: true, workspaceDeleted: true }).success).toBe(false);
    expect(DeleteSessionsResponseSchema.parse({ deleted: ["s1", "s2"] })).toEqual({ deleted: ["s1", "s2"] });
  });
});
