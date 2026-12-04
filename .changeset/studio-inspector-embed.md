---
"@nylorun/studio": patch
"@nylorun/agents": patch
---

Studio's session inspector follows protocol 19: its tabs are **Agent** (the version the session pinned, and the workspace it runs in), **Files** (its workspace's files, or the session's own), **Events** and **Usage**. Old `?inspector=` names (`manifest`, `record`, `artifacts`, `environment`) still open their place. An embedded Studio's session page is `/tenants/<id>/sessions/<sessionId>`, which it no longer leaves for a route under the workspace. Studio's browser tests run on protocol 19.

`@nylorun/agents`: `studioRoute(tenant, place)` in `@nylorun/agents/studio-embed` names the Studio page an embedder opens: a session, an agent, a workspace, or a list.
