# Programmatic tool calling

An agent that calls many tools, loops over their results, or filters and joins them can do that
work in code. With programmatic tool calling on, a program the agent runs with `bash` calls the
agent's MCP tools directly, and only what the program prints comes back to the model. Large
results stay out of the conversation, and a task of fifty calls is one step instead of fifty.

```python
# python3 refunds.py
from nylo import tools

charges = tools.billing.list_charges(customer="cus_123", status="disputed")
for charge in charges["data"]:
    tools.call("billing__refund", {"charge": charge["id"]})
print(f"refunded {len(charges['data'])} charges")
```

Each call goes through the agent's harness like a call the model makes. The
[tool policy](../run/tool-policy.md), the server's credentials, the Tool Gate's limits and the
session's events all apply. Nothing new is exposed to the program: it reaches the agent's own MCP
tools, and nothing else.

## Turn it on

Programmatic tool calling needs a computer (an agent of kind `pod` on Agent Substrate) and the
`bash` tool. Declare it once for the agent:

| Format | Key |
| --- | --- |
| Agent folder (`AGENT.md`) | `engine: { programmaticTools: true }` |
| Agent plugin folder (`runtime.json`) | `harness: { programmaticTools: true }` |
| Agent manifest v8 | `harness.engine.programmaticTools: true` |
| Agent manifest v9 | `runtime.harness.programmaticTools: true` |

The Host serves it when `/health` lists the feature `programmatic-tools`. The agent's model then
reads a short text (the engine block `programmatic_tools@1`) on how to call tools from code and
when to. Without a computer, or without `bash`, the setting changes nothing.

## Call tools from code

A command the agent runs gets the clients on its paths:

| Language | Call |
| --- | --- |
| Python | `from nylo import tools`, then `tools.call("<tool name>", {...})` or `tools.<server>.<tool>(**input)`. Raises `ToolError` (`code`, `message`). Calls block; use threads to run several at once. |
| JavaScript (Node) | `const { tools } = require("nylo")`, then `await tools.call(name, input)` or `await tools.<server>.<tool>(input)`. Rejects with a `ToolError`. Use `Promise.all` to run several at once. |
| Shell | `tools call <tool name> '<json>'` prints the output as JSON; `-` reads the input from stdin. Exits 1 with the error on stderr. |

A tool's name is the one the model knows it by (`<server>__<tool>`). A tool's output that is
text holding JSON comes back parsed. Each client reads `NYLO_TOOLS_URL` and `NYLO_TOOLS_TOKEN`,
which only the command the harness started, and the processes it starts, get.

## What a call can fail with

| Code | Why |
| --- | --- |
| `tool.unknown` | The agent has no MCP tool by that name. |
| `tool.invalid-arguments` | The input does not match the tool's `inputSchema`. |
| `tool.needs_approval` | The tool policy asks a person about this call. A program can't wait for a person: make the call directly, and the policy holds it as usual. |
| `tool.denied` | The tool policy denies it. |
| `tool.call_limit` | The command made more calls than the operator allows. |
| `command_ended` | The command ended before the call was answered. |
| `tools.unavailable` | The command can't call tools: the agent doesn't declare it, or its computer started on an older computer agent. |

Any other code is the tool's or the Tool Gate's, as for a call the model makes.

## In the session's events

Each call from code is a tool call of its own: a `tool.started` and a `tool.completed`, with
`caller: {kind: "code", callId}` naming the `bash` call whose program made it. Its `callId` is
that call's, followed by `/c<n>`. The model sees only the `bash` call's result; AG-UI clients get
no result of their own for calls from code. See [Events](../run/events.md#tool-payloads).

## Limits

The operator sets how many calls one command may make (`engine.programTools.calls`, 200) and how
many run at once (`engine.programTools.concurrentCalls`, 8) in the Host's tuning. Each result is
held to the Tool Gate's `toolAnswerBytes`, as any tool result. A command's calls end with the
command: a call can't outlive it, and a harness that restarts while a program runs loses the
command, as it loses any running command.
