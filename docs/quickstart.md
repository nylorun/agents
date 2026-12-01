# Quickstart

Start the Runtime, then connect with Studio, the Agents SDK, HTTP, the CLI, or the Admin SDK.

```sh
npx nylorun up
```

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../.github/assets/how-it-works-dark.png">
    <img alt="Clients (CLI, Agents SDK, Admin SDK, Studio, HTTP) call the Runtime API and Management API. Inside the Runtime: sessions, a store on Postgres, artifacts on RustFS, sandboxes, durable execution on Restate and durable streams on S2. Calls to model providers, MCP servers, HTTP tools and the web leave through the gateway, which holds the keys." src="../.github/assets/how-it-works-light.png" width="720">
  </picture>
</p>

Start the Runtime, then connect with Studio, the Agents SDK, HTTP, the CLI, or
the Admin SDK. Check it with `npx nylorun status`. Stop it with
`npx nylorun down` — volumes stay.

## Your first agent

```sh
npx nylorun init agents/hello --example
npx nylorun apply agents/hello --agent
npx nylorun chat hello
```

`init` writes an [agent manifest](build/agent-manifests.md): `AGENT.md` with
the agent's name, description, and instructions, and, with `--example`, an
HTTP tool, an MCP server, and a trigger, each explained in its `README.md`.
`apply --agent` saves it as an agent manifest and makes the Agent `hello` from
it. `chat` sends each line you type to the Agent and prints the reply.

The example's tool and server call `orders.example.com`, which does not
answer. Delete `tools/` and `mcp.json` before you apply, or point them at your
own service and write their two secrets, `ORDERS_TOKEN` and
`ORDERS_MCP_TOKEN`, with `npx nylorun agents secrets put hello <name>`.

## Next step

- [Studio](run/studio.md): Chat with agents and inspect sessions.
- [Agents SDK](build/README.md): Define an agent and give it tools.

## Prerequisites

Node 24, Docker Compose v2, and a model key if you call a provider. On Windows
use WSL2 and keep the project on the Linux filesystem.
