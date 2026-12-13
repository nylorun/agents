import { Agent } from "@nylorun/agents";

/**
 * A plain agent. Its computer (bash, read, write, edit, grep and glob on a persistent
 * `/workspace` disk) comes from the runtime section it is published with: `src/main.ts` publishes
 * it with one of kind `pod` (a pod on the Tenant's cluster). Each session owns its sandbox; tag a
 * person's sessions with metadata, and start a new one from their last disk:
 * `createSession({ agent: "analyst", ownerUserId: "alice", metadata: { user: "alice" }, from: { session: last, version: "latest" } })`.
 * The agent declares nothing.
 */
export const analyst = Agent({ id: "analyst", name: "Data analyst" })
  .instructions(
    "Analyse data the user gives you. Save it in the sandbox's working directory, then run commands there to compute answers. Show the numbers you computed.",
  )
  .build();
