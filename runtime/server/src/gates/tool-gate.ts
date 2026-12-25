/**
 * The Tool Gate seam. Every tool call that leaves the loop crosses one
 * `ToolGate`: a remote MCP server's connection and calls. The gate owns what those need that the
 * loop must not hold: the MCP credentials, and the outbound route.
 *
 * Two implementations: `inProcessToolGate` (embedding, the ephemeral Runtime, tests), which
 * opens remote servers in this process, and the HTTP client of the gates
 * service (`tool-client.ts`, the `gateway` container). The sandbox tools never cross it. A
 * harness's MCP pool opens every server through a gate (`openMcp`), in process too (protocol
 * 15): the vault authorizes a connection only here.
 */
import { openMcpServer, type LiveConnection } from "../shared/mcp/connect.js";
import { findServer, type McpServerRef } from "../shared/mcp/pool.js";
import type { AgentManifest } from "@nylorun/core/define";
import type { RuntimeLimits } from "@nylorun/core/contracts";
import type { OutboundPolicy } from "../shared/outbound.js";
import type { Logger } from "../tenant/types.js";
import type { AuthorizeResult } from "../vault/service.js";
import type { McpCredentialRequest } from "../vault/sources.js";
import type { EgressRequestFacts, EgressRequestReport } from "./egress-request.js";

/**
 * What the in-process gate reads of the Tenant: a session's pinned manifest, its credentials, and
 * the Runtime limits an MCP connection keeps to.
 */
export interface ToolGateTenant {
  session(sessionId: string): Promise<{ readonly manifest: unknown } | undefined>;
  authorize(sessionId: string, request: McpCredentialRequest): Promise<AuthorizeResult>;
  limits(): Promise<Pick<RuntimeLimits, "errorExcerptChars">>;
}

export interface ToolGate {
  /**
   * Opens a remote (`streamable-http` or `sse`) MCP server of a session: the one its pinned
   * manifest declares, authorized with the Tenant vault. Absent: this Runtime opens no MCP
   * server.
   */
  openMcp?(server: McpServerRef): Promise<LiveConnection>;
  /**
   * True when a keyed MCP tool call outlives the caller's process (the gates
   * service): after a takeover or a shutdown, re-sending it joins the call or returns its outcome,
   * and a call lost with the gateway runs again under the same key.
   */
  readonly recovers?: boolean;
  /** Stops a keyed tool call that outlives its caller (a user cancel). Never rejects. */
  cancel?(request: { tenantId: string; sessionId: string; effectId: string }): Promise<void>;
}

/**
 * The Tool Gate in the caller's process: remote MCP servers with `tenant`'s sessions and vault. `openMcp` finds the server in the session's pinned manifest (as the gates
 * service does), so a caller names a server, never a URL or a credential. `open` replaces how a
 * server is opened (tests).
 */
export function inProcessToolGate(
  policy: OutboundPolicy = {},
  tenant?: ToolGateTenant & {
    readonly logger?: Logger;
    readonly open?: typeof openMcpServer;
    /** Records each request that carried a credential as `egress.request` on its session. */
    readonly report?: EgressRequestReport;
  },
): ToolGate {
  if (!tenant) return {};
  const open = tenant.open ?? openMcpServer;
  return {
    async openMcp(server: McpServerRef) {
      const session = await tenant.session(server.sessionId);
      if (!session) throw new Error(`Session ${server.sessionId} not found`);
      const declared = findServer(session.manifest as AgentManifest, server.agentId, server.serverName);
      if (!declared) throw new Error(`MCP server '${server.serverName}' is not declared`);
      return open({
        server: declared.server,
        policy,
        errorExcerptChars: (await tenant.limits()).errorExcerptChars,
        ...(tenant.report ? { report: (facts: EgressRequestFacts) => tenant.report!(server.sessionId, facts) } : {}),
        authorize: (url) =>
          tenant.authorize(server.sessionId, {
            url,
            serverName: server.serverName,
            ...(server.agentId === undefined ? {} : { agentId: server.agentId }),
          }),
      });
    },
  };
}

/**
 * How a harness's MCP pool opens a server: through `gate`, or, for a Runtime whose gate opens
 * none, never (the call fails to the model as `mcp.unreachable`).
 */
export function openMcpThrough(gate: Pick<ToolGate, "openMcp">): (server: McpServerRef) => Promise<LiveConnection> {
  return (server) =>
    gate.openMcp
      ? gate.openMcp(server)
      : Promise.reject(new Error("This Runtime opens MCP servers only through a Tool Gate, and has none"));
}
