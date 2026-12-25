/**
 * Agent webhooks: the URLs an agent's sessions' lifecycle events are POSTed to, at least once,
 * signed with Standard Webhooks (https://www.standardwebhooks.com).
 *
 * - **Config** (`agent_webhooks`): kept per agent, outside its versions: a URL changes no
 *   behaviour. Each has its own `whsec_` secret, made and sealed by the keys service and shown
 *   once, when the webhook is created.
 * - **Outbox**: the store writes one `webhook_deliveries` row per webhook owed an event in the
 *   event's own transaction (`Tx.event`), so a delivery is never lost between the two.
 * - **Delivery** (`deliverWebhook`): sent at once after commit; one that fails is the Tenant
 *   sweep's, retried with backoff (Host tuning `webhooks.retry`) until it is
 *   `webhooks.maxAgeMs` old, then parked. Headers: `webhook-id` (the row id, the same on every
 *   attempt), `webhook-timestamp`, `webhook-signature`. Sent through `guardedFetch` under the
 *   same address policy as A2A push (`a2a.push.allowHosts`).
 * - **Delivery log**: the outbox rows themselves, kept after delivery with the last answer, until
 *   `webhooks.logRetentionMs`. A failed attempt is recorded with why, by kind (`WebhookErrorCode`),
 *   a one-line message, and the start of the receiver's answer when there was one.
 */
import { randomUUID } from "node:crypto";
import type { SealedWebhookSecret } from "../keys/webhooks.js";
import type { AgentWebhookRow, OutboxWebhook, WebhookDeliveryRow } from "../store/types.js";
import { WEBHOOK_EVENTS } from "../store/postgres/webhooks.js";
import { hostTuning } from "../tuning.js";
import { pushPolicy, pushRefusal } from "../api/a2a/push.js";
import type { TenantContext } from "./context.js";
import { fail } from "./http.js";
import { guardedFetch, OutboundRefused } from "../shared/outbound.js";

export { WEBHOOK_EVENTS };

/** The most webhooks one agent keeps. */
export const MAX_AGENT_WEBHOOKS = 10;
/** The most of a failed attempt's answer kept in the delivery log. */
export const ANSWER_BYTES = 1024;

/** Why an attempt failed, by kind: what a developer has to fix differs for each. */
export type WebhookErrorCode =
  | "tls_handshake"
  | "certificate"
  | "dns"
  | "connect"
  | "timeout"
  | "http_status"
  | "redirect"
  | "refused";

/** A webhook as the Runtime API shows it: never its secret. */
export interface WebhookView {
  id: string;
  agentId: string;
  url: string;
  events: string[];
  createdAt: string;
}

export function webhookView(row: AgentWebhookRow): WebhookView {
  return { id: row.id, agentId: row.agentId, url: row.url, events: row.events, createdAt: row.createdAt.toISOString() };
}

/** A delivery as the Runtime API shows it. */
export function deliveryView(row: WebhookDeliveryRow): Record<string, unknown> {
  return {
    id: row.id,
    webhookId: row.webhookId,
    sessionId: row.sessionId,
    event: row.event,
    status: row.deliveredAt ? "delivered" : row.parkedAt ? "failed" : "pending",
    attempts: row.attempts,
    lastStatus: row.lastStatus,
    lastError: row.lastError,
    errorCode: row.lastErrorCode,
    answer: row.lastAnswer,
    createdAt: row.createdAt.toISOString(),
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    nextAttemptAt: !row.deliveredAt && !row.parkedAt ? (row.retryAt?.toISOString() ?? null) : null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
  };
}

const CERTIFICATE = /CERT|UNABLE_TO_(GET|VERIFY)|SELF_SIGNED|ALTNAME|HOSTNAME_MISMATCH/;

/**
 * An attempt's failure, by kind, with a one-line message that names `host`: OpenSSL's text
 * (`…:error:0A000410:SSL routines:…`) says little to a developer and names source files.
 */
