---
"@nylorun/core": patch
"@nylorun/runtime": patch
"@nylorun/agents": patch
"nylorun": patch
---

Agent manifest v9 (Host feature `agent-manifest-v9`): an agent is an Agent Plugin, `plugin` (its instructions, model, output schema, tools, skills, MCP servers, and one `plugins` list of the Runtime's `nylorun-*` plugins, each with the tools it leaves on and `nylorun-memory` with its settings, and the bundled plugins it was composed with), and where it runs is its Runtime Configuration, `runtime` (the runtime section, plus `harness` with the harness's `id`, its own `loop` settings, `toolSearch` and `outputs`, and `roles`). `PUT /v1/agent-manifests/{name}` takes it, and its dry run; the Runtime lowers it to the agent manifest v8 it runs, with the engine features always declared as `agent-folder/3` reads the same plugins, and keeps the document as saved: a version's `manifest` is the lowered body, its new `document` the v9 document, and its `hash` the document's (Session Store migration `0055`). A tracking Agent moves between v8 and v9 versions as between two v8 versions. A v9 manifest that does not lower is `400`, naming each reason.

`@nylorun/core`: `AgentManifestV9Schema`, `AgentManifestSchemaAny` and the `PutAgentManifestRequestSchema` that takes either; `lowerManifestV9` and `lowerManifestV9Checked` in `/define`; agent plugin folders (a folder with `plugin.json` at its root and an `AGENT.md` with no `format`, compiler `agent-plugin/1`), which compile to the v9 document (`document`) and the v8 body it lowers to; `folderPluginEdit`; and the JSON Schemas `agent-manifest/v9.json`, `agent-folder/v1/agent-plugin-md.json` and `agent-folder/v1/agent-plugin-runtime.json`.

`@nylorun/agents`: `client.agentManifests.save` and `plan` take a v9 document, lower it to check it, and send it as authored.

`nylorun`: `nylorun migrate folder <dir> --to plugin` makes an `agent-folder/1`–`4` folder an agent plugin, writing only when an `agent-folder/3` or `4` folder compiles to the same agent manifest (and loop manifest hash), and when an `agent-folder/1` or `2` folder keeps every agent's tools and its memory settings; read-only memory, which `agent-folder/3` can't say, is `nylorun-memory`'s settings. It stops on a replaced wording (`engine.instructions`), subagent folders and flows. `nylorun check` and `nylorun apply` take an agent plugin folder.
