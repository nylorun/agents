---
"@nylorun/core": minor
"@nylorun/agents": patch
"nylorun": patch
"@nylorun/runtime": patch
---

A plugin brings no subagents. Agent Plugins has two kinds of component, skills and MCP servers, so a vendored plugin's `agents/*.md` (`plugins/<name>/agents/`) are package files in every agent folder format: they compile to no subagent, get the `plugin_part_ignored` note any package file gets, and are mounted with the plugin. A plugin holding `agents/` is now mounted whole, in a folder and with the SDK's `.plugin()`. `nylorun check` lists a plugin's skills, servers and mounted files, no longer subagents. To keep one as a subagent, copy its file to the agent folder's own `agents/<name>.md` (`agent-folder/4`): it inherits the library, the plugin's skills and servers included. A manifest that carries a plugin label on an agent used as a tool (Host feature `plugin-subagents`) still runs.
