# Reading Agent Plugins in the SDK

An Agent Plugins 1.0.0 package is a folder with a `plugin.json`, optionally `mcp.json`,
`skills/<name>/SKILL.md` and any other files its author ships. `load.ts` reads one into a
`LoadedPlugin`, and `plugin.ts` turns that into a part for `.plugin()`, so a plugin's skills, MCP
servers and files join the agent being built. The package is checked as Agent Plugins 1.0.0 says by
`checkAgentPluginManifest` and `checkAgentPluginMcp` from `@nylorun/core/define`, which the agent
folder compiler applies too.

## Interface

- `loadPlugin(directory)` (`load.ts`): reads a package into a `LoadedPlugin`; only an invalid
  `plugin.json`, or a stdio server, throws a `PluginError`.
- `loadMcpServers` (`load.ts`): reads a package's `mcp.json` into MCP servers, skipping the ones it
  cannot run.
- `PluginError` (`load.ts`): the error a package that cannot be read throws, with its `code` and
  `diagnostics`.
- `LoadedPlugin`, `PluginDiagnostic` (`load.ts`): a read package (its `skills`, `mcpServers`,
  `files` and `diagnostics`), and one thing noted or skipped on the way.
- `plugin(directory)` (`plugin.ts`): reads a package and returns its part, warning on each skipped
  part.
- `partFromPlugin(loaded)` (`plugin.ts`): the part a read package adds.
- `PluginPart` (`plugin.ts`): that part: its skills, MCP servers and skill files, the plugin with
  its `files` when it is mounted, and the `diagnostics`.
- `loadPlugin`, `loadMcpServers`, `PluginError` and the two types are re-exported from the SDK's
  entry (`../index.ts`); `.plugin()` is on the builder in `../builder.ts`.

## Rules

- `plugin.json` must be a file inside the package root (`plugin.manifest-missing`) and valid JSON
  (`plugin.manifest-invalid`) (`load.ts`, `loadPlugin`).
- An error `checkAgentPluginManifest` reports refuses the package as `plugin.<code>`, such as a
  missing or other `$schema` or an invalid `name`; its warnings and notes become diagnostics
  (`load.ts`, `loadPlugin`).
- A `stdio` MCP server throws `plugin.mcp-stdio`; another server it cannot use is skipped with a
  warning (`load.ts`, `loadMcpServers`).
- A package with files beyond its `plugin.json`, `mcp.json` and `skills/` carries all its files,
  by hash, and is mounted whole; its `agents/*.md` are such files, never subagents (`load.ts`,
  `carried`, `pluginFiles`).
- `.env`, `.env.*`, `*.pem` and `*.key` files are never carried (`load.ts`, `isSecretShaped`).
- Each skill and server carries the plugin's label, `{ name, version? }` (`plugin.ts`,
  `partFromPlugin`).
- A skipped part becomes a `NylorunPluginWarning` on the process, not a thrown error (`plugin.ts`).

## Side effects

- Reads the package's files from disk, following a symlink only when it resolves inside the package
  root (`load.ts`, `realInside`).
- Emits a process warning for each diagnostic of severity `warning` (`plugin.ts`).

## Verification

- Run: `npm test --workspace @nylorun/agents`
