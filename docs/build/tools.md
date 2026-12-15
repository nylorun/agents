# Tools

Where an agent's tools come from: remote MCP servers, skills, the Runtime's plugins, and other agents.

The Runtime runs agents from their manifests and never calls your code during
a session. An agent's tools come from four places:

| Source                     | Declared with                                                                                  | The model calls it as                                   | Page                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------- |
| Remote MCP servers         | `.mcp({ … })`, or `mcp.json` in an agent folder                                                | `<server>__<tool>`, such as `orders__lookup_order`      | [MCP](mcp.md)                         |
| Skills                     | `.skills(dir)`, `.plugin(dir)`, or `skills/` in an agent folder                                | `load_skill`, then the sandbox tools on its scripts     | [Skills](skills.md)                   |
| The Runtime's plugins      | The runtime section (builder, `agent-folder/1` and `2`), or `plugins:` (`agent-folder/3` and later) | `bash`, `share_file`, … or `nylorun__bash`, …       | [The Runtime's tools](#the-runtimes-tools) |
| Other agents               | `.subagents(agent)`, or `agents/` in an agent folder                                           | The subagent's name, with `{ task }`                    | [Subagents](subagents.md)             |

Your own service becomes tools by serving them from a remote MCP server: the
MCP SDKs' `McpServer` with a Streamable HTTP transport, or a gateway in front
of your API. Declare the server on the agent:

<!-- doc-test: typescript -->
```ts
import { Agent } from "@nylorun/agents";

export const support = Agent({ id: "support" })
  .instructions("Refund orders when the customer asks, with orders__refund_order.")
  .mcp({
    orders: { type: "streamable-http", url: "https://orders.example.com/mcp" },
  });
```

The Runtime discovers the server's tools when the session's first turn
starts, and calls them through its gateway, after the Tenant's
[tool policy](../run/tool-policy.md) allows each call. A credential the server
needs is a secret of the session (its root session's, for a subagent). See [MCP](mcp.md).

> [!NOTE]
> HTTP tools are not supported. `http()` is gone from `@nylorun/agents`; a
> manifest with an HTTP tool, a flow's HTTP stage or a Loop's HTTP verifier is
> refused at publish with `400 http_tools_removed`, and an agent folder's
> `tools/<name>.json` with `http_tool_removed`. Serve the operation from a
> remote MCP server instead: see [MCP](mcp.md) and
> [HTTP tools removed](../upgrading/migration.md#http-tools-removed).

## The Runtime's tools

Our harness and the Runtime add tools of their own. An agent built in
TypeScript, or an `agent-folder/1` folder, gets them by default under their
own names; an `agent-folder/2` folder declares each one under `engine:`; an
`agent-folder/3` or later folder, and an agent plugin, names the Runtime's
plugins it uses under `plugins:`, and the model reads their tools as tools of
the server `nylorun`. See [Engine features](agent-manifests.md#engine-features)
and [The Runtime's plugins](agent-manifests.md#the-runtimes-plugins).

| Tools                                           | Plugin                 | Runs                                                       | `kind`    | When                                                         |
| ----------------------------------------------- | ---------------------- | ---------------------------------------------------------- | --------- | ------------------------------------------------------------ |
| `bash`, `read`, `write`, `edit`, `grep`, `glob` | `nylorun-sandbox`      | In the session's sandbox, on its `/workspace` disk          | `sandbox` | The runtime section is kind `pod`.                           |
| `share_file`, `read_result`, `read_input`       | `nylorun-files`        | In our harness, over the Runtime's file store              | `harness` | Always (`read_input` without a sandbox).                     |
| `update_plan`                                   | `nylorun-plan`         | In our harness: the plan becomes `plan.updated` events     | `harness` | Declared. The root agent only.                               |
| `ask`, `request_connection`                     | `nylorun-interactions` | In our harness: the turn waits for whoever started it      | `harness` | Declared. The root agent only.                               |
| `load_skill`, `read_skill_resource`             |                        | In our harness                                             | `harness` | The agent has skills.                                        |
| `tool_search`, `tool_call`                      |                        | In our harness                                             | `harness` | The session's MCP tools are [deferred](mcp.md#deferred-tools). |

`memory`, `triggers` and `schedule_wake` (`nylorun-memory`,
`nylorun-triggers`, `runtime.selfWake`) are not in this release: a publish
that uses them is refused with `400 builtin_unavailable`. See
[Agent memory](../run/memory.md) and [Triggers](../run/triggers.md).

The sandbox tools reach only the hosts the runtime section's
`network.allowedHosts` names, within the Tenant's ceiling. A skill's scripts
run with them, and read the secrets the agent gives the skill. Files the agent
makes are on [Files](../run/files.md).

A tool name is unique: a turn fails with `agent.build-failed`, naming the
tool, when one of the agent's subagents takes the name of a tool our harness
adds in that session. See [Names](agent.md#names). A
[custom harness](harness.md) offers its own tools.

## Agents used as tools

A subagent is offered to the model as a tool named after it, with its
`description` and the input `{ task }`. It runs with a fresh context, in the
same sandbox, and its answer is the tool's result. A flow is a subagent too:
the Runtime runs it in a session of its own, linked to the call. See
[Subagents](subagents.md) and [Flows](flows.md).

## Tools with code of your own

`tool({ name, input, run })` with `.tools()` runs your code in process, so it
runs only in the local engine (`@nylorun/harness/run`). `client.agents.publish`
refuses an agent that has one before it sends anything: "runs your code, but
the Runtime runs agents from their manifests alone. Serve it from a remote MCP
server".

## Every call

Each call goes through the Runtime's Tool Gate. The Tenant's
[tool policy](../run/tool-policy.md) allows, holds for a person (`ask`) or
refuses each call; which calls wait for a person is never part of the tool,
and `approval` on a tool or server is refused at publish.

Each call ends in one `tool.completed` event, and a row in
`session.toolCalls()`, with its `kind` (`mcp`, `sandbox`, `harness` or
`runtime`), the tool's own name, and for an MCP tool its `server`. A call of a
skill or of a plugin's part carries `skill` and `plugin`. See
[Events](../run/events.md).

## Next step

- [MCP](mcp.md): Declare remote MCP servers on the agent.
- [Tool policy](../run/tool-policy.md): Hold or refuse tool calls for every agent.
