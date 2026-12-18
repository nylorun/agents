---
"@nylorun/core": minor
"@nylorun/runtime": minor
---

A sandbox's setup is now a session event. When an agent's `setup` and `files` run on a disk (a new disk, a changed setup, or a fork onto other setup), the session that owns the sandbox gets `sandbox.setup_completed` in the turn that waited for it: `status`, `reason`, `durationMs`, each step with its own time (a file copied, or a command with its exit code), and on a failure the failed step and the end of its output. A resume, whose disk already holds the setup, runs and records nothing. Setup commands now also get the session's vault variables as their stand-in `nylorun_managed`, as a turn's commands do, so a setup command can use a session's key (for example to clone a private repository); egress sets the value on the hosts the vault names.