export function webhookFailure(host: string, error: unknown): { code: WebhookErrorCode; message: string } {
  if (error instanceof OutboundRefused)
    return { code: "refused", message: `This Runtime does not send to ${host}: ${error.message}` };
  const code = String((error as { code?: unknown })?.code ?? "");
  const raw = error instanceof Error ? error.message : String(error);
  const alert = /alert number (\d+)/.exec(raw)?.[1];
  if (code === "ABORTED" || code === "ETIMEDOUT")
    return { code: "timeout", message: `${host} did not answer within ${hostTuning().webhooks.timeoutMs / 1000} s` };
  if (code === "REDIRECT")
    return { code: "redirect", message: `${host} answered a redirect, which webhooks don't follow: use the final URL` };
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_FAIL")
    return { code: "dns", message: `${host} does not resolve (${code})` };
  if (CERTIFICATE.test(code))
    return { code: "certificate", message: `${host}'s TLS certificate is not trusted (${code})` };
  if (code === "EPROTO" || code.startsWith("ERR_SSL") || /ssl|tls/i.test(raw))
    return {
      code: "tls_handshake",
      message: `${host} refused the TLS handshake${alert ? ` (alert ${alert})` : ""}: it accepts none of the TLS versions, key exchanges or ciphers this Runtime offers`,
    };
  const first = raw.split("\n")[0]!.trim();
  return { code: "connect", message: `Could not connect to ${host}: ${first || code || "the connection failed"}` };
}

/** Up to `ANSWER_BYTES` of `response`'s body as text; the rest is not read. */
async function answerStart(response: Response): Promise<string | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < ANSWER_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    // An answer cut off after its status still has the status.
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  const text = Buffer.concat(chunks).subarray(0, ANSWER_BYTES).toString("utf8").replace(/\uFFFD+$/, "").trim();
  return text.length ? text : null;
}

/** Checks a new webhook's URL and events; a `400` names what is wrong. */
function checkWebhook(ctx: Pick<TenantContext, "config">, url: unknown, events: unknown): { url: string; events: string[] } {
  if (typeof url !== "string" || url.length === 0 || url.length > 2048)
    return fail(400, "`url` must be an http(s) URL of at most 2048 characters", { code: "invalid_request" });
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return fail(400, "`url` is not a URL", { code: "invalid_request" });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    return fail(400, "`url` must be http or https", { code: "invalid_request" });
  if (parsed.username || parsed.password)
    return fail(400, "`url` must not carry credentials", { code: "invalid_request" });
  const refused = pushRefusal(ctx, url);
  if (refused) return fail(400, `The Runtime will not send to this URL: ${refused}`, { code: "webhook_url_refused" });
  const list = events === undefined ? [] : events;
  if (!Array.isArray(list) || list.some((event) => !(WEBHOOK_EVENTS as readonly string[]).includes(event as string)))
    return fail(400, `\`events\` lists any of ${WEBHOOK_EVENTS.join(", ")}; empty or left out means all of them`, {
      code: "invalid_request",
    });
  return { url, events: [...new Set(list as string[])] };
}

/**
 * Creates a webhook for `agentId` and answers it with its secret, which is never shown again.
 * The agent must exist (`exists`, checked by the caller).
 */
export async function createWebhook(
  ctx: Pick<TenantContext, "config" | "store" | "keys">,
  agentId: string,
  input: { url?: unknown; events?: unknown },
): Promise<WebhookView & { secret: string }> {
  const { url, events } = checkWebhook(ctx, input.url, input.events);
  const existing = await ctx.store.tx((t) => t.agentWebhooks(agentId));
  if (existing.length >= MAX_AGENT_WEBHOOKS)
    return fail(409, `An agent has at most ${MAX_AGENT_WEBHOOKS} webhooks`, { code: "limit_exceeded" });
  const id = `whk_${randomUUID().replaceAll("-", "")}`;
  const { secret, sealed } = await ctx.keys.makeWebhookSecret(agentId, id);
  const row = await ctx.store.tx((t) => t.insertAgentWebhook({ id, agentId, url, events, secret: sealed }));
  return { ...webhookView(row), secret };
}

