/**
 * What an agent asks of a session's vaults (`POST /v1/tenant/credential-coverage`): each remote
 * MCP server of the agent and the agents it uses as tools.
 * `VaultService.coverage` decides what a session would send for each, as `authorize` decides it
 * for a call. An HTTP tool, which a manifest saved before may declare, is not listed: HTTP tools
 * are no longer supported, and their calls send nothing.
 */
import {
  delegatesOf,
  isWorkflowManifest,
  type AgentManifest,
  type WorkflowManifest,
} from "@nylorun/core/define";

/** One URL a manifest names that a vault credential may be bound to. */
export interface CredentialNeed {
  readonly kind: "mcp";
  /** The declaring agent; absent for the manifest's own agent. */
  readonly agentId?: string;
  /** The MCP server's name. */
  readonly name: string;
  /** What a credential selection names: the server's name. */
  readonly serverName: string;
  /** The URL as the manifest names it. */
  readonly url: string;
}

/**
 * The manifest's needs: its own agent's, then each agent it uses as a tool. Repeats are dropped. A
 * flow, read from a manifest saved before flows were removed, never runs and needs none.
 */
export function credentialNeeds(manifest: AgentManifest | WorkflowManifest): CredentialNeed[] {
  const needs = new Map<string, CredentialNeed>();
  const add = (need: CredentialNeed) => {
    const key = JSON.stringify([need.kind, need.agentId, need.name, need.serverName, need.url]);
    if (!needs.has(key)) needs.set(key, need);
  };
  const owner = (agentId: string | undefined) => (agentId === undefined ? {} : { agentId });

  const agent = (manifest: AgentManifest, agentId?: string): void => {
    for (const server of Object.values(manifest.mcpServers ?? {}))
      add({ kind: "mcp", ...owner(agentId), name: server.name, serverName: server.name, url: server.url });
    for (const child of delegatesOf(manifest)) agent(child.manifest, child.manifest.id);
  };

  if (!isWorkflowManifest(manifest)) agent(manifest);
  return [...needs.values()];
}
