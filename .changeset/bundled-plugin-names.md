---
"@nylorun/core": patch
---

Agent manifest v9 reserves only the Runtime's six plugin names: a bundled plugin may begin with `nylorun-` (Nylorun Bot's are `nylorun-bot-*`), as long as it doesn't take one of those names. A name within two edits of one of them is refused as a likely typo, naming the plugin it nearly matches.
