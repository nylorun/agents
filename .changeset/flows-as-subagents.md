---
"@nylorun/core": patch
"@nylorun/agents": patch
"nylorun": patch
---

A flow is a tool an agent calls. `.subagents()` takes a flow (a built flow or a flow builder, `Agent(...).pipe(...)`) in its type as it always did at run time: `FlowTool` in `@nylorun/core/define`. The READMEs show each flow called by an agent, and an agent folder's flow as one of its subagents (`agents/<id>/flow.json`), since the Runtime no longer takes a flow as an Agent's own manifest (Host feature `flows-as-tools`).
