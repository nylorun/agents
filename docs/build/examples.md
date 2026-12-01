# Examples

The generated agent and the folders on nylorun/agents that use the current API.

```sh
npm create @nylorun/agent@beta my-agent
cd my-agent
npx nylorun start
npm run dev
```

The starter registry contains one **Assistant** with no tools, and a comment
in `agents/assistant/agent.ts` that shows how to add an `http()` tool.
`npm run dev` saves it as an agent manifest and makes the Agent its sessions
run on, again on every edit. Copy other agents from the
[Agents repository](https://github.com/nylorun/agents/tree/main/examples/agents)
into your own `agents/` tree; do not copy credentials.

`npx nylorun init agents/hello --example` writes an example
[agent manifest](agent-manifests.md) instead: `AGENT.md`, an HTTP tool,
an MCP server, and a webhook trigger, with a `README.md` that explains each.

## Release registry

The examples' own registry, which their `npm run dev` saves, and the two
[agent manifests](agent-manifests.md) beside it:

| Folder                                                                                               | What it shows                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`release`](https://github.com/nylorun/agents/tree/main/examples/agents/release)                     | An order assistant with an HTTP tool, and a data analyst that works in its Agent's sandbox. Both are saved with the `virtual` runtime in [`runtime/scratch.runtime.json`](https://github.com/nylorun/agents/blob/main/examples/runtime/scratch.runtime.json).                                                    |
| [`repo-brief`](https://github.com/nylorun/agents/tree/main/examples/agents/repo-brief)               | Every piece in one flow: Switch, Map, Parallel, Loop, a skill run in the sandbox, a remote MCP server, and an HTTP tool as the last stage.                                                                                                                                                                       |
| [`repo-brief-folder`](https://github.com/nylorun/agents/tree/main/examples/agents/repo-brief-folder) | `repo-brief` as a [flow manifest](agent-manifests.md#flows): 23 files, a `flow.json` with a switch, a nested `flow.json` with a map, a parallel stage, a loop, and an HTTP tool stage. `npx nylorun check agents/repo-brief-folder` compiles it offline.                                                |
| [`triage`](https://github.com/nylorun/agents/tree/main/examples/agents/triage)                       | An [agent manifest](agent-manifests.md): `AGENT.md` and `mcp.json`, whose `Bearer ${GITHUB_TOKEN}` header derives a `GITHUB_TOKEN` bearer slot for GitHub's MCP server. Saved with `npx nylorun apply agents/triage`, or with `npm run triage`, which saves it with `saveFolder()` and makes its Agent. |

## Agent examples

| Folder                                                                                     | What it shows                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`tool-use`](https://github.com/nylorun/agents/tree/main/examples/agents/tool-use)         | HTTP tools served by an example service.                                                                                                                                                                                                  |
| [`instructions`](https://github.com/nylorun/agents/tree/main/examples/agents/instructions) | Instructions only, no tools.                                                                                                                                                                                                              |
| [`skills`](https://github.com/nylorun/agents/tree/main/examples/agents/skills)             | Agent Skills folders our harness serves.                                                                                                                                                                                                  |
| [`subagents`](https://github.com/nylorun/agents/tree/main/examples/agents/subagents)       | Delegation to a child agent.                                                                                                                                                                                                              |
| [`mcp`](https://github.com/nylorun/agents/tree/main/examples/agents/mcp)                   | A remote MCP server declared by URL, with no key.                                                                                                                                                                                         |
| [`ag-ui`](https://github.com/nylorun/agents/tree/main/examples/agents/ag-ui)               | Chat UI through an app server, `createAgUiHandler({ agents: ["support"] })`, on one Agent of kind `none` for everyone. A Tenant [tool policy](../run/tool-policy.md) `ask` rule holds each `lookup_order` call for the person's approval. |

## Flow examples

| Folder                                                                                     | What it shows                                       |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| [`chain`](https://github.com/nylorun/agents/tree/main/examples/agents/chain)               | Flow stages in order.                               |
| [`switch`](https://github.com/nylorun/agents/tree/main/examples/agents/switch)             | Choose one case from the previous output's `route`. |
| [`parallel`](https://github.com/nylorun/agents/tree/main/examples/agents/parallel)         | Named branches at once.                             |
| [`map`](https://github.com/nylorun/agents/tree/main/examples/agents/map)                   | One agent per list item.                            |
| [`loop`](https://github.com/nylorun/agents/tree/main/examples/agents/loop)                 | Retry until a verifier passes.                      |
| [`ship-feature`](https://github.com/nylorun/agents/tree/main/examples/agents/ship-feature) | Combined flow stages.                               |

Each save moves the Agents that track the manifest to the new version, and
each session's next turn runs it; a turn already running ends on its version.
See [Versions](../run/agents.md#versions).

## Harness example

[`harness-minimal`](https://github.com/nylorun/agents/tree/main/examples/harness-minimal)
is a harness written only against `@nylorun/core/harness-api`: it runs the
turns of sessions on a pod Agent whose manifest's `harness.id` is `minimal`, as
the host of the Agent's pod. See [Bring your own harness](harness.md).

## Next step

- [Tools](tools.md): Add an HTTP tool.
- [Flows](flows.md): Compose subagents into stages.
