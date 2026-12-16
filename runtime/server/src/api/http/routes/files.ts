/**
 * Definition files: `PUT /v1/definition-files/sha256:{hex}` uploads one file a definition
 * names by its content hash (a skill's), `HEAD` says whether the Tenant holds it. Application
 * key only: definitions are the application's, not a person's. The Tenant's skill limit is
 * `GET`/`PUT /v1/tenant/skills`, a Management API route.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { PutTenantSkillsRequestSchema } from "@nylorun/core/contracts";
import { DefinitionFileView, PutTenantSkillsRequest, TenantSkillsView } from "../../components.js";
import { readJson } from "../body.js";
import { normalizeContentType } from "@nylorun/core/contracts";
import { hasDefinitionFile, putDefinitionFile } from "../../../tenant/definition-files.js";
import { effectiveSkillLimits, readSkillsConfig, SKILLS_CONFIG_SETTING, writeSkillsConfig } from "../../../tenant/limits.js";
import { apiActor } from "../../../tenant/audit.js";
import { fail } from "../../../tenant/http.js";
import type { TenantEnv } from "../app.js";
import { tenantRoute, type RouteAccess } from "../define.js";
import { jsonResponse } from "../respond.js";

const APPLICATION: RouteAccess = { credentials: ["application"], scopes: "never" };
const UPLOAD: RouteAccess = { ...APPLICATION, bytes: true };
/** The Tenant's skill limit: a Management API route (`/v1/tenant/skills`). */
const SETTINGS: RouteAccess = { credentials: ["management"], scopes: "never" };

const file = z.object({
  file: z.string().meta({ description: "`sha256:` and the SHA-256 of the file's bytes, 64 lowercase hex digits" }),
});
const view = (description: string) => ({
  description,
  content: { "application/json": { schema: DefinitionFileView } },
});

/** The declared `Content-Length`, when there is one. */
function declaredLength(request: Request): number | undefined {
  const raw = request.headers.get("content-length");
  return raw !== null && /^\d+$/.test(raw) ? Number(raw) : undefined;
}

/** The declared media type, unless it is absent or `application/octet-stream`. */
function declaredType(request: Request): string | undefined {
  const raw = request.headers.get("content-type") ?? undefined;
  if (raw === undefined) return undefined;
  const type = normalizeContentType(raw);
  if (type === undefined) return fail(400, "Content-Type is not a media type");
  return type.toLowerCase().startsWith("application/octet-stream") ? undefined : type;
}

export function fileRoutes(api: OpenAPIHono<TenantEnv>): void {
  tenantRoute(
    api,
    UPLOAD,
    {
      method: "put",
      path: "/v1/definition-files/{file}",
      tags: ["Definition files"],
      summary: "Upload a definition file",
      description: "Streams the body, at most the Tenant's skill limit (`/v1/tenant/skills`, default 2 GiB: one file may be as large as a whole skill), to the SHA-256 the path names; a body with another hash stores nothing (`400`). A file the Tenant holds already is kept as it is (`200`).",
      request: {
        params: file,
        body: {
          required: true,
          description: "The file's bytes",
          content: { "application/octet-stream": { schema: z.string().meta({ format: "binary" }) } },
        },
      },
      responses: {
        200: view("The Tenant held the file already"),
        201: view("The file, stored"),
        413: { description: "Larger than the Tenant's skill limit (`limit_exceeded`)" },
      },
    },
    async (c) => {
      const request = c.req.raw;
      const length = declaredLength(request);
      const type = declaredType(request);
      const stored = await putDefinitionFile(
        c.env.tenant,
        c.req.param("file")!,
        {
          body: request.body,
          ...(length === undefined ? {} : { declaredBytes: length }),
          ...(type === undefined ? {} : { contentType: type }),
        },
        request.signal,
      );
      return jsonResponse(stored.status, stored.view);
    },
  );

  tenantRoute(
    api,
    APPLICATION,
    {
      method: "head",
      path: "/v1/definition-files/{file}",
      tags: ["Definition files"],
      summary: "Whether the Runtime holds a definition file",
      description: "`200` when the Tenant holds the file, `404` when it does not: upload it.",
      request: { params: file },
      responses: { 200: { description: "The Tenant holds the file" } },
    },
    async (c) => {
      if (!(await hasDefinitionFile(c.env.tenant, c.req.param("file")!)))
        return fail(404, "The Runtime does not hold this file");
      return new Response(null, { status: 200 });
    },
  );

  tenantRoute(
    api,
    SETTINGS,
    {
      method: "get",
      path: "/v1/tenant/skills",
      tags: ["Tenant"],
      summary: "Get the Tenant's skill limit",
      responses: { 200: { description: "The limit in force", content: { "application/json": { schema: TenantSkillsView } } } },
    },
    async (c) =>
      jsonResponse(200, { limits: effectiveSkillLimits(await c.env.tenant.store.tx((t) => readSkillsConfig(t))) }),
  );

  tenantRoute(
    api,
    SETTINGS,
    {
      method: "put",
      path: "/v1/tenant/skills",
      tags: ["Tenant"],
      summary: "Set the Tenant's skill limit",
      description:
        "The most bytes one skill's files may hold together, for every agent manifest the Tenant stores, whose runtime section may set a lower one (`limits.skills`). Unset, the limit takes the default (2 GiB). Manifests already saved keep their skills; a session opens only while its Agent's skills fit.",
      request: {
        body: { required: true, content: { "application/json": { schema: PutTenantSkillsRequest } } },
      },
      responses: { 200: { description: "The limit now in force", content: { "application/json": { schema: TenantSkillsView } } } },
    },
    async (c) => {
      const { requestId: _requestId, ...config } = PutTenantSkillsRequestSchema.parse(await readJson(c));
      await c.env.tenant.store.tx(async (t) => {
        await writeSkillsConfig(t, config);
        await t.tenantEvent("settings.changed", { key: SKILLS_CONFIG_SETTING }, apiActor(c.get("scope")));
      });
      return jsonResponse(200, { limits: effectiveSkillLimits(config) });
    },
  );
}
