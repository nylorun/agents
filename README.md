<div align="center">

# Nylorun

**The open-source runtime for AI agents.**<br>
Define agents as files. Run them on durable infrastructure you host.

[![CI](https://github.com/nylorun/agents/actions/workflows/ci.yml/badge.svg)](https://github.com/nylorun/agents/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/nylorun/beta?label=nylorun&color=0b0b0b)](https://www.npmjs.com/package/nylorun)
[![License](https://img.shields.io/badge/license-Apache--2.0-0b0b0b)](./LICENSE)
[![Discussions](https://img.shields.io/github/discussions/nylorun/agents?color=0b0b0b)](https://github.com/nylorun/agents/discussions)

[Docs](./docs/quickstart.md) ·
[Quickstart](#quickstart) ·
[Self-host](#self-host) ·
[Examples](./examples) ·
[API reference](./docs/reference/runtime-api.md)

</div>

> [!WARNING]
> **Beta.** APIs and on-disk formats change before 1.0. Upgrade every Nylorun
> package together and read [Compatibility](./docs/compatibility.md)
> before you skip a release.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/how-it-works-dark.svg">
    <img alt="Your app (Agents SDK, Admin SDK or HTTP), the CLI and Studio call the Runtime API and Management API. In the Runtime, agents are versioned definitions (model, instructions, skills, MCP servers, subagents and a sandbox), and each session runs on a sandbox of its own (files, secrets, a /workspace disk and one pod on Kubernetes). State is stored in Postgres, files in RustFS, turns run durably on Restate and history streams on S2. The harness runs each turn: model calls go through the Model Gate to the model provider, MCP calls through the Tool Gate to MCP servers, and sandbox traffic through the Egress Gate to the web." src="./.github/assets/how-it-works-light.svg" width="720">
  </picture>
</p>

## Why Nylorun

- **Agents are files.** An agent is a folder of Markdown and JSON (instructions, tools,
  MCP servers, skills) or a TypeScript definition. Review it in a PR, then `apply` it.
- **Durable sessions.** Turns run on durable execution (Restate) and durable streams (S2),
  with sessions stored in Postgres.
- **Your infrastructure, your keys.** One Docker Compose stack on a laptop or a VM, or a Helm
  chart on Kubernetes. Model and tool keys stay in the gateway. Your identity provider signs
  people in.
- **Open protocols.** MCP for tools, AG-UI and A2A for apps and other agents, and an open
  [Harness API](./docs/reference/harness-api.md) to run turns in any language.

## Quickstart

Run an agent on your own computer, with no Docker and no account. You need Node.js 24, a model
provider's key, and a Mac with an Apple chip or Linux with KVM.

```sh
npx nylorun@beta init hello
echo 'ANTHROPIC_API_KEY=...' > .env
npx nylorun@beta run hello "Write a haiku to haiku.txt" --model anthropic/claude-sonnet-5-5
```

Its commands run in a small virtual machine, never on your computer. See
[Run on this computer](./docs/run/local.md).

### Run a server

A Runtime with an API, sign-in and Studio, for apps and teams. You need Node.js 24 and Docker
Compose v2 (on Windows, use WSL2). `npx nylorun doctor` checks both.

```sh
# 1. Start a Runtime and Studio on this machine (the first run pulls about 3 GB of images)
npx nylorun up

# 2. Pick a model provider; the key is stored in the Tenant's vault
npx nylorun tenant models set

# 3. Write an agent, check it offline, publish it
npx nylorun init agents/hello
npx nylorun check agents/hello
npx nylorun apply agents/hello

# 4. Talk to it
npx nylorun chat hello
```

`npx nylorun studio` signs your browser in to Studio, where you can chat and inspect sessions.
`npx nylorun down` stops the stack. Your data stays in Docker volumes.

## Define an agent

An agent folder needs one file, `AGENT.md`:

<!-- doc-test: folder hello AGENT.md -->
```md
---
name: hello
description: "Answers questions about orders."
---
You are hello. Answer briefly, and ask for the order id when you need it.
```

MCP servers (`mcp.json`), skills (`skills/`) and the computer it works on (`environment.json`) go
next to it.
`npx nylorun init agents/hello --example` also writes an `mcp.json`. The same agent in TypeScript, with the tools of a remote MCP server, using
the [Agents SDK](./docs/build/README.md):

<!-- doc-test: typescript -->
```ts
import { Agent } from "@nylorun/agents";

export const hello = Agent({ id: "hello" })
  .instructions("Answer briefly. Use the orders tools for orders.")
  .mcp({ orders: { type: "streamable-http", url: "https://orders.example.com/mcp" } });
```

Next: [Tools](./docs/build/tools.md) ·
[MCP](./docs/build/mcp.md) ·
[Flows](./docs/build/flows.md) ·
[Serve your users](./docs/build/README.md#serve-your-users)

## Self-host

Everything in this repository runs without a Nylorun account.

| You want to | Start here |
| --- | --- |
| Run on one machine or VM with Docker Compose | [Deploy on a VM](./docs/deploy/vm.md) · [Compose reference](./docs/self-hosting/docker-compose.md) |
| Sign people in with your own identity provider | [Identity and access](./docs/self-hosting/identity.md) · [Keycloak example](./examples/self-host) |
| Run on Kubernetes with pod sandboxes | [Kubernetes guide](./docs/deploy/kubernetes.md) · [Helm chart](./charts/nylorun-runtime) |
| Choose or build the image a session's computer runs | [Computer images](./docs/self-hosting/computer-images.md) |
| Collect metrics, traces and audit events | [Observability](./docs/self-hosting/observability.md) |
| Upgrade between beta releases | [Compatibility](./docs/compatibility.md) · [Migration notes](./docs/upgrading/migration.md) |

## Documentation

The docs live in [`docs/`](./docs/README.md), versioned with the code:
[Quickstart](./docs/quickstart.md) ·
[Concepts](./docs/concepts.md) ·
[Build](./docs/build/README.md) ·
[Run](./docs/run/README.md) ·
[Deploy](./docs/deploy/vm.md) ·
[Agents SDK](./docs/reference/agents-sdk.md) ·
[Runtime API](./docs/reference/runtime-api.md) ·
[Troubleshooting](./docs/troubleshooting.md).

Using a coding agent? Point it at [`docs/`](./docs/README.md): every page is Markdown, and
[Use with AI agents](./docs/ai-agents.md) lists the OpenAPI documents and JSON Schemas.

Prefer not to run it yourself? [Nylorun Managed Agents](https://nylorun.com) runs Agents for your
organization on the same Runtime, documented at [docs.nylorun.com](https://docs.nylorun.com).

## Examples

| Example | Shows |
| --- | --- |
| [`examples/agents/triage`](./examples/agents/triage) | An agent written as a folder of Markdown and JSON |
| [`examples/agents/repo-brief`](./examples/agents/repo-brief) | An agent that calls a flow: switch, map, parallel, loop and remote MCP servers |
| [`examples/self-host`](./examples/self-host) | Keycloak and oauth2-proxy in front of a Tenant, with an end-to-end smoke |
| [`examples/harness-minimal`](./examples/harness-minimal) | Your own harness on the Harness API |
| [`examples/observability`](./examples/observability) | OpenTelemetry metrics and traces from the Runtime |

[All examples](./examples/README.md)

## Contributing

This is a TypeScript monorepo (Runtime, Studio, CLI, SDKs) with a Go sandbox service.
[`docs/reference/packages.md`](./docs/reference/packages.md) maps each folder to what it publishes.
You need Node 24 and npm 11:

```sh
git clone https://github.com/nylorun/agents.git && cd agents
npm run setup   # install and build the packages
npm run dev     # run the examples' Tenant from source, rebuilding as you edit
```

Read [CONTRIBUTING.md](./CONTRIBUTING.md) for checks and pull requests.

## Community

- [Discussions](https://github.com/nylorun/agents/discussions) for questions and ideas
- [Issues](https://github.com/nylorun/agents/issues) for bugs and feature requests
- [SECURITY.md](./.github/SECURITY.md) to report a vulnerability privately
- [Code of Conduct](./.github/CODE_OF_CONDUCT.md)

## License

[Apache-2.0](./LICENSE)
