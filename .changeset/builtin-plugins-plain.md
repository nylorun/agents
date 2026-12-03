---
"@nylorun/core": patch
"@nylorun/runtime": patch
---

The Runtime's own plugins (`nylorun-memory`, `nylorun-triggers`, `nylorun-plan`, `nylorun-interactions`, `nylorun-artifacts`, `nylorun-sandbox`) are plain Agent Plugins 1.0 packages: each folder holds only `plugin.json` (`$schema`, `name`, `description`, `author`, `license`), `mcp.json` and, where it has any, `skills/`. Their tools, what they need from the runtime and their instructions are code in `@nylorun/core`, with the same content: an agent's tools, words and skills are unchanged.

A built-in plugin's `sha256` (`harness.engine.plugins[].sha256`) now covers both its files and that code, so it changes once with this release: an agent declaring one of these plugins compiles to a new manifest version on its next save.
