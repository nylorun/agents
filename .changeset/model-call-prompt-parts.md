---
"@nylorun/core": minor
"@nylorun/runtime": minor
"@nylorun/agents": minor
---

Model calls say what their input was made of. `ModelCall.promptParts` holds the tokens of the call's instructions, tool definitions, messages, tool outputs, files, compaction summary and other context, estimated by the Model Gate from the call it sent and scaled so the parts add up to the input the provider reported. Calls recorded before this release read `promptParts: null`. The Session Store adds `model_usage.prompt_parts` (migration 0062).
