/**
 * Workspaces (protocol 19, `/v1/workspaces/**`): where sessions run. Create one (`POST`, or `PUT`
 * with an id you choose), read, list by metadata, `keep` and state, change its metadata, `keep`
 * and owner guard (`PATCH`), and delete it with every session in it. Its sandbox routes are an
 * Agent's of protocol 16–18 (`agents.ts`): stop, reset, events, disk versions and secrets. Ids may
 * hold `/`, sent percent-encoded as one path segment. A token caller reaches only the ids its
 * workspace grants match, and the workspaces whose owner guard is its subject.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import {
  AGENT_STATES,
  isWorkspaceId,
  PatchWorkspaceRequestSchema,
  PutWorkspaceRequestSchema,
} from "@nylorun/core/contracts";
import {
  DeleteWorkspaceResponse,
  ListWorkspacesResponse,
  PatchWorkspaceRequest,
  PutWorkspaceRequest,
  WorkspacePage,
  WorkspaceView,
} from "../../components.js";
import { canonical } from "../../../store/canonical.js";
import { fail } from "../../../tenant/http.js";
import {
  deleteWorkspace,
  getWorkspace,
  listWorkspaces,
  patchWorkspace,
  putWorkspace,
  workspaceIdFor,
} from "../../../tenant/workspaces.js";
import type { TenantEnv } from "../app.js";
import { readJson } from "../body.js";
import { tenantRoute, type RouteAccess } from "../define.js";
import { jsonResponse } from "../respond.js";
import { agentRoutes, WORKSPACE_READ, WORKSPACE_WRITE } from "./agents.js";
import { pageQuery, pageSize } from "./reads.js";

/** Reading a workspace: any caller that may read them, use sessions, or change them. */
const READ: RouteAccess = WORKSPACE_READ;
/** Creating, changing or deleting one. */
const WRITE: RouteAccess = WORKSPACE_WRITE;

const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const workspaceId = z.object({
  workspaceId: z
    .string()
    .meta({ description: "The workspace id, percent-encoded: `users%2Falice%2Fbuild` for `users/alice/build`" }),
});

/** The path's workspace id, or a 400 naming the rule. */
function idOf(value: string | undefined): string {
  if (!isWorkspaceId(value))
    return fail(400, "A workspace id is up to 200 characters: /-separated segments of letters, digits, '.', '_' and '-'");
  return value;
}

/**
 * A page cursor: the last workspace id of the page before and the filters it was read with,
 * opaque to the client; a cursor read with other filters is refused.
 */
const cursor = {
  encode: (id: string, filters: object) =>
    Buffer.from(JSON.stringify({ after: id, filters: canonical(filters) })).toString("base64url"),
  decode: (value: string, filters: object): string => {
    try {
      const read = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as { after?: unknown; filters?: unknown };
      if (typeof read.after === "string" && read.filters === canonical(filters)) return read.after;
    } catch {}
    return fail(400, "Invalid workspace cursor", { code: "cursor_invalid" });
  },
};

/** `metadata.<key>=<value>` query parameters: every one must match. */
function metadataOf(query: Record<string, string>): Record<string, string> {
  const metadata: Record<string, string> = {};
  for (const [key, value] of Object.entries(query))
    if (key.startsWith("metadata.") && key.length > "metadata.".length) metadata[key.slice("metadata.".length)] = value;
  return metadata;
}

