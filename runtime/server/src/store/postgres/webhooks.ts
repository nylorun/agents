/**
 * Agent webhooks in the store: their rows (`agent_webhooks`), and the outbox rows a session
 * event writes for them (`webhook_deliveries`, outbox kind `webhook`), in the event's own
 * transaction (`queueWebhooks`, called by `Tx.event`). A delivery row stays after it is
 * delivered or given up on: it is the agent's delivery log until the sweep prunes it.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNotNull, lt, or, sql } from "drizzle-orm";
import type { LiveEvent } from "@nylorun/core/contracts";
import type { AgentWebhookRow, OutboxRequest, OutboxRef, OutboxWebhook, WebhookAttempt, WebhookDeliveryRow } from "../types.js";
import type { Database } from "./db.js";
import { hostTuning } from "../../tuning.js";
import { agentWebhooks, rowOf, sessions, webhookDeliveries } from "./schema.js";

/**
 * The session events an agent's webhooks can carry: a turn started, paused for a person (an
 * approval or a question), or ended. Only these: the rest are read from the session.
 */
export const WEBHOOK_EVENTS = [
  "turn.started",
  "turn.paused",
  "turn.completed",
  "turn.failed",
  "turn.cancelled",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** The event a webhook's Send test event delivers; no session event has its name. */
export const WEBHOOK_TEST_EVENT = "webhook.test";

const CARRIED: ReadonlySet<string> = new Set(WEBHOOK_EVENTS);

/** Whether a webhook listing `events` (none: all of them) carries `type`. */
export function webhookCarries(events: readonly string[], type: string): boolean {
  return events.length === 0 || events.includes(type);
}

/** What one event adds to its webhook body's `data`, beside the session, agent and turn. */
function details(event: LiveEvent): Record<string, unknown> {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (event.type === "turn.failed") {
    const error = (payload.error ?? {}) as { code?: unknown; message?: unknown };
    return {
      error: {
        code: typeof error.code === "string" ? error.code : null,
        message: typeof error.message === "string" ? error.message : typeof payload.message === "string" ? payload.message : null,
      },
    };
  }
  if (event.type === "turn.paused") {
    const interactions = Array.isArray(payload.interactions) ? payload.interactions : [];
    return {
      interactions: interactions.map((entry) => {
        const interaction = ((entry ?? {}) as { interaction?: { id?: unknown; kind?: unknown } }).interaction ?? {};
        return { id: interaction.id ?? null, kind: interaction.kind ?? null };
      }),
    };
  }
  if (event.type === "turn.completed") {
    // The answer, so a receiver needs no second call; past the Host tuning's
    // `webhooks.outputBytes` it is left out (`outputOmitted`) and read from the session.
    const output = payload.output ?? null;
    if (output === null) return { output: null };
    return Buffer.byteLength(JSON.stringify(output)) <= hostTuning().webhooks.outputBytes
      ? { output }
      : { output: null, outputOmitted: true };
  }
  return {};
}

/**
 * The body POSTed for `event` (Standard Webhooks' `type`, `timestamp`, `data`): thin on purpose,
 * a receiver reads the session for the rest.
 */
export function webhookBody(
  event: LiveEvent,
  session: { agentId: string; metadata: unknown },
): string {
  return JSON.stringify({
    type: event.type,
    timestamp: event.time,
    data: {
      sessionId: event.sessionId,
      agentId: session.agentId,
      turnId: event.turnId ?? null,
      seq: event.seq,
      metadata: session.metadata ?? {},
      ...details(event),
    },
  });
}

/** The body of a webhook's test event. */
export function testWebhookBody(agentId: string, webhookId: string, now: Date): string {
  return JSON.stringify({
    type: WEBHOOK_TEST_EVENT,
    timestamp: now.toISOString(),
    data: { agentId, webhookId },
  });
}

/** A new delivery's id: its Standard Webhooks `webhook-id`. */
const deliveryId = () => `msg_${randomUUID().replaceAll("-", "")}`;

type Queued = OutboxRef & { request: OutboxRequest };

/**
 * Writes one delivery row for every webhook of the session's agent that carries `event`, in the
 * caller's transaction, and returns them for delivery after it commits. Nothing for an event no
 * webhook can carry, or a session whose agent has none.
 */
export async function queueWebhooks(db: Database, event: LiveEvent): Promise<Queued[]> {
  if (!CARRIED.has(event.type)) return [];
  const [session] = await db
    .select({
      // The agent a session runs is the definition it pinned (`definition.name`).
      agentId: sql<string | null>`coalesce(nylorun.doc(${sessions.body}) -> 'definition' ->> 'name', ${sessions.agentId})`,
      metadata: sql<unknown>`nylorun.doc(${sessions.body}) -> 'metadata'`,
    })
    .from(sessions)
    .where(eq(sessions.id, event.sessionId));
  if (!session?.agentId) return [];
  const hooks = await db
    .select({ id: agentWebhooks.id, events: agentWebhooks.events })
    .from(agentWebhooks)
    .where(eq(agentWebhooks.agentId, session.agentId));
  const queued: Queued[] = [];
  let body: string | undefined;
  for (const hook of hooks) {
    if (!webhookCarries(hook.events as string[], event.type)) continue;
    body ??= webhookBody(event, { agentId: session.agentId, metadata: session.metadata });
    const delivery: OutboxWebhook = {
      id: deliveryId(),
      webhookId: hook.id,
      agentId: session.agentId,
      sessionId: event.sessionId,
      event: event.type,
      body,
    };
    await db.insert(webhookDeliveries).values(delivery);
    queued.push({ kind: "webhook", id: delivery.id, request: { kind: "webhook", webhook: delivery } });
  }
  return queued;
}

/** Writes a test delivery for one webhook. */
export async function queueTestWebhook(db: Database, webhook: { id: string; agentId: string }, now: Date): Promise<Queued> {
  const delivery: OutboxWebhook = {
    id: deliveryId(),
    webhookId: webhook.id,
    agentId: webhook.agentId,
    sessionId: null,
    event: WEBHOOK_TEST_EVENT,
    body: testWebhookBody(webhook.agentId, webhook.id, now),
  };
  await db.insert(webhookDeliveries).values(delivery);
  return { kind: "webhook", id: delivery.id, request: { kind: "webhook", webhook: delivery } };
}

function webhookRow(row: typeof agentWebhooks.$inferSelect | Omit<typeof agentWebhooks.$inferSelect, "tenantId">): AgentWebhookRow {
  return {
    id: row.id,
    agentId: row.agentId,
    url: row.url,
    events: row.events as string[],
    secret: row.secret,
    createdAt: row.createdAt,
  };
}

export async function listAgentWebhooks(db: Database, agentId: string): Promise<AgentWebhookRow[]> {
  const rows = await db
    .select(rowOf(agentWebhooks))
    .from(agentWebhooks)
    .where(eq(agentWebhooks.agentId, agentId))
    .orderBy(agentWebhooks.createdAt, agentWebhooks.id);
  return rows.map(webhookRow);
}

export async function getAgentWebhook(db: Database, agentId: string, id: string): Promise<AgentWebhookRow | undefined> {
  const [row] = await db
    .select(rowOf(agentWebhooks))
    .from(agentWebhooks)
    .where(and(eq(agentWebhooks.agentId, agentId), eq(agentWebhooks.id, id)));
  return row && webhookRow(row);
}

/** A webhook by id alone, for its sender. */
export async function webhookById(db: Database, id: string): Promise<AgentWebhookRow | undefined> {
  const [row] = await db.select(rowOf(agentWebhooks)).from(agentWebhooks).where(eq(agentWebhooks.id, id));
  return row && webhookRow(row);
}

export async function insertAgentWebhook(db: Database, row: Omit<AgentWebhookRow, "createdAt">): Promise<AgentWebhookRow> {
  const [saved] = await db
    .insert(agentWebhooks)
    .values({ id: row.id, agentId: row.agentId, url: row.url, events: row.events, secret: row.secret })
    .returning(rowOf(agentWebhooks));
  return webhookRow(saved!);
}

export async function deleteAgentWebhook(db: Database, agentId: string, id: string): Promise<boolean> {
  const deleted = await db
    .delete(agentWebhooks)
    .where(and(eq(agentWebhooks.agentId, agentId), eq(agentWebhooks.id, id)))
    .returning({ id: agentWebhooks.id });
  return deleted.length > 0;
}

/** Records one attempt's answer on its delivery; a delivered one is no longer due. */
export async function recordWebhookAttempt(
  db: Database,
  id: string,
  result: WebhookAttempt,
): Promise<void> {
  await db
    .update(webhookDeliveries)
    .set({
      lastStatus: result.status,
      lastError: result.error,
      lastErrorCode: result.code,
      lastAnswer: result.answer,
      lastAttemptAt: sql`clock_timestamp()`,
      ...(result.delivered ? { deliveredAt: sql`clock_timestamp()` } : {}),
    })
    .where(eq(webhookDeliveries.id, id));
}

const deliveryColumns = {
  id: webhookDeliveries.id,
  webhookId: webhookDeliveries.webhookId,
  sessionId: webhookDeliveries.sessionId,
  event: webhookDeliveries.event,
  createdAt: webhookDeliveries.createdAt,
  attempts: webhookDeliveries.attempts,
  retryAt: webhookDeliveries.retryAt,
  deliveredAt: webhookDeliveries.deliveredAt,
  parkedAt: webhookDeliveries.parkedAt,
  lastStatus: webhookDeliveries.lastStatus,
  lastError: webhookDeliveries.lastError,
  lastErrorCode: webhookDeliveries.lastErrorCode,
  lastAnswer: webhookDeliveries.lastAnswer,
  lastAttemptAt: webhookDeliveries.lastAttemptAt,
};

/** One delivery of an agent's log, with the exact body sent. */
export async function getWebhookDelivery(
  db: Database,
  agentId: string,
  id: string,
): Promise<(WebhookDeliveryRow & { body: string }) | undefined> {
  const [row] = await db
    .select({ ...deliveryColumns, body: webhookDeliveries.body })
    .from(webhookDeliveries)
    .where(and(eq(webhookDeliveries.agentId, agentId), eq(webhookDeliveries.id, id)));
  return row;
}

/** An agent's deliveries, newest first, at most `limit`, for one webhook when given. */
export async function listWebhookDeliveries(
  db: Database,
  agentId: string,
  options: { webhookId?: string; limit: number },
): Promise<WebhookDeliveryRow[]> {
  const rows = await db
    .select(deliveryColumns)
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.agentId, agentId),
        options.webhookId ? eq(webhookDeliveries.webhookId, options.webhookId) : undefined,
      ),
    )
    .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
    .limit(options.limit);
  return rows;
}

/** Deletes delivered or given-up deliveries written before `before`; how many. */
export async function pruneWebhookDeliveries(db: Database, before: Date): Promise<number> {
  const deleted = await db
    .delete(webhookDeliveries)
    .where(
      and(
        lt(webhookDeliveries.createdAt, before),
        or(isNotNull(webhookDeliveries.deliveredAt), isNotNull(webhookDeliveries.parkedAt)),
      ),
    )
    .returning({ id: webhookDeliveries.id });
  return deleted.length;
}
