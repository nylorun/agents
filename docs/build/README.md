# Build

Define an agent, add only what it needs, compose subagents and flows, and publish it.

```sh
npx nylorun init agents/support
npx nylorun check agents/support
npx nylorun apply agents/support
npx nylorun chat support --message "Where is order A-1001?"
```

An agent is a named, versioned definition: its agent manifest. You write it as
an [agent folder](agent-manifests.md), an `AGENT.md` with its name,
description and instructions plus optional JSON files, or in TypeScript with
the [Agent builder](agent.md), `Agent({ id })` from `@nylorun/agents`. `init`
writes the folder, `check` compiles it offline, `apply` publishes its next
version, and `chat` opens a session on it. From TypeScript,
`client.agents.publish({ agent, runtime })` publishes it.

Either way, the manifest has two sections: `harness`, the agent itself (what
runs inside the agent loop), and `runtime`, what the Runtime provides around
it (a sandbox or none, network, secret slots). The Runtime runs each session
from the version it opened on and never calls your code during a session. An
agent's tools come from remote [MCP servers](mcp.md), [skills](skills.md), the
Runtime's own plugins and other agents; see [Tools](tools.md).

An agent is driven by a model loop: the model decides what to call. A flow,
whose stages decide what runs next, is a tool an agent calls. Start with an
[agent folder](agent-manifests.md) or the [Agent builder](agent.md), add only
the parts that agent uses, then [compose](subagents.md) when more than one
agent or a fixed path is required.

## Agents

