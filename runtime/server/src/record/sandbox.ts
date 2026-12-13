/**
 * A sandbox's lifecycle stream (protocol 21; a sandbox's in protocol 19–20), read as the
 * events of `SANDBOX_EVENT_TYPES` on the `nylorun.sandbox-event/1` envelope, each naming the
 * session that owns the sandbox. It is the same stored stream as an Agent's
 * (`nylorun_streams.workspace_events`, `agent.ts`), numbered from 0 per sandbox id:
 *
 * - What only a session's sandbox has is stored as itself, on the stored envelope
 *   `nylorun.workspace-event/1` it has had since protocol 19: `workspace.created` and
 *   `workspace.repointed` (`appendSandboxRecord`). The stored names are the record's own; no
 *   reader sees them.
 * - What it shares with an Agent's (attached, detached, deleted, a pod's lifecycle, egress) is
 *   stored as the Agent's event, which the code that runs the sandbox records for either.
 *
 * A read renames both to `sandbox.*` (`asSandboxEvent`).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  AgentVersionPinSchema,
  SANDBOX_EVENT_SCHEMA,
  SANDBOX_EVENT_TYPES,
  type AgentEvent,
  type AgentEventType,
  type SandboxEvent,
  type SandboxEventType,
} from "@nylorun/core/contracts";
import { InvalidEventError } from "./envelope.js";
import { checkEntry } from "./append.js";
import type { AgentRecordWriter } from "./agent.js";

/** The stored envelope of a sandbox's own events (named for workspaces, its name in protocol 19). */
export const SANDBOX_RECORD_SCHEMA = "nylorun.workspace-event/1";
/** The payload of each event only a sandbox stores, by its stored name. */
const SANDBOX_RECORD_PAYLOADS = {
  "workspace.created": z.object({ keep: z.boolean(), metadata: z.record(z.string(), z.string()).optional() }).passthrough(),
  "workspace.repointed": z
    .object({ from: AgentVersionPinSchema.nullable(), to: AgentVersionPinSchema, kept: z.literal(true) })
    .passthrough(),
} as const;
export type SandboxRecordType = keyof typeof SANDBOX_RECORD_PAYLOADS;
export type SandboxRecordPayload<T extends SandboxRecordType> = z.infer<(typeof SANDBOX_RECORD_PAYLOADS)[T]>;

/** One stored event only a sandbox has. */
export interface SandboxRecord {
  schema: typeof SANDBOX_RECORD_SCHEMA;
  eventId: string;
  tenantId: string;
  /** The sandbox's id: its key in the stored stream. */
  workspaceId: string;
  seq: number;
  time: string;
  type: string;
  payload: Record<string, unknown>;
}

export interface SandboxAppendInput<T extends SandboxRecordType> {
  tenantId: string;
  sandboxId: string;
  time: Date;
  type: T;
  payload: SandboxRecordPayload<T>;
  /** The Tenant's Runtime limit `recordEntryBytes`, as for a session's events. */
  maxEntryBytes: number;
}

/** Builds the stored event and checks its payload. */
export function buildSandboxRecord<T extends SandboxRecordType>(input: SandboxAppendInput<T> & { seq: number }): SandboxRecord {
  const payload = SANDBOX_RECORD_PAYLOADS[input.type] as z.ZodType;
  const checked = payload.safeParse(input.payload);
  if (!checked.success) throw new InvalidEventError(input.type, z.prettifyError(checked.error));
  return JSON.parse(
    JSON.stringify({
      schema: SANDBOX_RECORD_SCHEMA,
      eventId: randomUUID(),
      tenantId: input.tenantId,
      workspaceId: input.sandboxId,
      seq: input.seq,
      time: input.time.toISOString(),
      type: input.type,
      payload: input.payload,
    }),
  ) as SandboxRecord;
}

/** Appends one event to the sandbox's stream through `writer`, the Agent stream's. */
export async function appendSandboxRecord<T extends SandboxRecordType>(
  writer: AgentRecordWriter,
  input: SandboxAppendInput<T>,
): Promise<SandboxRecord> {
  checkEntry(`The ${input.type} event's payload`, input.payload, input.maxEntryBytes);
  const seq = await writer.nextSeq(input.sandboxId);
  const event = buildSandboxRecord({ ...input, seq });
  await writer.insert({ agentId: input.sandboxId, seq, type: input.type, body: event });
  return event;
}

/** Every stored type a sandbox's stream shows, with the type a read gives it. */
const READ_AS: Readonly<Record<string, SandboxEventType>> = {
  "workspace.created": "sandbox.created",
  "workspace.repointed": "sandbox.repointed",
  "agent.created": "sandbox.created",
  "agent.attached": "sandbox.attached",
  "agent.detached": "sandbox.detached",
  "agent.deleted": "sandbox.deleted",
  "agent.running": "sandbox.running",
  "agent.resumed": "sandbox.resumed",
  "agent.suspended": "sandbox.suspended",
  "agent.relaunched": "sandbox.relaunched",
  "agent.lost": "sandbox.lost",
  "agent.reset": "sandbox.reset",
  "agent.failed": "sandbox.failed",
  "agent.egress": "sandbox.egress",
} satisfies Partial<Record<AgentEventType | SandboxRecordType, SandboxEventType>>;

/**
 * A stored event of a sandbox's stream as a read shows it, owned by session `sessionId`:
 * renamed to `sandbox.*`, and undefined for one only an Agent has.
 */
export function asSandboxEvent(event: AgentEvent | SandboxRecord, sessionId: string): SandboxEvent | undefined {
  const type = READ_AS[event.type];
  if (type === undefined) return undefined;
  let payload: Record<string, unknown> = event.payload;
  if (type === "sandbox.created") {
    const { labels: _labels, metadata: _metadata, kind: _kind, manifest: _manifest, forkedFrom: _forked, ...rest } = payload;
    payload = { keep: true, ...rest };
  } else if (type === "sandbox.suspended" && payload.reason === "restart") {
    payload = { ...payload, reason: "stop" };
  } else if (type === "sandbox.egress") {
    const { agentId: _agentId, workspaceId: _workspaceId, ...rest } = payload;
    payload = rest;
  }
  return {
    schema: SANDBOX_EVENT_SCHEMA,
    eventId: event.eventId,
    tenantId: event.tenantId,
    sessionId,
    seq: event.seq,
    time: event.time,
    type,
    payload,
  };
}

/** The stored id of a stored event's sandbox. */
export function sandboxIdOf(event: AgentEvent | SandboxRecord): string {
  return "workspaceId" in event ? event.workspaceId : event.agentId;
}

/** The stored event types `types` (sandbox event types) are read from. */
export function storedTypesOf(types: readonly SandboxEventType[]): string[] {
  return Object.entries(READ_AS)
    .filter(([, type]) => types.includes(type))
    .map(([stored]) => stored);
}

/** Whether `type` is a sandbox event type. */
export function isSandboxEventType(type: string): type is SandboxEventType {
  return (SANDBOX_EVENT_TYPES as readonly string[]).includes(type);
}
