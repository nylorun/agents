---
"@nylorun/studio": patch
"@nylorun/agents": patch
---

Studio's workspaces are a filter of its sessions. The sidebar lists **Sessions** first, then **Agents**, and has no **Workspaces** item. The sessions list's **Workspace** filter picks every workspace, the kept ones (`/sessions?workspaces=kept`, with **New workspace**), or one, found by id or metadata or typed (`/sessions?workspace=<id>`). One workspace picked shows a header above the list: its id (with copy), whether it is kept or its `deleteAt`, when it was last used, its agent version and metadata, **New session here**, and a ⋯ menu to edit its metadata and owner, keep it, stop or reset its compute, and delete it (the confirm names its sessions; a `409 workspace_busy` shows the Runtime's fix). Its **Files**, **Disk**, **Activity** and **Vault** tabs sit beside its **Sessions**. `/workspaces` redirects to `/sessions?workspaces=kept` and `/workspaces/<id>?tab=` to `/sessions?workspace=<id>&tab=`, in embeds too.

`@nylorun/agents`: `studioRoute()`'s docs say how Studio opens a workspace and the `workspaces` list.
