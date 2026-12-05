import { readFile } from "node:fs/promises";
import { createClient } from "@nylorun/agents";
import { agents } from "../agents/index.js";

// Publishes each agent's next version, with the runtime it runs in, then opens one session on the
// first agent and prints its reply; nothing here keeps running. The client finds the Runtime
// through the Project link, or NYLORUN_RUNTIME_URL and NYLORUN_SERVER_KEY.
const client = await createClient();
// The runtime section the agents share: a sandbox (a pod on the Tenant's cluster) with no network.
const { $schema: _, ...runtime } = JSON.parse(
  await readFile(new URL("../runtime/scratch.runtime.json", import.meta.url), "utf8"),
);
for (const agent of agents) {
  const { manifest } = await client.agents.publish({ agent, runtime });
  console.log(`Published agent ${agent.id} v${manifest.version}`);
}

// A session keeps the version it opened on, so each run's session runs your latest edit. With no
// workspace named, it gets a workspace (and a sandbox) of its own.
const session = await client.createSession({ agent: agents[0]!.id, message: "Say hello." });
for await (const event of session.observe()) {
  const payload = (event.payload ?? {}) as { text?: unknown; error?: { message?: string } };
  if (event.type === "message.assistant" && typeof payload.text === "string") console.log(payload.text);
  if (event.type === "turn.completed") break;
  if (event.type === "turn.paused") {
    console.log(`The turn waits for a person: answer it in Studio (session ${session.id}).`);
    break;
  }
  if (event.type === "turn.failed" || event.type === "turn.cancelled") {
    // Without the Tenant's model the turn fails: see .env.example.
    console.error(`The turn ended (${event.type})${payload.error?.message ? `: ${payload.error.message}` : ""}`);
    break;
  }
}