| Part                   | In a folder                                            | In the builder                                    | Page                                                    |
| ---------------------- | ------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------- |
| Instructions           | The `AGENT.md` body, `instructions/*.md`               | `.instructions("…")`                              | [Instructions](instructions.md)                         |
| MCP servers            | `mcp.json`                                             | `.mcp({ github: { type, url } })`                 | [MCP](mcp.md)                                           |
| Skills                 | `skills/<name>/SKILL.md`                               | `.skills("./assistant-skills")`                   | [Skills](skills.md)                                     |
| Agent Plugins          | `plugins/<name>/`                                      | `.plugin("./plugins/github")`                     | [Plugins](plugins.md)                                   |
| The Runtime's tools    | `runtime.json` of kind `pod`; `plugins:` in later formats | `runtime: { kind: "pod" }` when you publish    | [Tools](tools.md)                                       |
| Runtime section        | `runtime.json`                                         | `client.agents.publish({ agent, runtime })`       | [runtime.json](agent-manifests.md#runtimejson)          |
| Requirements           | The runtime section itself                             | `.requires({ sandbox: "pod" })`                   | [Requires](agent.md#requires)                           |
| An agent as a plugin   | `plugin.json` at the root                              | A v9 document                                     | [Agent plugin folders](agent-manifests.md#agent-plugin-folders) |

Memory and triggers are not in this release: a publish that uses them is
refused with `400 builtin_unavailable`. See [Agent memory](../run/memory.md)
and [Triggers](../run/triggers.md).

Do not set a model on an agent in code. The Tenant chooses it, or an agent
folder's `model`; see [Models](../run/models.md). A session gets its sandbox
and secrets from the workspace it runs in; see
[Workspaces](../run/workspaces.md).

## Compose

| Pattern   | In a folder                                                     | In the builder                                                   | Page                    |
| --------- | --------------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------- |
| Subagents | `agents/<id>.md` (`agent-folder/4`), or `agents/<id>/`          | `.subagents(researcher)`                                         | [Subagents](subagents.md) |
| Flows     | `agents/<id>/flow.json`, a flow called as a tool                | `.subagents(Agent({ id: "report", description }).pipe(a, b))`    | [Flows](flows.md)       |
| Pipe      | `{ "chain": [{ "agent": "researcher" }, { "agent": "analyst" }] }` | `.pipe(researcher, analyst)`                                  | [Pipe](pipe.md)         |
| Switch    | `{ "switch": { "cases": { … }, "default": { … } } }`            | `.switch({ bug, docs, default: general })`                       | [Switch](switch.md)     |
| Parallel  | `{ "parallel": { "security": { … }, "style": { … } } }`         | `.parallel({ security, style })`                                 | [Parallel](parallel.md) |
| Map       | `{ "map": { "each": { "agent": "writer" } } }`                  | `.map(writer)`                                                   | [Map](map.md)           |
| Loop      | `{ "loop": { "run": { … }, "verify": { … }, "max": 3 } }`       | `.loop(coder, { verify: tester, max: 3 })`                       | [Loop](loop.md)         |

A flow runs in the Runtime only as a tool an agent calls, in a session of its
own linked to the call. A flow published as the agent itself is refused
(`400 manifest_is_flow`).

## Serve your users

Your app signs people in, holds the application key, and calls the Runtime for
each person. The Runtime never signs anyone in.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

declare const user: { id: string };

const client = createClient({
  url: process.env.NYLORUN_RUNTIME_URL!,
  key: process.env.NYLORUN_SERVER_KEY!,
});

// The person's workspace: their sandbox, /workspace disk and secrets, for their sessions only.
const workspace = `users/${user.id}`;
await client.workspaces.put(workspace, { owner: user.id });

const asUser = client.as(user.id, { scopes: ["sessions:own"] });
const session = await asUser.createSession({
  agent: "support",
  workspace,
  ownerUserId: user.id,
  message: "Where is order A-1001?",
});
console.log(session.id);
```

The session runs the latest version of the agent `support`, in the person's
workspace. `owner` is the workspace's owner guard, so only that person's
sessions run in it, with its sandbox and secrets. A session that needs no
shared disk or credentials can leave `workspace` out, and gets a workspace of
its own. `as()` sends `Nylorun-Subject` and `Nylorun-Scopes`; the default
scope is `sessions:own`.

| Scope              | Allows                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `sessions:own`     | The person's own sessions.                                                                     |
| `agents:read`      | Reading agents and their versions.                                                             |
| `agents:publish`   | Publishing and deleting agents. A trusted issuer's token never carries it.                     |
| `workspaces:read`  | Reading workspaces.                                                                            |
| `workspaces:write` | Creating, changing and deleting workspaces, and writing their secrets.                         |

Another person's session answers `404`. A route outside the scopes answers
`403` (`scope_required`). See [Sessions](../run/sessions.md) and
[Identity and access](../self-hosting/identity.md).

### AG-UI

<!-- doc-test: typescript -->
```ts
import { createAgUiHandler } from "@nylorun/agents/ag-ui";

declare function userFrom(request: Request): string | undefined;
declare function planOf(subject: string): string;

const agui = createAgUiHandler({
  agents: ["support"],
  subject: (request) => userFrom(request),
  basePath: "/api/agui",
  scopes: ["sessions:own"],
  session: (subject) => ({ workspace: `users/${subject}`, info: { plan: planOf(subject) } }),
});

export const handle = (request: Request) => agui.fetch(request);
```

`agents` lists the agents the endpoint runs, by name or `name@n`; nothing else
is reachable. Each thread is a session on that agent, in a workspace of its
own unless `session` names one. `session` is called when a thread's session is
created, and may answer its `workspace`, `metadata` and `info`.
`toNodeListener` from `@nylorun/agents/ag-ui` wraps `fetch` for `node:http`.
Assistant text arrives whole.

### A2A

<!-- doc-test: typescript -->
```ts
import { createA2aHandler } from "@nylorun/agents/a2a";

declare function partnerFrom(request: Request): string | undefined;

const a2a = createA2aHandler({
  agents: ["support"],
  subject: (request) => partnerFrom(request),
  basePath: "/a2a",
});

export const handle = (request: Request) => a2a.fetch(request);
```

`agents` lists agent names, as for AG-UI. A2A 1.0 JSON-RPC: `SendMessage`,
`GetTask`, `ListTasks`, `CancelTask`, and push notification configs. There is
no streaming: updates reach callers by push. Each agent's card is public, at
`{basePath}/{agent}/.well-known/agent-card.json`; set `publicUrl` behind a
proxy. A context's first message may name its workspace in
`message.metadata.workspace`. The rules and extensions every agent follows over
A2A, and the client for calling one, are in [A2A](../a2a/README.md).

### Rules

* Browsers go through your server. The Runtime refuses Tenant keys on requests
  that carry `Origin`.
* Strip every `Nylorun-*` header your clients send.
* Terminate TLS on your server.
* Keep the application key on the server.

Request shapes are on the [Runtime API](../reference/runtime-api.md) and the
[Agents SDK](../reference/agents-sdk.md).

## Next step

- [Agent manifests](agent-manifests.md): Write an agent as Markdown and JSON, and check it offline.
- [Sessions](../run/sessions.md): Open a session for a signed-in person.
