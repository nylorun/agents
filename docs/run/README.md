# How it runs

Follow one turn from your message through the Runtime and back to history.

A session runs one version of an [agent](agents.md), the version it opened on, in one
[workspace](workspaces.md). One turn looks like this:

1. Your app or Studio sends a message to the session: text, data, or [files](files.md). A
   message sent while a turn runs waits in the session's
   [queue](sessions.md#messages-while-a-turn-runs).
2. The Runtime runs the turn from the session's agent version, with the Tenant's
   [model](models.md).
3. When the model calls a tool, the Runtime applies the Tenant's
   [tool policy](tool-policy.md): the call runs, waits for a person's approval, or is denied.
4. The Runtime runs the call. An MCP tool is a call to a remote MCP server, through the gateway,
   with the credential from the workspace's vault. A shell command or a file tool runs in the
   workspace's sandbox, a pod with the workspace's `/workspace` disk. A subagent runs as a
   session of its own, linked to the call.
5. The Runtime records the turn in the session's [history](events.md).

The Runtime never calls your code during a session: model calls, tool calls, skills, and
subagents all run from the published agent.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const workspace = await client.workspaces.put("users-123");
const session = await client.createSession({
  agent: "assistant",
  workspace: workspace.id,
  metadata: { user: "123" },
});

await session.input("Look up order demo-123", {
  idempotencyKey: crypto.randomUUID(),
});
```

`createClient()` finds the Runtime through the Project link locally, or through
`NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY`. Leave `workspace` out and the session gets a
workspace of its own, deleted with its last session.

## Pages

| Page | Basic usage |
| --- | --- |
| [Local Tenants](tenants.md) | `npx nylorun start` |
| [Models](models.md) | `npx nylorun tenant models set` |
| [Tool policy](tool-policy.md) | `admin.toolPolicy.put({ rules })` |
| [Runtime limits](limits.md) | `admin.settings.limits.put({ limits })` |
| [CLI](cli.md) | `nylorun <group> <command>` |
| [Publishing agents](agents.md) | `npx nylorun apply <dir>` · `client.agents.publish({ agent, runtime })` |
| [Workspaces](workspaces.md) | `client.workspaces.put(id)` · `npx nylorun workspaces list` |
| [Secrets and credentials](credentials.md) | `client.workspaces.secrets.put(id, name, { value })` |
| [Sessions](sessions.md) | `client.createSession({ agent, workspace })` |
| [Events](events.md) | `session.history()` · `session.observe()` |
| [Traces](traces.md) | `session.trace(turnId)` |
| [Pauses and control](control.md) | `session.cancel({ idempotencyKey })` |
| [Files](files.md) | `client.artifacts.upload(…)` · `session.inputParts(parts, { idempotencyKey })` |
| [Studio](studio.md) | `npx nylorun studio` |

Memory and triggers are not in this release: see [Agent memory](memory.md) and
[Triggers and wakes](triggers.md).

## Next step

- [Local Tenants](tenants.md): Start, stop, and inspect the installation.
- [Sessions](sessions.md): Open a session and send messages.
