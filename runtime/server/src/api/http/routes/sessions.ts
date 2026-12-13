/**
 * Sessions: each on an agent version, with a sandbox of its own; their commands, history and live
 * events, and a session's sandbox tools. Agents and the sandbox's settings have their own routes
 * (`agent-definitions.ts`, `sandbox.ts`).
 */
import type { IncomingMessage } from "node:http";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { z } from "zod";
import {
  PatchSessionRequestSchema,
  PutSessionAgentRequestSchema,
  PutSessionModelRequestSchema,
  PutSessionRequestSchema,
  SESSION_STATUSES,
  SessionCommandSchema,
  protocol19Event,
} from "@nylorun/core/contracts";
import { handleSessionSandboxTool, SandboxRouteError } from "../../../core/sandbox-routes.js";
import { requestTraceContext } from "../../../telemetry/http.js";
import {
  AcceptedResponse,
  DeleteSessionResponse,
  DeleteSessionsResponse,
  ListSessionsResponse,
  PatchSessionRequest,
  PutSessionRequest,
  SessionPage,
  SessionView,
  QueuedResponse,
  HistoryPage,
  SessionEvent,
  PutSessionModelRequest,
  PutSessionAgentRequest,
  SandboxToolOutcome,
  SessionCommand,
  SessionItemsResponse,
  SessionModelView,
  StreamClosedFrame,
} from "../../components.js";
import { accessOf, requireApplication } from "../../../tenant/auth.js";
import { command } from "../../../tenant/commands.js";
import { loadSession, sessionOf, type TenantContext } from "../../../tenant/context.js";
import type { SessionAccess } from "../../../tenant/context.js";
import { fail } from "../../../tenant/http.js";
import { sandboxRouteDeps } from "../../../tenant/agents.js";
import { isProtocol19, readHistory, requestCursor, streamHolderOf, streamSessionEvents } from "../../../tenant/session-streams.js";
import {
  deleteSessionsByMetadata,
  listSessions,
  putSession,
  sessionPageView,
  sessionView,
} from "../../../tenant/session-open.js";
import { deleteSession } from "../../../tenant/session-delete.js";
import { patchSession } from "../../../tenant/sandboxes.js";
import { chooseSessionModel, readSessionModel } from "../../../tenant/session-model.js";
import { askSessionAgent } from "../../../tenant/session-agent.js";
import type { TenantEnv } from "../app.js";
import { readJson } from "../body.js";
import { TraceHeaders, tenantRoute, type RouteAccess } from "../define.js";
import { pageQuery, pageSize, sessionPage, parseQuery } from "./reads.js";
import { jsonResponse } from "../respond.js";

const OWN_SESSIONS: RouteAccess = {
  credentials: ["application", "subject", "token"],
  scopes: ["sessions:own"],
};
/**
 * A session's own model costs what its model costs: the application chooses it (for a subject
 * too), never a token a person's browser holds.
 */
const APP_SESSIONS: RouteAccess = {
  credentials: ["application", "subject"],
  scopes: ["sessions:own"],
};
function refuseToken(scope: { kind: string }): void {
  if (scope.kind === "token")
    fail(403, "A token caller cannot choose a session's model", { code: "scope_required" });
}

const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const body = (schema: z.ZodType) => ({
  required: true,
  content: { "application/json": { schema } },
});
const sessionId = z.object({ sessionId: z.string() });
const SANDBOX_TOOLS = ["bash", "read", "write", "edit", "grep", "glob"] as const;
const resume = z.object({
  cursor: z
    .string()
    .optional()
    .meta({ description: "Continue after this event's cursor; `Last-Event-ID` works too" }),
});

function urlOf(incoming: IncomingMessage): URL {
  return new URL(incoming.url ?? "/", "http://runtime");
}

/**
 * A session route below the session itself: the session must exist and be the caller's, and a
 * resume cursor must be well formed, before anything else.
 */
async function sessionBelow(
  ctx: TenantContext,
  incoming: IncomingMessage,
  id: string,
  access: SessionAccess | undefined,
): Promise<string | undefined> {
  await loadSession(ctx, id, access);
  return requestCursor(incoming, urlOf(incoming));
}

/** `metadata.<key>=<value>` query parameters: every one must match. */
function metadataOf(query: Record<string, string>): Record<string, string> {
  const metadata: Record<string, string> = {};
  for (const [key, value] of Object.entries(query))
    if (key.startsWith("metadata.")) {
      if (key.length === "metadata.".length) fail(400, "metadata.<key>=<value> names a key", { code: "query_invalid" });
      metadata[key.slice("metadata.".length)] = value;
    }
  return metadata;
}

