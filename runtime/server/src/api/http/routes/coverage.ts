/**
 * `POST /v1/tenant/credential-coverage` (the Management API): what a session on an Agent would
 * send for each URL its manifest version names, from the Agent's vault. A dry run of each call's
 * credential choice (`VaultService.coverage`); no secret is read. An Agent's secrets themselves
 * are written on the Runtime API (`/v1/agents/{id}/secrets`, `routes/agents.ts`).
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import {
  CredentialCoverageRequestSchema,
  CredentialCoverageRequestV19Schema,
  parseAgentRef,
  type CredentialCoverageV19 as CoverageV19Body,
} from "@nylorun/core/contracts";
import { loopManifestOf } from "@nylorun/core/define";
import { liveEnvironment } from "../../../tenant/agents.js";
import {
  CredentialCoverage,
  CredentialCoverageRequest,
  CredentialCoverageRequestV19,
  CredentialCoverageV19,
  Rejected,
} from "../../components.js";
import type { TenantEnv } from "../app.js";
import { readJson } from "../body.js";
import { tenantRoute, type RouteAccess } from "../define.js";
import { jsonResponse } from "../respond.js";
import { fail } from "../../../tenant/http.js";
import type { RuntimeProtocol } from "../../../tenant/protocol.js";

/** A Management API route: a management key. */
const MANAGEMENT: RouteAccess = { credentials: ["management"], scopes: "never" };
const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

export function coverageRoutes(api: OpenAPIHono<TenantEnv>, protocol: RuntimeProtocol = 18): void {
  if (protocol === 19) {
    coverageRouteV19(api);
    return;
  }
  tenantRoute(
    api,
    MANAGEMENT,
    {
      method: "post",
      path: "/v1/tenant/credential-coverage",
      tags: ["Agents"],
      summary: "Check an Agent's credentials",
      description:
        "For each remote MCP server that Agent `agentId`'s manifest version declares (its own, its agents used as tools' and a flow's agents'), the credential its sessions would send: the Agent's secret bound to the URL (`covered`), or none (`missing`). No secret is read and no server is called.",
      request: {
        body: { required: true, content: { "application/json": { schema: CredentialCoverageRequest } } },
      },
      responses: {
        200: json(CredentialCoverage, "One entry per declared URL"),
        404: json(Rejected, "No such Agent"),
      },
    },
    async (c) => {
      const request = CredentialCoverageRequestSchema.parse(await readJson(c));
      const tenant = c.env.tenant;
      const manifest = await tenant.store.tx(async (t) => {
        const agent = (await liveEnvironment(t, request.agentId)) ?? fail(404, "Agent not found");
        const version =
          (await t.agentManifest(agent.manifestName!, agent.manifestVersion!)) ?? fail(404, "Agent not found");
        return loopManifestOf(version.body);
      });
      return jsonResponse(200, await tenant.vault.coverage(manifest, request));
    },
  );
}

/**
 * Protocol 19: what a session on agent version `agent` would send in workspace `workspace`, from
 * that workspace's vault. A workspace names no agent, so the request names both.
 */
function coverageRouteV19(api: OpenAPIHono<TenantEnv>): void {
  tenantRoute(
    api,
    MANAGEMENT,
    {
      method: "post",
      path: "/v1/tenant/credential-coverage",
      tags: ["Workspaces"],
      summary: "Check an agent's credentials in a workspace",
      description:
        "For each remote MCP server that agent version `agent` (`name`, its latest, or `name@n`) declares (its own, its agents used as tools' and a flow's agents'), the credential a session on it in workspace `workspace` would send: the workspace's secret bound to the URL (`covered`), or none (`missing`). No secret is read and no server is called.",
      request: {
        body: { required: true, content: { "application/json": { schema: CredentialCoverageRequestV19 } } },
      },
      responses: {
        200: json(CredentialCoverageV19, "One entry per declared URL"),
        404: json(Rejected, "No such agent, version or workspace (`agent_not_found`, `agent_version_not_found`, `workspace_not_found`)"),
      },
    },
    async (c) => {
      const request = CredentialCoverageRequestV19Schema.parse(await readJson(c));
      const tenant = c.env.tenant;
      const ref = parseAgentRef(request.agent)!;
      const { manifest, pin } = await tenant.store.tx(async (t) => {
        if (!(await liveEnvironment(t, request.workspace)))
          fail(404, `No workspace has the id ${request.workspace}.`, { code: "workspace_not_found" });
        const version =
          (await t.agentManifest(ref.name, ref.version)) ??
          fail(404, `No agent ${request.agent} is published.`, {
            code: ref.version === undefined ? "agent_not_found" : "agent_version_not_found",
          });
        return { manifest: loopManifestOf(version.body), pin: { name: version.name, version: version.version } };
      });
      const coverage = await tenant.vault.coverage(manifest, { agentId: request.workspace });
      const answer: CoverageV19Body = {
        agent: pin,
        workspace: request.workspace,
        complete: coverage.complete,
        entries: coverage.entries.map(({ credential, ...entry }) => ({
          ...entry,
          ...(credential === undefined
            ? {}
            : {
                credential: {
                  workspace: credential.agentId,
                  name: credential.name,
                  ...(credential.via === undefined ? {} : { via: credential.via }),
                },
              }),
        })),
      };
      return jsonResponse(200, answer);
    },
  );
}
