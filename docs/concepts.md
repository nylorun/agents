# Concepts

The words the rest of the docs use for one Nylorun installation.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../.github/assets/how-it-works-dark.svg">
    <img alt="Your app (Agents SDK, Admin SDK or HTTP), the CLI and Studio call the Runtime API and Management API. In the Runtime, agents are versioned definitions (model, instructions, skills, MCP servers, subagents and a sandbox), and each session runs on a sandbox of its own (files, secrets, a /workspace disk and one pod on Kubernetes). State is stored in Postgres, files in RustFS, turns run durably on Restate and history streams on S2. The harness runs each turn: model calls go through the Model Gate to the model provider, MCP calls through the Tool Gate to MCP servers, and sandbox traffic through the Egress Gate to the web." src="../.github/assets/how-it-works-light.svg" width="720">
  </picture>
</p>

Clients (Studio, the Agents SDK, the Admin SDK, the CLI, and HTTP) call the Runtime. You publish
agents to it, and open sessions on them. The Runtime runs each session's turns, stores their
history and files, and runs sandboxes as pods. Calls to a model provider, an MCP server, or the
web leave through the gateway, which holds the keys.

## Agent, session, sandbox

| Term | Meaning |
| --- | --- |
| **Agent** | A named, versioned definition: instructions, model, tools, skills, MCP servers, plugins, and the runtime it needs (sandbox kind, image, network, setup, secret slots). Its body is the agent manifest. Each publish (`nylorun apply`, `client.agents.publish()`, `PUT /v1/agents/{name}`) makes its next version. Address it as `name` (its latest version) or `name@n`. An agent is a definition, not a running thing. See [Publishing agents](run/agents.md). |
| **Session** | One conversation with one agent version. It pins the version it opened on for its life, and runs on a sandbox of its own. Your `metadata` (`user`, `project`) groups sessions. Messages, approvals, and answers go to it as commands; a message sent while a turn runs waits in its queue. See [Sessions](run/sessions.md). |
| **Turn** | One message to a session, processed until it completes, pauses for a person, fails, or is cancelled. |
| **Sandbox** | A session's own computer: a pod on Kubernetes where the agent's shell and file tools run, with its `/workspace` volume, its disk versions and a vault of secrets. It goes with its session, unless the session is kept (`keep: true`) past the Tenant's retention. Subagents and flows the session runs share it. An agent's runtime kind is `pod` (a sandbox) or `none` (no sandbox). See [Sandboxes](run/sandboxes.md). |
| **Files** | Artifacts: files the Runtime stores, with versions and short-lived download links. A session's uploads and outputs. See [Files](run/files.md). |

## What an agent is made of

| Term | Meaning |
| --- | --- |
| **Agent manifest** | The document an agent version is: manifest schema 8 (a `harness` section and a `runtime` section) or 9 (the agent as an Agent Plugin, with its Runtime Configuration). Written as an agent folder (`AGENT.md` with optional `mcp.json`, `skills/`, `runtime.json`), or built with the `Agent()` builder of `@nylorun/agents`. See [Agent manifests](build/agent-manifests.md). |
| **Tools** | What the model may call: the tools of remote MCP servers, skills, the Runtime's plugins (the sandbox tools and others), and other agents used as tools (subagents). The Runtime never calls your code during a session. See [Tools](build/tools.md). |
| **Subagent** | An agent declared inside another, offered to it as a tool. A flow (pipe, switch, parallel, map, loop) is a subagent whose stages run in an order written as data. See [Subagents](build/subagents.md) and [Flows](build/flows.md). |
| **Harness** | The process that runs a session's turns: `nylorun` by default, or your own, on the [Harness API](build/harness-api.md). See [Bring your own harness](build/harness.md). |
| **Tool policy** | The Tenant's rules that allow, hold for a person, or deny tool calls, for every agent. See [Tool policy](run/tool-policy.md). |

## The installation

| Term | Meaning |
| --- | --- |
| **Tenant** | One installation's data: its agents, sessions, sandboxes, files, keys, and settings. Nothing is shared between Tenants. Locally, each project gets its own Tenant, and several run side by side. See [Local Tenants](run/tenants.md). |
| **Runtime** | The service that holds a Tenant, runs sessions, calls the model, and stores history and files. Ships as `ghcr.io/nylorun/runtime`. |
| **Studio** | The dashboard for one Tenant, served on loopback. See [Studio](run/studio.md). |
| **Project link** | `.nylorun/link.json` and `credentials.json`, written by `nylorun start`. The SDKs and the CLI find the Tenant through it. |
| **Runtime API** | Agents, sessions and their sandboxes (with AG-UI and A2A), and artifacts: `/v1/*`. Takes application keys. `@nylorun/agents` speaks it. |
| **Management API** | The Tenant's models, tool policy, limits, settings, keys, and usage: `/v1/tenant/*`. Takes management keys. `@nylorun/admin` speaks it. |
| **Scope** | What a signed-in person may do when your app acts for them (`client.as()`): `agents:read`, `agents:publish`, `sessions:own`. |

Memory, triggers and schedules, and wakes are not in this release. See
[Migration notes](upgrading/migration.md).

## Open source

The Runtime, Studio, SDKs, and CLI are open source. You can build, run, and self-host everything
in these docs without a Nylorun account. The Runtime verifies and enforces; it never signs people
in or manages users. Your app or your identity provider does that, and the Runtime trusts the
tokens it issues.

## Next step

- [Quickstart](quickstart.md): Publish an agent and open a session.
- [Your project](project.md): The generated tree, scripts, and where state lives.
