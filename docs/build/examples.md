# Examples

The generated project, the example agent folder, and the examples in nylorun/agents that use the current API.

## The generated project

```sh
npm create @nylorun/agent@beta my-agent
cd my-agent
npx nylorun@beta start
npx nylorun@beta local sandbox enable
npm run dev
```

The starter has one agent, **Assistant**, with instructions only, in
`agents/assistant/agent.ts`, and a comment there that shows how to give it
tools from a remote MCP server (`.mcp({ orders: … })`). `npm run dev` runs
`src/main.ts`, which publishes each agent in `agents/index.ts` as its next
version (`client.agents.publish`), with the runtime section in
`runtime/scratch.runtime.json` (kind `pod`, no network), then opens one session
on the assistant and prints its reply; it publishes again on every edit. A
session keeps the version it opened on, so each run's session runs your latest
edit. `local sandbox enable` (once per Tenant, with a Kubernetes cluster such
as kind) lets its sessions have a sandbox; an agent that needs none can use
`"kind": "none"`.

`npx nylorun init agents/hello --example` writes an example
[agent folder](agent-manifests.md) instead: `AGENT.md`, an `mcp.json` with one
MCP server whose `Bearer ${ORDERS_MCP_TOKEN}` header names a secret slot, and a
`README.md` that explains each. Publish it with `npx nylorun apply agents/hello`
and talk to it with `npx nylorun chat hello`.

## Release registry

The [examples](https://github.com/nylorun/agents/tree/main/examples) in the
`nylorun/agents` repository publish these with their own `npm run dev`:

| Folder                                                                                               | What it shows                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`release`](https://github.com/nylorun/agents/tree/main/examples/agents/release)                     | An order assistant whose `lookup_order` is a tool of the remote MCP server `orders`, and a data analyst with a sandbox, published with the `pod` runtime in [`runtime/scratch.runtime.json`](https://github.com/nylorun/agents/blob/main/examples/runtime/scratch.runtime.json). |
| [`triage`](https://github.com/nylorun/agents/tree/main/examples/agents/triage)                       | An [agent folder](agent-manifests.md): `AGENT.md` and `mcp.json`, whose `Bearer ${GITHUB_TOKEN}` header derives a `GITHUB_TOKEN` bearer slot for GitHub's MCP server. Published with `npx nylorun apply agents/triage`, or with `npm run triage`, which also opens a session and writes `GITHUB_TOKEN` into its secrets. |

The examples' tools run in their tools service, which serves each group of
tools as a Streamable HTTP MCP server at `/<group>/mcp` (`orders`, `briefs`,
`clock`, `catalog`); the Runtime calls them there and runs no code of the
examples during a session.

## Agent examples

Each is published by hand with `client.agents.publish`, outside the default
registry.

| Folder                                                                                     | What it shows                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`instructions`](https://github.com/nylorun/agents/tree/main/examples/agents/instructions) | Instructions only, no tools.                                                                                                                                                          |
| [`tool-use`](https://github.com/nylorun/agents/tree/main/examples/agents/tool-use)         | The tools catalog, served by the examples' tools service as the remote MCP server `catalog`.                                                                                         |
| [`skills`](https://github.com/nylorun/agents/tree/main/examples/agents/skills)             | An Agent Skills catalog, `.skills(folder)`, served with `load_skill`.                                                                                                                |
| [`subagents`](https://github.com/nylorun/agents/tree/main/examples/agents/subagents)       | Delegation to child agents with `.subagents()`.                                                                                                                                       |
| [`mcp`](https://github.com/nylorun/agents/tree/main/examples/agents/mcp)                   | A remote MCP server (DeepWiki) declared by URL, with no key.                                                                                                                         |
| [`ag-ui`](https://github.com/nylorun/agents/tree/main/examples/agents/ag-ui)               | The support agent behind a web backend, [`src/ag-ui`](https://github.com/nylorun/agents/tree/main/examples/src/ag-ui), with `createAgUiHandler({ agents: ["support"] })`, kind `none`. A Tenant [tool policy](../run/tool-policy.md) `ask` rule holds each `lookup_order` call for the person's approval. |

## Local engine only

[`interactions`](https://github.com/nylorun/agents/tree/main/examples/agents/interactions),
[`ptc`](https://github.com/nylorun/agents/tree/main/examples/agents/ptc),
[`coding-agent`](https://github.com/nylorun/agents/tree/main/examples/agents/coding-agent)
and
[`interior-design`](https://github.com/nylorun/agents/tree/main/examples/agents/interior-design)
have tools that run code of their own (`tool({ run })`). They run only in the
local engine (`@nylorun/harness/run`), as their tests do: the Runtime refuses
to publish them.

## Beside the Runtime

| Folder                                                                                     | What it shows                                                                                                                          |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| [`harness-minimal`](https://github.com/nylorun/agents/tree/main/examples/harness-minimal)  | A harness written only against `@nylorun/core/harness-api`, without our engine: it leases turns, calls the Model Gate and runs `bash`. See [Bring your own harness](harness.md). |
| [`self-host`](https://github.com/nylorun/agents/tree/main/examples/self-host)              | Keycloak and oauth2-proxy in front of a Tenant, with an end-to-end smoke test.                                                         |
| [`observability`](https://github.com/nylorun/agents/tree/main/examples/observability)      | The Runtime's metrics and traces in an OpenTelemetry collector and Grafana.                                                            |

## Next step

- [Agent manifests](agent-manifests.md): Write an agent as Markdown and JSON.
- [MCP](mcp.md): Serve your tools from a remote MCP server.
