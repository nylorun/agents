# Write an agent

An agent is a folder: `AGENT.md` with its name, description and instructions, and files beside it for
what it uses.

| Part | In a folder | In TypeScript | Page |
| --- | --- | --- | --- |
| Instructions | The `AGENT.md` body, `instructions/*.md` | `.instructions("…")` | [Instructions](instructions.md) |
| MCP servers | `mcp.json` | `.mcp({ github: { type, url } })` | [MCP](mcp.md) |
| Skills | `skills/<name>/SKILL.md` | `.skills("./assistant-skills")` | [Skills](skills.md) |
| Plugins | `plugins/<name>/` | `.plugin("./plugins/github")` | [Plugins](plugins.md) |
| Subagents | `agents/<name>.md` | `.subagents(researcher)` | [Subagents](subagents.md) |
| Its computer | [`environment.json`](agent-manifests.md#environmentjson) | | [Agent folders](agent-manifests.md) |
| Approval rules | `tool-policy.json` | | [Approvals](../run/local.md#approvals) |

Start with [Agent folders](agent-manifests.md), and add only the parts the agent uses. The
[Agent builder](agent.md) writes the same manifest in TypeScript.
