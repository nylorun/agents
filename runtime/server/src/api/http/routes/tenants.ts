/**
 * Hosted Tenants (`/v1/tenants`, the Management API): the Host's own Tenant's management key
 * creates, lists, reads and deletes the other Tenants of its database, when the Host allows it
 * (`NYLORUN_TENANT_CREATION=on`). Otherwise, and for a hosted Tenant's own keys, the routes are
 * the opaque 404 of a route that is not there.
 *
 * A created Tenant is given two keys, shown this once: a management key (`owner`) and an
 * application key (`backend`). Requests reach it by naming it (`Nylorun-Tenant`) with one of its
 * own keys; no key of one Tenant authenticates in another. Deleting a Tenant cancels its work and
 * deletes every row it has.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { isTenantId } from "@nylorun/core/compatibility";
import {
  CreateTenantRequest,
  CreateTenantResponse,
  DeleteTenantResponse,
  HostedTenant,
  ListTenantsResponse,
} from "../../components.js";
import { fail } from "../../../tenant/http.js";
import { TenantExistsError, type HostedTenants } from "../../../tenant/hosted.js";
import type { TenantEnv } from "../app.js";
import { tenantRoute, type RouteAccess } from "../define.js";
import { jsonResponse } from "../respond.js";

const MANAGEMENT: RouteAccess = { credentials: ["management"], scopes: "never" };

const tenantId = z.object({
  tenantId: z.string().meta({ description: "The Tenant's id" }),
});
const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

/** The Host's hosted Tenants, when this is the Host's own Tenant and creation is on. */
function hostedOf(tenants: HostedTenants | undefined): HostedTenants {
  if (!tenants) return fail(404, "Not found");
  return tenants;
}

export function hostedTenantRoutes(api: OpenAPIHono<TenantEnv>): void {
  tenantRoute(
    api,
    MANAGEMENT,
    {
      method: "get",
      path: "/v1/tenants",
      tags: ["Tenants"],
      summary: "List the hosted Tenants",
      description: "The other Tenants of the Host's database, by id. Only the Host's own Tenant's management key, when the Host allows Tenants to be created.",
      responses: { 200: json(ListTenantsResponse, "The hosted Tenants") },
    },
    async (c) => jsonResponse(200, { tenants: await hostedOf(c.env.tenant.config.tenants).list() }),
  );

  tenantRoute(
    api,
    MANAGEMENT,
    {
      method: "post",
      path: "/v1/tenants",
      tags: ["Tenants"],
      summary: "Create a hosted Tenant",
      description:
        "Creates a Tenant in the Host's database and opens it. Its management key and application key are returned this once. An id that is taken is 409.",
      request: { body: { content: { "application/json": { schema: CreateTenantRequest } }, required: true } },
      responses: {
        201: json(CreateTenantResponse, "The Tenant and its keys, shown once"),
        400: { description: "Not a Tenant id, or no name" },
        409: { description: "A Tenant with this id exists" },
      },
    },
    async (c) => {
      const tenants = hostedOf(c.env.tenant.config.tenants);
      const body = CreateTenantRequest.parse(await c.req.json());
      if (body.id !== undefined && !isTenantId(body.id))
        return fail(400, "A Tenant id is tn_ and 26 Crockford characters", { code: "invalid_request" });
      try {
        const { envelope, keys } = await tenants.create({ ...(body.id ? { tenantId: body.id } : {}), name: body.name });
        return jsonResponse(201, { tenant: envelope, keys });
      } catch (error) {
        if (error instanceof TenantExistsError) return fail(409, `Tenant ${error.tenantId} exists`, { code: "conflict" });
        throw error;
      }
    },
  );

  tenantRoute(
    api,
    MANAGEMENT,
    {
      method: "get",
      path: "/v1/tenants/{tenantId}",
      tags: ["Tenants"],
      summary: "Get a hosted Tenant",
      request: { params: tenantId },
      responses: { 200: json(HostedTenant, "The Tenant"), 404: { description: "No such hosted Tenant" } },
    },
    async (c) => {
      const id = c.req.param("tenantId")!;
      const found = await hostedOf(c.env.tenant.config.tenants).get(id);
      return found ? jsonResponse(200, found) : fail(404, `No Tenant ${id}`);
    },
  );

  tenantRoute(
    api,
    MANAGEMENT,
    {
      method: "delete",
      path: "/v1/tenants/{tenantId}",
      tags: ["Tenants"],
      summary: "Delete a hosted Tenant",
      description: "Cancels the Tenant's work, closes it and deletes every row it has. The Host's own Tenant is never deleted.",
      request: { params: tenantId },
      responses: { 200: json(DeleteTenantResponse, "The Tenant is deleted"), 404: { description: "No such hosted Tenant" } },
    },
    async (c) => {
      const id = c.req.param("tenantId")!;
      const deleted = await hostedOf(c.env.tenant.config.tenants).delete(id);
      return deleted ? jsonResponse(200, { id, deleted: true }) : fail(404, `No Tenant ${id}`);
    },
  );
}
