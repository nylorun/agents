# Agent manifests

Write an agent as a folder of Markdown and JSON, check it offline, and publish it with nylorun apply.

```sh
npx nylorun init agents/support
npx nylorun check agents/support
npx nylorun apply agents/support
npx nylorun chat support --message "Why was I charged twice in March?"
```

<!-- doc-test: folder support AGENT.md -->
```markdown title="agents/support/AGENT.md"
---
name: support
description: Answers billing questions in two sentences or fewer.
---
You answer questions about invoices and refunds. If a question is not about
billing, say so and stop.
```

An agent manifest is the definition of an [agent](../run/agents.md): what runs
inside the agent loop (instructions, MCP servers, skills, plugins, subagents)
and what the Runtime provides around it (a sandbox or none, network, secret
slots). You write it as a folder: `AGENT.md` with its name, description and
instructions, and optional JSON files. `nylorun check` compiles the folder
offline into the manifest the Runtime runs. `nylorun apply` sends the folder to
the Runtime, which compiles it again with the same compiler, publishes the
agent's next version, and keeps the files byte for byte as that version's
source. `nylorun chat` opens a session on the latest version. Sessions run the
published manifest, never the files.

A manifest can also be built in TypeScript with the [Agent builder](agent.md),
or written as [one JSON document](#agent-manifest-json). Publishing, versions
and pinning are on [Agents](../run/agents.md).

## The loop

| Step    | Command                                                                       | Does                                                                                                                                                                                  |
| ------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Write   | `nylorun init <path> [--description <text>] [--example]`                      | Writes `<path>/AGENT.md` with its frontmatter and a line of instructions. The agent is named after the path's last segment.                                                          |
| Check   | `nylorun check [<dir>...] [--fix] [--explain] [--json]`                       | Compiles each folder with the Runtime's compiler and prints every problem by file, line and column. Reads no Runtime. See [Fix](#fix), [Explain](#explain) and [In CI](#in-ci).    |
| Publish | `nylorun apply [<dir>...] [--dry-run] [--if-match <n>] [--watch [--save]]`    | Checks each folder, plans the publish on the Runtime, then publishes the next version under `If-Match`. `--dry-run` prints the plan and the compiled manifest and publishes nothing. |
| Talk    | `nylorun chat <agent>[@<n>] [--session <id>] [--message <text>]`                  | Opens a session on the agent (its latest version, or version `n`), sends a message, and prints the reply as it comes.                                                       |

`init <path>` names the agent after the path's last segment: `init agents/hello`
writes `agents/hello/AGENT.md` for the agent `hello`. `--example` also writes
`mcp.json` (an MCP server with a `Bearer ${ORDERS_MCP_TOKEN}` header) and a
`README.md` that explains it. The first run in a project, the nearest
directory with `.git`, also writes `.gitattributes` (`* text=auto eol=lf`),
adds `.nylorun/credentials.json` to `.gitignore`, and maps the folder's JSON
files to their [schemas](#editor-schemas) in `.vscode/settings.json`, each only
when it is missing:

```text
$ npx nylorun init agents/hello --example
Wrote agents/hello/: AGENT.md, mcp.json, README.md.
Wrote .gitattributes (* text=auto eol=lf), so a Windows checkout keeps LF line endings.
Added .nylorun/credentials.json to .gitignore.
Mapped the agent folder files to their JSON Schemas in .vscode/settings.json.
Next: nylorun check agents/hello, then nylorun apply agents/hello to publish it, then nylorun chat hello.
```

`check` and `apply` take a folder that holds `AGENT.md`, or a folder of such
folders: `npx nylorun check agents/` checks each subfolder with an `AGENT.md`.
`check` exits 1 when a folder does not compile. `apply` checks every folder
before it sends anything, so one broken folder stops the whole apply. The
example compiles, with a slot derived for its credential:

```text
$ npx nylorun check agents/hello
agents/hello/mcp.json:7:26 info: A bearer slot ORDERS_MCP_TOKEN is derived for https://orders.example.com/mcp
agents/hello/README.md note: Kept with the source; not part of the agent
agents/hello: ok, agent manifest hello (3 files, agent-folder/1)
```

`orders.example.com` does not answer: replace the example server with your
own, or delete `mcp.json`, before you talk to the agent.

`apply --watch` checks and plans again on each change to the folders, and to
the files their `runtime.json` [extends](#extends), until interrupted. With
`--save` it also publishes each change. A plan prints a change to the
instructions as a text diff, in `-` and `+` lines.

`chat <agent>` opens a new session, or the one `--session <id>` names, which is
created with that id when it does not exist, so one session can carry across
runs. Each session owns its sandbox. A session keeps the version it opened on: after an `apply`, open a new session to
run the new version.

An agent whose MCP server needs a credential gets it from the session's
secrets. Open the session, write the slot's value there, then talk to the agent
in that session:

```sh
npx nylorun apply agents/triage
npx nylorun sessions create --agent triage --id triage
printf %s "$GITHUB_TOKEN" | npx nylorun sessions secrets put triage GITHUB_TOKEN
npx nylorun chat triage --session triage --message "Triage acme/api#42"
```

A session's secrets take the slots of the agent version its sandbox runs, with
each slot's type and URL. See [Sandboxes](../run/sandboxes.md) and
[Secrets and credentials](../run/credentials.md).

The commands act on the project's local Tenant, or on the Runtime that
`NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY` name. See [CLI](../run/cli.md).

## Layout

```text
support/
├── AGENT.md              required: frontmatter, and the instructions as its body
├── instructions/*.md     more instructions, after the body
├── environment.json      the agent's computer: image, network, setup, keys (agent plugins)
├── runtime.json          the runtime section (agent-folder/1 to 4)
├── mcp.json              remote MCP servers, in Agent Plugins syntax
├── skills/<name>/        one Agent Skill per folder, with its SKILL.md
├── files/**              files copied under /workspace on a pod's new disk
├── schemas/*.json        JSON Schemas that files name by path
├── *.schema.json         JSON Schemas, such as output.schema.json
├── agents/<id>.md        a subagent (agent-folder/4)
├── agents/<id>/          a subagent as a folder (agent-folder/3 and older)
├── flow.json             makes the folder a flow
├── plugins/<name>/       a vendored Agent Plugin
├── plugin.json           makes the folder an agent plugin (agent manifest v9)
├── .nyloignore           what packing leaves out
└── anything else         kept with the source, not compiled (README.md, docs/)
```

Only `AGENT.md` is required. The directory gives a file its kind, and the file
name its name: `skills/open-pr/` is the skill `open-pr`, and `agents/billing.md`
the subagent `billing`. Prose is Markdown with YAML frontmatter; everything
structured is JSON.

Not in this release:

* `tools/<name>.json`, an HTTP tool, is an error (`http_tool_removed`). Serve
  the tool from a remote MCP server and declare it in [`mcp.json`](#mcpjson).
  See [Tools](tools.md).
* `triggers/<id>.md`, the `memory` key and `runtime.json`'s `triggers` and
  `selfWake` still compile, and the publish is refused with
  `400 builtin_unavailable`. See [Triggers](../run/triggers.md) and
  [Agent memory](../run/memory.md).

## Formats

A folder's `format` in `AGENT.md` says how it declares the Runtime's features
and its subagents. Every format compiles to the same agent manifest v8.

| Format                     | Runtime features                                                                                         | Subagents                         |
| -------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `agent-folder/1` (default) | All of them, whether the agent uses them or not.                                                         | Folders, `agents/<id>/`           |
| `agent-folder/2`           | Only those `engine:` declares. See [Engine features](#engine-features).                                  | Folders                           |
| `agent-folder/3`           | The Runtime's plugins `plugins:` names. See [The Runtime's plugins](#the-runtimes-plugins).              | Folders                           |
| `agent-folder/4`           | The Runtime's plugins, as in `agent-folder/3`.                                                           | Files, `agents/<id>.md`. See [Subagent files](#subagent-files). |
| Agent plugin (`agent-plugin/1`) | The Runtime's plugins, listed with the vendored plugins under `plugins:`. Compiles to agent manifest v9. | Files, as in `agent-folder/4`. See [Agent plugin folders](#agent-plugin-folders). |

`format` takes `agent-folder/1` to `agent-folder/4`, or `1` to `4`. An agent
plugin folder names no `format`: its `environment.json`, or a root
`plugin.json`, makes it one.
`nylorun migrate folder <dir> --to 2|3|4|plugin` moves a folder to a later
format in place; see [Convert](#convert).

## AGENT.md

<!-- doc-test: folder triage AGENT.md -->
```markdown title="triage/AGENT.md"
---
name: triage
description: Reads a GitHub issue and proposes a label and a priority.
outputSchema: ./output.schema.json
mcpServers:
  github:
    tools: { "*": { enabled: false }, issue_read: { enabled: true } }
---
Triage the GitHub issue the user names as owner/repo#number. Read it, and its
comments, with the github tools (github__issue_read).

Answer with one label (bug, feature, question or docs), a priority from p0
(urgent) to p3, and one sentence on why. Change nothing on GitHub.
```

| Key                        | Type                                                                                                                                                                                                                           | Default                       | Manifest field                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- | ------------------------------------------------ |
| `name`                     | Required. 1 to 64 letters, digits, `.`, `_` and `-`, starting with a letter or digit.                                                                                                                                        |                               | `name`                                           |
| `description`              | Required. A non-empty string, at most the Tenant's `manifestDescriptionChars` (1024 by default), checked at publish.                                                                                                         |                               | `description`                                    |
| `format`                   | `agent-folder/1` to `agent-folder/4`, or `1` to `4`. See [Formats](#formats).                                                                                                                                                | `agent-folder/1`              |                                                  |
| `harness`                  | A harness id: a lowercase letter, then 1 to 62 lowercase letters, digits and `-`. Any harness other than `nylorun` needs a `runtime.json` of kind `pod` with an `image`. See [Harness](harness.md).                           | `nylorun`                     | `harness.id`                                     |
| `inputSchema`              | A flow's input: a path to a [JSON Schema file](#schema-files), or the schema inline. A flow only; elsewhere it is `input_schema_refused`. See [Flows](#flows).                                                                | None                          | `harness.inputSchema`                            |
| `outputSchema`             | A path to a [JSON Schema file](#schema-files), or the schema inline.                                                                                                                                                         | None                          | `harness.outputSchema`                           |
| `mcpServers`               | This agent's settings for each server of `mcp.json`. See [This agent's settings](#this-agents-settings).                                                                                                                    | None                          | `harness.mcpServers.<server>.deferred`, `.tools` |
| `skills`                   | This agent's settings for each skill of `skills/`: the `secrets` its scripts read. See [skills/](#skills). In a subagent file, the list of the library's skills it gets.                                                     | None                          | `harness.skills.<name>.secrets`                  |
| `tools`, `disallowedTools` | `agent-folder/4`: the only library tools this agent gets, and the ones it doesn't, by name. See [Subagent files](#subagent-files).                                                                                          | Every library tool it can use | `harness.engine.plugins`, `harness.tools`        |
| `flow`                     | `agent-folder/4`, a subagent file: the flow file that drives it, such as `./research.flow.json`.                                                                                                                             | None                          | The subagent's `kind: "workflow"`                |
| `engine`                   | `agent-folder/2`: the engine features the agent gets. `agent-folder/3` and `4`: only `outputs` and `toolSearch`. See [Engine features](#engine-features).                                                                   | None                          | `harness.engine`                                 |
| `plugins`                  | `agent-folder/3` and `4`: the Runtime's plugins the agent uses, by name. See [The Runtime's plugins](#the-runtimes-plugins).                                                                                                | None                          | `harness.engine.plugins`                         |
| `model`                    | The model the agent runs on, as `<provider>/<model>`, such as `anthropic/claude-sonnet-4-5`, at most 200 characters. Any other shape is `value_invalid`. See [The agent's model](#the-agents-model).                         | The Tenant's model            | `harness.model`                                  |
| `effort`                   | How hard the model reasons: `low`, `medium`, `high`, `xhigh` or `max`. A subagent with none takes its agent's on the same model. See [Reasoning effort](../run/models.md#reasoning-effort). | The operator's default (`medium`) | `harness.effort`                                 |
| `roles`                    | A map from a role's name (a lowercase letter, then up to 31 lowercase letters, digits and `-`) to a model, `<provider>/<model>`. See [The agent's model](#the-agents-model).                                               | None                          | `harness.roles`                                  |
| `loop`                     | The harness's own settings, passed to it with each turn. See [Loop settings](#loop-settings).                                                                                                                                | None                          | `harness.loop`                                   |
| `metadata`                 | A map of your own.                                                                                                                                                                                                             | None                          | `metadata`                                       |
| `memory`                   | Not in this release: it compiles under `agent-folder/1` and `2`, and the publish is refused (`400 builtin_unavailable`). `agent-folder/3` and later refuse it (`v3_refused`).                                                  | Off                           | `harness.memory`                                 |

The manifest is published under `name`. Over HTTP, `name` must equal the name
in the path. The folder's own name does not matter.

The body is the first instruction. `instructions/*.md` follow, one instruction
per file, in natural order: `2-style.md` before `10-tone.md`. Leading and
trailing blank lines are trimmed and nothing else is changed. An empty file
adds no instruction, and an agent with no instruction at all is an
`instructions_empty` warning. `instructions/` holds Markdown files only, with
no subfolders. See [Instructions](instructions.md). A flow's `AGENT.md` has
frontmatter only: see [Flows](#flows).

### The agent's model

`model` names the model a new session on the version runs on. The Runtime
gives such a session the model as its own when the provider is connected and
its catalog lists the model; otherwise the Tenant's model applies, and nothing
fails. A subagent runs on the root agent's model unless it names its own:
`model` in a subagent's `AGENT.md` or `agents/<name>.md` runs that subagent's
calls on it (Host feature `subagent-model`), through the same checks. When the
Runtime can't use it, the subagent runs on the agent's model, and its
`subagent.started` event says why. A session's own model or role changes the
agent's model, never a subagent's own. Claude Code's `inherit` is the same as
leaving `model` out.

`roles` names a model per role. A session opened with a `role`
(`createSession({ agent, role })`) runs on that role's model; a role the
version does not declare is `400 unknown_role`. It needs the Host feature
`model-roles`. See [Models](../run/models.md).

### Loop settings

`loop` holds the harness's own settings. The `nylorun` harness reads these;
another key is a `loop_key` warning. A custom harness reads its own.

| `loop` key    | Default | Does                                                                                                                                                                                                                        |
| ------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compaction`  | None    | `{ threshold, keepTokens, roles }`, positive whole numbers of tokens. The harness compacts the history before a model call past `threshold` (or the model's window, if lower), and keeps the last `keepTokens` word for word. `roles.<role>` sets both for sessions opened with that role. |
| `plan`        | `false` | `agent-folder/1` and `2`: gives the root agent `update_plan`. Later formats declare `nylorun-plan` instead.                                                                                                                  |
| `connections` | `false` | `agent-folder/1` and `2`: gives the root agent `request_connection`. Later formats declare `nylorun-interactions`.                                                                                                           |
| `ask`         | `false` | `agent-folder/1` and `2`: gives the root agent `ask`. Later formats declare `nylorun-interactions`.                                                                                                                         |

`agent-folder/3` and later refuse `loop.plan`, `loop.connections` and
`loop.ask` (`v3_refused`) and keep `loop.compaction`.

### Engine features

<!-- doc-test: folder analyst AGENT.md -->
```markdown title="analyst/AGENT.md"
---
name: analyst
description: Analyses the files the person sends and writes a report.
format: agent-folder/2
engine:
  sandbox: [bash, read, write, edit, grep, glob]
  artifacts: { read: true, save: false }
  outputs: true
  toolSearch: false
---
Analyse the files in /workspace and write a short report.
```

<!-- doc-test: folder analyst runtime.json -->
```json title="analyst/runtime.json"
{ "kind": "pod", "network": { "allowedHosts": [] } }
```

The `nylorun` harness adds tools and text of its own to an agent. Under
`agent-folder/1`, the default, it adds them whether or not the agent asks: with
a sandbox (`runtime.json` of kind `pod`), the six sandbox tools; and, past a
share of the model's context window, the agent's MCP tools behind
`tool_search`. Under `format: agent-folder/2`, an agent gets only what it
declares, and a feature that is off adds no tool and no text. In every format,
the file tools are always on: `share_file`, `read_result`, and `read_input`
without a sandbox (the core plugin `nylorun-files`; see [Files](../run/files.md)).

| Feature              | Declared by                                                                                  | Adds                                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Shell and file tools | `engine.sandbox`: any of `bash`, `read`, `write`, `edit`, `grep`, `glob`. Needs a sandbox.   | Those tools and the sandbox text.                                                                   |
| Tool search          | `engine.toolSearch`                                                                          | `tool_search` and `tool_call` when the agent's MCP tool schemas pass the deferral threshold.        |
| Tools from code      | `engine.programmaticTools`. Needs a computer and `bash`; allowed in every format.             | Commands may call the agent's MCP tools from code, and the `programmatic_tools` text. See [Programmatic tool calling](programmatic-tools.md). |
| Plan, connections    | `loop.plan`, `loop.connections`, `loop.ask`                                                  | `update_plan`, `request_connection`, `ask`, and their text. See [Loop settings](#loop-settings).    |
| Skills               | `skills/`                                                                                    | `load_skill`, `read_skill_resource`, and the skills catalog.                                        |

What turns off with a feature:

* Without `toolSearch`, MCP tools are never deferred automatically; a server's
  own `deferred` still applies. A session whose inline MCP tools pass the
  threshold records an `engine.diagnostic` event (`mcp_tools_inline`).
* A sandbox with no `engine.sandbox` has no shell or file tools, and `check`
  warns (`sandbox_undeclared`). `sandbox` without a sandbox is an error.
* `engine.artifacts` and `engine.outputs` are read and ignored since protocol 22.

Each feature's text is a named, versioned block, such as `sandbox@1`. The
compiled manifest lists the blocks the agent gets in `harness.engine.blocks`,
with each one's SHA-256, so a release that changes a block's text shows as a
change to the manifest. `engine.instructions.<block>` replaces a block's
wording with a Markdown file under `engine/`, such as
`instructions: { sandbox: engine/sandbox.md }`; the tools stay the engine's.

A [subagent](#subagents) declares its own `engine:`, a subset of its parent's
(`engine_subset`); without one it gets no engine tools.

`engine.triggers` and `runtime.selfWake` are not in this release: the publish
is refused (`400 builtin_unavailable`).

### The Runtime's plugins

<!-- doc-test: folder reporter AGENT.md -->
```markdown title="reporter/AGENT.md"
---
name: reporter
description: Analyses the files the person sends and writes a report.
format: agent-folder/4
plugins: [nylorun-plan, nylorun-sandbox]
mcpServers:
  nylorun:
    tools: { write: { enabled: false } }
engine: { toolSearch: false }
---
Analyse the files in /workspace/inputs and share a short report. Keep your plan
with nylorun__update_plan.
```

<!-- doc-test: folder reporter runtime.json -->
```json title="reporter/runtime.json"
{ "kind": "pod", "network": { "allowedHosts": [] } }
```

Under `agent-folder/3` and `4`, an agent declares the Runtime's features as
the Runtime's own plugins, by name, under `plugins:`. Each is an Agent Plugin
that ships with the Runtime: it has no version of its own and follows the
Runtime the agent runs on. A plugin the folder doesn't name adds nothing, except
the core plugins, which every agent gets: `nylorun-files`, and `nylorun-sandbox`
when the agent has a sandbox and its folder predates plugins.

| Plugin                 | Tools                                                             | Stands for in `agent-folder/2`  |
| ---------------------- | ----------------------------------------------------------------- | ------------------------------- |
| `nylorun-sandbox`      | `bash`, `read`, `write`, `edit`, `grep`, `glob`. Needs a sandbox. | `engine.sandbox`                |
| `nylorun-files`        | `share_file`, `read_result`, `read_input` (without a sandbox), and the `files` skill. Always on. | (none: always on)               |
| `nylorun-plan`         | `update_plan`                                                     | `loop.plan`                     |
| `nylorun-interactions` | `ask`, `request_connection`                                       | `loop.ask`, `loop.connections`  |
| `nylorun-memory`       | Not in this release: the publish is refused (`builtin_unavailable`). | `memory`                     |
| `nylorun-triggers`     | Not in this release: the publish is refused (`builtin_unavailable`). | `engine.triggers`            |

The model reads each of these tools as a tool of the server `nylorun`:
`nylorun__bash`, `nylorun__update_plan`, `nylorun__ask`. The Runtime's text for
them comes under one heading, with a section for each plugin that has a tool
on. A [tool policy](../run/tool-policy.md) rule, an approval and the session's
log name each tool by its own name (`bash`, `update_plan`), not
`nylorun__bash`; a message's `removeTools` takes the name the model reads,
such as `nylorun__ask`.

`mcpServers.nylorun.tools.<tool>: { enabled: false }` turns one tool off, and
`"*"` turns off every declared plugin's tool; a tool of a plugin the folder
doesn't declare is `tool_unknown`. `nylorun-sandbox` without a sandbox is
`plugin_needs_computer`, and a name that is not one of the Runtime's plugins
is `plugin_unknown`.

`ask` puts a question to whoever started the turn and pauses it until they
answer. Over [A2A](../a2a/interactions/v1.md), the task goes to
`INPUT_REQUIRED` with a `response` interaction whose metadata says
`kind: "question"`. `update_plan` records the plan as a `plan.updated` event,
which A2A callers see under [`progress/v1`](../a2a/progress/v1.md). Both are
offered to the root agent only.

An `agent-folder/3` or `4` folder may not use the keys the plugins replace:
`memory`, `loop.plan`, `loop.connections`, `loop.ask`, `runtime.selfWake`, and
`engine.sandbox`, `engine.artifacts`, `engine.triggers` and
`engine.instructions` (`v3_refused`). `engine:` keeps `toolSearch`
(`outputs` is read and ignored). `nylorun-artifacts`, the plugin's old name, is
accepted and ignored. The folder's own MCP server may not be named `nylorun`
(`server_reserved`), and its own skill may not take a plugin's skill name
(`skill_reserved`). `plugins:` in an older format is `v3_key`.

### Explain

`nylorun check <dir> --explain` prints each feature the agent and its
subagents get, on or off, what declares it, and the tools and text blocks it
adds:

```text
$ npx nylorun check reporter --explain
reporter: ok, agent manifest reporter (2 files, agent-folder/4)
  reporter: declares the Runtime's plugins (agent-folder/3)
    on  skills (skills/ and the plugins' skills): tools load_skill; text skills@1
    on  sandbox (nylorun-sandbox): tools nylorun__bash, nylorun__read, nylorun__edit, nylorun__grep, nylorun__glob
    on  artifacts.save (nylorun-files): tools nylorun__share_file
    off outputs (engine.outputs)
    on  artifacts.read (nylorun-files): tools nylorun__read_result
    off selfWake (nylorun-triggers)
    off triggers (nylorun-triggers)
    off memory (nylorun-memory)
    on  plan (nylorun-plan): tools nylorun__update_plan
    off connections (nylorun-interactions)
    off toolSearch (engine.toolSearch): the agent has no MCP servers
```

`--json` includes it as `explain`. `previewTurn(manifest)` in
`@nylorun/agents` returns, offline and from the engine's own code, the system
text and the tool list of a turn's first model call, for the agent and each
subagent:

<!-- doc-test: typescript -->
```ts
import { checkFolder, packFolder, previewTurn } from "@nylorun/agents";

const { manifest } = await checkFolder(await packFolder("agents/reporter"));
if (manifest) {
  const { system, tools, blocks } = previewTurn(manifest);
  console.log(system, tools.map((tool) => tool.name), blocks);
}
```

MCP tools appear in the preview only when you pass the servers' listings as
`mcpFacts`, since a server lists them when a session starts.

### Frontmatter

Frontmatter sits between two `---` lines at the top of the file. It is YAML
1.2 with the core schema: no anchors, aliases, tags or merge keys, and a key
written twice is an error. Quote a value that starts with `*` or `&`. An
unknown key is an error that names the closest known key, and `check --fix`
renames it when exactly one is close.

Write `AGENT.md` and every other file as UTF-8. A byte order mark is ignored.
A file with CRLF line ends is read as LF, with a `crlf` note that
`check --fix` resolves; the `.gitattributes` that `nylorun init` writes
(`* text=auto eol=lf`) keeps a Windows checkout LF.

## runtime.json

<!-- doc-test: folder triage runtime.json -->
```json title="triage/runtime.json"
{
  "kind": "none",
  "secrets": {
    "GITHUB_TOKEN": {
      "type": "bearer",
      "url": "https://api.githubcopilot.com/mcp/",
      "required": true,
      "description": "A GitHub token that may read issues, for GitHub's MCP server"
    }
  }
}
```

`runtime.json` is the manifest's runtime section: what the Runtime provides
around the agent loop. It also takes `$schema` (see
[Editor schemas](#editor-schemas)) and [`extends`](#extends), which the
compiler leaves out of the manifest.

| Field                  | Meaning                                                                                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`                 | Required. `pod`: a sandbox, a pod on the Tenant's Kubernetes cluster with its own `/workspace` volume. `none`: no sandbox. `virtual` is refused (`virtual_sandbox_removed`).                                                              |
| `image`                | Pods: the workload image, best by digest. Default the Tenant's, else `python:3.13-slim`.                                                                                                                                                  |
| `resources`            | `{ cpus, memory }`, such as `{ "cpus": 2, "memory": "2GiB" }`, at most the Tenant's limits.                                                                                                                                              |
| `storage`              | Pods: the volume's size, default `5GiB`.                                                                                                                                                                                                   |
| `network.allowedHosts` | Hosts the sandbox may reach, within the Tenant's network limit. No egress without it. Pods also take `*.example.com` patterns. Private networks, loopback, the host and cloud metadata endpoints are always blocked.                     |
| `lifecycle`            | `idle`: how long the sandbox may sit unused before it is paused, over the Tenant's `limits.idle`. `deleteAfter` is ignored, with a publish warning: retention is the Tenant's `lifecycle.deleteAfter`.                                    |
| `setup`                | Pods: `{ command, cwd?, timeout? }` commands run with `/bin/sh -c` when the sandbox's disk is made or reset, before any turn. `cwd` defaults to `/workspace`, `timeout` to `10m`, at most the Tenant's `setupCommandMs`. They get the session's vault variables as stand-ins, and each run is a [`sandbox.setup_completed`](../run/events.md#sandbox-payloads) event. |
| `files`                | Pods: files copied in when the disk is made or reset, before `setup`: `{ path, files }` (files by hash, as [`files/`](#files) makes). `path` is `/workspace` or below. A session's file is refused (protocol 23). |
| `env`                  | Pods: plain environment variables (at most 100 entries, values up to 8192 bytes, no `NYLORUN_` prefix) passed to setup and sandbox commands; secrets of the same name take precedence.                                                 |
| `limits`               | `artifacts` (`fileBytes`, `totalBytes`), `skills` (`totalBytes`) and `disk` (`versionBytes`, `versionEntries`): lower than the Tenant's limits for this agent. See [Runtime limits](../run/limits.md).                                 |
| `secrets`              | The [secret slots](#secret-slots) the agent needs: each one's name, type, binding, whether it is `required`, and a `description`. Never a value.                                                                                         |
| `triggers`, `selfWake` | Not in this release: the publish is refused (`400 builtin_unavailable`).                                                                                                                                                                   |

Without `runtime.json`, the agent has no sandbox (kind `none`). A folder
without one that still needs a runtime section, for a
[derived slot](#secret-slots) or `files/`, compiles with `{ "kind": "none" }`
plus those. Each session owns its sandbox; its subagents and flow steps run on
it, and need the same sandbox settings while they run at once. See
[Sandboxes](../run/sandboxes.md).

Every sandbox is a pod, locally too: a local Tenant needs a Kubernetes
cluster (`npx nylorun local sandbox enable`, once per Tenant). Until then a
session on a `pod` agent is refused, and the message says what to run.

### extends

```json title="agents/analyst/runtime.json"
{
  "$schema": "https://docs.nylorun.com/schemas/agent-folder/v1/runtime.3.json",
  "extends": "../../platform/pod.runtime.json",
  "resources": { "memory": "4GiB" }
}
```

```json title="platform/pod.runtime.json"
{
  "kind": "pod",
  "image": "python:3.13-slim",
  "resources": { "cpus": 2, "memory": "2GiB" },
  "network": { "allowedHosts": ["pypi.org", "files.pythonhosted.org"] }
}
```

`extends` names a shared runtime file outside the folder, by a path from the
folder. `nylorun check`, `nylorun apply` and `packFolder` merge it under the
folder's file: the folder's keys win, objects merge, and arrays replace. The
folder above runs on a pod with 2 CPUs and `4GiB`. They send the merged
`runtime.json`, and record the files it came from in `.nylorun/origin.json`,
which is uploaded with the folder, so each published version holds everything
it was compiled from. A missing file or a cycle is a `FolderError`.

The Runtime refuses an unresolved `extends` (`not_supported`: "resolve extends
before uploading"), so a client that uploads a folder itself merges it first.

## mcp.json

<!-- doc-test: folder triage mcp.json -->
```json title="triage/mcp.json"
{
  "mcpServers": {
    "github": {
      "type": "streamable-http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        "Authorization": "Bearer ${GITHUB_TOKEN}",
        "X-MCP-Toolsets": "issues",
        "X-MCP-Readonly": "true"
      }
    }
  }
}
```

`mcp.json` holds remote MCP servers in
[Agent Plugins](https://agent-plugins.org/plugin-authors/mcp-servers) syntax,
keyed by name. It takes `mcpServers` and an optional `$schema`: ours or
Agent Plugins' `https://agent-plugins.org/schemas/1.0.0/mcp.schema.json` (see
[Editor schemas](#editor-schemas)).

| Server key | Value                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------- |
| `type`     | Required. `streamable-http`, or `sse` (MCP's deprecated HTTP+SSE transport).                |
| `url`      | Required. The server's URL.                                                                  |
| `headers`  | A map of header names to strings. See [Credentials](#credentials).                          |

A server's name is 1 to 64 letters, digits, `_` and `-`. The Runtime runs
remote servers only, so a server with no `type`, or of type `stdio` or `ws`, is
refused (`mcp_type`). Claude Code's `"type": "http"` is refused with the fix:
write `"streamable-http"`. The model reads a server's tools as
`<server>__<tool>`. See [MCP](mcp.md).

### Credentials

`${NAME}` in a header names the secret slot the server authenticates with. It
is never read from your environment. The header leaves the manifest, and the
server gets `credential: "NAME"`:

| Header                                      | In the manifest                       | Slot                                                              |
| ------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------- |
| `"Authorization": "Bearer ${GITHUB_TOKEN}"` | removed; `credential: "GITHUB_TOKEN"` | `bearer`, for the server's URL                                    |
| `"X-Api-Key": "${ACME_KEY}"`                | removed; `credential: "ACME_KEY"`     | `headers`, for the server's URL, described as setting `X-Api-Key` |
| `"X-MCP-Readonly": "true"`                  | kept as written                       | none                                                              |

Refused:

* `Bearer ${NAME}` in a header other than `Authorization`.
* `${NAME}` inside a longer value, other than `Bearer ${NAME}`.
* A default, `${NAME:-dev}`: a secret has none.
* `${…}` in `url`.
* Two credentials on one server.
* A name outside 1 to 64 letters, digits, `.`, `_` and `-`.

A header without `${…}` is published as written, in the manifest and in the
source, where anyone with `agents:read` can read it. Name a token as `${NAME}`
and write its value to the session's secrets instead. A literal value in an
`Authorization`, `X-Api-Key`, `Api-Key`, `Cookie` or `*-Token` header, or a
token-shaped string (`ghp_`, `github_pat_`, `sk-`, `xox…-`, a JWT) in any
header, is a `secret_literal` warning. It warns and never refuses.

### This agent's settings

How this agent uses a server is in `AGENT.md`, under `mcpServers`, keyed by the
server's name in `mcp.json`:

| Key          | Value                                                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `deferred`   | `true` or `false` defers every tool of the server, or none. See [Deferred tools](mcp.md#deferred-tools).                                     |
| `tools`      | Settings per tool, keyed by the server's own tool names, `"*"` for the rest: `enabled` and `deferred`. See [Per-tool settings](mcp.md#per-tool-settings). |
| `credential` | A plugin's server only: the secret slot it authenticates with. A server in `mcp.json` names its credential in a header instead. See [Plugins](#plugins). |

A name that `mcp.json` does not declare is `server_unknown`. Which calls wait
for a person is the Tenant's [tool policy](../run/tool-policy.md), which names
an MCP tool by its server and its own name,
`{ "server": "github", "tool": "issue_read" }`. `approval` in a tool's settings
is an `approval_removed` error:

```text
agents/orders/AGENT.md:7:20 error: approval is not set in an agent folder: tool approvals are the Tenant's tool policy, decided at the Tool Gate for every agent. To have a person approve a call, add a rule with "effect": "ask" for the tool to the Tenant's tool policy (nylorun tenant tool-policy put <file>, or PUT /v1/tenant/tool-policy)
```

## skills/

```text
skills/open-pr/
├── SKILL.md
└── scripts/open.sh
```

Each `skills/<name>/` is an [Agent Skill](skills.md), hashed and mounted as
any skill is. Its `SKILL.md` frontmatter takes the Agent Skills keys only:

| Key                                                     | Value                                                                                        |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `name`                                                  | Required. 1 to 64 lowercase letters, digits and single hyphens, equal to the folder's name.  |
| `description`                                           | Required. At most 1024 characters.                                                           |
| `disable-model-invocation`                              | `true` keeps the skill from the model until a person starts it. See [Skills](skills.md#skills-only-a-person-starts). |
| `license`, `compatibility`, `metadata`, `allowed-tools` | Optional. Not part of the manifest.                                                          |

Which secret slots a skill's scripts read is this agent's choice, so it is in
`AGENT.md`, not `SKILL.md`:

<!-- doc-test: folder releaser AGENT.md -->
```markdown title="releaser/AGENT.md"
---
name: releaser
description: Opens release pull requests.
skills:
  open-pr: { secrets: [GH_TOKEN] }
---
Open a release pull request for the version the person names, with the open-pr skill.
```

<!-- doc-test: folder releaser skills/open-pr/SKILL.md -->
```markdown title="releaser/skills/open-pr/SKILL.md"
---
name: open-pr
description: Opens a pull request on GitHub with the gh CLI.
---
Run `scripts/open.sh <branch> <title>` from this skill's folder.
```

<!-- doc-test: folder releaser runtime.json -->
```json title="releaser/runtime.json"
{
  "kind": "pod",
  "secrets": {
    "GH_TOKEN": { "type": "environment_secret", "required": true, "allowedHosts": ["api.github.com"] }
  }
}
```

Each secret is an environment variable name, and must be an
`environment_secret` or `environment_variable` slot of `runtime.json`. Skills
need a sandbox: `runtime.json` of kind `pod`. `check` checks both
(`manifest_inconsistent`, at the field). See
[Secrets for a skill's scripts](skills.md#secrets-for-a-skills-scripts).

A `SKILL.md` with `secrets` is a `skill_secrets` error, fixable with
`check --fix`, which moves the list to `AGENT.md`'s `skills` block when
`AGENT.md` lists none for the skill, or lists them all:

```text
$ npx nylorun check agents/releaser
agents/releaser/skills/open-pr/SKILL.md:4:1 error: secrets is not an Agent Skills key: which secrets a skill gets is the agent's choice. Fix: move it to AGENT.md's skills block, as skills: { open-pr: { secrets: [...] } } (fixable with --fix)
agents/releaser: 1 error
```

When `AGENT.md` writes `skills` in flow style, such as `skills: {}`, `--fix`
leaves it and says to add the list by hand.

## files/

Each file under `files/` is copied to the same path under `/workspace` when a
sandbox's disk is made or reset: `files/data/orders.csv` lands at
`/workspace/data/orders.csv`. They become one `runtime.files` entry,
`{ "path": "/workspace", "files": { … } }`, by hash, after any `files` that
`runtime.json` lists. `files/` needs `runtime.json` of kind `pod`, and
`network` a sandbox; `check` refuses either otherwise (`runtime_kind`).

## Schema files

`inputSchema` and `outputSchema` in `AGENT.md` take a JSON Schema inline or a
path to a schema file. A schema file is any `.json` file under `schemas/`, or
a `*.schema.json` file outside the reserved directories. It holds one JSON
object.

<!-- doc-test: folder triage output.schema.json -->
```json title="triage/output.schema.json"
{
  "type": "object",
  "properties": {
    "label": { "enum": ["bug", "feature", "question", "docs"] },
    "priority": { "enum": ["p0", "p1", "p2", "p3"] },
    "why": { "type": "string" }
  },
  "required": ["label", "priority", "why"]
}
```

A path names a file from the folder's root, whichever file names it:
`./output.schema.json`, `output.schema.json` and `/output.schema.json` are the
same file. In `agent-folder/4`, a subagent file's `./triage.schema.json` is
beside the file, under `agents/`. A path with `..` is refused. The schema is
copied into the manifest; the file itself is kept with the source.

Every schema, inline or a file, is checked as JSON Schema 2020-12 at its line
and column (`json_schema_invalid`):

```text
agents/bad/AGENT.md:6:25 error: type "objekt" is not a JSON Schema type. Did you mean 'object'? The types are null, boolean, object, array, number, string and integer
```

It is also checked as the engine reads it each turn: `if` and `then`, `not`,
`dependentRequired`, `unevaluatedProperties`, and a `$ref` outside `$defs` are
refused. A keyword close to a known one, such as `proprties`, is a
`json_schema_keyword` warning that `check --fix` renames. A schema file's own
`$schema` is its dialect and stays.

## Editor schemas

Every JSON file of a folder may start with `$schema`, for an editor; the
compiler leaves it out of the manifest. Each kind of file has a JSON Schema
2020-12, built from what the compiler checks:

| File                                       | Schema                                                                                                                                                                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT.md` frontmatter                     | [`/schemas/agent-folder/v1/agent-md.9.json`](https://docs.nylorun.com/schemas/agent-folder/v1/agent-md.9.json)                                                                                                         |
| `runtime.json`                             | [`/schemas/agent-folder/v1/runtime.3.json`](https://docs.nylorun.com/schemas/agent-folder/v1/runtime.3.json), or [`/schemas/runtime-manifest/v1.3.json`](https://docs.nylorun.com/schemas/runtime-manifest/v1.3.json) |
| `mcp.json`                                 | [`/schemas/agent-folder/v1/mcp.json`](https://docs.nylorun.com/schemas/agent-folder/v1/mcp.json), or Agent Plugins' `mcp.schema.json`                                                                                  |
| `flow.json`                                | [`/schemas/agent-folder/v1/flow.json`](https://docs.nylorun.com/schemas/agent-folder/v1/flow.json)                                                                                                                     |
| An agent plugin's `AGENT.md` frontmatter   | [`/schemas/agent-folder/v1/agent-plugin-md.3.json`](https://docs.nylorun.com/schemas/agent-folder/v1/agent-plugin-md.3.json)                                                                                             |
| `environment.json`                         | [`/schemas/agent-folder/v1/environment.json`](https://docs.nylorun.com/schemas/agent-folder/v1/environment.json) |

A Markdown file takes no `$schema`: the frontmatter schemas are for an editor
that checks YAML frontmatter. A `$schema` that names another kind of file, or
a schema that is not one of these, is a `schema_url` warning, and the file is
read by its path either way. The schemas are also in `@nylorun/core`, as
`@nylorun/core/schemas/agent-folder-<kind>.json`.

`nylorun init agents/hello` maps `agents/**/runtime.json`,
`agents/**/flow.json` and `agents/**/mcp.json` (outside `plugins/`) to their
schemas in `.vscode/settings.json`.

## Secret slots

A `${NAME}` in an `mcp.json` header, and a plugin server's `credential` in
`AGENT.md`, name a secret slot bound to that server's URL. When `runtime.json`
does not declare the slot, the compiler derives one and reports it as `info`:

```json
{ "type": "bearer", "url": "https://api.githubcopilot.com/mcp/", "required": true }
```

A `${NAME}` alone in a header derives a `headers` slot instead. A slot that
`runtime.json` declares wins, and `check` checks it as the publish does: a
`bearer` or `headers` slot bound to the exact URL. A slot binds one URL, path
and query included, so one credential name on two URLs is `credential_urls`:
give each URL its own slot.

| `type`                 | Binding                                              |
| ---------------------- | ---------------------------------------------------- |
| `bearer`               | `url`, `via?`, `identity?`, `toolPrefix?`            |
| `headers`              | `url`, `via?`, `identity?`, `toolPrefix?`            |
| `environment_secret`   | `allowedHosts`, `inject?`                            |
| `environment_variable` | None                                                 |

A slot's value lives in the session's secrets, never in the manifest:
`npx nylorun sessions secrets put <session> <name>` (the value on standard
input), or `client.secrets.put(sessionId, name, { value })`, before or after
the session's first turn (see
[The loop](#the-loop)). See [Secrets and credentials](../run/credentials.md).

## Subagents

Each subagent is offered to the agent as the tool `<id>`, with the subagent's
description and the input `{ task }`, as [`.subagents(child)`](subagents.md)
offers one. It runs on the session's sandbox, with the agent's runtime, one
level deep. In `agent-folder/4` and agent plugin folders a subagent is a file;
before that, a folder.

### Subagent files

Under `format: agent-folder/4`, a subagent is one file, `agents/<id>.md`, as in
Claude Code and Cursor: frontmatter, and its instructions as the body. It is
named by its frontmatter `name`, whatever the file is called; the name is the
tool the model calls, so it takes letters, digits, `_` and `-`
(`name_invalid`). Two files of one name are `tool_twice`.

<!-- doc-test: folder support4 AGENT.md -->
```markdown title="support/AGENT.md"
---
name: support
description: Answers customer questions, and hands billing questions to billing.
format: agent-folder/4
---
Answer the customer's question. For a question about an invoice or a refund,
call billing with the question as the task, and pass on its answer.
```

<!-- doc-test: folder support4 agents/billing.md -->
```markdown title="support/agents/billing.md"
---
name: billing
description: Answers one question about invoices and refunds.
tools: []
---
Answer the billing question in the task in two sentences or fewer.
```

The model calls `billing` with `{ "task": "…" }`, and gets `billing`'s answer
as the tool's result. The manifest embeds `billing` in the tool, so one
publish holds both.

The root's `skills/`, `mcp.json`, `plugins/` and the Runtime's plugins it
declares are the manifest's **library**. A subagent file gets everything in it
that a subagent can use, and narrows it:

| Key               | Keeps                                                                                                                       |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `tools`           | Only these Runtime plugin tools, by name: `[read, grep, glob]`, or a comma-separated string. `tools: []` gives it none.      |
| `disallowedTools` | Everything but these.                                                                                                       |
| `skills`          | Only these skills, by name.                                                                                                 |
| `mcpServers`      | Only these servers, each with the settings [`AGENT.md` takes](#this-agents-settings). `mcpServers: {}` gives it none.        |

A subagent never inherits another subagent, the Runtime plugins only the root
uses (`nylorun-plan`, `nylorun-interactions`), a server with a credential, or a
skill the root gives secrets; naming one of the last two is
`credential_unsupported`. A name the library doesn't hold is
`library_unknown`, with a did-you-mean. The root narrows its own tools with
`tools` and `disallowedTools` too. `nylorun check <dir> --json` shows what each
subagent gets.

`flow: ./<id>.flow.json` drives a subagent with that [flow](#flows), whose
stages are the sibling files under `agents/`; its file has no body. Each file
under `agents/` is also a subagent of the root agent.

Files written for Claude Code or Cursor read here. A `model` of
`<provider>/<model>` is the subagent's own; `inherit` is dropped, and Claude
Code's `sonnet`, `opus` and `haiku` are noted (`host_key`) and ignored, so the
subagent runs on the agent's model. Their `color`,
`permissionMode`, `hooks`, `maxTurns`, `background`, `isolation`,
`initialPrompt`, `license` and other host keys, and `memory` as a string, are
noted (`host_key`) and ignored. Cursor's `readonly: true` reads as
`tools: [read, grep, glob]`. Claude Code's `Read`, `Grep`, `Glob`, `Write`,
`Edit` and `Bash` read as Nylorun's names (`tool_alias`). Claude Code's `effort`
is the subagent's own reasoning effort, as in `AGENT.md`.

A folder under `agents/` in `agent-folder/4` is `subagent_folder`, and an
`agents/<id>.md` in an older format is `subagent_file`.

### Subagent folders

Before `agent-folder/4`, each `agents/<id>/` beside `AGENT.md` is an agent
folder of its own, with only what that folder holds. `<id>` takes letters,
digits, `_` and `-`, up to 64 characters (`agent_name`). A subagent is an
agent folder without what belongs to the folder it is in:

| In a subagent                                                       | Refused as                                                                                                                                            |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime.json`, `triggers/`, `files/`                               | `nested_refused`: they are the outer folder's.                                                                                                        |
| `format`, `harness`, `memory` or `loop` in its `AGENT.md`           | `nested_refused`: it runs in the outer agent's harness. Under `agent-folder/2` it may declare `engine:`, a subset of the outer agent's. A subagent may name its own `model`. |
| `agents/` of its own                                                | `subagent_depth`: subagents nest one level deep.                                                                                                      |
| A credential on its MCP servers, or `secrets` on its skills         | `credential_unsupported`: only the outer agent's servers and skills get them.                                                                         |

A subagent folder with its own `flow.json` is a flow offered as a tool, and its
stages name the agents under its own `agents/`: see [A flow](#a-flow).

## Flows

`flow.json` makes a folder a [flow](flows.md) (`harness.kind: "workflow"`). A
flow runs in the Runtime only as a tool an agent calls: put the flow in a
subagent, `agents/<id>/flow.json` (or `agents/<id>.md` with
`flow: ./<id>.flow.json` in `agent-folder/4`). A folder with `flow.json` at its
root still compiles, and its publish is refused (`400 manifest_is_flow`).

`flow.json` holds one node, the flow's root. Each node has exactly one of
these keys, and an optional `id`:

| Node                                                | Runs                                                                 | Builder                 |
| --------------------------------------------------- | -------------------------------------------------------------------- | ----------------------- |
| `{ "agent": "<id>" }`                               | The agent `<id>` of the flow's `agents/`.                            | An agent stage          |
| `{ "chain": [ … ] }`                                | Each node in order, each one's output the next one's input.          | [Pipe](pipe.md)         |
| `{ "switch": { "cases": { … }, "default": … } }`    | The one case the previous stage's output names.                      | [Switch](switch.md)     |
| `{ "parallel": { "<key>": … } }`                    | Each named branch at once, on the same input.                        | [Parallel](parallel.md) |
| `{ "map": { "each": … } }`                          | The node once per item of the previous stage's output.               | [Map](map.md)           |
| `{ "loop": { "run": …, "verify": …, "max": <n> } }` | `run`, then `verify`, until it passes or `max` runs. `verify` is `{ "agent": "<id>" }`. | [Loop](loop.md) |

`{ "tool": "<name>" }`, an HTTP stage or verifier, is `http_tool_removed`: make
it an agent whose MCP server has the tool.

Every `flow.json` of a flow names its stages from the flow's one `agents/`, by
id. An `agents/<id>/` with its own `flow.json` inside a flow is a sub-flow over
the same agents, so it has no `agents/` of its own (`flow_namespace`), and a
sub-flow that runs itself is `flow_cycle`. An id with no agent is
`agent_unknown`, with a did-you-mean. An agent of the flow's `agents/` that no
`flow.json` names is an `agent_unused` warning, and is left out of the
manifest.

The flow's `AGENT.md` has frontmatter only (`flow_body`), and may set
`inputSchema`, the flow's input. A flow has no `instructions/`, `mcp.json`,
`skills/` or `plugins/` of its own, and its `AGENT.md` no `mcpServers`,
`skills` or `memory` (`flow_refused`): each of its agents has its own. Give the
flow a `description`: the calling agent's model reads it to decide when to call
it.

## Plugins

`plugins/<name>/` holds an [Agent Plugin](plugins.md) as its author published
it. The compiler folds it in as `.plugin()` does: its skills and its `mcp.json`
servers join the agent's, each labelled with the plugin's name and version,
and `harness.plugins` lists the plugin. A plugin holding files beyond those
parts is [mounted whole](plugins.md#its-own-files) in the sandbox.

```text
pr-bot/
├── AGENT.md
├── runtime.json
└── plugins/github/
    ├── plugin.json          the Agent Plugins $schema, name, version
    ├── mcp.json             the Agent Plugins MCP $schema, and its servers
    ├── skills/open-pr/SKILL.md
    └── hooks/hooks.json     not run: kept with the plugin
```

<!-- doc-test: folder pr-bot plugins/github/plugin.json -->
```json title="pr-bot/plugins/github/plugin.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "github",
  "version": "1.2.0",
  "description": "GitHub's MCP server and a skill that opens pull requests."
}
```

<!-- doc-test: folder pr-bot plugins/github/mcp.json -->
```json title="pr-bot/plugins/github/mcp.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "github": { "type": "streamable-http", "url": "https://api.githubcopilot.com/mcp/" }
  }
}
```

<!-- doc-test: folder pr-bot plugins/github/skills/open-pr/SKILL.md -->
```markdown title="pr-bot/plugins/github/skills/open-pr/SKILL.md"
---
name: open-pr
description: Opens a pull request for the current change.
---
Open a pull request with the github tools, titled after the change.
```

<!-- doc-test: folder pr-bot AGENT.md -->
```markdown title="pr-bot/AGENT.md"
---
name: pr-bot
description: Opens pull requests for the changes the person describes.
mcpServers:
  github: { credential: GITHUB_TOKEN }
---
Open a pull request for the change the person describes, with the open-pr skill.
```

<!-- doc-test: folder pr-bot runtime.json -->
```json title="pr-bot/runtime.json"
{ "kind": "pod", "network": { "allowedHosts": [] } }
```

```text
$ npx nylorun check pr-bot
pr-bot/AGENT.md:5:25 info: A bearer slot GITHUB_TOKEN is derived for https://api.githubcopilot.com/mcp/
pr-bot/plugins/github/hooks/ note: A file of the plugin's package, kept with the source and mounted with the plugin: Nylorun reads a plugin's plugin.json, mcp.json and skills/
pr-bot: ok, agent manifest pr-bot (6 files, agent-folder/1)
  plugin github 1.2.0: skills open-pr; servers github; 4 files mounted at /plugins/
```

A plugin needs `plugin.json` with the Agent Plugins `$schema`,
`https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`, and a `name`.
Without it, with another one, or with a field of the wrong type, the plugin is
refused (`plugin_invalid`). A plugin's headers are sent as written: no slot is
derived from them. Give its server a slot in `AGENT.md`,
`mcpServers: { github: { credential: GITHUB_TOKEN } }`, as above.

A plugin's part that Nylorun cannot load is skipped with a warning, and the
rest loads: an `mcp.json` without the Agent Plugins MCP `$schema`, or not
valid (`plugin_mcp_invalid`), which leaves the plugin with no servers; a
`stdio` server or one that is not valid (`plugin_mcp_server_skipped`); a skill
that does not conform to Agent Skills (`plugin_skill_skipped`). A skill or
server whose name the agent already has is `plugin_duplicate`. A `plugin.json`
field Agent Plugins 1.0.0 does not have is a `plugin_unknown_key` warning.
Hooks, commands, a plugin's `agents/*.md` and its other files are the
package's (`plugin_part_ignored`): kept with the source and mounted with the
plugin, never run. A flow takes no plugins: vendor a plugin in the agent that
uses it.

## Agent plugin folders

An agent plugin folder is an agent written as an Agent Plugin: a folder whose
`AGENT.md` has no `format`, with an [`environment.json`](#environmentjson), or a
`plugin.json` named as the agent is, at its root. It compiles to [agent manifest v9](#agent-manifest-v9) (compiler
`agent-plugin/1`), which the Runtime keeps as published and lowers to the v8
manifest it runs. Publishing one needs the Host feature `agent-manifest-v9`.

<!-- doc-test: folder inbox plugin.json -->
```json title="inbox/plugin.json"
{
  "name": "inbox",
  "version": "1.0.0",
  "description": "Sorts the support inbox."
}
```

<!-- doc-test: folder inbox AGENT.md -->
```markdown title="inbox/AGENT.md"
---
name: inbox
description: Sorts the support inbox.
model: anthropic/claude-sonnet-4-5
plugins:
  - nylorun-sandbox: { tools: [read, grep, glob] }
  - nylorun-plan
harness: { toolSearch: true, loop: { compaction: { threshold: 60000 } } }
---
Sort the support inbox in /workspace/inbox. Label each message as billing,
bug or question, and write the labels to /workspace/labels.csv.
```

<!-- doc-test: folder inbox environment.json -->
```json title="inbox/environment.json"
{
  "network": { "access": "limited", "allowedHosts": ["mail.example.com"] },
  "setup": "mkdir -p inbox"
}
```

```text
$ npx nylorun check inbox
inbox: ok, agent manifest inbox (3 files, agent-plugin/1)
```

Its `AGENT.md` takes `name`, `description`, `model`, `effort`, `metadata`,
`outputSchema`, `mcpServers`, `skills`, `tools`, `disallowedTools`, `plugins`,
`harness` (`id`, `loop`, `toolSearch`, `programmaticTools`) and `roles`. Each entry of `plugins` is one of:

* a Runtime plugin's name, `nylorun-plan`, with all its tools on;
* a Runtime plugin with the tools it leaves on, `nylorun-sandbox: { tools: [read, grep] }`;
* the name of a plugin vendored under `plugins/<name>/`. Each vendored plugin
  must be listed (`plugin_unlisted`), and a name that is neither is
  `plugin_unknown`.

Subagents are files, `agents/<id>.md`, and `skills/`, `mcp.json` and `plugins/` are their
library, as in `agent-folder/4`.

`format`, `loop`, `memory`, `engine`, `inputSchema` and
`mcpServers.nylorun` in `AGENT.md` are refused (`plugin_key_moved`), each
naming where it went. A `plugin.json` that is not a JSON object is
`plugin_json_invalid`, and one whose `name` is not `AGENT.md`'s is
`name_mismatch`. `nylorun-memory` and `nylorun-triggers` compile, and the
publish is refused (`builtin_unavailable`): not in this release.

### environment.json

The computer the agent needs, once, in its folder. Wherever the agent runs, the
Runtime there builds this computer, or stops and names what it can't meet.

<!-- doc-test: folder qa AGENT.md -->
```markdown title="qa/AGENT.md"
---
name: qa
description: Tests a web app in a browser.
---
Test the app at the address you are given.
```

<!-- doc-test: folder qa environment.json -->
```json title="qa/environment.json"
{
  "$schema": "https://docs.nylorun.com/schemas/agent-folder/v1/environment.json",
  "image": "ghcr.io/nylorun/computer-browser:1",
  "network": { "access": "limited", "allowedHosts": ["staging.example.com"] },
  "setup": "mkdir -p reports",
  "env": { "REPORT_MODE": "daily" },
  "credentials": [{ "name": "STAGING_KEY", "hosts": ["staging.example.com"] }],
  "resources": { "cpus": 2, "memory": "4GiB", "disk": "10GiB" }
}
```

| Key           | What it is                                                                                                   | Left out                      |
| ------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| `image`       | The Linux image the computer starts from.                                                                    | The Runtime's default image   |
| `network`     | `access`: `off`, `limited` (only `allowedHosts`, such as `*.example.com`) or `open`.                          | No site                       |
| `setup`       | A shell script run once on a new computer, in `/workspace`, before the agent's first command.                 | None                          |
| `env`         | Plain variables every command gets. Never a secret.                                                          | None                          |
| `credentials` | The keys its commands use: `name`, the variable; `hosts`, where the key may be sent. Never a value.          | None                          |
| `resources`   | `cpus`, `memory` and `disk`.                                                                                 | The Runtime's defaults        |

An agent with an `environment.json` has the shell and file tools
(`nylorun-sandbox`) without listing them; `{ nylorun-sandbox: { tools: [read] } }`
in `plugins` leaves fewer on.

A command sees a placeholder in the variable. The value is added only to a
request to one of the credential's `hosts`.

`environment.json` replaces `runtime.json` in an agent plugin folder, which
refuses the old file (`runtime_json_replaced`). How a computer is run, such as
when an idle one stops, is the Runtime's setting and not the folder's.

## .nyloignore

```text title=".nyloignore"
notes/
*.log
```

`.nyloignore` in a folder names, in gitignore syntax, the files that packing
leaves out: `nylorun check`, `nylorun apply` and `packFolder` neither compile
nor upload them. Packing always skips `.git`, `.hg`, `.svn` and
`node_modules`, and follows no symbolic link. `.nyloignore` itself is kept with
the source.

## How a folder maps to the manifest

| Folder                                                   | Agent manifest v8                                                                  |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `AGENT.md` `name`, `description`, `metadata`             | `name`, `description`, `metadata`                                                  |
| `AGENT.md` `harness`                                     | `harness.id`                                                                       |
| `AGENT.md` body, then `instructions/*.md`                | `harness.instructions`, one string per file                                        |
| `AGENT.md` `outputSchema`, `loop`, `model`, `effort`, `roles` | `harness.outputSchema`, `harness.loop`, `harness.model`, `harness.effort`, `harness.roles` |
| `AGENT.md` `engine`, `plugins`                           | `harness.engine`, with `harness.engine.plugins` and `harness.engine.blocks`        |
| `AGENT.md` `inputSchema` (a flow)                        | `harness.inputSchema`                                                              |
| `mcp.json`, with `AGENT.md` `mcpServers`                 | `harness.mcpServers`, `credential` from `${NAME}`                                  |
| `skills/<name>/`, with `AGENT.md` `skills`               | `harness.skills.<name>`, with `files` by hash and `secrets`                        |
| `agents/<id>.md` or `agents/<id>/`                       | `harness.tools[]`, an agent used as a tool named `<id>`                            |
| `flow.json`, with `agents/`                              | `harness.kind: "workflow"`, `harness.root` and `harness.agents`                    |
| `plugins/<name>/`                                        | Its skills and MCP servers, labelled with the plugin, and `harness.plugins`        |
| `runtime.json`, after `extends`                          | `runtime`                                                                          |
| A derived slot                                           | `runtime.secrets.<name>`                                                           |
| `files/**`                                               | `runtime.files[]`, `{ path: "/workspace", files }`                                 |
| Anything else                                            | Nothing; kept with the source                                                      |

`nylorun apply <dir> --dry-run` prints the compiled manifest, and
`nylorun check <dir> --json` prints it offline. The same folder always
compiles to the same manifest, whatever order its files are listed in.

## Agent manifest JSON

A manifest can be published as one JSON document instead of a folder: with
`client.agents.publish(document)`, or `PUT /v1/agents/{name}` with the
document as its body. A document may start with a `$schema` URL for editors;
clients drop it before they publish. A version published as JSON has no
source folder.

### Agent manifest v8

The folder of the [AGENT.md](#agentmd) and [mcp.json](#mcpjson) examples
compiles to this document, which `nylorun apply --dry-run` prints:

```json
{
  "manifestSchemaVersion": 8,
  "name": "triage",
  "description": "Reads a GitHub issue and proposes a label and a priority.",
  "harness": {
    "instructions": ["Triage the GitHub issue the user names as owner/repo#number. …"],
    "outputSchema": { "type": "object", "properties": { "…": {} } },
    "mcpServers": {
      "github": {
        "name": "github",
        "type": "streamable-http",
        "url": "https://api.githubcopilot.com/mcp/",
        "headers": { "X-MCP-Toolsets": "issues", "X-MCP-Readonly": "true" },
        "credential": "GITHUB_TOKEN",
        "tools": { "*": { "enabled": false }, "issue_read": { "enabled": true } }
      }
    }
  },
  "runtime": {
    "kind": "none",
    "secrets": {
      "GITHUB_TOKEN": { "type": "bearer", "url": "https://api.githubcopilot.com/mcp/", "required": true }
    }
  }
}
```

| Field                   | Meaning                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `$schema`               | For editors: `https://docs.nylorun.com/schemas/agent-manifest/v8.7.json`.                                                    |
| `manifestSchemaVersion` | `8`. The SDK fills it in when it is left out.                                                                                 |
| `name`                  | 1 to 64 letters, digits, `.`, `_` and `-`, starting with a letter or digit. Model budgets and tool policy rules name it.     |
| `description`           | Up to the Tenant's `manifestDescriptionChars` (1024 by default).                                                              |
| `metadata`              | Your own JSON.                                                                                                                |
| `harness`               | The agent: what runs inside the agent loop.                                                                                   |
| `runtime`               | The [runtime section](#runtimejson). Leave it out for kind `none`.                                                            |

| `harness` field | Meaning                                                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `id`            | The harness that runs the loop. Default `nylorun`, ours. Another needs `runtime.kind: "pod"` with an `image`. See [Harness](harness.md). |
| `instructions`  | Strings, in order. See [Instructions](instructions.md).                                                                                   |
| `tools`         | Agents used as tools, each embedding its agent or flow. See [Subagents](subagents.md).                                                   |
| `skills`        | Skills by name, each with its files by hash and the `secrets` its scripts read. See [Skills](skills.md).                                 |
| `mcpServers`    | Remote MCP servers by name, each with the `credential` slot it authenticates with. See [MCP](mcp.md).                                    |
| `plugins`       | The Agent Plugins folded in, with the `files` of those mounted whole. See [Plugins](plugins.md).                                         |
| `outputSchema`  | The JSON Schema of a structured answer.                                                                                                   |
| `model`, `roles` | The agent's model, and a model per role. See [The agent's model](#the-agents-model).                                                    |
| `loop`          | The harness's own settings, passed to it with each turn. See [Loop settings](#loop-settings).                                            |
| `engine`        | The engine features it declares, as `agent-folder/2` and later compile them.                                                              |
| `memory`        | Not in this release: refused at publish (`builtin_unavailable`).                                                                          |

A flow's `harness` section is `kind: "workflow"` with `root` and `agents`
instead. It is refused as an agent's own body (`400 manifest_is_flow`): embed
it in a `harness.tools` entry of an agent. A tool with `http` is refused
(`400 http_tools_removed`).

The Runtime checks the two sections against each other when it publishes, and
refuses every gap at once with `422 manifest_inconsistent`, each in
`details.gaps`:

* A custom harness (`harness.id` other than `nylorun`) needs `runtime.kind:
  "pod"` with an `image`.
* An MCP server's `credential` names a `bearer` or `headers` slot of
  `runtime.secrets` bound to its exact URL.
* A skill's `secrets` name `environment_secret` or `environment_variable`
  slots.
* Skills need a sandbox: kind `pod`.

A gap reads like
`harness.mcpServers.github.credential "GITHUB_TOKEN" is not a secret slot in runtime.secrets`.

### Agent manifest v9

Agent manifest v9 is an agent as an Agent Plugin, and where it runs. An
[agent plugin folder](#agent-plugin-folders) compiles to it, and it can be
published as JSON:

```json
{
  "manifestSchemaVersion": 9,
  "name": "inbox",
  "description": "Sorts the support inbox.",
  "plugin": {
    "instructions": ["Sort the support inbox in /workspace/inbox. …"],
    "model": "anthropic/claude-sonnet-4-5",
    "plugins": [
      { "name": "nylorun-sandbox", "tools": ["read", "grep", "glob"] },
      { "name": "nylorun-plan" }
    ]
  },
  "runtime": {
    "kind": "pod",
    "network": { "allowedHosts": [] },
    "harness": { "toolSearch": true, "loop": { "compaction": { "threshold": 60000 } } }
  }
}
```

| Field                   | Meaning                                                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$schema`               | For editors: `https://docs.nylorun.com/schemas/agent-manifest/v9.json`.                                                                                                                                                       |
| `manifestSchemaVersion` | `9`. Required.                                                                                                                                                                                                                  |
| `name`, `description`, `metadata` | As in v8.                                                                                                                                                                                                             |
| `plugin`                | The agent: `instructions`, `model`, `effort`, `outputSchema`, `tools` (subagents), `skills`, `mcpServers`, and one `plugins` list.                                                                                                       |
| `plugin.plugins[]`      | A Runtime plugin, `{ name, tools? }`: `tools` lists the tools left on, all when left out, none when empty. Or a bundled Agent Plugin, `{ name, version?, files? }`, as v8's `harness.plugins` holds it.                         |
| `runtime`               | The Runtime Configuration: the v8 runtime section (`kind` required), plus `harness` (`id`, `loop`, `toolSearch`, `outputs`) and `roles`.                                                                                       |

There is no `engine`, `loop`, `memory`, `roles` or `id` under `plugin`. The
Runtime lowers the document to the v8 manifest it runs: a version's `manifest`
is the lowered body, its `document` the v9 document as published, and its
`hash` the document's. One that does not lower is `400`, naming each reason
(`details.issues`). A flow is not v9: it stays v8. `nylorun-memory`,
`nylorun-triggers` and `runtime.selfWake` are not in this release: they are
refused (`builtin_unavailable`).
`client.agents.publish` and `plan` take a v9 document, lower it to check it,
and send it as authored.

## Diagnostics

Each problem comes back as `file:line:column severity: message`, every
problem the compiler finds in one run:

```text
$ npx nylorun check agents/bad
agents/bad/AGENT.md:4:1 error: Unknown key 'skils'. Did you mean 'skills'? (fixable with --fix)
agents/bad/AGENT.md:6:25 error: type "objekt" is not a JSON Schema type. Did you mean 'object'? The types are null, boolean, object, array, number, string and integer
agents/bad/AGENT.md note: The file has CRLF line ends, read as LF. Fix: save it with LF line ends (fixable with --fix)
agents/bad: 2 errors
```

Some errors stop the checks that depend on them, such as a `SKILL.md` with
`secrets`, an invalid schema, or a removed kind, so check again after you fix
them. A problem one edit fixes ends `(fixable with --fix)`.

| Severity  | Means                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `error`   | The folder does not compile, and nothing is sent.                                                                                          |
| `warning` | The folder compiles. Read it before you publish. See [Warnings](#warnings).                                                                |
| `info`    | Something the compiler added, such as a derived slot (`slot_derived`).                                                                     |
| `note`    | A file kept with the source and not compiled (`file_not_compiled`), a part of a plugin Nylorun does not run, another host's key, or CRLF line ends read as LF. |

Messages name the field, what it takes, and what to do:

```text
agents/old/runtime.json:1:11 error: "kind" "virtual" was removed: every sandbox runs as a pod on Kubernetes. Set it to "pod" (the Runtime needs a cluster: `nylorun local sandbox enable`) or to "none" for an agent with no sandbox. Fix: set "kind": "pod" in runtime.json
```

The Runtime answers a folder that does not compile with `422 folder_invalid`,
every diagnostic in `details.diagnostics` with its `code`, `file`, `line`,
`column`, the manifest `pointer` when there is one, and its `fix` when it has
one.

### Refused by the compiler

| Code                                                                                                   | When                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_missing`, `frontmatter_missing`                                                                 | No `AGENT.md` at the root, or one without frontmatter.                                                                                                                                      |
| `name_missing`, `name_invalid`, `name_mismatch`, `description_missing`                                 | `name` or `description` missing or invalid, or `name` other than the name published under.                                                                                                  |
| `unknown_key`                                                                                          | A key the file does not take, with "Did you mean" or the known keys.                                                                                                                        |
| `value_invalid`, `harness_invalid`                                                                     | A frontmatter value of the wrong type, such as `metadata` that is not a map, or a bad `harness` id.                                                                                         |
| `json_invalid`, `frontmatter_invalid`, `not_utf8`                                                      | A file that does not parse: JSON comments, trailing commas, a key twice, YAML aliases or tags.                                                                                              |
| `wrong_name`, `wrong_syntax`                                                                           | `agent.md` in lower case, or `runtime.yaml`, `mcp.yaml`, `runtime.jsonc` and the like.                                                                                                      |
| `reserved_directory`                                                                                   | A file `instructions/`, `skills/`, `schemas/`, `agents/` or `plugins/` does not take, such as `instructions/notes.txt`.                                                                      |
| `path_invalid`, `path_case`, `path_duplicate`, `path_refused`                                          | A path with `..`, `\`, control characters, or not in NFC; two paths that differ only in case; `.git/` or `node_modules/`.                                                                   |
| `file_missing`                                                                                         | A file the folder lists whose bytes the compiler was not given.                                                                                                                             |
| `http_tool_removed`                                                                                    | A `tools/<name>.json`, or a flow stage or loop `verify` that names a tool. Serve the tool from a remote MCP server.                                                                        |
| `virtual_sandbox_removed`                                                                              | `"kind": "virtual"` in `runtime.json`.                                                                                                                                                      |
| `mcp_type`, `mcp_invalid`                                                                              | A server with no `type`, `stdio`, `ws` or `http`, or with no `url`.                                                                                                                         |
| `credential_placement`, `credential_default`, `credential_name`, `credential_twice`, `credential_urls` | A `${NAME}` the compiler cannot bind to a slot. See [Credentials](#credentials).                                                                                                            |
| `server_unknown`, `skill_unknown`                                                                      | `AGENT.md` names a server or skill the folder does not have.                                                                                                                                |
| `skill_invalid`, `skill_secrets`                                                                       | A skill without `SKILL.md`, with a bad `name` or `description`, or with `secrets`.                                                                                                          |
| `approval_removed`                                                                                     | `approval` in an MCP tool's settings. See [This agent's settings](#this-agents-settings).                                                                                                  |
| `schema_missing`, `schema_invalid`, `path_outside`                                                     | A schema path to no file, to a file that is not a schema file, or outside the folder; or a field that breaks the manifest's schema.                                                         |
| `json_schema_invalid`                                                                                  | A schema that is not valid JSON Schema 2020-12, or uses what the engine does not read. See [Schema files](#schema-files).                                                                   |
| `manifest_inconsistent`                                                                                | Sections that do not fit, at the field: skills with no sandbox, a custom harness off a pod, a credential bound to another URL.                                                              |
| `runtime_kind`                                                                                         | `files/` off a pod, or `network` on kind `none`.                                                                                                                                            |
| `format_unsupported`, `engine_format`, `v3_key`, `v3_refused`                                          | A `format` other than 1 to 4; `engine:` or `memory.index` in `agent-folder/1`; `plugins:` before `agent-folder/3`; a key the Runtime's plugins replace. See [Formats](#formats).            |
| `engine_subset`, `engine_text_missing`, `engine_text_empty`                                            | A subagent's `engine:` beyond its parent's; an `engine.instructions` file that is missing or empty.                                                                                          |
| `plugin_unknown`, `plugin_needs_computer`, `plugin_subset`, `tool_unknown`, `server_reserved`, `skill_reserved` | A Runtime plugin's name, sandbox, subagent subset, tool, server name or skill name gone wrong. See [The Runtime's plugins](#the-runtimes-plugins).                               |
| `flow_invalid`, `flow_body`, `flow_refused`, `flow_namespace`, `flow_cycle`                            | A `flow.json` node that is not valid, a flow's `AGENT.md` with a body, what a flow does not take, `agents/` in a sub-flow, or a sub-flow that runs itself. See [Flows](#flows).             |
| `agent_unknown`, `agent_name`, `tool_twice`, `input_schema_refused`                                    | A stage that names no agent, an `agents/<id>/` with a bad id, two subagents of one name, or `inputSchema` on an agent that is not a flow.                                                  |
| `nested_refused`, `subagent_depth`, `credential_unsupported`                                           | What a subagent or a flow's agent does not take. See [Subagent folders](#subagent-folders).                                                                                                 |
| `subagent_folder`, `subagent_file`, `library_unknown`                                                  | A folder under `agents/` in `agent-folder/4`, a subagent file in an older format, or a narrowing name the library doesn't hold. See [Subagent files](#subagent-files).                      |
| `plugin_invalid`, `plugin_duplicate`                                                                   | A vendored plugin without a valid `plugin.json`, or a skill or server name the agent already has. See [Plugins](#plugins).                                                                  |
| `runtime_json_replaced`                                                                                | An agent plugin folder with a `runtime.json`. See [environment.json](#environmentjson). |
| `plugin_key_moved`, `plugin_unlisted`, `plugin_json_invalid`, `plugin_document`                        | An agent plugin folder's key that moved, a vendored plugin `plugins:` does not list, a bad root `plugin.json`, or a document that does not lower. See [Agent plugin folders](#agent-plugin-folders). |
| `not_supported`                                                                                        | An unresolved `extends`: resolve it before uploading. See [extends](#extends).                                                                                                              |
| `limit_exceeded`                                                                                       | Over a [limit](#limits).                                                                                                                                                                    |

### Warnings

A warning never stops a publish.

| Code                         | When                                                                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `secret_file`                | `.env` or `.env.*` anywhere, or a `.pem` or `.key` file outside `skills/` and `files/`.                                           |
| `secret_literal`             | A literal value in an authentication header, or a token-shaped string in any header. See [Credentials](#credentials).             |
| `tool_policy_file`           | A root `tool-policy.json`, `policy.json` or `*.policy.json`. Tool policy is the Tenant's; the file is only kept with the source.  |
| `schema_url`                 | A `$schema` that names another kind of file, or a schema that is not ours. See [Editor schemas](#editor-schemas).                 |
| `json_schema_keyword`        | A JSON Schema keyword close to a known one, such as `proprties`.                                                                  |
| `loop_key`                   | A `loop` key the `nylorun` harness does not read.                                                                                 |
| `instructions_empty`         | An agent with no instructions.                                                                                                    |
| `sandbox_undeclared`         | `agent-folder/2` with a sandbox and no `engine.sandbox`.                                                                          |
| `agent_unused`               | An agent of a flow's `agents/` that no `flow.json` names. It is left out of the manifest.                                         |
| `plugin_unknown_key`         | A `plugin.json` field Agent Plugins 1.0.0 does not have.                                                                          |
| `plugin_mcp_invalid`, `plugin_mcp_server_skipped`, `plugin_skill_skipped` | A vendored plugin's part that is skipped. See [Plugins](#plugins).                                              |

Each secret warning says that the folder is kept byte for byte as the
version's source, readable by anyone with `agents:read`, and where a secret
goes instead: a `${NAME}` slot, with its value in the session's secrets. Leave
a secret file out of the upload with [`.nyloignore`](#nyloignore).

### What only the publish checks

`check` runs every rule that needs no Runtime, so a folder that passes it
fails a publish only on what depends on the Tenant or on this release:

* The Tenant's [Runtime limits](../run/limits.md): the description's length,
  the secret slots, and the hosts `network.allowedHosts` may name.
* Files the Runtime does not hold (`definition_files_missing`).
* Folder limits the Tenant set lower than the defaults (see [Limits](#limits)).
* Memory, triggers and `selfWake`, not in this release
  (`400 builtin_unavailable`), and a flow at the folder's root
  (`400 manifest_is_flow`). `publishFolder` in the SDK refuses the first
  before sending.

Run `npx nylorun apply <dir> --dry-run` to see them before a publish. The plan
lists each among its `errors`.

### Fix

`check --fix` makes three kinds of edit, and only those:

* Renames an unknown key that has exactly one did-you-mean, where it is, and
  keeps every other byte. This covers `AGENT.md`, a `SKILL.md`,
  `runtime.json`, `mcp.json`, `flow.json` and a JSON Schema's keywords.
* Makes CRLF line ends LF.
* Moves `secrets` from a `SKILL.md` to `AGENT.md`'s `skills` block.

It prints each change by file, then checks again:

```text
$ npx nylorun check --fix agents/bad
fixed agents/bad/AGENT.md: CRLF line ends made LF
fixed agents/bad/AGENT.md: renamed 'skils' to 'skills' at line 4
agents/bad/AGENT.md:6:25 error: type "objekt" is not a JSON Schema type. Did you mean 'object'? The types are null, boolean, object, array, number, string and integer
agents/bad: 1 error
```

Without `--fix`, `check` writes nothing. `--fix` leaves a file whose bytes
changed since it was checked, and a `runtime.json` that `extends` another. In
code, `applyFolderFixes` in `@nylorun/core/folder` makes the same edits on
text.

### In CI

`check --json` prints one JSON document, with the same exit codes:

```text
$ npx nylorun check agents/releaser --json
{
  "folders": [
    {
      "path": "agents/releaser",
      "ok": false,
      "diagnostics": [
        {
          "severity": "error",
          "code": "skill_secrets",
          "message": "secrets is not an Agent Skills key: which secrets a skill gets is the agent's choice. Fix: move it to AGENT.md's skills block, as skills: { open-pr: { secrets: [...] } }",
          "file": "skills/open-pr/SKILL.md",
          "line": 4,
          "column": 1,
          "fix": {
            "kind": "move_skill_secrets",
            "file": "skills/open-pr/SKILL.md",
            "skill": "open-pr",
            "secrets": ["GH_TOKEN"]
          }
        }
      ]
    }
  ]
}
```

Each folder has its `path`, `ok`, the `manifest` it compiles to when it does,
and its `diagnostics`, each fixable one with its `fix`: `rename_key`, `crlf`
or `move_skill_secrets`. With `--fix`, each folder also lists what was
`fixed`, and what was `unfixed` with why. With `--explain`, it lists the
features as `explain`.

## Limits

| Limit                                        | Default              | Runtime limit         |
| -------------------------------------------- | -------------------- | --------------------- |
| Files in a folder                            | 2,000                | `folderFiles`         |
| Bytes in a folder                            | 50 MiB               | `folderBytes`         |
| One Markdown or JSON file the compiler reads | 1 MiB                | `folderTextFileBytes` |
| A path                                       | 1 to 1024 characters | Fixed                 |

The first three are the Tenant's [Runtime limits](../run/limits.md), set with
`nylorun tenant settings limits put` or Studio's **Limits** tab. A folder over
`folderFiles` or `folderBytes` is `413 limit_exceeded`, with `details.limit`
naming the limit, and a file over `folderTextFileBytes` is
`422 folder_invalid`. `nylorun check`, `nylorun apply` and `packFolder` hold a
folder to the defaults whatever the Tenant sets, so a raised limit helps only
a client that packs the folder itself.

Each file is also uploaded as a definition file, within the Tenant's limits.
A skill's files count toward the skill limit, as any skill's do.

## The source

Each version published from a folder keeps the folder as its source: every
file, byte for byte, `README.md` included. A version's `source` gives its
`compiler`, `files` and `bytes`; a version published as JSON has none.
Reading it takes `agents:read`.

A publish whose compiled manifest equals the latest version publishes nothing:
it answers `unchanged`. When only files outside the agent changed, such as
`README.md`, it also notes `source_not_saved`: the new source is not kept.

| Call                                               | Returns                                                                                                                                                  |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client.agents.source(name, version)`              | `GET /v1/agents/{name}/versions/{version}/source`: `{ compiler, files, bytes, entries }`, each entry `{ path, size, sha256 }`.                          |
| `client.agents.sourceFile(name, version, path)`    | `GET /v1/agents/{name}/versions/{version}/source/files/{path}`: one file's bytes.                                                                       |
| `client.agents.sourceDiff(name, from, to)`         | `GET /v1/agents/{name}/source/diff?from=&to=`: what changed between two versions' folders.                                                              |

Studio shows a version's folder in the agent's **Source** view, each file
marked when it was added or changed since the version before. See
[Studio](../run/studio.md).

### Compare versions

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const diff = await client.agents.sourceDiff("triage", 2, 3);

for (const file of diff.added) console.log("+", file.path);
for (const file of diff.removed) console.log("-", file.path);
for (const file of diff.changed) console.log("~", file.path, file.from.size, "->", file.to.size);
console.log(diff.unchanged, "files unchanged");
```

`added` and `removed` list the files only `to` or only `from` holds,
`changed` the files both hold with other bytes, by SHA-256, each as `from`
held it and as `to` does, and `unchanged` counts the rest. Each list is
sorted by path. Either version published as JSON is `404`, and a `from` or
`to` that is not a version number `400`.

## Convert

| Command                                                | Writes                                                                                                                                                       |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `nylorun pull <name>[@<v>] [--out <dir>]`              | The folder a version was published from, byte for byte. A version published as JSON has none: it says to use `export --folder`.                             |
| `nylorun export --folder <name>[@<v>] [--out <dir>]`   | The folder of a published manifest, for a version published as JSON or from TypeScript.                                                                      |
| `nylorun migrate folder <dir> [--out <dir>]`           | The folder of a [three-file](#three-files) folder, with its skills. Reads no Runtime.                                                                        |
| `nylorun migrate folder <dir> --to 2\|3\|4\|plugin`    | The folder in a later [format](#formats), in place. It writes only when every agent keeps the same tools and features, and stops, writing nothing, otherwise. |

Each writes to `--out`, by default `./<name>`, and never writes over a file
with other bytes. `pull` and `export` default to the latest version.
`export --folder` and `migrate folder` say whether the folder compiles back to
the same manifest, and note what they write differently. A published manifest
names a skill's files by hash only, so `export` leaves them for you to copy
in; `migrate folder` reads them from the three-file folder, and moves each
`SKILL.md`'s `secrets` to `AGENT.md`.

`--to 3` writes the Runtime's plugins that keep what each agent gets today,
turns off the tools it didn't have, and checks that every agent keeps the same
tools and features; then rename the tools your instructions name, such as
`update_plan` to `nylorun__update_plan`. `--to 4` turns each subagent folder
into a file that lists exactly what it had, and moves what it held into the
library. `--to plugin` adds `plugin.json`, turns `runtime.json` into
[`environment.json`](#environmentjson), and makes the folder an
[agent plugin](#agent-plugin-folders); it stops on what `runtime.json` sets that
is not the computer, and on a flow and on subagent
folders (move them to `agent-folder/4` first).

In code, `folderOfManifest(manifest)` from `@nylorun/agents` is the converter
`export --folder` runs:

<!-- doc-test: typescript -->
```ts
import { createClient, folderOfManifest } from "@nylorun/agents";

const client = await createClient();
const latest = await client.agents.get("triage");

const { files, exact, notes } = folderOfManifest(latest.manifest);
// files: each path with its text or bytes; exact: compiles back to the same manifest
console.log(files.size, exact);
for (const note of notes) console.log(note);
```

## Publish from code

<!-- doc-test: typescript -->
```ts
import { checkFolder, createClient, diagnosticLine, packFolder } from "@nylorun/agents";

const folder = await packFolder("agents/triage");

// Offline, as nylorun check does.
const checked = await checkFolder(folder);
for (const diagnostic of checked.diagnostics) console.log(diagnosticLine(diagnostic));
if (!checked.manifest) process.exit(1);

const client = await createClient();
const plan = await client.agents.planFolder(folder);
if (plan.errors.length > 0) throw new Error(plan.errors.join("\n"));

const published = await client.agents.publishFolder(folder, { ifMatch: plan.from ?? 0 });
await client.createSession({ agent: `${published.manifest.name}@${published.manifest.version}` });
```

| Call                                               | Does                                                                                                                                                                                                                              |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packFolder(dir)`                                  | Lists the folder's files with their sizes and SHA-256. Leaves out what `.nyloignore` names, skips `.git`, `.hg`, `.svn` and `node_modules`, follows no symbolic link (`skipped`), and resolves [`extends`](#extends). Node only. |
| `checkFolder(folder)`                              | Compiles it offline: `{ manifest?, document?, diagnostics, compiler }`.                                                                                                                                                           |
| `client.agents.planFolder(folder, { ifMatch? })`   | What a publish would do, plus the compiled `manifest`, the `diagnostics` and the `compiler`. See [Agents](../run/agents.md).                                                                                                    |
| `client.agents.publishFolder(folder, { ifMatch? })` | Publishes it, uploading the files the Runtime lacks.                                                                                                                                                                            |
| `diagnosticLine(diagnostic)`                       | A diagnostic as `file:line:column severity: message`.                                                                                                                                                                             |
| `folderOfManifest(manifest)`                       | The folder of a manifest: `{ files, exact, notes }`. See [Convert](#convert).                                                                                                                                                     |
| `ignoreMatcher(text)`                              | A matcher for `.nyloignore` text: `(path, directory?) => boolean`.                                                                                                                                                                |

`planFolder` and `publishFolder` compile the folder first, and throw
`FolderInvalidError`, with every diagnostic, before they send anything.

Any other client sends the folder by hash: each file with
`PUT /v1/definition-files/sha256:<hex>`, then `PUT /v1/agents/{name}` with
`Content-Type: application/vnd.nylorun.folder+json` and the body
`{ "format": "nylorun.folder.v2", "entries": [{ "path": "AGENT.md", "size": 182, "sha256": "<hex>" }] }`,
every file listed. `?dryRun=true` and `If-Match` work as for a JSON body. A
file the Runtime does not hold is `400 definition_files_missing`. The compiler
is `compileAgentFolder` in `@nylorun/core/folder`; such a client leaves out
what `.nyloignore` names and resolves `extends` itself.

## Examples

### An agent

<!-- doc-test: folder writer AGENT.md -->
```markdown title="writer/AGENT.md"
---
name: writer
description: Writes a one-paragraph release note from a list of changes.
outputSchema: ./output.schema.json
metadata:
  team: docs
---
Write one paragraph that a customer can read, from the changes the user lists.
Leave out internal names.
```

<!-- doc-test: folder writer instructions/01-style.md -->
```markdown title="writer/instructions/01-style.md"
Use the present tense. No marketing adjectives.
```

<!-- doc-test: folder writer output.schema.json -->
```json title="writer/output.schema.json"
{
  "type": "object",
  "properties": { "title": { "type": "string" }, "note": { "type": "string" } },
  "required": ["title", "note"]
}
```

It compiles to a manifest with no runtime section, so its sessions have no
sandbox.

### An MCP server and its secret

The `triage` folder of this page, `AGENT.md`, `mcp.json`, `runtime.json` and
`output.schema.json`, is an agent with GitHub's MCP server. `runtime.json`
declares the `GITHUB_TOKEN` slot itself, with a description, so nothing is
derived. A smaller version, with no `runtime.json`, so that its slot is
derived, is
[`examples/agents/triage`](https://github.com/nylorun/agents/tree/main/examples/agents/triage)
in the `nylorun/agents` repository.

### A flow

```text
lead/
├── AGENT.md
└── agents/brief/
    ├── AGENT.md
    ├── flow.json
    └── agents/
        ├── researcher/AGENT.md
        └── writer/AGENT.md
```

<!-- doc-test: folder lead AGENT.md -->
```markdown title="lead/AGENT.md"
---
name: lead
description: Answers a question about a topic with a short brief.
---
Pass the topic the person names to brief, and answer with its brief.
```

<!-- doc-test: folder lead agents/brief/AGENT.md -->
```markdown title="lead/agents/brief/AGENT.md"
---
name: brief
description: Researches a topic, then writes a short brief on it. Give it the topic as the task.
---
```

<!-- doc-test: folder lead agents/brief/flow.json -->
```json title="lead/agents/brief/flow.json"
{ "chain": [{ "agent": "researcher" }, { "agent": "writer" }] }
```

<!-- doc-test: folder lead agents/brief/agents/researcher/AGENT.md -->
```markdown title="lead/agents/brief/agents/researcher/AGENT.md"
---
name: researcher
description: Lists what matters about the topic.
---
List the five facts about the topic a newcomer most needs, each with one sentence of context.
```

<!-- doc-test: folder lead agents/brief/agents/writer/AGENT.md -->
```markdown title="lead/agents/brief/agents/writer/AGENT.md"
---
name: writer
description: Writes the brief.
---
Write a brief of at most 200 words from the facts you are given, for a reader new to the topic.
```

`lead` calls `brief` with `{ "task": "…" }`. The Runtime runs the flow in a
session of its own, linked to the call: it sends the task to `researcher`,
then `researcher`'s answer to `writer`, whose answer is the tool's result. A
flow that uses every node is
[`examples/agents/repo-brief-folder`](https://github.com/nylorun/agents/tree/main/examples/agents/repo-brief-folder)
in the `nylorun/agents` repository: a switch, a map, a parallel stage and a
loop, in a sub-flow.

### An agent used as a tool

The `support` folder of [Subagent files](#subagent-files) is an
`agent-folder/4` agent with one subagent file.

### An agent plugin

The `inbox` folder of [Agent plugin folders](#agent-plugin-folders) compiles to
agent manifest v9: a read-only shell in its sandbox and a plan.

## Three files

`agent.manifest.json`, with its `harness.manifest.json` and
`runtime.manifest.json`, is the three-file format, and it is deprecated.
`nylorun apply` and `composeManifest()` still read it, and warn:

```text
triage: warning: agent.manifest.json (the three-file format) is deprecated: nylorun migrate folder agents/triage writes it as an agent folder (AGENT.md), which saves the same manifest. It is still read until a later release.
```

`nylorun migrate folder` rewrites it as `AGENT.md` and its files: see
[Convert](#convert).

## Next step

- [Agents](../run/agents.md): Publish versions, pin one, and see what a publish would change.
- [Sandboxes](../run/sandboxes.md): A session's computer, disk and secrets.