/** The headers of one attempt: Standard Webhooks, signed by the keys service. */
export async function webhookHeaders(
  ctx: Pick<TenantContext, "keys">,
  webhook: AgentWebhookRow,
  delivery: Pick<OutboxWebhook, "id" | "body">,
  now = Date.now(),
): Promise<Record<string, string>> {
  const timestamp = String(Math.floor(now / 1000));
  const signature = await ctx.keys.signWebhook(webhook.agentId, webhook.id, webhook.secret as SealedWebhookSecret, {
    id: delivery.id,
    timestamp,
    body: Buffer.from(delivery.body, "utf8").toString("base64"),
  });
  return {
    "content-type": "application/json",
    "user-agent": "Nylorun-Webhooks/1",
    "webhook-id": delivery.id,
    "webhook-timestamp": timestamp,
    "webhook-signature": signature,
  };
}

/** A delivery the receiver did not take: the sweep sends it again. */
export class WebhookFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookFailed";
  }
}

/**
 * Sends one delivery (the Tenant's `send` for outbox kind `webhook`) and records its answer on
 * the row. Resolves `true` once it is done with: delivered (2xx), its webhook deleted, or its URL
 * refused by policy. Rejects with `WebhookFailed` (or the network's error) when it should be
 * sent again.
 */
export async function deliverWebhook(ctx: TenantContext, delivery: OutboxWebhook): Promise<boolean> {
  if (ctx.closing || ctx.closed) return false;
  const webhook = await ctx.store.tx((t) => t.webhookById(delivery.webhookId));
  if (!webhook) {
    await ctx.store.tx((t) =>
      t.recordWebhookAttempt(delivery.id, {
        status: null,
        error: "The webhook was deleted",
        code: null,
        answer: null,
        delivered: false,
      }),
    );
    return true;
  }
  // Streamed, so a large answer to a delivered event is not an error, and only the start of a
  // failed one's is read; the signal bounds the whole attempt.
  const send = guardedFetch(pushPolicy(ctx, webhook.url), { stream: true });
  const host = new URL(webhook.url).host;
  let status: number;
  let answer: string | null = null;
  try {
    const response = await send(webhook.url, {
      method: "POST",
      headers: await webhookHeaders(ctx, webhook, delivery),
      body: delivery.body,
      signal: AbortSignal.timeout(hostTuning().webhooks.timeoutMs),
    });
    status = response.status;
    if (status >= 200 && status < 300) void response.body?.cancel().catch(() => undefined);
    else answer = await answerStart(response);
  } catch (error) {
    const failure = webhookFailure(host, error);
    await ctx.store.tx((t) =>
      t.recordWebhookAttempt(delivery.id, {
        status: null,
        error: failure.message,
        code: failure.code,
        answer: null,
        delivered: false,
      }),
    );
    if (error instanceof OutboundRefused) {
      ctx.config.logger.warn("webhook delivery dropped: its URL is refused", {
        webhookId: webhook.id,
        deliveryId: delivery.id,
        message: failure.message,
      });
      return true;
    }
    throw error;
  }
  const delivered = status >= 200 && status < 300;
  await ctx.store.tx((t) =>
    t.recordWebhookAttempt(delivery.id, {
      status,
      error: delivered ? null : `${host} answered HTTP ${status}`,
      code: delivered ? null : "http_status",
      answer,
      delivered,
    }),
  );
  if (delivered) return true;
  throw new WebhookFailed(`The webhook receiver answered ${status}`);
}

/**
 * What the sweep does with a delivery that failed `attempts` times and was written at
 * `createdAt`: try again after the backoff, or give up (park it) once it would be past
 * `webhooks.maxAgeMs`.
 */
export function webhookRetry(attempts: number, createdAt: string, now = Date.now()): { retryInMs: number } | "park" {
  const { retry, maxAgeMs } = hostTuning().webhooks;
  const retryInMs = Math.min(retry.minMs * 2 ** Math.max(0, attempts - 1), retry.maxMs);
  return now + retryInMs - Date.parse(createdAt) > maxAgeMs ? "park" : { retryInMs };
}

/** The sweep's webhook step: deletes deliveries older than `webhooks.logRetentionMs`. */
export async function pruneWebhookLog(ctx: Pick<TenantContext, "store">, now = Date.now()): Promise<void> {
  const before = new Date(now - hostTuning().webhooks.logRetentionMs);
  await ctx.store.tx((t) => t.pruneWebhookDeliveries(before));
}
