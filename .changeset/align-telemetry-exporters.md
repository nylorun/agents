---
"@nylorun/create-agent": patch
"@nylorun/cli": patch
"nylorun": patch
"@nylorun/core": patch
"@nylorun/harness": patch
"@nylorun/runtime": patch
"@nylorun/admin": patch
"@nylorun/agents": patch
"@nylorun/studio": patch
---

Refresh workspace dependencies and migrate the runtime's trace provider and span processors to OpenTelemetry SDK 3 to match the OTLP and Prometheus exporters.

The pi-ai 1.9.0 catalog no longer lists `groq/llama-3.1-8b-instant` or `anthropic/claude-sonnet-4-5`. If a tenant uses either ID, select an available model from the updated catalog.
