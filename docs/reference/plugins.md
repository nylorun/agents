# Plugins

How the Runtime's own six plugins travel from an agent's declaration to the tools the harness
runs, from the code. It is for contributors and harness authors; to use plugins in an agent, read
[The Runtime's plugins](../build/agent-manifests.md#the-runtimes-plugins) and
[Plugins](../build/plugins.md).

The Runtime has two plugin mechanisms, and a compiled manifest records them in different places:

| | The Runtime's plugins | Agent Plugins |
| --- | --- | --- |
| Declared | `plugins:` in `AGENT.md` (`agent-folder/3` and `4`), or a Runtime plugin entry under `plugins:` in an agent plugin folder (agent manifest v9) | a package vendored under the folder's `plugins/<name>/`, or `.plugin(directory)` in the SDK |
| Read by | `pluginOf` (`core/src/plugins/index.ts`): the generated bundle joined with `PLUGIN_BUILTINS` | `foldPlugins` (`core/src/folder/plugins.ts`) for a folder, `loadPlugin` (`sdks/agents/src/plugins/load.ts`) for the SDK |
| Adds | engine features and loop settings, the Runtime's instruction sections, tools the model reads as `nylorun__<tool>`, two skills | skills, MCP servers, and the package's own files mounted read-only |
| Recorded in | `harness.engine.plugins` | `harness.skills` and `harness.mcpServers` (labelled with the plugin), `harness.plugins` |

The two meet only in names: a folder's own MCP server may not be named `nylorun` and its own skill
may not take a declared plugin's skill name (`server_reserved`, `skill_reserved`,
`core/src/folder/compile.ts`).

## Declared in the agent

An `agent-folder/3` or `4` folder names the plugins it wants under `plugins:` in `AGENT.md`, and an
older format that sets it is refused (`v3_key`). `v3Declarations` (`core/src/folder/v3.ts`) checks
the list before anything is compiled:

- each name is one of the six (`plugin_unknown`, with a suggestion), and none twice;
- a plugin whose `requires` holds `computer` is refused when the runtime has none
  (`plugin_needs_computer`);
- a subagent's plugins are a subset of its parent's (`plugin_subset`);
- `mcpServers.nylorun.tools` turns the declared plugins' tools off one by one, or all with `"*"`,
  and a tool of no declared plugin is `tool_unknown`;
- the keys the plugins replace are refused (`v3_refused`): `memory`, `loop.plan`,
  `loop.connections`, `loop.ask`, and `engine.sandbox`, `engine.artifacts`, `engine.triggers` and
  `engine.instructions`.

The same function turns the plugins' tools that are on into the harness's own settings, as
`agent-folder/2` declared them: `update_plan` into `loop.plan`, `ask` into `loop.ask`,
`request_connection` into `loop.connections`, `memory` into `memory.access: "read_write"` and
`triggers` into `engine.triggers` (each for the root only), the sandbox tools into
`engine.sandbox`, and the artifact tools into `engine.artifacts` (`save` only with a computer).

An agent plugin folder, and an agent manifest v9 saved through the API, lists Runtime plugins
beside vendored ones under `plugins:`, as a name or with the tools it leaves on
(`nylorun-sandbox: { tools: [read, grep] }`). `lowerManifestV9` (`core/src/definition/agent-plugin.ts`)
reads them with `v3Declarations` too, so a v9 manifest lowers to the agent manifest v8 an
`agent-folder/3` folder would compile to.

`nylorun-memory` and `nylorun-triggers` compile, but they are not in this release: the Runtime
refuses a new version that uses them, and starts no turn on an older one
(`builtin_unavailable`, `removedBuiltinRefusal` in `core/src/definition/sections.ts`).

## Built into a bundle

Each plugin is a folder in the repository's [`plugins/`](../../plugins/README.md), a plain Agent
Plugins 1.0.0 package: `plugin.json`, `mcp.json` and `skills/`. `core/scripts/build-plugins.mjs`
walks them in its `ORDER`, the same as `PLUGIN_NAMES`, and writes
`core/src/plugins/bundle.generated.ts` with each one's description, its skills (name, description,
body and text) and `filesSha256`, a SHA-256 over every file as `relative path\n`, bytes, `\n`.
With `--check` it fails instead of writing when the bundle is stale.

