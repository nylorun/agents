---
"@nylorun/core": patch
"@nylorun/runtime": patch
---

Flows only as an agent's tool (Host feature `flows-as-tools`; no protocol bump). Nylorun is a runtime for agents: a flow (workflow manifest v3) is something an agent calls, as a subagent whose body is the flow (a `harness.tools` entry whose `agent` is the flow; `.subagents(flow)` in TypeScript; `agents/<id>/flow.json`, or `agents/<id>.md` with `flow: ./<id>.flow.json`, in a folder), and the Runtime runs it in a linked workflow session. The Runtime no longer takes a flow as an Agent's own manifest:

- `PUT /v1/agent-manifests/{name}` refuses a new version whose harness section is a flow (`kind: "workflow"`, as JSON or from a folder with `flow.json` at its root) with `400 manifest_is_flow`, which says to call the flow from an agent; a dry run lists it among its `errors`.
- `PUT /v1/sessions/{id}` on an Agent whose version is a flow saved before is `409 agent_is_flow`, and so is a message to a session opened on one before; messages queued on such a session fail (`queue.failed`, `queue.start_refused`).
- A trigger run on such an Agent is skipped, with reason `agent_is_flow`.

Versions saved before stay readable, an Agent of one stays readable, and a turn already running on such an Agent runs to its end (`approve` and `respond` still answer it). The workflow sessions the Runtime opens for a flow an agent calls are unchanged.
