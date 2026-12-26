---
"@nylorun/core": minor
"nylorun": minor
---

Local agents now run MCP tools autonomously by default (explicit `tool-policy.json` rules still apply when configured), and `environment.json` and `POST /v1/sessions` accept optional `repositories` (`git_repository`) cloned into `/workspace` with automatic limited-network host allowing and `GITHUB_TOKEN` support. Schema: `agent-folder/v1/environment.1.json`.
