/**
 * Agents as definitions (protocol 19, `/v1/agents/**`): the named, versioned documents sessions
 * run, published, read, compared and deleted as agent manifests are at `/v1/agent-manifests`
 * in protocol 16–18. A session pins the version it opens on; a publish moves none.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { TenantEnv } from "../app.js";
import { agentManifestRoutes } from "./agent-manifests.js";

export function agentDefinitionRoutes(api: OpenAPIHono<TenantEnv>): void {
  agentManifestRoutes(api, { base: "/v1/agents", tag: "Agents", definitions: true });
}
