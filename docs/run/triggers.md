# Triggers and wakes

Triggers, schedules, webhooks and wakes are not in this release.

Triggers and schedules (an agent's turns started on a cron schedule, at a time, or by a signed
webhook), and wakes (an agent booking its session's next turn with `schedule_wake`) are not in
this release. A publish that uses them is refused with `400 builtin_unavailable`:
`runtime.triggers`, `runtime.selfWake: true`, `harness.engine.triggers`, or the
`nylorun-triggers` plugin in an agent folder or an Agent Plugin (a folder's `triggers/` files
compile to `runtime.triggers`). `details.fields` names them, and `fix` says what to remove.
`client.agents.publish` and `publishFolder` refuse them before sending, and a dry run lists them
among its errors. A session opened before on a version that uses them keeps its history, and its
next turn is refused with `409 builtin_unavailable`. The trigger, run and webhook routes
(`/v1/agents/{id}/triggers`, `/runs`, `/v1/webhooks/{id}`, `/v1/runs/stream`) are gone.

What to do instead: remove the triggers, `selfWake` and the `nylorun-triggers` plugin from the
agent, publish it again, and open new sessions on the new version. To run an agent on a
schedule or on an event, have your own scheduler or webhook handler send the message:
`createSession({ agent, workspace, message })`, or a message to an existing session with
`session.input()`. See
[Migration notes](../upgrading/migration.md#memory-and-triggers-refused-in-new-versions).
