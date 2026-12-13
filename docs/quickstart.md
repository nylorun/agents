# Quickstart

Start a local Tenant, publish an agent, and open a session on it.

## Prerequisites

- Node 24 or newer.
- Docker with Compose v2 (Docker Desktop, OrbStack, or Colima). The Runtime and Studio run in
  Docker Compose.
- A Kubernetes cluster and `kubectl`, for sandboxes: every sandbox runs as a pod.
  [kind](https://kind.sigs.k8s.io) on your Docker engine is the simplest
  (`kind create cluster --name nylorun`, once per machine). Docker Desktop's or OrbStack's
  Kubernetes works too.
- A model provider and its key.

`npx nylorun@beta doctor` checks Node, Docker, Compose v2, and the cluster it would use. On
Windows, use WSL2 and keep the project on the Linux filesystem.

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../.github/assets/how-it-works-dark.svg">
    <img alt="Your app (Agents SDK, Admin SDK or HTTP), the CLI and Studio call the Runtime API and Management API. In the Runtime, agents are versioned definitions (model, instructions, skills, MCP servers, subagents and a sandbox), and each session owns its sandbox (files, secrets, a /workspace disk and one sandbox pod on Kubernetes). State is stored in Postgres, files in RustFS, turns run durably on Restate and history streams on S2. The harness runs each turn: model calls go through the Model Gate to the model provider, MCP calls through the Tool Gate to MCP servers, and sandbox traffic through the Egress Gate to the web." src="../.github/assets/how-it-works-light.svg" width="720">
  </picture>
</p>

You publish an [agent](concepts.md): a named, versioned definition. A session runs one version
of it on its own sandbox, which holds its computer, its `/workspace` disk, and its secrets.

## Your first agent

Write an agent folder:

```sh
npx nylorun@beta init agents/hello
```

`init` writes `agents/hello/AGENT.md`: the agent's name (`hello`, the path's last segment) and
description in its frontmatter, and its instructions below. Edit them. `--example` also writes an
`mcp.json` with one remote MCP server and a `README.md` that explains it. The example server,
`orders.example.com`, does not answer: delete `mcp.json` before you publish, or point it at your
own server.

For a TypeScript project instead, run `npm create @nylorun/agent@beta my-agent`. It writes a
project whose `npm run dev` publishes its agents and opens a session; see
[Your project](project.md).

Start the project's Tenant, the Runtime and Studio on this machine:

```sh
npx nylorun@beta start
```

The first run pulls the images, creates the Tenant, and writes the Project link
(`.nylorun/`). It prints the Runtime and Studio URLs. Set the Tenant's model provider, or put
`MODEL_PROVIDER`, `MODEL`, and `MODEL_PROVIDER_API_KEY` in `.env` before the first start:

```sh
npx nylorun@beta tenant models set
```

Let the Tenant run sandboxes on your cluster, once per Tenant:

```sh
npx nylorun@beta local sandbox enable
```

`enable` uses the context `kind-nylorun`, else `orbstack`, else `docker-desktop`;
`--context <name>` picks another. On Linux, create the kind cluster with
`networking.apiServerAddress: "172.17.0.1"` in its config file and pass
`--host-address 172.17.0.1`. An agent with no `runtime.json`, like `hello`, has no sandbox
(kind `none`) and runs without a cluster. An agent with a sandbox (kind `pod`) is refused with
`409 sandbox_unavailable` until `enable` has run.

Publish the agent, then open a session on it:

```sh
npx nylorun@beta apply agents/hello
npx nylorun@beta sessions create --agent hello --message "Hello"
```

`apply` checks the folder offline, plans it, and publishes the agent's next version.
`sessions create` opens a session on the latest version, sends the first message, and prints
the session's id; `npx nylorun@beta sessions watch <id>` prints its events. To talk to the agent
from the terminal instead:

```sh
npx nylorun@beta chat hello
```

`chat` opens a session and sends each line you type, printing each reply. A session keeps the
version it opened on. Publish again with `apply`, and new sessions run the new version.

Check the Tenant with `npx nylorun@beta status`. Stop it with `npx nylorun@beta stop`; its
volumes stay.

## Next step

- [Studio](run/studio.md): Chat with agents and inspect sessions.
- [Build](build/README.md): Give the agent tools, skills, and a sandbox.
- [Concepts](concepts.md): Agents, sessions, sandboxes, and the Tenant.
