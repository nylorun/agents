---
"@nylorun/runtime": minor
---

The credential provider's session calls (`/v1/session/variables`, `/v1/session/credential`) now name the session's agent (`agent: { name, version }`) when the Host can read it, so a provider can answer with an agent's own credentials for sessions it never saw opened, such as those an agent's A2A, MCP or AG-UI endpoint starts.