/** `GET /v1/sessions`'s query: the filters, and `limit` and `cursor` for pages. */
const sessionQuery = pageQuery.extend({
  // `metadata.<key>=<value>`, as many as asked, are read apart (`metadataOf`).
  agent: z.string().optional().meta({ description: "Only sessions on this agent (its name)" }),
  status: z.enum(SESSION_STATUSES).optional(),
  ownerUserId: z.string().optional().meta({ description: "Only this owner's sessions (an application key)" }),
});

export function sessionRoutes(api: OpenAPIHono<TenantEnv>): void {
  tenantRoute(
    api,
    OWN_SESSIONS,
    {
      method: "post",
      path: "/v1/sessions/{sessionId}/commands",
      tags: ["Sessions"],
      summary: "Send a command to a session",
      description:
        "A message starts a turn, or waits in the session's queue while a turn runs or waits (protocol 17; `delivery: \"reject\"` is refused with `409 session_busy` instead); the others answer what the session waits on, or cancel. Idempotent on the command's `idempotencyKey`.",
      request: { params: sessionId, body: body(SessionCommand), headers: TraceHeaders },
      responses: {
        200: json(z.union([AcceptedResponse, QueuedResponse]), "The command, accepted; a message may be queued"),
        409: { description: "A turn is running (`session_busy`), or the session does not wait on this" },
        429: { description: "The session's queue is full (`queue_full`)" },
      },
    },
    async (c) => {
      // A `traceparent` joins the turn to the caller's trace; a malformed one is ignored. With
      // span export the turn is the child of this request's server span.
      const trace = requestTraceContext(c.req.raw.headers);
      return jsonResponse(
        200,
        await command(
          c.env.tenant,
          c.req.param("sessionId")!,
          SessionCommandSchema.parse(await readJson(c)),
          c.get("scope"),
          { ...(trace ? { trace } : {}), delivery: "queue" },
        ),
      );
    },
  );

  tenantRoute(
    api,
    OWN_SESSIONS,
    {
      method: "get",
      path: "/v1/sessions",
      tags: ["Sessions"],
      summary: "List sessions",
      description:
        "The sessions on `agent`, in `status` and with every `metadata.<key>=<value>` asked for. Acting for a person, only theirs. `limit` opts into pages, newest first.",
      request: {
        query: sessionQuery,
      },
      responses: { 200: json(z.union([ListSessionsResponse, SessionPage]), "The sessions; limit opts into pagination") },
    },
    async (c) => {
      const scope = c.get("scope");
      const query = c.req.query();
      for (const [old, now] of [["agentId", "agent"], ["manifest", "agent"], ["workspace", "metadata.<key>"]] as const)
        if (query[old] !== undefined)
          fail(400, `${old} is not a filter: sessions are filtered by ${now}.`, {
            code: "query_invalid",
            fix: `Send ${now}=… instead of ${old}=….`,
          });
      const metadata = metadataOf(query);
      const known = Object.fromEntries(Object.entries(query).filter(([key]) => !key.startsWith("metadata.")));
      const { limit, cursor, agent, status, ownerUserId } = parseQuery(sessionQuery, known);
      if (limit === undefined)
        return jsonResponse(
          200,
          await listSessions(
            c.env.tenant,
            {
              metadata,
              ...(agent === undefined ? {} : { agent }),
              ...(status === undefined ? {} : { status }),
            },
            scope,
          ),
        );
      const page = await sessionPage(c.env.tenant, scope, {
        limit: String(limit),
        ...(cursor === undefined ? {} : { cursor }),
        ...(agent === undefined ? {} : { manifest: agent }),
        ...(status === undefined ? {} : { status }),
        ...(ownerUserId === undefined ? {} : { ownerUserId }),
      }, {
        ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
      });
      return jsonResponse(200, await sessionPageView(c.env.tenant, page));
    },
  );

  tenantRoute(
    api,
    OWN_SESSIONS,
    {
      method: "put",
      path: "/v1/sessions/{sessionId}",
      tags: ["Sessions"],
      summary: "Open a session",
      description:
        "Creates the session on an agent (`name`, its latest version now, or `name@n`), or answers the one already opened with the same body. It pins that version and keeps it: no publish moves it. It gets a sandbox of its own (a computer with a `/workspace` disk, disk versions and secrets), deleted with it; its subagents and the flows it opens run on it. `from` starts the disk as a copy of another session's (`version`: one of its disk versions, or `latest`). `keep: true` keeps the session and its sandbox past the Tenant's retention. `role` (Host feature `model-roles`) runs it on the model the version names for that role. `ownerUserId` defaults to the subject a request acts for, else `application`.",
      request: { params: sessionId, body: body(PutSessionRequest) },
      responses: {
        200: json(SessionView, "The session"),
        400: { description: "A role the version does not declare (`unknown_role`)" },
        404: { description: "No such agent (`agent_not_found`), version (`agent_version_not_found`), or `from` names no session you reach (`session_not_found`)" },
        409: {
          description:
            "A session with this id was opened with other parameters, or the version is a flow (`agent_is_flow`) or uses a built-in this Runtime no longer serves (`builtin_unavailable`)",
        },
      },
    },
    async (c) => {
      const scope = c.get("scope");
      const ctx = c.env.tenant;
      const request = PutSessionRequestSchema.parse(await readJson(c));
      // Agent code may trust `info`: only an app server sets it.
      if (scope.kind === "token" && request.info !== undefined)
        fail(403, "A token caller cannot set session info", { code: "scope_required" });
      const session = await putSession(ctx, c.req.param("sessionId")!, request, scope);
      return jsonResponse(200, await ctx.store.tx((t) => sessionView(t, session)));
    },
  );

  tenantRoute(
    api,
    OWN_SESSIONS,
    {
      method: "get",
      path: "/v1/sessions/{sessionId}",
      tags: ["Sessions"],
      summary: "Get a session",
      request: { params: sessionId },
      responses: { 200: json(SessionView, "The session") },
    },
    async (c) => {
      const scope = c.get("scope");
      const ctx = c.env.tenant;
      const id = c.req.param("sessionId")!;
      return jsonResponse(
        200,
        await ctx.store.tx(async (t) => {
          const session = await sessionOf(t, id, accessOf(scope));
          return sessionView(t, session);
        }),
      );
    },
  );

  tenantRoute(
    api,
    OWN_SESSIONS,
    {
      method: "patch",
      path: "/v1/sessions/{sessionId}",
      tags: ["Sessions"],
      summary: "Change a session",
      description:
        "Replaces the session's `metadata` (the whole map), or sets `keep`, which keeps the session and its sandbox past the Tenant's retention. A session that runs on another session's sandbox (a subagent's or a flow's) is kept as long as that session is (`409 request_rejected`).",
      request: { params: sessionId, body: body(PatchSessionRequest) },
      responses: {
        200: json(SessionView, "The session"),
        400: { description: "Metadata over the Tenant's label limits" },
        409: { description: "`keep` on a session that runs on another session's sandbox (`request_rejected`)" },
      },
    },
    async (c) => {
      const request = PatchSessionRequestSchema.parse(await readJson(c));
      return jsonResponse(
        200,
        await patchSession(c.env.tenant, c.req.param("sessionId")!, request, c.get("scope"), sessionView),
      );
    },
  );

  tenantRoute(
    api,
    OWN_SESSIONS,
    {
      method: "delete",
      path: "/v1/sessions",
      tags: ["Sessions"],
      summary: "Delete sessions by metadata",
      description:
        "Deletes every session you reach with all the `metadata.<key>=<value>` asked for (at least one), each as `DELETE /v1/sessions/{id}` would, with their sandboxes. One with a turn running is left and named in `skipped`.",
      request: { query: z.object({}) },
      responses: {
        200: json(DeleteSessionsResponse, "The sessions deleted, and those left"),
        400: { description: "No metadata filter (`query_invalid`)" },
      },
    },
    async (c) => {
      const query = c.req.query();
      const other = Object.keys(query).find((key) => !key.startsWith("metadata."));
      if (other !== undefined) fail(400, `${other} is not a filter here: name the sessions by metadata.<key>=<value>.`, { code: "query_invalid" });
      return jsonResponse(200, await deleteSessionsByMetadata(c.env.tenant, metadataOf(query), c.get("scope")));
    },
  );

  tenantRoute(
    api,
    OWN_SESSIONS,
    {
      method: "delete",
      path: "/v1/sessions/{sessionId}",
      tags: ["Sessions"],
      summary: "Delete a session",
      description:
        "Deletes the session and its history: its events and items, turns, queued messages, commands and artifacts, and the sessions of flows it opened. The usage ledger keeps its model calls. Its sandbox goes with it (`sandboxDeleted`). Refused while a turn runs (`409 session_busy`): cancel it first. A session that is gone answers `deleted: false`.",
      request: { params: sessionId },
      responses: {
        200: json(DeleteSessionResponse, "Deleted, or there was none"),
        409: { description: "A turn runs in it or in one of its flows' sessions, or it belongs to a flow (`session_busy`)" },
      },
    },
    async (c) =>
      jsonResponse(200, await deleteSession(c.env.tenant, c.req.param("sessionId")!, c.get("scope"))),
  );

  tenantRoute(
    api,
    OWN_SESSIONS,
    {
      method: "get",
      path: "/v1/sessions/{sessionId}/model",
      tags: ["Sessions"],
      summary: "Get a session's model",
      description:
        "The model the session's next turn uses (feature `session-model`): its own (`source: \"session\"`) while its provider is connected, else the Tenant's (`source: \"tenant\"`). `choice` is the session's own model, kept while its provider is disconnected.",
      request: { params: sessionId },
      responses: { 200: json(SessionModelView, "The session's model") },
    },
    async (c) => {
      const scope = c.get("scope");
      return jsonResponse(200, await readSessionModel(c.env.tenant, c.req.param("sessionId")!, accessOf(scope)));
    },
  );

  tenantRoute(
    api,
    APP_SESSIONS,
    {
      method: "put",
      path: "/v1/sessions/{sessionId}/model",
      tags: ["Sessions"],
      summary: "Choose a session's model",
      description:
        "Chooses one of a connected provider's models for the session's turns (feature `session-model`), in place of the Tenant's model. The Tenant's model and every other session's stay as they are. Only the application sets it, for itself or for a subject: a trusted issuer's token is refused. A turn calls one model, so the choice changes only while no turn runs or waits (`409 session_busy`). A provider that is not connected, or a model its catalog does not list, is `422 request_rejected`.",
      request: { params: sessionId, body: body(PutSessionModelRequest) },
      responses: {
        200: json(SessionModelView, "The session's model"),
        403: { description: "A trusted issuer's token (`scope_required`)" },
        409: { description: "A turn is running or waits (`session_busy`)" },
        422: { description: "The provider is not connected, or the model is not one of its models" },
      },
    },
    async (c) => {
      const scope = c.get("scope");
      refuseToken(scope);
      const choice = PutSessionModelRequestSchema.parse(await readJson(c));
      return jsonResponse(
        200,
        await chooseSessionModel(c.env.tenant, c.req.param("sessionId")!, choice, accessOf(scope)),
      );
    },
  );

  tenantRoute(
    api,
    APP_SESSIONS,
    {
      method: "put",
      path: "/v1/sessions/{sessionId}/agent",
      tags: ["Sessions"],
      summary: "Move a session to another version of its agent",
      description:
        "Asks the session to move to another version of the agent it runs (`agent`: `name@n`, feature `session-agent`). The move waits for the session's next turn to start, never a turn in progress: that turn runs the new version, after the harness summarized the history before it, and `session.agent_changed` records the move. Its current version clears a move asked before. The session view's `nextAgent` names the move while it waits. When the turn's message asks for a variant the new version doesn't allow, that turn keeps the old version (`turn.version_kept`) and a later one moves. Only the application asks it, for itself or for a subject: a trusted issuer's token is refused.",
      request: { params: sessionId, body: body(PutSessionAgentRequest) },
      responses: {
        200: json(SessionView, "The session, with the move it waits to make (`nextAgent`)"),
        403: { description: "A trusted issuer's token (`scope_required`)" },
        404: { description: "No such session, or no such version (`agent_version_not_found`)" },
        409: { description: "The session runs no agent version, or is closed" },
        422: { description: "A version of another agent, or one on another harness (`request_rejected`)" },
      },
    },
    async (c) => {
      const scope = c.get("scope");
      if (scope.kind === "token")
        fail(403, "A token caller cannot move a session to another version", { code: "scope_required" });
      const { agent } = PutSessionAgentRequestSchema.parse(await readJson(c));
      return jsonResponse(200, await askSessionAgent(c.env.tenant, c.req.param("sessionId")!, agent, accessOf(scope)));
    },
  );

  tenantRoute(
    api,
    APP_SESSIONS,
    {
      method: "delete",
      path: "/v1/sessions/{sessionId}/model",
      tags: ["Sessions"],
      summary: "Clear a session's model",
      description:
        "Clears the session's own model (feature `session-model`): its next turns use the Tenant's model. Refused while a turn runs or waits (`409 session_busy`).",
      request: { params: sessionId },
      responses: {
        200: json(SessionModelView, "The session's model"),
        403: { description: "A trusted issuer's token (`scope_required`)" },
        409: { description: "A turn is running or waits (`session_busy`)" },
      },
    },
    async (c) => {
      const scope = c.get("scope");
      refuseToken(scope);
      return jsonResponse(
        200,
        await chooseSessionModel(c.env.tenant, c.req.param("sessionId")!, undefined, accessOf(scope)),
      );
    },
  );

  tenantRoute(
    api,
    OWN_SESSIONS,
    {
      method: "get",
      path: "/v1/sessions/{sessionId}/items",
      tags: ["Sessions"],
      summary: "Read a session's history",
      request: {
        params: sessionId,
        query: resume.extend({
          limit: pageQuery.shape.limit,
          agent: z
            .string()
            .optional()
            .meta({ description: "Only the events of this agent (the root agent, or one it uses as a tool)" }),
        }),
      },
      responses: { 200: json(z.union([SessionItemsResponse, HistoryPage]), "Events up to now; limit returns a bounded page and tail") },
    },
    async (c) => {
      const scope = c.get("scope");
      const ctx = c.env.tenant;
      const id = c.req.param("sessionId")!;
      const cursor = await sessionBelow(ctx, c.env.incoming, id, accessOf(scope));
      const { limit: asked } = parseQuery(pageQuery.pick({ limit: true }), { limit: c.req.query("limit") });
      const limit = asked === undefined ? undefined : await pageSize(ctx, asked);
      const page = await readHistory(ctx, id, cursor, c.req.query("agent"), limit);
      return jsonResponse(
        200,
        isProtocol19(c.env.incoming) ? { ...page, items: page.items.map(protocol19Event) } : page,
      );
    },
  );

  tenantRoute(
    api,
    OWN_SESSIONS,
    {
      method: "get",
      path: "/v1/sessions/{sessionId}/events",
      tags: ["Sessions"],
      summary: "Follow a session's events",
      description:
        "Server-sent events, each with its type as `event` and its cursor as `id`, from the cursor on. Events are on the `nylorun.event/2` envelope, typed by `SessionEvent`; a client ignores a type it does not know. A trusted issuer's token's stream ends with `event: nylorun.closed` when the token expires. A `: keepalive` comment every 15 seconds.",
      request: { params: sessionId, query: resume },
      responses: {
        200: {
          description: "The session's events",
          content: {
            "text/event-stream": {
              itemSchema: z.union([SessionEvent, StreamClosedFrame]),
            },
          },
        },
      },
    },
    async (c) => {
      const scope = c.get("scope");
      const ctx = c.env.tenant;
      const { incoming, outgoing } = c.env;
      const id = c.req.param("sessionId")!;
      const cursor = await sessionBelow(ctx, incoming, id, accessOf(scope));
      await streamSessionEvents(
        ctx,
        incoming,
        outgoing,
        id,
        cursor,
        streamHolderOf(scope),
      );
      return RESPONSE_ALREADY_SENT;
    },
  );

  tenantRoute(
    api,
    { credentials: ["application"], scopes: "never" },
    {
      method: "post",
      path: "/v1/sessions/{sessionId}/sandbox/{tool}",
      tags: ["Sessions"],
      summary: "Run a sandbox tool in a session",
      description: "For an app's own tools; not while a turn is running.",
      request: {
        params: sessionId.extend({ tool: z.enum(SANDBOX_TOOLS) }),
        body: body(z.looseObject({}).meta({ description: "The tool's input" })),
      },
      responses: {
        200: json(SandboxToolOutcome, "The tool's output, or why it failed"),
        409: { description: "A turn is running" },
      },
    },
    async (c) => {
      const scope = c.get("scope");
      const ctx = c.env.tenant;
      const id = c.req.param("sessionId")!;
      await sessionBelow(ctx, c.env.incoming, id, accessOf(scope));
      requireApplication(scope);
      try {
        return jsonResponse(
          200,
          await handleSessionSandboxTool(
            sandboxRouteDeps(ctx),
            id,
            c.req.param("tool")!,
            await readJson(c),
            c.req.raw.signal,
          ),
        );
      } catch (error) {
        if (error instanceof SandboxRouteError) fail(error.status, error.message);
        throw error;
      }
    },
  );
}
