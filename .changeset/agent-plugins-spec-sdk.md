---
"@nylorun/agents": minor
---

`.plugin(path)` and a `harness.manifest.json`'s `plugins` read an Agent Plugin as the Agent Plugins 1.0.0 specification says, by the checks the agent folder compiler applies (`checkAgentPluginManifest` and `checkAgentPluginMcp` of `@nylorun/core/define`), so a plugin folds the same way in TypeScript and in a folder.

- **Refused** (`PluginError`): a `plugin.json` without `"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"` (code `plugin.schema-missing`; it was read as 1.0.0 before) or with another one (`plugin.schema-unsupported`), an invalid `name` (`plugin.name-invalid`), or a field of the wrong type (`plugin.manifest-invalid`).
- **No longer refused**: a `stdio` server in a plugin's `mcp.json` is skipped with a warning instead of throwing `plugin.mcp-stdio`, and so are an invalid server, `ws` and Claude Code's `"type": "http"` (the warning says to write `streamable-http`), all `plugin.mcp-server-skipped`. `sse` loads with a `plugin.mcp-sse-deprecated` warning. A `harness.manifest.json`'s own `mcp.json` still throws for `stdio` (`harness.mcp-stdio`).
- **Disabled with a warning**: an `mcp.json` without `"$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"` leaves the plugin without servers (`plugin.mcp-invalid`); it was read as 1.0.0 before. A plugin's headers are sent as written; one holding `${…}` warns (`plugin.mcp-header-literal`).
- Skipped messages read `MCP server '<name>' is skipped: <reason>`. `loadMcpServers` no longer takes `schemaOptional`.
