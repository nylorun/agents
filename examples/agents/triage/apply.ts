import { join } from "node:path";
import { packFolder, type AgentsClient } from "@nylorun/agents";
import { EXAMPLES_ROOT } from "../shared/root.js";

/**
 * An agent folder, not TypeScript: `AGENT.md` holds the agent's name, description and
 * instructions, and `mcp.json` GitHub's MCP server, whose `Authorization: Bearer ${GITHUB_TOKEN}`
 * header names the `GITHUB_TOKEN` bearer slot the compiler derives for that server's exact URL.
 */
export const TRIAGE_FOLDER = join(EXAMPLES_ROOT, "agents/triage");

/**
 * Publishes the folder, which the Runtime compiles and keeps as the version's source
 * (`npm run triage`; `npx nylorun apply agents/triage` publishes the same folder), and makes the
 * workspace `triage` its sessions run in, whose vault holds the credential. A folder that does
 * not compile is refused before anything is sent, naming each problem by file, line and column.
 * `token`, when given, is written into the workspace as `GITHUB_TOKEN`. Then opens a session on the
 * agent in that workspace: the session binds the workspace to the version, and the value takes
 * the `GITHUB_TOKEN` slot's type and URL.
 */
export async function applyTriage(client: AgentsClient, options: { token?: string } = {}) {
  const folder = await packFolder(TRIAGE_FOLDER);
  const { manifest, diagnostics } = await client.agents.publishFolder(folder);
  const workspace = await client.workspaces.put("triage");
  if (options.token) await client.workspaces.secrets.put(workspace.id, "GITHUB_TOKEN", { value: options.token });
  const session = await client.createSession({ agent: manifest.name, workspace: workspace.id });
  return { manifest, workspace, session, notes: (diagnostics ?? []).map((item) => item.message) };
}
