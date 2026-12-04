---
"@nylorun/studio": patch
---

Studio's routes and sidebar follow protocol 19: agents at `/agents` and `/agents/<name>?version=<n>` (the Tenant's Manifests tab moved there), sessions at `/sessions` and `/sessions/<id>` (each session's own page; Studio opens on the sessions), and workspaces at `/workspaces` and `/workspaces/<id>`. The sidebar has three groups: Agents with their latest versions, recent Sessions with their status and how many wait on a person, and the kept Workspaces. Old links redirect, including a session's page under its workspace and the workspace links from when they lived at `/agents`.
