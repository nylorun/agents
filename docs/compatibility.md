# Compatibility

Which package versions work together, and what an upgrade to this release needs.

> [!WARNING]
> **Pre-1.0: expect breaking changes**
>
> Nylorun is in beta. APIs, formats, and stored data change. Upgrade packages as a family and
> read the [migration notes](upgrading/migration.md) for each release you skip.

| Package or image | Version |
| --- | --- |
| `nylorun` (CLI) | `0.37.3-beta` |
| `@nylorun/cli` (nylorun under another name) | `0.17.68-beta` |
| `@nylorun/create-agent` | `0.17.3-beta` |
| `@nylorun/agents` | `0.45.2-beta` |
| `@nylorun/admin` | `0.24.1-beta` |
| `@nylorun/core` | `0.58.1-beta` |
| `@nylorun/harness` | `0.39.2-beta` |
| `@nylorun/runtime`, `ghcr.io/nylorun/runtime`, Helm chart `nylorun-runtime` | `0.62.1-beta` |
| `ghcr.io/nylorun/studio` | `0.39.14-beta` |

Studio ships only as the image `nylorun` pins.

## What this release speaks

- **Runtime protocol 23.** Every file is one session's, and definition files have their own
  routes (see [Migration notes](upgrading/migration.md#every-file-is-a-sessions-protocol-23)).
  A client of protocol 22 or earlier gets `426` (`protocol_unsupported`), with the range the Runtime serves
  in the body. Upgrade the Runtime, `@nylorun/agents`, `@nylorun/admin`, Studio,
  and the CLI together.
- **Agent manifest schemas 8 and 9.** Version 9, an agent as an Agent Plugin, needs the Host
  feature `agent-manifest-v9`. Version 7 and older are refused; `nylorun migrate v8` rewrites a
  v7 manifest.
- **Agent folders** `agent-folder/1` to `agent-folder/4`, and agent plugin folders
  (`plugin.json` at the root, compiled as `agent-plugin/1` to manifest v9). The deprecated
  three-file format (`agent.manifest.json` with harness manifest 1 and runtime manifest 1) is
  still read, with a warning.
- **Agent Plugins 1.0.0** for vendored plugins: skills and MCP servers from `mcp.json`.
- **Harness API 6.1.** A custom harness needs no change: `turn.start.inputs` and the new
  `artifact.write` fields are optional.

The current JSON Schemas are `/schemas/agent-manifest/v8.12.json`, `/schemas/agent-manifest/v9.5.json`,
`/schemas/harness-manifest/v1.11.json`, `/schemas/runtime-manifest/v1.3.json`,
`/schemas/harness-api/v6.3.json`, and under `/schemas/agent-folder/v1/`: `agent-md.9.json`,
`runtime.3.json`, `mcp.json`, `flow.json`, `agent-plugin-md.2.json`, and
`agent-plugin-runtime.2.json`, all at `https://docs.nylorun.com`. Earlier ids stay served. See
[Use with AI agents](ai-agents.md#json-schemas).

Clients check the protocol and features through `/health` before any authenticated work. An
incompatible Runtime fails with `IncompatibleRuntimeError` in `@nylorun/agents` and
`incompatible_host` in `@nylorun/admin`, each with a remedy that says which side to upgrade.

## Not in this release

Memory (the `nylorun-memory` plugin, `harness.memory`), triggers and schedules
(`nylorun-triggers`, `runtime.triggers`, webhooks), wakes (`selfWake`), and fork are not in this
release. A version that uses memory, triggers, or wakes is refused at publish with
`400 builtin_unavailable`. HTTP tools (`400 http_tools_removed`) and the virtual sandbox
(`400 virtual_sandbox_removed`) are removed. See [Migration notes](upgrading/migration.md).

## Upgrading

Protocol 19 starts from an empty database: no protocol 18 data (agent manifests, Agents, their
sessions and disks) is migrated.

1. Back up what you need from the old Tenant. A pull of each agent's folder keeps its source:
   `npx nylorun pull <name>` with the CLI of the old release.
2. Upgrade every Nylorun package in your project together, and run `npm run check`.
3. Start on an empty database. Locally, `npx nylorun@beta local reset` and then
   `npx nylorun@beta start`, or start a new Tenant (`npx nylorun@beta start --tenant <name>`).
   On your own servers, point the new Runtime at a new database.
4. Let the Tenant run sandboxes: `npx nylorun@beta local sandbox enable`, or the Helm chart's
   cluster.
5. Publish your agents again: `npx nylorun@beta apply <dir>`, or `npm run dev`. Write their
   secrets into the sessions that use them.
6. Check `npx nylorun@beta status`, then run one session in Studio.

What changed in each release, and how to rewrite code and folders for it, is in the
[migration notes](upgrading/migration.md), newest first. Release notes are on
[GitHub releases](https://github.com/nylorun/agents/releases).

## Next step

- [Quickstart](quickstart.md): Publish an agent and open a session.
- [Troubleshooting](troubleshooting.md): Fix a connection or an incompatible Runtime.
