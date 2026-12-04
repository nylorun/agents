/**
 * A remote MCP server's tools before an agent names it (`POST /v1/tenant/mcp/preview`,
 * the Management API): a management key (or Studio's key, acting as itself), as the vault routes
 * take. The keys service runs it (`Keys.previewMcp`), since it sends an Environment's
 * credential; this process never reads the plaintext.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { McpPreviewRequestSchema, McpPreviewRequestV19Schema } from "@nylorun/core/contracts";
import { McpPreview, McpPreviewRequest, McpPreviewRequestV19, Rejected } from "../../components.js";
import type { RuntimeProtocol } from "../../../tenant/protocol.js";
import type { TenantEnv } from "../app.js";
import { readJson } from "../body.js";
import { tenantRoute, type RouteAccess } from "../define.js";
import { jsonResponse } from "../respond.js";

/** The vault routes' access: a management key. */
const MANAGEMENT: RouteAccess = { credentials: ["management"], scopes: "never" };
const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

export function mcpRoutes(api: OpenAPIHono<TenantEnv>, protocol: RuntimeProtocol = 18): void {
  const v19 = protocol === 19;
  tenantRoute(
    api,
    MANAGEMENT,
    {
      method: "post",
      path: "/v1/tenant/mcp/preview",
      tags: ["MCP servers"],
      summary: "Preview an MCP server's tools",
      description:
        (v19
          ? "Connects to the remote MCP server at `url` with the credential for that URL in the vault of workspace `workspace`, if given"
          : "Connects to the remote MCP server at `url` with the credential for that URL in the vault of the Agent `agentId`, if given") +
        " (its headers and `via`; never an identity header), under the Host's address policy, lists its tools within 15 s and closes the connection. It never calls a tool. Each tool comes with the name the model would call it (`modelName`, made with `name`), its annotations and its input schema's size. A server that answers `401` is `authRequired`, with its RFC 9728 protected-resource metadata when it publishes any: it needs a person's sign-in, so reach it through a gateway (`via`), or with a key. No credential value is in the answer.",
      request: {
        body: { required: true, content: { "application/json": { schema: v19 ? McpPreviewRequestV19 : McpPreviewRequest } } },
      },
      responses: {
        200: json(McpPreview, "The server's tools, or that it needs a credential (`authRequired`)"),
        409: json(
          Rejected,
          v19 ? "The workspace's credential for the URL cannot be used" : "The Agent's credential for the URL cannot be used",
        ),
        502: json(
          Rejected,
          "The server could not be listed (`mcp_preview_failed`): `details.failure` is the code a tool call would have failed with, such as `mcp.unreachable` for an address the Host refuses",
        ),
      },
    },
    async (c) => {
      const raw = await readJson(c);
      if (v19) {
        // The vault the preview reads is the workspace's, by its id.
        const { workspace, ...request } = McpPreviewRequestV19Schema.parse(raw);
        return jsonResponse(
          200,
          await c.env.tenant.keys.previewMcp({ ...request, ...(workspace === undefined ? {} : { agentId: workspace }) }),
        );
      }
      return jsonResponse(200, await c.env.tenant.keys.previewMcp(McpPreviewRequestSchema.parse(raw)));
    },
  );
}
