---
"@nylorun/core": minor
"@nylorun/harness": minor
"@nylorun/runtime": minor
---

Programmatic tool calling (Host feature `programmatic-tools`): an agent that declares `programmaticTools` (`engine:` in `AGENT.md`, `harness` in an agent plugin's `runtime.json`, `harness.engine` in agent manifest v8, `runtime.harness` in v9) may call its MCP tools from the code a `bash` command runs on a computer: `from nylo import tools` in Python, `require("nylo")` in Node, or `tools call <name> '<json>'`. Each call is journaled as an effect nested in the command's (`<effectId>/c<n>`), under the same tool policy and Tool Gate, and the program gets the tool's whole result. A call the policy would hold for a person fails in the program with `tool.needs_approval`, so the model can make it directly. `tool.started` and `tool.completed` name the command's call as `caller` (`{kind: "code", callId}`); AG-UI sends no result for them. The model reads the engine block `programmatic_tools@1`.

The computer agent 1.1 serves the tools bridge (`tools: true` and `seen` on `POST /v1/exec` and attach, `calls` on a running answer, `POST /v1/exec/{id}/calls/{seq}`) and ships the clients in its image. Operators set each command's limits in the Host's tuning: `engine.programTools.calls` (200) and `engine.programTools.concurrentCalls` (8). The schema revisions are agent manifest v8.11 and v9.4, harness manifest v1.11, and the agent folder's `agent-md.9` and `agent-plugin-runtime.1`.
