# Packages

What this repository publishes on npm, on the `beta` tag.

| Package | Folder | What it is | Depends on |
| --- | --- | --- | --- |
| [`nylorun`](https://www.npmjs.com/package/nylorun) | [`cli/nylorun`](../../cli/nylorun) | The command line tool: write an agent folder, check it, run it, serve it on `127.0.0.1`. Carries the local Runtime | `@nylorun/agents`, `@nylorun/core` |
| [`@nylorun/agents`](https://www.npmjs.com/package/@nylorun/agents) | [`sdks/agents`](../../sdks/agents) | Agents in TypeScript, and the client of a server Runtime | `@nylorun/core` |
| [`@nylorun/runtime`](https://www.npmjs.com/package/@nylorun/runtime) | [`runtime/shared`](../../runtime/shared) | The code every Runtime runs, as `@nylorun/runtime/shared/*`: model calls, MCP connections, sandbox tools, approval rules | `@nylorun/core`, `@nylorun/harness` |
| [`@nylorun/harness`](https://www.npmjs.com/package/@nylorun/harness) | [`harness`](../../harness) | The agent loop and its checkpoints | `@nylorun/core` |
| [`@nylorun/core`](https://www.npmjs.com/package/@nylorun/core) | [`core`](../../core) | Agent folders, manifests and contracts | none |

A release names the exact versions its packages were tested with, so upgrade them together.

The image `ghcr.io/nylorun/computer-core` ([`images/computer-core`](../../images/computer-core)) is the
computer of an agent that names none.
