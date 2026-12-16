---
"@nylorun/core": minor
"@nylorun/harness": minor
"@nylorun/runtime": minor
---
Reasoning effort (Host feature `model-effort`): `effort` (low, medium, high, xhigh, max) on an agent and each subagent (`AGENT.md`, subagent files, `plugin.effort`, `harness.effort`, the loop manifest's `effort`). The harness names it on every model call; a subagent with none takes its agent's on the same model. The Model Gate sends models that reason the call's level, else the operator's default (Host tuning `gates.effortDefault`, medium), capped at `gates.effortMax`, and a level the model lacks as the highest it has below. Model calls record the level (`effort`, migration 0066) and `GET /v1/tenant/models` lists each model's `efforts`.
