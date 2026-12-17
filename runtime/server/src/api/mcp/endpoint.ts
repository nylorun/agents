/**
 * The MCP endpoint's route (`/v1/mcp/agents/{agentId}`): an agent as a Streamable HTTP MCP
 * server, for a subject, as A2A is (`server.ts`). Stateless: every request stands alone, so a
 * `GET` (a server-to-client stream) and a `DELETE` (ending a session) are `405`.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { Rejected } from "../components.js";
import type { TenantEnv } from "../http/app.js";
import { readJson } from "../http/body.js";
import { tenantRoute } from "../http/define.js";
import { jsonResponse } from "../http/respond.js";
import { serveAgentMcp } from "./server.js";

const agentId = z.object({ agentId: z.string() });
const METHOD_NOT_ALLOWED = {
  status: "rejected",
  code: "method_not_allowed",
  message: "This MCP endpoint is stateless and accepts POST only.",
} as const;
const methodNotAllowedResponse = {
  description: "Method not allowed: this stateless Streamable HTTP MCP endpoint accepts POST only",
  headers: z.object({ Allow: z.string() }),
  content: { "application/json": { schema: Rejected } },
};

/** The Runtime's base URL as the caller reached it, or its public URL. */
function baseUrlOf(publicUrl: string | undefined, url: string): string {
  return (publicUrl ?? new URL(url).origin).replace(/\/$/, "");
}

export function mcpServerRoutes(api: OpenAPIHono<TenantEnv>): void {
  tenantRoute(
    api,
    { credentials: ["subject", "token"], scopes: ["sessions:own"], unversioned: true },
    {
      method: "post",
      path: "/v1/mcp/agents/{agentId}",
      tags: ["MCP"],
      summary: "Use an agent as an MCP server",
      description:
        "Streamable HTTP (MCP 2025-06-18), stateless, for a subject. Four tools: `run_agent` (`message`, optional `conversation_id`) sends a message and waits for the answer up to the Host tuning's `mcpServer.waitMs` (50 s by default), else answers the run still `working` with its `run_id`; `check_run` (`run_id`) reads a run; `answer` (`run_id`, `interaction_id`, `approve` or `text`) answers what a `waiting` run asks; `cancel_run` (`run_id`) cancels a running or waiting run. Run results include any files the agent wrote in `files`. A conversation is an A2A context and a run an A2A task, so they behave as on `/v1/a2a/agents/{agentId}`: one session per subject, agent and conversation, a message to a busy conversation queued.",
      request: { params: agentId, body: { required: true, content: { "application/json": { schema: z.unknown() } } } },
      responses: {
        200: { description: "The JSON-RPC answer", content: { "application/json": { schema: z.unknown() } } },
      },
    },
    async (c) => {
      const ctx = c.env.tenant;
      const body = await readJson(c);
      return serveAgentMcp(ctx, c.get("scope"), c.req.param("agentId")!, {
        request: c.req.raw,
        body,
        baseUrl: baseUrlOf(ctx.config.publicUrl, c.req.url),
        response: c.env.outgoing,
      });
    },
  );

  for (const method of ["get", "delete"] as const) {
    tenantRoute(
      api,
      { credentials: ["subject", "token"], scopes: ["sessions:own"], unversioned: true },
      {
        method,
        path: "/v1/mcp/agents/{agentId}",
        tags: ["MCP"],
        summary: `Refuse ${method.toUpperCase()} on the stateless MCP endpoint`,
        description: "Streamable HTTP GET streams and DELETE session termination are not supported; POST is the only allowed method.",
        request: { params: agentId },
        responses: { 405: methodNotAllowedResponse },
      },
      async () => jsonResponse(405, METHOD_NOT_ALLOWED, { Allow: "POST" }),
    );
  }
}
