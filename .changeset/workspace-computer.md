---
"@nylorun/core": minor
"@nylorun/runtime": minor
---

A workspace can hold its own computer settings (`computer`: `image`, `network.allowedHosts`,
`setup`, `env`), set with `PUT`, `POST` and `PATCH /v1/workspaces/{id}` or when a session opens
with no workspace. Each one replaces the agent version's for every session in the workspace, so
sessions on versions that differ only there share the computer with no repoint; a change applies
at the computer's next start. `env` holds plain variables every command and setup gets.
`network.allowedHosts` takes `*` for every host (private networks and metadata stay blocked).
The chart's `computer.images` (`NYLORUN_COMPUTER_IMAGES`) maps image names to references, read
at each computer start and pre-pulled: a computer with no image runs `default`. A digest pinned
for a tag is dropped when the image changes, and an image by digest always runs as it is.