What no other host would run is code: `PLUGIN_BUILTINS` (`core/src/plugins/builtins.ts`) gives each
plugin its tools with the effect that runs them, what it `requires`, and its instruction sections.
`pluginOf` joins the bundle entry with it, and its `sha256` hashes `filesSha256` with the
canonical built-ins, so a change to a plugin's words or tools makes a new agent version, as a change
to its folder does.

## Written into the manifest

`enginePlugins` (`core/src/folder/v3.ts`) records each declared plugin as `{ name, tools, sha256 }`,
plus `hosts` for `nylorun-sandbox` when the runtime allows any, and the compiler puts the list in
`harness.engine.plugins`. `tools` holds the plugin's tools left on. The hash says which version of
the plugin the manifest was compiled with.

## Projected for the model

`engineProjection` (`core/src/engine/projection.ts`) takes `pluginProjection` when
`agent.engine.plugins` is present. It offers the same tools as without plugins, with the same
effects, when the feature is on and the plugin's tool is on, and:

- names each tool `nylorun__<tool>` for the model (`runtimeToolName`) and keeps its own name as
  `effectName`, so a call is recorded as `memory`, not `nylorun__memory`
  (`harness/src/run/durable.ts`), and the record, the tool policy and approvals name it so;
- writes one text for the Runtime's tools, headed `RUNTIME_SERVER_HEADING` (`# Server nylorun`),
  with the declared plugins' sections in `PLUGIN_NAMES` order, the sandbox's filled with the
  working directory, the tools and the network sentence;
- adds the plugins' skills to the catalog after the folder's own.

## Listed as the `nylorun` server

The Runtime lists its own tools in a turn's MCP facts (`turn.start.mcp`) as a server named
`nylorun`, one per agent of the turn's tree that declares the Runtime's plugins and is served one of
its tools (`runtimeServerFacts`, `core/src/engine/runtime-server.ts`; called from
`runtime/server/src/harness-api/start.ts`). It lists, from the same definitions the projection uses:

- `memory`, when the session's Agent has a memory: its writes for a root agent with read-write
  access, `view` otherwise;
- `triggers`, for the root agent when the version declares them;
- `update_plan`, `ask` and `request_connection`, for the root agent when the version's loop turns
  them on, and only in a turn whose first segment started on a Runtime that serves them, so a turn
  never changes a call's target.

A harness calls one as an MCP tool, `{kind: "mcp", server: "nylorun", tool}`, and the Runtime
answers it in the transaction that journals it, as the `runtime` operation of the same name; a
`nylorun` tool it did not list for that agent and turn is `tool.unknown`
(`runtime/server/src/harness-api/record.ts`). See the
[Harness API](harness-api.md) for the wire.

## Run by the harness

Our harness builds each agent's tools with `engineToolsFor` (`harness/src/tools/engine-tools.ts`),
a thin wrapper over `engineProjection`, from the manifest the turn started with: memory with its
access, and the plan, connections, triggers and ask for the root only
(`harness/src/api/run.ts`). `withRuntimeServerFacts` then gives each tool the turn's `nylorun`
server lists the definition from the facts, so the Runtime decides what the model reads of its own
tools, and moves `update_plan`, `ask` and `request_connection` from our engine to the Runtime
(`{kind: "runtime", operation}`) when the facts list them. Otherwise the target each tool keeps is:

- `{kind: "runtime", operation: "memory" | "triggers"}` for `memory` and `triggers`
  (`core/src/engine/tools.ts`), served by the Runtime;
- `{kind: "harness"}` for the file tools, and for `update_plan`, `ask` and
  `request_connection` in a turn that started before the Runtime served them;
- `{kind: "sandbox"}` for the sandbox tools.

A plugin's skills are read from the bundle: `load_skill` looks a name up in the declared plugins'
skills when the folder has no skill of that name (`pluginSkill`, `harness/src/tools/skills.ts`).

## What the six contain

