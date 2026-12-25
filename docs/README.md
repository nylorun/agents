# Nylorun docs

The documentation for the open-source Nylorun Runtime, its harness, the SDKs, the CLI and Studio,
versioned with the code it describes. Start with the [Quickstart](./quickstart.md).

## Guides

| Section | Pages |
| --- | --- |
| Get started | [Quickstart](./quickstart.md) · [Concepts](./concepts.md) · [Your project](./project.md) |
| [Build](./build/README.md): define | [Agent manifests](./build/agent-manifests.md) · [Agent builder](./build/agent.md) · [Instructions](./build/instructions.md) · [Tools](./build/tools.md) · [MCP](./build/mcp.md) · [Skills](./build/skills.md) · [Plugins](./build/plugins.md) |
| Build: compose | [Subagents](./build/subagents.md) · [Flows](./build/flows.md) · [Pipe](./build/pipe.md) · [Switch](./build/switch.md) · [Parallel](./build/parallel.md) · [Map](./build/map.md) · [Loop](./build/loop.md) |
| Build: harnesses | [Bring your own harness](./build/harness.md) · [Harness API](./build/harness-api.md) · [Examples](./build/examples.md) |
| Run: on this computer | [Run on this computer](./run/local.md) |
| [Run](./run/README.md): configure | [Local Tenants](./run/tenants.md) · [Models](./run/models.md) · [Tool policy](./run/tool-policy.md) · [Runtime limits](./run/limits.md) · [CLI](./run/cli.md) |
| Run: agents and sandboxes | [Publishing agents](./run/agents.md) · [Sandboxes](./run/sandboxes.md) · [Secrets and credentials](./run/credentials.md) · [Agent manifests are agents](./run/agent-manifests.md) |
| Run: sessions | [Sessions](./run/sessions.md) · [Events](./run/events.md) · [Traces](./run/traces.md) · [Pauses and control](./run/control.md) · [Files](./run/files.md) · [Studio](./run/studio.md) · [Webhooks](./run/webhooks.md) · [Agents as MCP servers](./run/mcp.md) |
| Not in this release | [Agent memory](./run/memory.md) · [Triggers and wakes](./run/triggers.md) |
| [A2A](./a2a/README.md) | [Profile v2](./a2a/profile/v2.md) · [Push notifications](./a2a/push.md) · [A2A client](./a2a/client.md) · [A2A conformance](./a2a/conformance.md) |
| A2A extensions | [interactions/v1](./a2a/interactions/v1.md) · [effects/v1](./a2a/effects/v1.md) · [progress/v1](./a2a/progress/v1.md) · [telemetry/v1](./a2a/telemetry/v1.md) · [files/v1](./a2a/files/v1.md) |
| Deploy | [Docker Compose](./deploy/vm.md) · [Kubernetes](./deploy/kubernetes.md) · [Agent Substrate](./deploy/substrate.md) · [Monitor](./deploy/monitor.md) |
| More | [Troubleshooting](./troubleshooting.md) · [Compatibility](./compatibility.md) · [Use with AI agents](./ai-agents.md) |

## Operate and integrate

| Folder | For | Pages |
| --- | --- | --- |
| [`self-hosting/`](./self-hosting/README.md) | Operators | [Docker Compose reference](./self-hosting/docker-compose.md) · [Identity and access](./self-hosting/identity.md) · [Computer images](./self-hosting/computer-images.md) · [Observability](./self-hosting/observability.md) · [Algorithms and TLS](./self-hosting/cryptography.md) |
| [`upgrading/`](./upgrading/migration.md) | Operators and SDK users | [Migration notes](./upgrading/migration.md) |
| [`reference/`](./reference/packages.md) | Integrators and contributors | [Agents SDK](./reference/agents-sdk.md) · [Runtime API endpoints](./reference/runtime-api.md) · [Admin SDK](./reference/admin-sdk.md) · [Management API endpoints](./reference/management-api.md) · [Packages](./reference/packages.md) · [Plugins](./reference/plugins.md) · [Session events over S2](./reference/session-event-streams.md) · [Harness API](./reference/harness-api.md) |

These guides were on docs.nylorun.com until December 2026; their old URLs redirect here.
docs.nylorun.com now documents [Nylorun Managed Agents](https://docs.nylorun.com), which runs
Agents for your organization on this Runtime, and still serves the JSON Schemas the manifests
name (`https://docs.nylorun.com/schemas/...`).

Start contributing with [CONTRIBUTING.md](../CONTRIBUTING.md).
