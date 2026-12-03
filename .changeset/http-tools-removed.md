---
"@nylorun/core": minor
"@nylorun/agents": minor
"@nylorun/runtime": minor
"nylorun": minor
"@nylorun/admin": patch
---

HTTP tools are removed. An agent reaches an API through a remote MCP server that serves it as tools (`.mcp({ orders: { type: "streamable-http", url } })`, or `mcp.json` in an agent folder), or through a skill that calls it from the sandbox. No protocol changes.

- `http()` is gone from `@nylorun/agents` and `@nylorun/core/define`, with `isHttpTarget` and the `HttpTarget` and `HttpToolOptions` types. A flow's `.loop({ verify })` takes a verifier agent only.
- `PUT /v1/agent-manifests/{name}` refuses a new version with an HTTP tool, a flow's HTTP stage or a Loop's HTTP verifier, an embedded agent's included, with `400 http_tools_removed`: `HTTP tools are no longer supported: serve tool '<name>' from a remote MCP server, instead of the HTTP tool of agent '<agent>'. See MIGRATION.md.` A dry run lists it among its `errors`, and `agentManifests.save` refuses it before sending. `httpToolRefusal` and `httpToolsOf` in `@nylorun/core/define` say the same.
- In an agent folder, `tools/<name>.json` is the error `http_tool_removed`, and so is a `flow.json` stage or Loop `verify` naming one (`{ "tool": "<name>" }`). `folderOfManifest` and `nylorun export --folder` write no tool files and note each HTTP tool they leave out. `nylorun init --example` writes an MCP server and a trigger, and `nylorun migrate v8` names an HTTP tool as something to fix before `apply`.
- A version saved before still reads: the manifest schemas still parse `tools[].http`, a flow tool's `http` and a Loop's `verify.http`. The section gaps no longer check an HTTP tool's `credential`.
- The Runtime limit `httpToolTimeoutMs` is still accepted and returned, and no longer used.

To migrate, serve each tool from a Streamable HTTP MCP server and declare the server instead of the tool: the model knows it as `<server>__<tool>`, a tool policy rule names it by `server` and `tool`, and the Agent's vault credential for the server's URL is sent as for any MCP server. A flow's HTTP stage becomes an agent stage whose agent has that MCP server; a Loop's HTTP verifier becomes a verifier agent.
