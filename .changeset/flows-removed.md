---
"@nylorun/core": minor
"@nylorun/harness": minor
"@nylorun/agents": minor
"@nylorun/runtime": minor
"nylorun": minor
---

Flows are no longer supported. `flow()`, `.pipe()`, `.switch()`, `.parallel()`, `.map()`, `.loop()` and `flow.json` are gone, and publishing a manifest that is a flow or has one as a tool is `400 flows_removed`. What was saved before still reads; an agent's call of a flow in it fails to the model with `tool.unavailable`. Write the steps as the instructions of an agent with subagents. The migration notes show how.
