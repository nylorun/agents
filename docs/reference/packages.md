# Packages

What each folder of this repository publishes, and the versions of this release. Upgrade every Nylorun package together: see [Compatibility](../compatibility.md).

This release speaks Runtime protocol 19 and Harness API 5. A Runtime of this
release answers a protocol 16–18 client with `426`.

| Package | Version | Folder | Role | Depends on |
| --- | --- | --- | --- | --- |
| [`nylorun`](https://www.npmjs.com/package/nylorun) | 0.37.1-beta | [`cli/nylorun`](../../cli/nylorun) | The CLI. Runs the local Tenant (`start`, `stop`, `status`, `studio`, `doctor`), writes, checks and publishes agent folders (`init`, `check`, `apply`, `export`, `pull`, `migrate`), talks to agents (`chat`), and manages a Tenant (`agents`, `workspaces`, `sessions`, `artifacts`, `tenant`, `local`) | `@nylorun/agents`, `@nylorun/admin`, `@nylorun/core` |
| [`@nylorun/agents`](https://www.npmjs.com/package/@nylorun/agents) | 0.45.1-beta | [`sdks/agents`](../../sdks/agents) | Agents SDK: define and publish agents, open sessions in workspaces; AG-UI and A2A handlers and the A2A client | `@nylorun/core` |
| [`@nylorun/admin`](https://www.npmjs.com/package/@nylorun/admin) | 0.24.1-beta | [`sdks/admin`](../../sdks/admin) | Admin SDK for the Management API: models, tool policy, credential coverage, MCP previews, signing keys, application keys, settings | `@nylorun/core` |
| [`@nylorun/runtime`](https://www.npmjs.com/package/@nylorun/runtime) | 0.62.1-beta | [`runtime/server`](../../runtime/server) | The Runtime; also the `ghcr.io/nylorun/runtime` image | `@nylorun/core`, `@nylorun/harness` |
| [`@nylorun/harness`](https://www.npmjs.com/package/@nylorun/harness) | 0.39.2-beta | [`harness`](../../harness) | Execution engine and checkpoints | `@nylorun/core` |
| [`@nylorun/core`](https://www.npmjs.com/package/@nylorun/core) | 0.58.1-beta | [`core`](../../core) | Shared definitions, contracts and manifest identity | none |
| [`@nylorun/create-agent`](https://www.npmjs.com/package/@nylorun/create-agent) | 0.17.1-beta | [`cli/create-agent`](../../cli/create-agent) | `npm create @nylorun/agent@beta`: project scaffolding and compatibility pins | none |
| [`@nylorun/cli`](https://www.npmjs.com/package/@nylorun/cli) | 0.17.66-beta | [`cli/legacy`](../../cli/legacy) | `nylorun` under its earlier name: `npx @nylorun/cli <command>` runs `npx nylorun <command>` | `nylorun` |

## Images and other folders

| Image or folder | Version | Folder | Role |
| --- | --- | --- | --- |
| `ghcr.io/nylorun/runtime` | 0.62.1-beta | [`runtime/server`](../../runtime/server) | The Runtime, as an image |
| `ghcr.io/nylorun/studio` | 0.39.12-beta | [`studio`](../../studio) | The dashboard (a private npm workspace, published only as an image) |
| Helm chart `nylorun-runtime` | 0.62.1-beta | [`charts/nylorun-runtime`](../../charts/nylorun-runtime) | The Runtime on Kubernetes |
| `ghcr.io/nylorun/sandboxes` | | [`sandboxes`](../../sandboxes) | Go service that runs pod sandboxes on Kubernetes |
| `ghcr.io/nylorun/computer` | 1.0 | [`images/computer`](../../images/computer) | The computer agent mounted into each sandbox, versioned by its own protocol |
| Not published | | [`examples`](../../examples) | Feature demos on the generated project shell |

`@nylorun/harness` and `@nylorun/runtime` never depend on each other, and Studio depends on
neither. See [CONTRIBUTING.md](../../CONTRIBUTING.md#repository-map) for the rest of the tree.
