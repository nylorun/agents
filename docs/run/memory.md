# Agent memory

Agent memory is not in this release.

Memory, Markdown notes an agent kept across sessions with its `memory` tool, is not in this
release. A publish that uses it is refused with `400 builtin_unavailable`: `harness.memory`, or
the `nylorun-memory` plugin in an agent folder or an Agent Plugin (`details.fields` names
`harness.memory`, and `fix` says what to remove). `client.agents.publish` and `publishFolder`
refuse it before sending, and a dry run lists it among its errors. A session opened before on a
version that uses memory keeps its history, and its next turn is refused with
`409 builtin_unavailable`. The memory routes and `client.agents.memories` are gone.

What to do instead: remove `memory` from the agent (or `nylorun-memory` from its plugins),
publish it again, and open new sessions on the new version. To keep notes across sessions,
have the agent write them as files on its `/workspace` disk and open the next session on a [copy of it](sandboxes.md#start-from-another-sessions-disk),
or give it an MCP server that stores them. See
[Migration notes](../upgrading/migration.md#memory-and-triggers-refused-in-new-versions).
