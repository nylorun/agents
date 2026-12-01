# How it runs

Follow one turn from your input through the Runtime and back to history.

One turn looks like this:

1. Your app or Studio sends input on a session: text, data, or
   [files](files.md). A [trigger](triggers.md) or a wake the
   agent booked can start a turn too. A message sent while a turn runs waits in
   the session's [queue](sessions.md#messages-while-a-turn-runs).
2. The Runtime calls the Tenant's model.
3. When the model calls a tool, the Runtime applies the Tenant's
   [tool policy](tool-policy.md): the call runs, waits for a person's
   approval, or is denied.
4. The Runtime runs the call: an [HTTP tool](../build/tools.md) is one request
   to your service, and an MCP tool a call to a remote MCP server, both through
   the gateway with the secrets of the session's [Agent](agents.md). A
   shell command runs in that Agent's sandbox. An Agent is made from a saved
   [agent manifest](agent-manifests.md) and moves to new versions of it
   in place.
5. The Runtime records the turn in history.

The Runtime runs the agent from the manifest version its Agent runs, and never
calls your code during a session. Model calls, tool calls, skills, and Agents
all run in the Runtime.

```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = await client.createSession({
  agent: "assistant",
  ownerUserId: "user-123",
});

await session.input("Look up order demo-123", {
  idempotencyKey: crypto.randomUUID(),
});
```

`createClient()` finds the Runtime through the project link locally, or through
`NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY`.

## Pages

| Page                                             | Basic usage                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------ |
| [Local Tenants](tenants.md)               | `npx nylorun start`                                                            |
| [Models](models.md)                       | `npx nylorun tenant models set`                                                |
| [Tool policy](tool-policy.md)             | `admin.toolPolicy.put({ rules })`                                              |
| [Runtime limits](limits.md)               | `admin.settings.limits.put({ limits })`                                        |
| [CLI](cli.md)                             | `nylorun <group> <command>`, `npm create`                                      |
| [Agents](agents.md)                       | `client.agents.put(id, { manifest })`                                          |
| [Saving manifests](agent-manifests.md)    | `client.agentManifests.save({ agent, runtime })` · `npx nylorun apply`         |
| [Secrets and credentials](credentials.md) | `client.agents.secrets.put(id, name, { value })`                               |
| [Triggers and wakes](triggers.md)         | `runtime.triggers` · `client.agents.runs(id)`                                  |
| [Agent memory](memory.md)                 | `harness.memory` · `client.agents.memories.put(id, path, content)`             |
| [Sessions](sessions.md)                   | `client.createSession({ agent, ownerUserId })`                                 |
| [Events](events.md)                       | `session.history()` · `session.observe()`                                      |
| [Traces](traces.md)                       | `session.trace(turnId)`                                                        |
| [Pauses and control](control.md)          | `session.cancel({ idempotencyKey })`                                           |
| [Files](files.md)                         | `client.artifacts.upload(…)` · `session.inputParts(parts, { idempotencyKey })` |
| [Studio](studio.md)                       | `npx nylorun studio`                                                           |

Under `npm run dev`, saving a file saves each agent again as a new version of
its manifest. The starter's Agent tracks its manifest, so it moves to each new
version in place, and each session's next turn runs it; a turn already running
ends on its version.

## Next step

- [Local Tenants](tenants.md): Start, stop, and inspect the installation.
- [Sessions](sessions.md): Create a session and send input.
