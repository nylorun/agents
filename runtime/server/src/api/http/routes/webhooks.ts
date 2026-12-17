/**
 * Agent webhooks (`/v1/agents/{name}/webhooks`): the URLs the Runtime POSTs an agent's sessions'
 * lifecycle events to, signed with Standard Webhooks (`tenant/webhooks.ts`). They are kept per
 * agent, outside its versions, so a change applies to the next event of every session. Managing
 * them takes `agents:publish`, as publishing does; the delivery log reads with `agents:read`
 * too. A token caller reaches none.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { isAgentManifestName } from "@nylorun/core/contracts";
import { requirePrincipal } from "../../../tenant/auth.js";
import { fail } from "../../../tenant/http.js";
import { createWebhook, deliveryView, WEBHOOK_EVENTS, webhookView } from "../../../tenant/webhooks.js";
import type { TenantContext } from "../../../tenant/context.js";
import type { TenantEnv } from "../app.js";
import { readJson } from "../body.js";
import { tenantRoute, type RouteAccess } from "../define.js";
import { jsonResponse } from "../respond.js";

const READ: RouteAccess = { credentials: ["application", "subject"], scopes: ["agents:read", "agents:publish"] };
const WRITE: RouteAccess = { credentials: ["application", "subject"], scopes: ["agents:publish"] };
const TAG = "Agent webhooks";

const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const Event = z.enum(WEBHOOK_EVENTS);
const Webhook = z
  .object({
    id: z.string().meta({ description: "`whk_…`" }),
    agentId: z.string(),
    url: z.string(),
    events: z.array(Event).meta({ description: "Empty: every lifecycle event" }),
    createdAt: z.string(),
  })
  .meta({ id: "AgentWebhook" });
const CreatedWebhook = Webhook.extend({
  secret: z.string().meta({ description: "The `whsec_` signing secret, shown this once" }),
}).meta({ id: "AgentWebhookCreated" });
const Delivery = z
  .object({
    id: z.string().meta({ description: "The `webhook-id` the receiver saw" }),
    webhookId: z.string(),
    sessionId: z.string().nullable(),
    event: z.string(),
    status: z.enum(["pending", "delivered", "failed"]),
    attempts: z.number().int().meta({ description: "Failed attempts so far" }),
    lastStatus: z.number().int().nullable().meta({ description: "The last attempt's HTTP status; null when it got none" }),
    lastError: z.string().nullable().meta({ description: "Why the last attempt failed, in one line" }),
    errorCode: z
      .enum(["tls_handshake", "certificate", "dns", "connect", "timeout", "http_status", "redirect", "refused"])
      .nullable()
      .meta({ description: "Why the last attempt failed, by kind; null when it did not" }),
    answer: z.string().nullable().meta({ description: "The start (at most 1 KiB) of the receiver's answer to the last failed attempt" }),
    createdAt: z.string(),
    lastAttemptAt: z.string().nullable(),
    nextAttemptAt: z.string().nullable().meta({ description: "When a pending delivery is sent again" }),
    deliveredAt: z.string().nullable(),
  })
  .meta({ id: "AgentWebhookDelivery" });
const DeliveryWithBody = Delivery.extend({
  body: z.unknown().meta({ description: "The JSON body sent, the same on every attempt" }),
}).meta({ id: "AgentWebhookDeliveryWithBody" });
const CreateWebhookRequest = z
  .object({
    url: z.string().meta({ description: "An http(s) URL the Host's delivery policy allows" }),
    events: z.array(Event).optional().meta({ description: "Left out or empty: every lifecycle event" }),
  })
  .meta({ id: "CreateAgentWebhookRequest" });

const namePath = z.object({ name: z.string().meta({ description: "The agent's name" }) });
const webhookPath = namePath.extend({ webhookId: z.string().meta({ description: "`whk_…`" }) });

/** The agent `name`, which must exist: a webhook belongs to an agent. */
async function agentOf(ctx: TenantContext, name: string | undefined): Promise<string> {
  if (!isAgentManifestName(name)) return fail(400, "Not an agent name", { code: "invalid_request" });
  const exists = await ctx.store.tx((t) => t.agentManifest(name));
  if (!exists) return fail(404, `No agent named ${name}`, { code: "not_found" });
  return name;
}

