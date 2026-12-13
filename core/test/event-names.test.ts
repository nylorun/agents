import { describe, expect, it } from "vitest";
import {
  EVENT_CATALOG,
  LEGACY_EVENT_TYPES,
  currentEvent,
  currentEventType,
  isEventType,
  parseSessionEvent,
  protocol19Event,
  storedEventTypes,
} from "../src/contracts.js";

const envelope = {
  schema: "nylorun.event/2",
  eventId: "e1",
  tenantId: "tenant",
  sessionId: "s1",
  runId: null,
  turnId: "t1",
  incarnation: 0,
  epoch: 0,
  seq: 1,
  cursor: "c1",
  time: "2026-12-08T00:00:00.000Z",
  schemaVersion: 1,
  source: { kind: "api", id: "client" },
  evidence: "observed",
  visibility: "public",
  retention: "full",
} as const;

describe("protocol 20 event names", () => {
  it("maps every protocol 19 name to a type in the catalog, and keeps none of them", () => {
    for (const [legacy, now] of Object.entries(LEGACY_EVENT_TYPES)) {
      expect(isEventType(now), now).toBe(true);
      expect(isEventType(legacy), legacy).toBe(false);
    }
    expect(isEventType("environment.state")).toBe(false);
    for (const type of ["turn.started", "turn.resumed", "tool.started", "interaction.requested", "interaction.answered"])
      expect(EVENT_CATALOG[type as keyof typeof EVENT_CATALOG]).toBeDefined();
  });

  it("reads a stored environment.state as the sandbox state it names", () => {
    expect(currentEventType("environment.state", { state: "creating" })).toBe("sandbox.starting");
    expect(currentEventType("environment.state", { state: "running" })).toBe("sandbox.running");
    expect(currentEventType("environment.state", { state: "stopped" })).toBe("sandbox.stopped");
    expect(currentEventType("tool.completed")).toBe("tool.completed");
  });

  it("gives an answered interaction its kind, and reads an attachment as sandbox.attached", () => {
    const approve = currentEvent({ type: "command.approve", payload: { type: "approve", interactionId: "i1", approved: true } });
    expect(approve).toMatchObject({ type: "interaction.answered", payload: { kind: "approval", approved: true } });
    const respond = currentEvent({ type: "command.respond", payload: { type: "respond", interactionId: "i1", value: "yes" } });
    expect(respond).toMatchObject({ type: "interaction.answered", payload: { kind: "response", value: "yes" } });
    expect(currentEvent({ type: "agent.attached", payload: { agentId: "w1" } })).toMatchObject({ type: "sandbox.attached" });
    expect(currentEvent({ type: "workspace.attached", payload: { workspaceId: "w1" } })).toMatchObject({ type: "sandbox.attached" });
    expect(currentEvent({ type: "turn.completed", payload: { agentId: "w1" } }).payload).toEqual({ agentId: "w1" });
  });

  it("parses an event stored under its protocol 19 name as its protocol 20 type", () => {
    const event = parseSessionEvent({ ...envelope, type: "command.message", payload: { type: "message", messageId: "m1", text: "hi" } });
    expect(event.type).toBe("message.user");
  });

  it("serves protocol 19 clients the old names and new types as they are", () => {
    expect(protocol19Event({ type: "interaction.answered", payload: { kind: "approval" } }).type).toBe("command.approve");
    expect(protocol19Event({ type: "interaction.answered", payload: { kind: "response" } }).type).toBe("command.respond");
    expect(protocol19Event({ type: "sandbox.stopped", payload: { state: "stopped" } }).type).toBe("environment.state");
    expect(protocol19Event({ type: "file.created" }).type).toBe("artifact.created");
    expect(protocol19Event({ type: "message.user" }).type).toBe("command.message");
    expect(protocol19Event({ type: "turn.started" }).type).toBe("turn.started");
    expect(protocol19Event({ type: "tool.started" }).type).toBe("tool.started");
  });

  it("filters on stored names too", () => {
    expect(storedEventTypes(["message.user"]).sort()).toEqual(["command.message", "message.user"]);
    expect(storedEventTypes(["interaction.answered"]).sort()).toEqual(["command.approve", "command.respond", "interaction.answered"]);
    expect(storedEventTypes(["sandbox.running"])).toContain("environment.state");
    expect(storedEventTypes(["sandbox.command_completed"])).not.toContain("environment.state");
  });
});
