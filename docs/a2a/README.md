# Agents over A2A

Serve agents to A2A 1.0 clients, and hand work to them with push updates instead of a stream.

```ts
import { createA2aClient } from "@nylorun/agents/a2a";

const a2a = createA2aClient({
  url: `${process.env.NYLORUN_RUNTIME_URL}/v1/a2a/agents/support`,
  key: process.env.NYLORUN_SERVER_KEY!,
  subject: "a2a:billing",
});

const task = await a2a.send({
  messageId: crypto.randomUUID(),
  contextId: "ticket-4821",
  parts: [{ text: "Refund order demo-123 and tell me when it is done." }],
  returnImmediately: true,
  push: { url: "https://app.example.com/a2a/push" },
});
// task.status.state: "TASK_STATE_SUBMITTED"; updates arrive at the push URL
```

The Runtime serves every [agent](../run/agents.md) over
[A2A 1.0](https://a2a-protocol.org/latest/specification/) on the JSON-RPC
binding, at `/v1/a2a/agents/{name}`: `name` runs the agent's latest version,
and `name@n` (percent-encoded, `support%402`) version `n`. A context is one
[session](../run/sessions.md) per caller, agent and `contextId`; a task is one
turn of that session. Each context's session runs in a
[workspace](../run/workspaces.md) of its own, unless the context's first
message names one in `message.metadata.workspace`.

Updates reach the caller as signed [push notifications](push.md), once the
operator sets the Runtime's push secret, and a
[change feed](client.md#the-change-feed) catches up on any it missed.

A2A leaves some questions open, such as which state an approval uses. The
[Nylorun profile](profile/v2.md) answers them for every agent, and its five
extensions carry what a client shows a person: approvals, plan steps, cost, a
trace id, and file versions. Every extension is optional, so any A2A 1.0
client can call an agent.

## Where callers reach an agent

| Caller                 | Endpoint                                                                                                                  | Credentials                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Your own server        | `POST /v1/a2a/agents/{name}` on the Runtime; the card at `GET /v1/a2a/agents/{name}/card`                                 | An application key with the `Nylorun-Subject` header, as `client.as()` sends it. Scope `sessions:own`.                         |
| A partner's A2A client | `createA2aHandler()` on your server, at `{basePath}/{name}`; the card at `{basePath}/{name}/.well-known/agent-card.json` | Whatever your server checks. The handler forwards each request as the subject you name. See [Serve A2A from your server](#serve-a2a-from-your-server). |

A caller sees only its own contexts and tasks: another subject's task answers
as not found. The operations are on
[Call an agent over A2A](../reference/runtime-api.md#call-an-agent-over-a2a).

## Choose the workspace

```ts
const task = await a2a.send({
  messageId: crypto.randomUUID(),
  contextId: "ticket-4821",
  parts: [{ text: "Pick up where the triage session left off." }],
  metadata: { workspace: "ws_01jd0v9c8x4x5m2q7r3s6t8w9y" }, // a workspace id, or a session id
});
```

`message.metadata.workspace` takes a workspace id, or a session id meaning
that session's workspace, as `PUT /v1/sessions/{id}`'s `workspace` does. It
applies only when the message opens the context: a context already open keeps
its workspace. Without it, the context's session gets a workspace of its own
(`keep: false`), deleted with the session. A workspace that does not exist,
belongs to another owner, or runs a session with other sandbox settings is
refused with `InvalidParamsError` naming `message.metadata.workspace`.

## Serve A2A from your server

<!-- doc-test: typescript -->
```ts
import { createServer } from "node:http";
import { createA2aHandler, toNodeListener } from "@nylorun/agents/a2a";

const partners = new Map([[process.env.ACME_PARTNER_KEY!, "a2a:acme"]]);

const a2a = createA2aHandler({
  agents: ["support", "billing@3"],
  basePath: "/a2a",
  // Your own check of the partner; undefined answers 401.
  subject: (request) => partners.get(request.headers.get("x-partner-key") ?? ""),
});

createServer(toNodeListener(a2a)).listen(8080);
```

`agents` lists the agents the endpoint serves, by name or `name@n`. Each
partner's contexts open sessions on them as the subject `subject()` returns,
with scope `sessions:own`. `a2a.fetch` is a web-standard handler;
`toNodeListener()` mounts it on `node:http` or Express. The AG-UI handler, `createAgUiHandler()` from
`@nylorun/agents/ag-ui`, takes the same `agents`; its `session` callback may
answer the thread's `workspace` and `metadata`, sent as
`forwardedProps.nylorun.session`.

## Versions

This release serves profile v2: the Runtime lists the Host features
`a2a-endpoint`, `a2a-profile-v2` and `turns` (the change feed). The client,
the handler and the push verifier are in `@nylorun/agents`.

```ts
const features = await client.hostFeatures(); // client from createClient()
const v2 = features.includes("a2a-profile-v2");
```

## Pages

| Page                                                                                                                                                                | What it covers                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [Profile v2](profile/v2.md)                                                                                                                                         | The rules, the extensions, what a v2 agent serves, and what a client gets           |
| [Push notifications](push.md)                                                                                                                                       | Push configs, delivery, Standard Webhooks signing, and retries                      |
| [A2A client](client.md)                                                                                                                                             | `createA2aClient()`, reading the extensions, verifying pushes, and the change feed  |
| [Conformance](conformance.md)                                                                                                                                       | What the Runtime claims for A2A 1.0, its documented choices, and the TCK results    |
| [`interactions/v1`](interactions/v1.md), [`effects/v1`](effects/v1.md), [`progress/v1`](progress/v1.md), [`telemetry/v1`](telemetry/v1.md), [`files/v1`](files/v1.md) | One page per extension. Its URI, `https://docs.nylorun.com/a2a/<name>/v1`, opens it |

## Next step

- [Profile v2](profile/v2.md): The rules every agent follows over A2A, and its extensions.
- [A2A client](client.md): Send a task, answer an approval, and verify pushes.
