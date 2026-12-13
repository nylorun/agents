# The Runtime's plugins as data

The six plugins that ship with the Runtime, as data and the constants around it. `index.ts` holds
the server name, the tool prefix, the six names in their order, and the helpers that map a tool to
its plugin and its model name. `bundle.generated.ts` holds what the plugins' folders in the
repository's `plugins/` say: each one's description, skills and file hash, copied by
`core/scripts/build-plugins.mjs`. `builtins.ts` holds what the Runtime itself brings to each: its
tools with the effect that runs each call, what it requires, and its instruction sections.

## Interface

- `RUNTIME_SERVER` (`index.ts`): `"nylorun"`, the one server name the plugins' tools appear under.
- `RUNTIME_TOOL_PREFIX` (`index.ts`): `` `${RUNTIME_SERVER}__` ``, which a plugin's tool is named
  with in front of the model.
- `PLUGIN_NAMES` (`index.ts`): the six names, in the order their words reach the model.
- `PluginName`, `PluginToolEffect`, `RuntimePlugin` (`index.ts`): the name union, an effect
  (`"runtime"`, `"harness"` or `"sandbox"`), and one plugin as `pluginOf` answers it.
- `isPluginName` (`index.ts`): whether a value is one of the six.
- `pluginOf`, `pluginTools` (`index.ts`): one plugin, its bundle entry joined with its built-ins,
  and the tools it brings.
- `pluginOfTool` (`index.ts`): the plugin a bare tool name belongs to.
- `runtimeToolName`, `runtimeToolOf` (`index.ts`): `memory` to `nylorun__memory`, and back for a
  plugin's tool.
- `pluginSkills`, `pluginSkill` (`index.ts`): the declared plugins' skills, and one by name.
- `DeclaredPlugin`, `declaredTools` (`index.ts`): what a manifest records for a plugin, and the
  tools left on across a list of them.
- `PLUGIN_BUILTINS`, `PluginBuiltins` (`builtins.ts`): each plugin's tools, requirements and
  instruction sections.
- `PLUGIN_BUNDLE` (`bundle.generated.ts`): each plugin's description, skills and `filesSha256`,
  keyed by name.

## Rules

- `PLUGIN_NAMES` order is the order the model reads: the projection writes the plugins' instruction
  sections in it, under the heading `RUNTIME_SERVER_HEADING`, and adds their skills to the catalog
  in it (`pluginProjection`, `core/src/engine/projection.ts`).
- `bundle.generated.ts` is generated and says so at its head: never edit it by hand, run
  `node core/scripts/build-plugins.mjs`. Its `ORDER` is the same list as `PLUGIN_NAMES`.
- A plugin's `sha256` is the SHA-256 of its `filesSha256` and its canonical built-ins
  (`pluginOf`), so a change to its words or tools makes a new agent version as a change to its
  folder does.
- `runtimeToolOf` returns a tool only when one of the six plugins has it (`index.ts`), so a model
  name that is not a plugin's tool is not mapped.
- An instruction section is keyed `_` (when any tool is on), `<tool>` (when that tool is on), or
  `memory.view` (memory the agent may read but not change); the sandbox's fills `{workspace}` (its working directory),
  `{tools}` and `{network}` from the turn (`builtins.ts`).
- `nylorun` is reserved as a server name: a folder's own `mcp.json` in an `agent-folder/3` or later
  folder may not use it (`server_reserved`, `core/src/folder/compile.ts`).

## Side effects

None found. The folder reads the generated bundle it imports and does no I/O.

## Verification

- Run: `npm test --workspace @nylorun/core` (`core/test/runtime-plugins.test.ts` covers this
  folder)
- Run: `node core/scripts/build-plugins.mjs --check`