export function workspaceRoutes(api: OpenAPIHono<TenantEnv>): void {
  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: "/v1/workspaces",
      tags: ["Workspaces"],
      summary: "List workspaces",
      description:
        "Every workspace with all the `metadata.<key>=<value>` asked for, `keep` and in `state` when given, by id. A token caller sees only the workspaces its grants reach and those whose owner guard is its subject, and a caller acting for a person only that person's sessions in each. `limit` opts into pages.",
      request: {
        query: pageQuery.extend({
          keep: z.enum(["true", "false"]).optional().meta({ description: "`false`: only the workspaces sessions made for themselves" }),
          state: z.string().optional().meta({ description: "Only workspaces in this state (`working`, …)" }),
        }),
      },
      responses: {
        200: json(z.union([ListWorkspacesResponse, WorkspacePage]), "The workspaces; limit opts into pagination"),
      },
    },
    async (c) => {
      const query = c.req.query();
      const state = query.state;
      if (state !== undefined && !(AGENT_STATES as readonly string[]).includes(state))
        fail(400, `state must be one of ${AGENT_STATES.join(", ")}`);
      const keep = query.keep;
      if (keep !== undefined && keep !== "true" && keep !== "false") fail(400, "keep must be true or false");
      const filters = {
        metadata: metadataOf(query),
        ...(keep === undefined ? {} : { keep: keep === "true" }),
        ...(state === undefined ? {} : { state }),
      };
      const limit = query.limit;
      if (limit === undefined) {
        const { workspaces } = await listWorkspaces(c.env.tenant, filters, c.get("scope"));
        return jsonResponse(200, { workspaces });
      }
      if (!/^[1-9]\d*$/.test(limit)) fail(400, "limit must be a positive integer", { code: "query_invalid" });
      const page = await listWorkspaces(c.env.tenant, filters, c.get("scope"), {
        limit: await pageSize(c.env.tenant, Number(limit)),
        ...(query.cursor === undefined ? {} : { after: cursor.decode(query.cursor, filters) }),
      });
      return jsonResponse(200, {
        workspaces: page.workspaces,
        nextCursor: page.next === null ? null : cursor.encode(page.next, filters),
      });
    },
  );

  tenantRoute(
    api,
    WRITE,
    {
      method: "post",
      path: "/v1/workspaces",
      tags: ["Workspaces"],
      summary: "Create a workspace",
      description:
        "Creates a workspace with a new id (`ws_…`), its vault, and, once a session needs one, its sandbox: `keep` defaults to `true`. With `idempotencyKey`, a retry answers the workspace the first request made (`200`) instead of making another. A token caller whose workspace grants do not reach the new id makes it its own: its owner guard is the caller's subject.",
      request: { body: { required: true, content: { "application/json": { schema: PutWorkspaceRequest } } } },
      responses: {
        200: json(WorkspaceView, "The workspace an earlier request with this idempotencyKey made"),
        201: json(WorkspaceView, "The workspace"),
        409: { description: "The Tenant holds as many workspaces as it allows (`limit_exceeded`)" },
      },
    },
    async (c) => {
      const body = PutWorkspaceRequestSchema.parse(await readJson(c));
      const scope = c.get("scope");
      const id = workspaceIdFor(body.idempotencyKey, scope);
      const { created, workspace } = await putWorkspace(c.env.tenant, id, body, scope);
      return jsonResponse(created ? 201 : 200, workspace);
    },
  );

  tenantRoute(
    api,
    WRITE,
    {
      method: "put",
      path: "/v1/workspaces/{workspaceId}",
      tags: ["Workspaces"],
      summary: "Create or find a workspace",
      description:
        "Creates the workspace with this id, its vault and, once a session needs one, its sandbox (`keep` defaults to `true`), or answers the one with this id, so get-or-create is one call. On an existing one, `metadata` replaces its metadata, `keep` and `owner` set theirs (`owner: null` clears the owner guard). A workspace names no agent: its sandbox follows the versions of the sessions that run in it.",
      request: {
        params: workspaceId,
        body: { required: true, content: { "application/json": { schema: PutWorkspaceRequest } } },
      },
      responses: {
        200: json(WorkspaceView, "The workspace"),
        409: { description: "The Tenant holds as many workspaces as it allows (`limit_exceeded`), or it is being deleted (`workspace_busy`)" },
      },
    },
    async (c) => {
      const body = PutWorkspaceRequestSchema.parse(await readJson(c));
      const { workspace } = await putWorkspace(c.env.tenant, idOf(c.req.param("workspaceId")), body, c.get("scope"));
      return jsonResponse(200, workspace);
    },
  );

  tenantRoute(
    api,
    WRITE,
    {
      method: "patch",
      path: "/v1/workspaces/{workspaceId}",
      tags: ["Workspaces"],
      summary: "Change a workspace",
      description: "`metadata` replaces its metadata; `keep` and `owner` set theirs (`owner: null` clears the owner guard).",
      request: {
        params: workspaceId,
        body: { required: true, content: { "application/json": { schema: PatchWorkspaceRequest } } },
      },
      responses: { 200: json(WorkspaceView, "The workspace"), 404: { description: "No such workspace (`workspace_not_found`)" } },
    },
    async (c) => {
      const body = PatchWorkspaceRequestSchema.parse(await readJson(c));
      return jsonResponse(200, await patchWorkspace(c.env.tenant, idOf(c.req.param("workspaceId")), body, c.get("scope")));
    },
  );

  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: "/v1/workspaces/{workspaceId}",
      tags: ["Workspaces"],
      summary: "Get a workspace",
      description:
        "Its metadata, `keep` and when it is deleted if it stays unused (`deleteAt`), owner guard, the sandbox it runs and the agent version that pointed it there (`sandboxAgent`), derived state with the sessions behind it (`attention`), compute, disk, and its sessions (acting for a person, only theirs).",
      request: { params: workspaceId },
      responses: { 200: json(WorkspaceView, "The workspace"), 404: { description: "No such workspace (`workspace_not_found`)" } },
    },
    async (c) => jsonResponse(200, await getWorkspace(c.env.tenant, idOf(c.req.param("workspaceId")), c.get("scope"))),
  );

  tenantRoute(
    api,
    WRITE,
    {
      method: "delete",
      path: "/v1/workspaces/{workspaceId}",
      tags: ["Workspaces"],
      summary: "Delete a workspace",
      description:
        "Deletes the workspace, every session in it with its history (`sessions`, how many), its vault with every secret, its disk and its disk versions. The usage ledger keeps their model calls. Refused while a session in it has a turn running (`409 workspace_busy`, the sessions in `details`): cancel them first. A workspace that is gone answers `deleted: false`.",
      request: { params: workspaceId },
      responses: {
        200: json(DeleteWorkspaceResponse, "Deleted, or there was none"),
        409: { description: "A session in it has a turn running (`workspace_busy`), or its disk is being copied" },
      },
    },
    async (c) => jsonResponse(200, await deleteWorkspace(c.env.tenant, idOf(c.req.param("workspaceId")), c.get("scope"))),
  );

  // Its sandbox: stop, reset, events, disk versions and secrets, as an Agent's.
  agentRoutes(api, {
    base: "/v1/workspaces",
    param: "workspaceId",
    tag: "Workspaces",
    noun: "workspace",
    workspaces: true,
    view: { read: getWorkspace, schema: WorkspaceView },
  });
}
