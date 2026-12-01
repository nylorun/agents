---
"@nylorun/core": patch
"@nylorun/runtime": patch
"@nylorun/harness": patch
---

The Runtime lists its own tools as the `nylorun` server in a turn's MCP facts (`turn.start.mcp` and the `session.mcp` answer), for each agent of the tree that declares the Runtime's plugins: `memory` when the session's Agent has a memory, and `triggers` for the root agent when the version declares them, with the definitions our engine offers and the plugins' text. A harness calls one as an MCP tool, `{kind: "mcp", server: "nylorun", tool}`, and core serves it as it journals the intent, policed and recorded as the `runtime` operation of the same name; a `nylorun` tool the facts don't list for the call's agent is `tool.unknown`. So any harness that speaks the Harness API gets the Agent's memory and triggers with no code of its own; the example harness (`examples/harness-minimal`) now offers them.

`@nylorun/core/engine` adds `runtimeServerFacts`, `runtimeOperationOf`, `isRuntimeServerTarget` and `withRuntimeServerFacts`. Our harness keeps the names, order, targets and effect names of these tools, so what the model reads and every effect's request hash are unchanged, and takes their definitions from the facts when the Runtime lists them. No message or schema of Harness API 5 changes.
