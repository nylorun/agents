/**
 * A workspace's lifecycle stream (protocol 19): the events of `WORKSPACE_EVENT_TYPES` on the
 * `nylorun.workspace-event/1` envelope. It is the same stream as an Agent's
 * (`nylorun_streams.workspace_events`, `agent.ts`), numbered from 0 per workspace id:
 *
 * - What only a workspace has is written as itself: `workspace.created` and
 *   `workspace.repointed` (`appendWorkspaceEvent`).
 * - What a workspace's sandbox shares with an Agent's (attached, detached, deleted, a pod's
 *   lifecycle, egress) is written as the Agent's event, which the code that runs the sandbox
 *   records for either, and read as the workspace's (`asWorkspaceEvent`).
 *
 * So a protocol 19 read shows only `workspace.*` events, and a protocol 18 read only `agent.*`.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  AGENT_EVENT_SCHEMA,
  WORKSPACE_EVENT_PAYLOADS,
  WORKSPACE_EVENT_SCHEMA,
  WORKSPACE_EVENT_TYPES,
  WorkspaceEventSchema,
  type AgentEvent,
  type AgentEventType,
  type WorkspaceEvent,
  type WorkspaceEventPayload,
  type WorkspaceEventType,
} from "@nylorun/core/contracts";
import { InvalidEventError } from "./envelope.js";
import { checkEntry } from "./append.js";
import type { AgentRecordWriter } from "./agent.js";

export interface WorkspaceAppendInput<T extends WorkspaceEventType> {
  tenantId: string;
  workspaceId: string;
  time: Date;
  type: T;
  payload: WorkspaceEventPayload<T>;
  /** The Tenant's Runtime limit `recordEntryBytes`, as for a session's events. */
  maxEntryBytes: number;
}

/** Builds the event and checks it against the workspace event catalog. */
export function buildWorkspaceEvent<T extends WorkspaceEventType>(
  input: WorkspaceAppendInput<T> & { seq: number },
): WorkspaceEvent {
  const payload = WORKSPACE_EVENT_PAYLOADS[input.type] as z.ZodType;
  const checkedPayload = payload.safeParse(input.payload);
  if (!checkedPayload.success) throw new InvalidEventError(input.type, z.prettifyError(checkedPayload.error));
  const event = JSON.parse(
    JSON.stringify({
      schema: WORKSPACE_EVENT_SCHEMA,
      eventId: randomUUID(),
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      seq: input.seq,
      time: input.time.toISOString(),
      type: input.type,
      payload: input.payload,
    }),
  ) as WorkspaceEvent;
  const checked = WorkspaceEventSchema.safeParse(event);
  if (!checked.success) throw new InvalidEventError(input.type, z.prettifyError(checked.error));
  return event;
}

/** Appends one event to the workspace's stream through `writer`, the Agent stream's. */
export async function appendWorkspaceEvent<T extends WorkspaceEventType>(
  writer: AgentRecordWriter,
  input: WorkspaceAppendInput<T>,
): Promise<WorkspaceEvent> {
  checkEntry(`The ${input.type} event's payload`, input.payload, input.maxEntryBytes);
  const seq = await writer.nextSeq(input.workspaceId);
  const event = buildWorkspaceEvent({ ...input, seq });
  await writer.insert({ agentId: input.workspaceId, seq, type: input.type, body: event });
  return event;
}

/** The Agent events a workspace's stream shows, renamed: the rest are an Agent's alone. */
const SHARED: Partial<Record<AgentEventType, WorkspaceEventType>> = {
  "agent.created": "workspace.created",
  "agent.attached": "workspace.attached",
  "agent.detached": "workspace.detached",
  "agent.deleted": "workspace.deleted",
  "agent.running": "workspace.running",
  "agent.resumed": "workspace.resumed",
  "agent.suspended": "workspace.suspended",
  "agent.relaunched": "workspace.relaunched",
  "agent.lost": "workspace.lost",
  "agent.reset": "workspace.reset",
  "agent.failed": "workspace.failed",
  "agent.egress": "workspace.egress",
};

/** Whether a stored event is an Agent's (protocol 18 reads show only these). */
export function isAgentEvent(event: AgentEvent | WorkspaceEvent): event is AgentEvent {
  return event.schema === AGENT_EVENT_SCHEMA;
}

/**
 * A stored event of a workspace's stream as protocol 19 reads it: a workspace event as it is,
 * an Agent event its sandbox recorded renamed, and undefined for one only an Agent has.
 */
export function asWorkspaceEvent(event: AgentEvent | WorkspaceEvent): WorkspaceEvent | undefined {
  if (event.schema === WORKSPACE_EVENT_SCHEMA) return event as WorkspaceEvent;
  const type = SHARED[event.type as AgentEventType];
  if (type === undefined) return undefined;
  let payload: Record<string, unknown> = event.payload;
  if (type === "workspace.created") {
    const { labels, kind: _kind, manifest: _manifest, forkedFrom: _forked, ...rest } = payload;
    payload = { ...rest, keep: true, metadata: labels ?? {} };
  } else if (type === "workspace.suspended" && payload.reason === "restart") {
    payload = { ...payload, reason: "stop" };
  } else if (type === "workspace.egress") {
    const { agentId, ...rest } = payload;
    payload = { ...rest, workspaceId: agentId ?? event.agentId };
  }
  const { agentId, schema: _schema, ...rest } = event;
  return { ...rest, schema: WORKSPACE_EVENT_SCHEMA, workspaceId: agentId, type, payload } as WorkspaceEvent;
}

/** The stored event types `types` (workspace event types) are read from. */
export function storedTypesOf(types: readonly WorkspaceEventType[]): string[] {
  const stored = new Set<string>(types);
  for (const [agent, workspace] of Object.entries(SHARED)) if (types.includes(workspace)) stored.add(agent);
  return [...stored];
}

/** Whether `type` is a workspace event type. */
export function isWorkspaceEventType(type: string): type is WorkspaceEventType {
  return (WORKSPACE_EVENT_TYPES as readonly string[]).includes(type);
}
