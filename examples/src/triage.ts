import { createClient } from "@nylorun/agents";
import { applyTriage } from "../agents/triage/apply.js";

// `npm run triage`: publishes the agent folder agents/triage/, makes the workspace `triage` and
// opens a session there. With GITHUB_TOKEN set (in .env), writes it into the workspace's vault,
// as `npx nylorun workspaces secrets put triage GITHUB_TOKEN` does with the value on standard
// input.
const client = await createClient();
const token = process.env.GITHUB_TOKEN;
const { manifest, workspace, session, notes } = await applyTriage(client, token ? { token } : {});
for (const note of notes) console.warn(`note: ${note}`);
console.log(`Published agent ${manifest.name} v${manifest.version}; session ${session.id} in workspace ${workspace.id}`);