export function webhookRoutes(api: OpenAPIHono<TenantEnv>): void {
  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: "/v1/agents/{name}/webhooks",
      tags: [TAG],
      summary: "List an agent's webhooks",
      description: "The webhooks the agent's sessions' lifecycle events go to, oldest first. Secrets are never shown again.",
      request: { params: namePath },
      responses: { 200: json(z.object({ webhooks: z.array(Webhook) }), "The webhooks") },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      const agentId = await agentOf(c.env.tenant, c.req.param("name"));
      const rows = await c.env.tenant.store.tx((t) => t.agentWebhooks(agentId));
      return jsonResponse(200, { webhooks: rows.map(webhookView) });
    },
  );

  tenantRoute(
    api,
    WRITE,
    {
      method: "post",
      path: "/v1/agents/{name}/webhooks",
      tags: [TAG],
      summary: "Add a webhook to an agent",
      description: `Every session of the agent POSTs the lifecycle events the webhook lists (${WEBHOOK_EVENTS.join(", ")}; all of them when \`events\` is empty) to \`url\`, at least once, with Standard Webhooks headers (\`webhook-id\`, \`webhook-timestamp\`, \`webhook-signature\`). The body is \`{ type, timestamp, data }\`; \`data\` names the session, agent, turn and the session's metadata, and a completed turn's \`output\` (left out past the Host tuning's \`webhooks.outputBytes\`). A failed delivery is retried with backoff for up to a day. The answer carries the signing secret this once. Not part of the agent's versions: it applies to the next event of every session.`,
      request: { params: namePath, body: { required: true, content: { "application/json": { schema: CreateWebhookRequest } } } },
      responses: {
        201: json(CreatedWebhook, "The webhook, with its secret"),
        400: { description: "Not a URL the Runtime sends to (`webhook_url_refused`), or an unknown event" },
        404: { description: "No such agent" },
        409: { description: "The agent has as many webhooks as it may (`limit_exceeded`)" },
      },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      const agentId = await agentOf(c.env.tenant, c.req.param("name"));
      const body = (await readJson(c)) as { url?: unknown; events?: unknown } | null;
      if (body === null || typeof body !== "object" || Array.isArray(body))
        return fail(400, "The body is a JSON object", { code: "invalid_request" });
      return jsonResponse(201, await createWebhook(c.env.tenant, agentId, body));
    },
  );

  tenantRoute(
    api,
    WRITE,
    {
      method: "delete",
      path: "/v1/agents/{name}/webhooks/{webhookId}",
      tags: [TAG],
      summary: "Delete an agent's webhook",
      description: "No event is sent to it again; its deliveries stay in the delivery log until they age out.",
      request: { params: webhookPath },
      responses: { 200: json(z.object({ deleted: z.literal(true) }), "Deleted"), 404: { description: "No such webhook" } },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      const agentId = await agentOf(c.env.tenant, c.req.param("name"));
      const deleted = await c.env.tenant.store.tx((t) => t.deleteAgentWebhook(agentId, c.req.param("webhookId")!));
      if (!deleted) return fail(404, "No such webhook", { code: "not_found" });
      return jsonResponse(200, { deleted: true });
    },
  );

  tenantRoute(
    api,
    WRITE,
    {
      method: "post",
      path: "/v1/agents/{name}/webhooks/{webhookId}/test",
      tags: [TAG],
      summary: "Send a webhook a test event",
      description:
        "Sends a `webhook.test` event (`data`: the agent and webhook) like any other delivery, signed and retried; its outcome is in the delivery log.",
      request: { params: webhookPath },
      responses: {
        202: json(z.object({ deliveryId: z.string() }), "Queued; sent at once"),
        404: { description: "No such webhook" },
      },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      const agentId = await agentOf(c.env.tenant, c.req.param("name"));
      const webhookId = c.req.param("webhookId")!;
      const deliveryId = await c.env.tenant.store.tx(async (t) => {
        const webhook = await t.agentWebhook(agentId, webhookId);
        if (!webhook) return fail(404, "No such webhook", { code: "not_found" });
        return t.enqueueTestWebhook(webhook);
      });
      return jsonResponse(202, { deliveryId });
    },
  );

  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: "/v1/agents/{name}/webhooks/deliveries",
      tags: [TAG],
      summary: "List an agent's webhook deliveries",
      description:
        "The delivery log, newest first: each event sent to one of the agent's webhooks, with its status (`pending` while it is retried, `delivered`, or `failed` once given up), attempts and the last answer. Kept for the Host's log retention (7 days by default).",
      request: {
        params: namePath,
        query: z.object({
          webhook: z.string().optional().meta({ description: "Only this webhook's" }),
          limit: z.string().optional().meta({ description: "1-200, default 50" }),
        }),
      },
      responses: { 200: json(z.object({ deliveries: z.array(Delivery) }), "The deliveries") },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      const agentId = await agentOf(c.env.tenant, c.req.param("name"));
      const raw = c.req.query("limit");
      const limit = raw === undefined ? 50 : Number(raw);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200)
        return fail(400, "`limit` is 1-200", { code: "invalid_request" });
      const webhookId = c.req.query("webhook");
      const rows = await c.env.tenant.store.tx((t) =>
        t.webhookDeliveries(agentId, { limit, ...(webhookId ? { webhookId } : {}) }),
      );
      return jsonResponse(200, { deliveries: rows.map(deliveryView) });
    },
  );

  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: "/v1/agents/{name}/webhooks/deliveries/{deliveryId}",
      tags: [TAG],
      summary: "Get one webhook delivery",
      description: "One delivery of the agent's log, as listed, with the exact JSON body it sends.",
      request: { params: namePath.extend({ deliveryId: z.string().meta({ description: "The delivery's `webhook-id`" }) }) },
      responses: {
        200: json(DeliveryWithBody, "The delivery"),
        404: { description: "No such delivery of this agent, or it left the log" },
      },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      const agentId = await agentOf(c.env.tenant, c.req.param("name"));
      const id = c.req.param("deliveryId")!;
      const row = await c.env.tenant.store.tx((t) => t.webhookDelivery(agentId, id));
      if (!row) return fail(404, `No delivery ${id} of ${agentId}`, { code: "not_found" });
      let body: unknown = row.body;
      try {
        body = JSON.parse(row.body);
      } catch {
        // Every body written is JSON; an unparsable one is shown as written.
      }
      return jsonResponse(200, { ...deliveryView(row), body });
    },
  );
}
