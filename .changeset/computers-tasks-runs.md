---
"nylorun": minor
---

Computers, tasks and runs. `nylorun run <task>` starts a task on a fresh computer with a copy of your
files, for the agent you already use: `nylorun guide` tells it how, and `tasks`, `exec`, `finish`, `runs`,
`computers` and `copy` are its commands. `nylorun serve` no longer takes a project folder or `--data`: it
keeps everything in `~/.nylorun`, and its HTTP API is new (see docs/run/tasks.md). Sessions of earlier
releases are not read. A computer now has 4 GB of memory by default and stops after a minute without use,
or 10 in a run by the person's own agent.
