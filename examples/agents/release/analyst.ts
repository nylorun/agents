import { Agent } from "@nylorun/agents";

/**
 * A plain agent. Its computer (bash, read, write, edit, grep and glob on a persistent
 * workspace) comes from the runtime section it is published with: `src/main.ts` publishes it
 * with one of kind `pod` (a pod on the Tenant's cluster). One workspace per person keeps each
 * person's files: `client.workspaces.put("users/alice/analyst", { owner: "alice" })`, then
 * `createSession({ agent: "analyst", workspace: "users/alice/analyst", ownerUserId: "alice" })`.
 * The agent declares nothing.
 */
export const analyst = Agent({ id: "analyst", name: "Data analyst" })
  .instructions(
    "Analyse data the user gives you. Save it in the sandbox's working directory, then run commands there to compute answers. Show the numbers you computed.",
  )
  .build();
