---
"@nylorun/core": minor
"@nylorun/runtime": minor
---

A session's setup command step can run after the agent version's setup commands (Host feature `session-setup-after`): give it `after: true` (`{ id, command, cwd?, timeout?, after? }`). Steps without it still run before those commands. A step after them can use what they installed, such as a session's own script that starts from the agent's tools. When the version's commands ran and an `after` step failed, the disk's marker records the version's setup as done, so a retry runs only the step.
