---
"@nylorun/core": minor
"nylorun": minor
---

An agent folder's vendored plugins (`plugins/<name>/`) are read as the Agent Plugins 1.0.0 specification says, by checks `@nylorun/core/define` now exports (`checkAgentPluginManifest`, `checkAgentPluginMcp`, `checkAgentPluginMcpServer`, `isAgentPluginName`), which the SDK's `.plugin()` applies too.

- **Refused** (`plugin_invalid`, an error): a `plugin.json` without `"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"` or with another one, an invalid `name`, a field of the wrong type or an invalid `author`. A plugin without `$schema` was read as 1.0.0 before; add the line.
- **Read**: servers from the plugin's root `mcp.json` only, which needs `"$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"`. Claude Code's `.mcp.json` is no longer read. `streamable-http` servers load; `sse` servers load with a deprecation warning (`plugin_mcp_sse_deprecated`).
- **Skipped with a warning**, the rest of the plugin loading: an `mcp.json` without that `$schema` or not valid (`plugin_mcp_invalid`: the plugin has no servers), a server that is not valid or that the Runtime does not run, such as `stdio`, `ws` or Claude Code's `"type": "http"`, whose warning says to write `streamable-http` (`plugin_mcp_server_skipped`), and a skill that does not conform to Agent Skills (`plugin_skill_skipped`). These were folder errors before.
- **Sent as written**: a plugin's URL and headers. `${NAME}` or `Bearer ${NAME}` in a plugin's header no longer derives a secret slot (`plugin_mcp_header_literal` warns); give a plugin's server its slot with `credential` in `AGENT.md`'s `mcpServers` block. The folder's own `mcp.json` keeps its `${NAME}` slots.
- **Ignored**: an unknown `plugin.json` field and a non-object `extensions` (warnings), and each extension namespace (a note). A plugin's hooks, commands, `.claude-plugin/`, `settings.json` and `.lsp.json` are files of the package like any other: kept with the source and mounted with the plugin, with the same note.
