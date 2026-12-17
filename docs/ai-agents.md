# Use with AI agents

Point a coding agent at these Markdown pages, the OpenAPI documents and the JSON Schemas.

Every page in [`docs/`](README.md) is Markdown, so a coding agent can read it from a clone of
this repository or from GitHub. Start it at [the index](README.md), which links every page.

## OpenAPI documents

| Document | Contract | Endpoints |
| --- | --- | --- |
| Runtime API | [`runtime/server/openapi/openapi.json`](../runtime/server/openapi/openapi.json) | [Runtime API endpoints](reference/runtime-api.md) |
| Management API | [`runtime/server/openapi/management-openapi.json`](../runtime/server/openapi/management-openapi.json) | [Management API endpoints](reference/management-api.md) |

The [Agents SDK](reference/agents-sdk.md) and [Admin SDK](reference/admin-sdk.md) pages show the
SDK call for each.

## JSON Schemas

An agent's files, and the agent manifests the Runtime stores, name these schemas in `$schema`,
so an editor or a coding agent can check them. `nylorun init` maps the folder files to them in
`.vscode/settings.json`.

| URL | Schema |
| --- | --- |
| [`/schemas/agent-folder/v1/agent-md.9.json`](https://docs.nylorun.com/schemas/agent-folder/v1/agent-md.9.json) | The frontmatter of an agent folder's `AGENT.md`, and of a subagent file `agents/<id>.md` |
| [`/schemas/agent-folder/v1/runtime.3.json`](https://docs.nylorun.com/schemas/agent-folder/v1/runtime.3.json) | An agent folder's `runtime.json` |
| [`/schemas/agent-folder/v1/mcp.json`](https://docs.nylorun.com/schemas/agent-folder/v1/mcp.json) | An agent folder's `mcp.json` |
| [`/schemas/agent-folder/v1/flow.json`](https://docs.nylorun.com/schemas/agent-folder/v1/flow.json) | A flow's `flow.json` |
| [`/schemas/agent-folder/v1/agent-plugin-md.2.json`](https://docs.nylorun.com/schemas/agent-folder/v1/agent-plugin-md.2.json) | The frontmatter of an agent plugin folder's `AGENT.md` |
| [`/schemas/agent-folder/v1/agent-plugin-runtime.2.json`](https://docs.nylorun.com/schemas/agent-folder/v1/agent-plugin-runtime.2.json) | An agent plugin folder's `runtime.json`, its Runtime Configuration |
| [`/schemas/agent-manifest/v8.12.json`](https://docs.nylorun.com/schemas/agent-manifest/v8.12.json) | An agent manifest, schema 8, or the deprecated three-file format's `agent.manifest.json` |
| [`/schemas/agent-manifest/v9.5.json`](https://docs.nylorun.com/schemas/agent-manifest/v9.5.json) | An agent manifest, schema 9: an agent as an Agent Plugin |
| [`/schemas/harness-manifest/v1.11.json`](https://docs.nylorun.com/schemas/harness-manifest/v1.11.json) | The three-file format's `harness.manifest.json` |
| [`/schemas/runtime-manifest/v1.3.json`](https://docs.nylorun.com/schemas/runtime-manifest/v1.3.json) | The three-file format's `runtime.manifest.json` |
| [`/schemas/harness-api/v6.3.json`](https://docs.nylorun.com/schemas/harness-api/v6.3.json) | The messages and bodies of [Harness API](build/harness-api.md), for a harness of your own |

Earlier ids stay served. A vendored plugin's `plugin.json` and `mcp.json` name the
[Agent Plugins 1.0.0](https://agent-plugins.org) schemas instead. See
[Agent manifests](build/agent-manifests.md).

To declare the remote MCP servers an agent can use, see [MCP](build/mcp.md).
