---
"@nylorun/core": minor
"nylorun": minor
---

`environment.json` replaces `runtime.json` in an agent plugin folder: the agent's image, network, setup, variables, the keys its commands use and the computer's size. A folder with one needs no `plugin.json`. `AGENT.md` takes `harness` and `roles`. **Breaking:** an agent plugin folder with `runtime.json` is refused; `nylorun migrate folder <dir> --to plugin` moves a folder over. JSON Schemas: `agent-folder/v1/environment.json` and `agent-plugin-md.3.json`.
