# Plugins

Load an Agent Plugin package: its skills and MCP servers join the agent with a plugin label, and its own files reach the sandbox.

Read an [Agent Plugin](https://agent-plugins.org/) package, as Agent Plugins
1.0.0 defines it, and attach it with `.plugin(directory)`:

<!-- doc-test: typescript -->
```ts
import { Agent } from "@nylorun/agents";

export const assistant = Agent({ id: "assistant", name: "Assistant" })
  .instructions("Use the github tools and skills.")
  .plugin("./plugins/github");
```

```text
plugins/github/
  plugin.json                  $schema, name, version
  mcp.json                     $schema, and its MCP servers
  skills/open-pr/SKILL.md
  resources/pr-template.md     a file its skill reads
  hooks/hooks.json             another host's part: mounted, never run
```

An Agent Plugin has two kinds of part Nylorun reads, skills and MCP servers.
`.plugin(directory)` reads the package with `loadPlugin` and adds them to the
agent:

* its skills, from `skills/`, go into `skills`, and their files are uploaded
  with the agent like [`.skills()`](skills.md);
* its MCP servers, from its root `mcp.json`, go into `mcpServers`, remote
  servers only;
* when it holds files beyond its `plugin.json`, `mcp.json` and `skills/` (a
  `resources/` folder its skills read, hooks, commands, `agents/*.md`), all its
  files are uploaded too, and the sandbox holds them read-only at
  `/plugins/<name>@<hash>/`. See [Its own files](#its-own-files).

A plugin brings no subagents: its `agents/*.md` are package files. To use one
as a subagent, copy it to the agent folder's own `agents/<name>.md`
(`agent-folder/4`); see [Subagent files](agent-manifests.md#subagent-files).

Each skill and server carries `plugin: { name, version }`, from the package's
`plugin.json` (`version` only when it has one), so the label says where each
part came from. When the agent is published, the harness section's `plugins`
lists each plugin once.

```json
"mcpServers": {
  "github": {
    "name": "github",
    "type": "streamable-http",
    "url": "https://api.githubcopilot.com/mcp/",
    "plugin": { "name": "github", "version": "1.2.0" }
  }
}
```

`.plugin()` reads files, so it is on the `Agent` from `@nylorun/agents`. Each
call adds one plugin. Skill names are unique among the agent's skills, and
server names among its servers, so two plugins, or a plugin and the agent,
cannot declare the same skill or the same server. A plugin's skills need a
sandbox: publish the agent with a runtime of kind `pod`.

## The package

| File          | Read as                                                                                                                                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plugin.json` | Required. `$schema`: `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`. `name`: 1 to 64 lowercase letters, digits, hyphens and periods. Optional `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords`, `extensions`. |
| `mcp.json`    | The plugin's MCP servers: `$schema` `https://agent-plugins.org/schemas/1.0.0/mcp.schema.json` and `mcpServers`. Claude Code's `.mcp.json` is not read.                                            |
| `skills/`     | One Agent Skill per folder, each with its `SKILL.md`.                                                                                                                                           |
| Anything else | The package's files: mounted with the plugin, never run.                                                                                                                                         |

<!-- doc-test: folder assistant plugins/github/plugin.json -->
```json title="plugins/github/plugin.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "github",
  "version": "1.2.0",
  "description": "GitHub's MCP server and a skill that opens pull requests."
}
```

<!-- doc-test: folder assistant plugins/github/mcp.json -->
```json title="plugins/github/mcp.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "github": { "type": "streamable-http", "url": "https://api.githubcopilot.com/mcp/" }
  }
}
```

Only `plugin.json` can refuse a plugin: one that is not valid JSON, has no
`$schema` or another one, an invalid `name`, or a field of the wrong type
(`PluginError`, with code `plugin.manifest-invalid`, `plugin.schema-missing`,
`plugin.schema-unsupported` or `plugin.name-invalid`). Every other problem is a
warning, and the rest of the plugin loads:

| Warning                     | When                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `plugin.unknown-field`      | A `plugin.json` field Agent Plugins 1.0.0 does not have. It is ignored, as is each `extensions` namespace.                           |
| `plugin.mcp-invalid`        | `mcp.json` without its `$schema`, or not valid: the plugin has no servers.                                                           |
| `plugin.mcp-server-skipped` | A server Nylorun does not load: `stdio`, `ws`, Claude Code's `"type": "http"` (write `streamable-http`), or one that is not valid.   |
| `plugin.mcp-sse-deprecated` | An `sse` server. It loads; `streamable-http` is its successor.                                                                        |
| `plugin.mcp-header-literal` | A header holding `${…}`. It is sent as written, placeholder and all.                                                                 |

A skill that does not conform to Agent Skills is skipped with a warning too.
In an agent folder, a frontmatter key Agent Skills does not have, which another
host may read, is a warning and the skill loads.
`.plugin()` emits each warning as a `NylorunPluginWarning` process warning;
`loadPlugin(directory)` returns the loaded package with its `diagnostics`,
which are never part of the manifest.

A plugin's URLs and headers are used as written: Agent Plugins expands no
`${NAME}` placeholder, so no secret slot is derived from them. A server
declared in TypeScript matches the session's secrets by URL. In an agent
folder, give a plugin's server its slot in `AGENT.md`:
`mcpServers: { github: { credential: GITHUB_TOKEN } }`.

## As a folder

In an [agent folder](agent-manifests.md#plugins), a plugin vendored under
`plugins/<name>/` is folded in the same way:

<!-- doc-test: folder assistant AGENT.md -->
```markdown title="assistant/AGENT.md"
---
name: assistant
description: Answers questions about the team's GitHub issues.
mcpServers:
  github: { credential: GITHUB_TOKEN }
---
Use the github tools to answer questions about issues.
```

```text
$ npx nylorun check assistant
assistant/AGENT.md:5:25 info: A bearer slot GITHUB_TOKEN is derived for https://api.githubcopilot.com/mcp/
assistant: ok, agent manifest assistant (3 files, agent-folder/1)
  plugin github 1.2.0: servers github
```

Copy the plugin in exactly as it was published. Its skills and its `mcp.json`
servers join the agent's with the label `{ name: "github", version: "1.2.0" }`.
As with `.plugin()`, an invalid `plugin.json` refuses the plugin
(`plugin_invalid`), and a part Nylorun cannot load is skipped with a warning
(`plugin_mcp_invalid`, `plugin_mcp_server_skipped`, `plugin_skill_skipped`).
What Nylorun does not run, such as hooks and commands, is a note
(`plugin_part_ignored`). An [agent plugin folder](agent-manifests.md#agent-plugin-folders)
lists each vendored plugin under `plugins:` in its `AGENT.md`.

## Its own files

Plugins written for Claude Code and other hosts read their own files at run
time: a review skill that sends each reviewer its persona from `agents/` and a
standard from `resources/`. A plugin holding files beyond its `plugin.json`,
`mcp.json` and `skills/` carries all of them, by hash, on its
`harness.plugins` entry, leaving out secret-shaped files (`.env*`, `*.pem`,
`*.key`):

```json
"plugins": [
  {
    "name": "egm",
    "version": "0.1.1",
    "files": {
      "agents/design_critic.md": "sha256:…",
      "resources/document_standards/feature-spec-standard.md": "sha256:…",
      "skills/egm-review/SKILL.md": "sha256:…"
    }
  }
]
```

Before a sandbox call, the harness puts them in the sandbox, read-only, at
`/plugins/<name>@<hash>/`, for the agent and its subagents. `load_skill` on one
of the plugin's skills answers `pluginPath`, the folder its references to the
plugin's files are under, as Claude Code's `${CLAUDE_PLUGIN_ROOT}` is. They are
definition files like a skill's: uploaded with the agent, named when it is
published (`definition_files_missing`), and bounded together as a skill's
files are. A plugin of only its parts carries no `files`. It needs the Host
feature `plugin-files`.

## In a harness file

Harness files are the deprecated
[three-file format](agent-manifests.md#three-files). In one, `plugins` lists
plugin folders, each folded in as `.plugin()` folds it, and `mcpServers` may be
the path of an `mcp.json` in the Agent Plugins format, which refuses a `stdio`
server. `npx nylorun migrate folder <dir>` converts such a folder to `AGENT.md`
and its files.

## Where a plugin shows

The label follows the plugin's parts into the session's record:

* `mcp.discovered` names each server's `plugin`.
* `tool.completed` and the rows of `session.toolCalls()` carry `plugin` for a
  call of a plugin's MCP server or skill.

## Next step

- [MCP](mcp.md): Declare MCP servers without a plugin package.
- [Agent folders](agent-manifests.md#plugins): Vendor a plugin in an agent folder.
