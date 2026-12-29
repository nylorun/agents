---
"@nylorun/core": patch
"nylorun": patch
---

A plugin's skill whose `SKILL.md` has frontmatter keys that Agent Skills doesn't, which other hosts read, now loads with a warning for each key. It was skipped, so most skills of a plugin published for several hosts were missing.
