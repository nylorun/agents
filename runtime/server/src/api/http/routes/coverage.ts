/**
 * `POST /v1/tenant/credential-coverage` (the Management API): what a session on an agent version
 * would send for each URL the version names, from a sandbox's vault. A dry run of each call's
 * credential choice (`VaultService.coverage`); no secret is read. A sandbox's secrets
 * themselves are written on the Runtime API (`/v1/sessions/{id}/secrets`, `routes/sandbox.ts`).
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import {
  CredentialCoverageRequestSchema,
  parseAgentRef,
  type CredentialCoverage as CoverageBody,
} from "@nylorun/core/contracts";
import { loopManifestOf } from "@nylorun/core/define";
import { liveEnvironment } from "../../../tenant/agents.js";
import type { Session } from "../../../tenant/context.js";
import { sandboxIdOf } from "../../../tenant/sandboxes.js";
import {
  CredentialCoverageRequest,
  CredentialCoverage,
  Rejected,
} from "../../components.js";
import type { TenantEnv } from "../app.js";
import { readJson } from "../body.js";
import { tenantRoute, type RouteAccess } from "../define.js";
import { jsonResponse } from "../respond.js";
import { fail } from "../../../tenant/http.js";

/** A Management API route: a management key. */
const MANAGEMENT: RouteAccess = { credentials: ["management"], scopes: "never" };
const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

/**
 * What session `session` would send on agent version `agent`, from its sandbox's vault.
 */
export function coverageRoutes(api: OpenAPIHono<TenantEnv>): void {
  tenantRoute(
    api,
    MANAGEMENT,
    {
      method: "post",
      path: "/v1/tenant/credential-coverage",
      tags: ["Credential coverage"],
      summary: "Check an agent's credentials in a session",
      description:
        "For each remote MCP server that agent version `agent` (`name`, its latest, or `name@n`) declares (its own, its agents used as tools' and a flow's agents'), the credential session `session` would send running it: its secret bound to the URL (`covered`), or none (`missing`). No secret is read and no server is called.",
      request: {
        body: { required: true, content: { "application/json": { schema: CredentialCoverageRequest } } },
      },
      responses: {
        200: json(CredentialCoverage, "One entry per declared URL"),
        404: json(Rejected, "No such agent, version or session (`agent_not_found`, `agent_version_not_found`, `not_found`)"),
      },
    },
    async (c) => {
      const request = CredentialCoverageRequestSchema.parse(await readJson(c));
      const tenant = c.env.tenant;
      const ref = parseAgentRef(request.agent)!;
      const { manifest, pin, sandboxId } = await tenant.store.tx(async (t) => {
        const session = await t.get<Session>("sessions", request.session);
        const sandboxId = session === undefined ? undefined : sandboxIdOf(session);
        if (sandboxId === undefined || !(await liveEnvironment(t, sandboxId)))
          return fail(404, `No session has the id ${request.session}.`, { code: "not_found" });
        const version =
          (await t.agentManifest(ref.name, ref.version)) ??
          fail(404, `No agent ${request.agent} is published.`, {
            code: ref.version === undefined ? "agent_not_found" : "agent_version_not_found",
          });
        return { manifest: loopManifestOf(version.body), pin: { name: version.name, version: version.version }, sandboxId };
      });
      const coverage = await tenant.vault.coverage(manifest, sandboxId, request.session);
      const answer: CoverageBody = { agent: pin, session: request.session, ...coverage };
      return jsonResponse(200, answer);
    },
  );
}
