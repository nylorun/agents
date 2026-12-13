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
 * (`npm run triage`; `npx nylorun apply agents/triage` publishes the same folder), then opens a
 * session on it. A folder that does not compile is refused before anything is sent, naming each
 * problem by file, line and column. `token`, when given, is written into the session's secrets as
 * `GITHUB_TOKEN`, before its first turn: the value takes the `GITHUB_TOKEN` slot's type and URL.
 */
export async function applyTriage(client: AgentsClient, options: { token?: string } = {}) {
  const folder = await packFolder(TRIAGE_FOLDER);
  const { manifest, diagnostics } = await client.agents.publishFolder(folder);
  const session = await client.createSession({ agent: manifest.name });
  if (options.token) await client.secrets.put(session.id, "GITHUB_TOKEN", { value: options.token });
  return { manifest, session, notes: (diagnostics ?? []).map((item) => item.message) };
}
