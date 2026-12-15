# The Runtime's six plugins

One folder per plugin. Each is a plain Agent Plugins 1.0.0 package that ships with the Runtime:
`plugin.json`, `mcp.json` naming the server `nylorun`, and a `skills/` folder where the plugin brings
one. These folders are not read at run time. `core/scripts/build-plugins.mjs` folds each one's
description, skills and file hash into `core/src/plugins/bundle.generated.ts`; the tools, what a
plugin requires and the words the model reads are code, in `core/src/plugins/builtins.ts`.
`pluginOf` (`core/src/plugins/index.ts`) joins the two, and that is what the compiler, the engine's
projection, the harness and the Runtime read.

## Folders

- `nylorun-memory/`: the agent's memory under `/memories`; the `memory` skill. Its tool is `memory`.
- `nylorun-triggers/`: follow-ups and routines the agent sets up itself; the `triggers` skill. Its
  tool is `triggers`.
- `nylorun-plan/`: the plan for a task, as steps with states. Its tool is `update_plan`.
- `nylorun-interactions/`: the two ways to reach the person. Its tools are `ask` and
  `request_connection`.
- `nylorun-files/`: the session's files: inputs, the files shared with the person, and results too
  large to show; the `files` skill. Its tools are `share_file`, `read_result` and `read_input`. A
  core plugin: every agent has it, declared or not (`nylorun-artifacts`, its old name, is
  accepted and ignored).
- `nylorun-sandbox/`: the Linux sandbox. Its tools are `bash`, `read`, `write`, `edit`, `grep` and
  `glob`. A core plugin for an agent with a sandbox.

The Runtime refuses a new agent version that declares `nylorun-memory` or `nylorun-triggers`
(`builtin_unavailable`, `removedBuiltinRefusal` in `core/src/definition/sections.ts`): both are
not in this release.

[Plugins](../docs/reference/plugins.md) follows how a declaration in an agent folder becomes a tool
the harness runs, and has a section per plugin.

## Rules

- Each folder holds only an Agent Plugins 1.0.0 package: `plugin.json` and `mcp.json` with their
  `$schema`, and `skills/<name>/SKILL.md`. A tool, a requirement or an instruction section is added
  in `PLUGIN_BUILTINS` (`core/src/plugins/builtins.ts`), not here.
- The six names and their order are fixed in `PLUGIN_NAMES` (`core/src/plugins/index.ts`) and
  repeated as `ORDER` in `core/scripts/build-plugins.mjs`; `PLUGIN_BUILTINS` is keyed by the same
  names. A seventh plugin needs all three, and a folder here.
- `bundle.generated.ts` must match these folders, and `node core/scripts/build-plugins.mjs --check`
  fails when it does not.
- The bundle's `filesSha256` is over every file of a folder, as `relative path\n`, bytes, `\n`
  (`core/scripts/build-plugins.mjs`). A plugin's `sha256` hashes that with its built-ins
  (`pluginOf`), so editing a file here or its entry in `builtins.ts` changes the hash a manifest
  records for it (`enginePlugins`, `core/src/folder/v3.ts`).
- Every `mcp.json` names the server `nylorun` at `https://runtime.nylorun/mcp/nylorun`. That is the
  package's declaration for other hosts: the Runtime lists the same server in a turn's MCP facts
  and answers its calls itself (`runtimeServerFacts`, `core/src/engine/runtime-server.ts`), and no
  route serves that URL.
- `nylorun-sandbox` is the only plugin that requires a computer (`requires: ["computer"]` in
  `builtins.ts`).
- No plugin here ships an agent, a flow or a task: what they add is tools, the text that goes with
  them, their skills, and the harness settings the compiler derives from the declaration
  (`v3Declarations`, `core/src/folder/v3.ts`).

## Verification

- Run: `node core/scripts/build-plugins.mjs --check` (the bundle against these folders)
- Run: `npm run check --workspace @nylorun/core` (the package that reads the bundle)
