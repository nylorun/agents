---
"@nylorun/runtime": minor
---

Agent webhooks and agents as MCP servers. An agent's webhooks (`/v1/agents/{name}/webhooks`) get its sessions' `turn.started`, `turn.paused`, `turn.completed`, `turn.failed` and `turn.cancelled` events (a completed turn with its output), POSTed at least once with Standard Webhooks signatures and each webhook's own secret (sealed by the keys service), retried with backoff for up to a day and kept in a delivery log (`…/webhooks/deliveries`); `…/test` sends a `webhook.test` event. Every agent is also a stateless Streamable HTTP MCP server at `/v1/mcp/agents/{agentId}` for a subject, with three tools over its A2A tasks: `run_agent`, `check_run` and `answer`. New Host tuning `webhooks.*` and `mcpServer.*`; Session Store migration `0065_agent_webhooks` adds `agent_webhooks` and `webhook_deliveries`.
