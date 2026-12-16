---
"@nylorun/core": minor
"@nylorun/harness": minor
"@nylorun/runtime": minor
---

AGENTS.md in the workspace. When a session has a sandbox, our harness gives the model the `AGENTS.md` files of the folders it works in: after each sandbox tool call, the Runtime looks in `/workspace`, the folder the call names (for `bash`, the folders its command's path words name) and each folder between, and each file the conversation doesn't hold yet comes as a message right after that tool result. A changed file comes again and replaces the earlier copy; a deleted one gets a line saying it no longer applies. A compaction keeps them; a subagent gets its own. Only `AGENTS.md`, with HTML comments removed; `/workspace/inputs`, links out of the workspace and binary files are skipped. Each delivery is a `context.injected` event of kind `agents_md`.

Always on with a sandbox; the operator sets the limits in Host tuning: `harness.agentsMdFileBytes` (32 KiB), `harness.agentsMdCallBytes` (64 KiB, `0` turns it off), `harness.agentsMdFolders` (32) and `engine.compaction.agentsMdBytes` (64 KiB). The sandbox tool outcome, a completed tool result and the compaction entry gain an optional `agentsMd`; the system prompt and the Harness API version don't change.
