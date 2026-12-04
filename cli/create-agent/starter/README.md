# My Nylorun agent

Before you start, install the prerequisites once. Nothing downloads them for
you; `npx nylorun@beta doctor` checks them.

- Node 24 or newer.
- Docker with Compose v2: [Docker
  Desktop](https://docs.docker.com/get-started/get-docker/),
  [OrbStack](https://orbstack.dev) or [Colima](https://github.com/abiosoft/colima).
  The local Runtime and Studio run in Docker Compose.
- A Kubernetes cluster and `kubectl`: every session's sandbox runs as a pod
  on it. [kind](https://kind.sigs.k8s.io) on your Docker engine is the simplest
  (`kind create cluster --name nylorun`, once per machine); Docker Desktop's or
  OrbStack's built-in Kubernetes works too. On Linux, create the kind cluster
  with its API server on Docker's bridge, so the Tenant's containers reach it
  (a file with `networking.apiServerAddress: "172.17.0.1"`, passed with
  `--config`), and pass `--host-address 172.17.0.1` to `sandbox enable`.

On Windows, use [WSL2](https://learn.microsoft.com/windows/wsl/install): install
Node inside your WSL distribution, enable Docker Desktop's WSL integration, and
keep the project in the Linux filesystem (`~/…`, not `/mnt/c/…`), where file
watching works.

Agent definitions live in `agents/`. The **Runtime** runs your agents and
holds their sessions in its **Tenant**, one per installation; this project
attaches to its own local Tenant through a **Project link**. `src/main.ts`
publishes each agent in `agents/index.ts` to the Runtime as its next version
(`client.agents.publish`), with the runtime section in
`runtime/scratch.runtime.json` (a sandbox with no network: kind `pod`, a pod
on the Tenant's cluster with its own `/workspace`), then opens one **session**
on the assistant (`client.createSession`), sends "Say hello.", prints the
reply and exits; from then on the Runtime runs your agents from what was
published. A session keeps the version it opened on; it runs in a
**workspace** of its own (its sandbox and `/workspace` disk) unless it names
one (`client.workspaces`). The project
depends only on `@nylorun/agents`; `nylorun` runs with `npx`. It sets up and
runs this project's local Tenant (Runtime and Studio), links the project to it,
and manages the Tenant: its status, reset and model provider
(`npx nylorun@beta <command>`).

```sh
npx nylorun@beta start                 # this project's Tenant and the link; the first run pulls the images
npx nylorun@beta local sandbox enable  # once per Tenant: its sandboxes run as pods on your cluster
npm run dev
```

`sandbox enable` uses the cluster `kind-nylorun`, else OrbStack's or Docker
Desktop's (`--context <name>` picks another), and installs what the Tenant needs
there. Until it has run, publishing works but the assistant's session is
refused (`workspace_unavailable`) and the message says what to run. An agent that needs no
sandbox can use `"kind": "none"` instead.

`nylorun start` in this directory sets up the project's Tenant on the first
run (named after the directory, under `~/.nylorun/tenants/<name>/`) and just
starts it after that. It prints the Runtime and Studio URLs; `npx nylorun
studio` signs your browser in to Studio. The Tenant keeps running after you stop `npm run dev`, so sessions survive a source
change; `npx nylorun stop` stops it (volumes are kept), `npx nylorun status`
shows its health, and `npx nylorun local logs runtime -f` its logs.

The first `nylorun start` writes `.nylorun/link.json` and
`.nylorun/credentials.json`, and seeds the Tenant's model provider from
`MODEL_PROVIDER`, `MODEL` and `MODEL_PROVIDER_API_KEY` in `.env` (see
`.env.example`). The key is stored in the Tenant vault, never back in `.env`.
Without them, the session's turn fails until you set the provider in Studio's Model provider screen, or with
`npx nylorun@beta tenant models set`. Model calls use the Tenant's provider and may
incur its usual charges.

`npm run dev` runs `src/main.ts` with `tsx watch`: it publishes the agents to
the Runtime, which it finds through the Project link, and publishes a new
version, with a new session on it, on every source edit. `npx nylorun studio` opens Studio on this project's Tenant,
and signs in a browser that is not signed in yet; chat with the assistant
there. The Runtime listens on
`http://localhost:8787` and Studio on `http://localhost:4161`, or on free ports
chosen on the first start.

```sh
npm run build
npm start
```

`npm start` runs `node dist/src/main.js`, the same entry as development: it
publishes the agents once, a deploy step, and runs one session. Set
`NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY` before starting, or keep the
Project link beside this directory. `agents/index.ts` exports the registry.
Sessions already open keep the version they opened on; new sessions run the
latest. Continue from the command line:

```sh
npx nylorun@beta chat assistant                         # a new session: send each line, print each reply
npx nylorun@beta sessions create --agent assistant      # open a session, optionally in a workspace (--workspace)
```

The assistant has no tools yet. A tool is one of a remote MCP server's, which
the Runtime calls at a URL of yours (see the comment in
`agents/assistant/agent.ts`), or another agent used as a tool. A code tool (`tool({ run })`) is refused when it is published: the Runtime
runs agents from their manifests alone.

An agent can also be a folder of Markdown and JSON, with no TypeScript: its
instructions in `AGENT.md`, and `mcp.json`, `skills/` and `runtime.json`
beside it as it needs them, or a flow of agents (`flow.json`). `nylorun`
writes, checks and publishes one, and talks to it:

```sh
npx nylorun@beta init agents/hello --example   # AGENT.md, a tool and an MCP server, each explained
npx nylorun@beta check agents/hello            # compile it offline: every problem by file, line and column
npx nylorun@beta apply agents/hello            # publish its next version (--watch: again on each change)
npx nylorun@beta chat hello                    # a session: send each line, print each reply
```

The SDK reads the Project link itself; set `NYLORUN_RUNTIME_URL` and
`NYLORUN_SERVER_KEY` only to run the app outside this project.

Project link and credentials live in gitignored `.nylorun/` beside this project.
The Tenant's Host root (`~/.nylorun/tenants/<name>/`, or `NYLORUN_HOME`) holds
its files and the admin key; Tenant data lives in its Docker volumes.
A fresh clone or second worktree does not reuse this link: `npx nylorun start`
there gives it a Tenant of its own, and `npx nylorun start --tenant <name>`
links it to this project's Tenant instead.
Keep `.nylorun/` private. The application key is derived from the Tenant's
admin key when the project is linked. Ordinary
shutdown/restart preserves completed session history; `npx nylorun tenant reset
--all` empties the Tenant, and `npx nylorun local reset` deletes all its data.

This beta supports local text, HTTP tools, remote MCP servers and agents used
as tools; the starter itself wires none of them. Advanced waits, media,
deployment, reconciliation and broad recovery guarantees are deferred.
