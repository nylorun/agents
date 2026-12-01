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

A manifest's files, and saved manifests, name these schemas in `$schema`, so an
editor or a coding agent can check them:

| URL                                                                                    | Schema                                                                                         |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [`/schemas/agent-folder/v1/agent-md.4.json`](https://docs.nylorun.com/schemas/agent-folder/v1/agent-md.4.json) | The frontmatter of an agent manifest's `AGENT.md`                                              |
| [`/schemas/agent-folder/v1/trigger-md.json`](https://docs.nylorun.com/schemas/agent-folder/v1/trigger-md.json) | The frontmatter of a `triggers/<id>.md` file                                                   |
| [`/schemas/agent-folder/v1/runtime.2.json`](https://docs.nylorun.com/schemas/agent-folder/v1/runtime.2.json)   | An agent manifest's `runtime.json`                                                             |
| [`/schemas/agent-folder/v1/tool.json`](https://docs.nylorun.com/schemas/agent-folder/v1/tool.json)             | A `tools/<name>.json` file                                                                     |
| [`/schemas/agent-folder/v1/mcp.json`](https://docs.nylorun.com/schemas/agent-folder/v1/mcp.json)               | An agent manifest's `mcp.json`                                                                 |
| [`/schemas/agent-folder/v1/flow.json`](https://docs.nylorun.com/schemas/agent-folder/v1/flow.json)             | A `flow.json` file                                                                             |
| [`/schemas/agent-manifest/v8.4.json`](https://docs.nylorun.com/schemas/agent-manifest/v8.4.json)               | An agent manifest, or the deprecated three-file format's `agent.manifest.json`                 |
| [`/schemas/harness-manifest/v1.4.json`](https://docs.nylorun.com/schemas/harness-manifest/v1.4.json)           | The three-file format's `harness.manifest.json`                                                |
| [`/schemas/runtime-manifest/v1.2.json`](https://docs.nylorun.com/schemas/runtime-manifest/v1.2.json)           | The three-file format's `runtime.manifest.json`, or a folder's `runtime.json`                  |
| [`/schemas/harness-api/v5.4.json`](https://docs.nylorun.com/schemas/harness-api/v5.4.json)                     | The messages and bodies of [Harness API](build/harness-api.md) 5, for a harness of your own |

See [Agent manifests](build/agent-manifests.md#editor-schemas) and
[Saving manifests](run/agent-manifests.md#three-files).

To declare outbound MCP servers an agent can use, see [MCP](build/mcp.md).
