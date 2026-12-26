# JSON Schemas

An agent's files, and the manifests they compile to, name these schemas in `$schema`, so an editor or a
coding agent can check them. `nylorun init` maps the folder files to them in `.vscode/settings.json`.

| URL | Schema |
| --- | --- |
| [`/schemas/agent-folder/v1/agent-md.9.json`](https://docs.nylorun.com/schemas/agent-folder/v1/agent-md.9.json) | The frontmatter of an agent folder's `AGENT.md`, and of a subagent file `agents/<id>.md` |
| [`/schemas/agent-folder/v1/runtime.3.json`](https://docs.nylorun.com/schemas/agent-folder/v1/runtime.3.json) | An agent folder's `runtime.json` |
| [`/schemas/agent-folder/v1/mcp.json`](https://docs.nylorun.com/schemas/agent-folder/v1/mcp.json) | An agent folder's `mcp.json` |
| [`/schemas/agent-folder/v1/agent-plugin-md.3.json`](https://docs.nylorun.com/schemas/agent-folder/v1/agent-plugin-md.3.json) | The frontmatter of an agent plugin folder's `AGENT.md` |
| [`/schemas/agent-folder/v1/environment.1.json`](https://docs.nylorun.com/schemas/agent-folder/v1/environment.1.json) | `environment.json`, the computer an agent needs |
| [`/schemas/agent-manifest/v8.12.json`](https://docs.nylorun.com/schemas/agent-manifest/v8.12.json) | An agent manifest, schema 8, or the deprecated three-file format's `agent.manifest.json` |
| [`/schemas/agent-manifest/v9.5.json`](https://docs.nylorun.com/schemas/agent-manifest/v9.5.json) | An agent manifest, schema 9: an agent as an Agent Plugin |
| [`/schemas/harness-manifest/v1.11.json`](https://docs.nylorun.com/schemas/harness-manifest/v1.11.json) | The three-file format's `harness.manifest.json` |
| [`/schemas/runtime-manifest/v1.3.json`](https://docs.nylorun.com/schemas/runtime-manifest/v1.3.json) | The three-file format's `runtime.manifest.json` |
| [`/schemas/harness-api/v6.3.json`](https://docs.nylorun.com/schemas/harness-api/v6.3.json) | The messages and bodies of Harness API, for a harness of your own |

Earlier ids stay served. A vendored plugin's `plugin.json` and `mcp.json` name the
[Agent Plugins 1.0.0](https://agent-plugins.org) schemas instead. See
[Agent folders](build/agent-manifests.md).