Six plugins, fourteen tools, three skills, thirteen instruction sections, from
`core/src/plugins/builtins.ts` and the folders in `plugins/`. No plugin ships an agent, a flow or a
task.

| Plugin | Tools (effect) | Skill | Instructions | Requires |
| --- | --- | --- | --- | --- |
| `nylorun-memory` (not in this release) | `memory` (runtime) | `memory` | `memory`, `memory.view` | none |
| `nylorun-triggers` (not in this release) | `triggers` (runtime) | `triggers` | `triggers` | none |
| `nylorun-plan` | `update_plan` (harness) | none | `update_plan` | none |
| `nylorun-interactions` | `ask`, `request_connection` (harness) | none | `_`, `ask`, `request_connection` | none |
| `nylorun-files` | `share_file`, `read_result`, `read_input` (harness) | `files` | `_`, `share_file`, `read_result`, `read_input`, `inputs` | none |
| `nylorun-sandbox` | `bash`, `read`, `write`, `edit`, `grep`, `glob` (sandbox) | none | `_` | `computer` |

The effect is the one `PLUGIN_BUILTINS` names; in a turn whose `nylorun` server lists them, the
Runtime serves `update_plan`, `ask` and `request_connection` (above).

- **`nylorun-plan`**: the agent's plan as a list of steps with states. `update_plan` records it as a
  `plan.updated` event, whole, never a diff; callers see it over A2A's
  [`progress/v1`](../a2a/progress/v1.md). Root only.
- **`nylorun-interactions`**: `ask` puts a question to whoever started the turn and pauses it;
  `request_connection` asks them to connect an app. Both are interactions of kind `response`
  ([interactions/v1](../a2a/interactions/v1.md)). Its sections are one text: the heading
  `## Asking`, then each tool's. Root only.
- **`nylorun-files`** (core, on for every agent): `share_file` hands the person files from the
  sandbox (`paths`) or text it wrote (`content`, `name`), each an output of the session; sharing a
  path again adds a version. `read_result` reads a stored tool result or file back, a page at a
  time; `read_input` reads an input, offered only without a computer (with one, the inputs are at
  `/workspace/inputs`, and the `inputs` section says so). Its `files` skill says how to share.
  The name `nylorun-artifacts` is accepted and ignored.
- **`nylorun-sandbox`**: an isolated Linux sandbox with a persistent working directory. Its section
  fills `{workspace}`, `{tools}` and `{network}`, the last from the `hosts` the manifest records. It
  is the only plugin that requires a computer.
- **`nylorun-memory`** and **`nylorun-triggers`**: the agent's memory under `/memories`, and the
  triggers it sets up itself. They compile, and the Runtime refuses them (above).

## Agent Plugins from other authors

An Agent Plugin is a package with a `plugin.json` (Agent Plugins 1.0.0), optionally `mcp.json`,
`skills/<name>/SKILL.md` and any other files. A folder folds the packages under its `plugins/` with
`foldPlugins`; the SDK reads one with `loadPlugin` for `.plugin()`. Both check it with
`checkAgentPluginManifest` and `checkAgentPluginMcp` (`@nylorun/core/define`): only `plugin.json`
can refuse a package, and a part Nylorun cannot run is skipped with a warning. Its skills and remote
servers join the agent's, labelled `{ name, version? }`. A package holding files beyond those parts
carries them all by hash on its `harness.plugins` entry, and the harness mounts them read-only at
`/plugins/<name>@<hash>/` (`core/src/utils/definition-files.ts`). A package's `agents/*.md` are
such files, not subagents. [Plugins](../build/plugins.md) has the details and the diagnostics.

## What the code does not show

- **`https://runtime.nylorun/mcp/nylorun` is not served.** Every `mcp.json` in `plugins/` names it,
  as the package's declaration for other hosts. The Runtime lists the `nylorun` server in the
  turn's MCP facts and answers its calls through the Harness API instead.
- **No check compares a manifest's plugin `sha256` with the current bundle at run time.** The
  contract checks the format; a version compiled against an older plugin still runs with the
  Runtime's current definitions.
