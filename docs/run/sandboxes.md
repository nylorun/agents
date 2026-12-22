# Sandboxes

Every session runs on a sandbox of its own: a computer with its `/workspace` disk, its disk
versions and a vault of secrets for its shell and MCP servers.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();

// The agent's runtime declares the slot GITHUB_TOKEN.
const session = await client.createSession({
  agent: "triage",
  ownerUserId: "alice",
  metadata: { user: "alice", project: "acme" },
});
await client.secrets.put(session.id, "GITHUB_TOKEN", { value: process.env.ALICE_GITHUB_TOKEN! });

await session.input("Sort the new issues", { idempotencyKey: crypto.randomUUID() });
```

A [session](sessions.md) gets its sandbox when it opens, and the sandbox goes when the session
is deleted. The subagents it calls and the flows it runs open sessions of their own that run on
its sandbox: their `sandboxOf` names it, and they share its disk and its secrets. Nothing else
shares a sandbox. Group sessions by [metadata](sessions.md#metadata-and-filters), and carry a
disk from one session to the next with a [copy of a disk version](#start-from-another-sessions-disk).

The sandbox follows the [agent](agents.md) version its session runs: its image, resources,
network, setup and input files. A session that [moves to another version](sessions.md#move-to-another-version)
moves its sandbox with it, on the same volume, so `/workspace` is kept; a running pod is stopped
first and setup runs again, so keep setup idempotent. A version with no sandbox
(`runtime.kind: "none"`) has no sandbox tools.

## Open a session's sandbox

`createSession` (`PUT /v1/sessions/{id}`) takes the sandbox's settings with the session:

| Field      | Meaning                                                                                                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keep`     | `true`: the session and its sandbox stay until you delete them. `false` (the default): the Tenant's [retention](#retention-and-idle) may delete them once unused.          |
| `from`     | `{ session, version }`: start the disk from another session's [disk version](#disk-versions) (`version` may be `"latest"`). Its vault starts empty.                        |
| `computer` | The sandbox's own [computer settings](#the-sandboxs-own-computer-settings).                                                                                                  |

`patchSession(id, { keep })` (`PATCH /v1/sessions/{id}`) keeps a session, or stops keeping it.
The Tenant holds at most `limits.environments` sandboxes with a computer (100 by default; one
more is `409 limit_exceeded`), an operator setting of `PUT /v1/tenant/sandbox`.

### Start from another session's disk

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const first = await client.createSession({ agent: "triage", message: "Clone acme/app and list its open TODOs." });

// Later, once its turn has ended:
const { version } = await client.sandboxes.snapshot(first.id);
const second = await client.createSession({ agent: "reviewer", from: { session: first.id, version } });
```

The new session's disk is a copy: neither session sees the other's later writes.

### The sandbox's own computer settings

A sandbox can hold its own `computer` settings. Each setting it holds replaces the agent
version's; a setting it leaves out still follows the version:

| Setting                | What                                                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `image`                | A name in the Runtime's image map (`default`), or an image reference                                                       |
| `network.allowedHosts` | Host names, `*.domain` patterns, or `*` for every host. Each must fit the Tenant's network limit                          |
| `setup`                | Commands run on each new disk, and again once after they change, before a turn                                             |
| `env`                  | Plain variables every command and setup command gets (not secrets: use the vault for those). A vault variable of the same name wins |

```bash
curl -X PATCH "$RUNTIME/v1/sessions/ses_01/sandbox" -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  -d '{"computer": {"network": {"allowedHosts": ["pypi.org", "files.pythonhosted.org"]},
       "setup": [{"command": "uv venv /workspace/.venv"}], "env": {"LOG_LEVEL": "info"}}}'
```

Set them with `computer` when the session opens, or with `client.sandboxes.patch(id, { computer })`
(`PATCH /v1/sessions/{id}/sandbox`; `null` clears them). A change applies from the computer's next
start: a running computer isn't stopped. Variables apply from the next turn. A host outside the
Tenant's limit is `400 computer_invalid`. A subagent's or flow's session can't change the
sandbox it runs on (`409 request_rejected`).

### Setup steps

A session can give its sandbox its own setup steps (Host feature `session-setup-steps`). Each step
runs once on each disk, tracked by its `id`, after the input files and before the agent version's
setup commands. A step is a command or a folder of input files:

| Step                                      | What                                                                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `{ id, command, cwd?, timeout?, after? }` | A command, as a setup command runs: `cwd` defaults to `/workspace`, `timeout` to `10m`; `after: true` runs it after the version's setup commands |
| `{ id, files: { path, files } }`          | Definition files by hash (`{ "name": "sha256:…" }`), copied under `path`, as recipe `files`                                                      |

Give them with `steps` when the session opens, or add more while it runs with
`client.sandboxes.addSteps(id, steps)` (`POST /v1/sessions/{id}/sandbox/steps`, `202`):

```bash
curl -X POST "$RUNTIME/v1/sessions/ses_01/sandbox/steps" -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  -d '{"steps": [{"id": "git:repo", "command": "git clone --filter=blob:none https://github.com/acme/app repo"}]}'
```

- A running or suspended computer runs the new steps now: a suspended one wakes for them, since a
  resume runs no setup. One not started yet runs them at its first start. A sandbox whose computer
  runs the engine in its pod runs them at its next start.
- Steps are kept for the sandbox's life, in order, and never change. Adding a step whose `id` is
  there already adds nothing when it is the same (a running computer runs it again if it hasn't
  run on its disk), and is `409 step_conflict` when it differs.
- The disk's marker records each step that ran, so a resume runs nothing, a reset runs every step
  again, and a change to the version's setup doesn't run the steps again.
- Each run is a `sandbox.setup_completed` event whose steps carry their `id`; a run of added steps
  has reason `added`. An added step that fails doesn't stop the sandbox: it runs again at the next
  start, or at once when you send it again (a retry, once its cause is fixed). A step that fails while the computer starts fails its setup, as a setup command does.
- A command with `after: true` (Host feature `session-setup-after`) runs after the version's setup
  commands, so it can use the packages and files they put on the disk, such as a session's own
  script that starts from the agent's tools. When the setup commands ran and an `after` step
  failed, a retry runs only that step.
- Steps get the session's vault variables as their stand-in, as setup commands do. The Runtime
  limit `sessionSetupSteps` (default 50) caps a sandbox's steps. Only the session that owns the
  sandbox adds them.
- The Runtime doesn't read what a step is for: a platform on top maps its own resources, such as a
  Git repository, onto steps.

## State

`client.sandboxes.get(sessionId)` (`GET /v1/sessions/{id}/sandbox`) answers the sandbox a
session runs on, its own or, for a subagent's or a flow's session, the one it was opened on:

| Field                    | Meaning                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `session`          | Its `sbx_` id, and the session that owns it.                                                                                                            |
| `keep`                   | As its session's.                                                                                                                                       |
| `kind`                   | `pod`, or `none` before a version with a sandbox ran on it.                                                                                            |
| `agent`                  | `{ name, version }`: the agent version it was last pointed at, or `null`.                                                                               |
| `recipe`, `computer`     | What it runs: that version's runtime section, resolved; and its own computer settings, or `null`.                                                      |
| `state`                  | The first of `paused`, `failing`, `input_required`, `working` and `sleeping` that holds.                                                               |
| `attention`              | Every state that holds, highest first, each with its `reason` and the `sessionId` behind it.                                                            |
| `compute.state`          | `ready`, `creating`, `running` or `stopped`. `compute.pod.imageDigest` is the image digest its pod runs.                                               |
| `disk`                   | `latestVersion`, and the snapshot, restore or seed copying the disk now (`operation`).                                                                 |
| `limits`                 | The artifact, skill and disk limits in force: its agent version's, else the Tenant's.                                                                  |
| `sessions`               | The sessions on it: its own, then the subagents' and flows' it opened.                                                                                 |
| `lastUsedAt`, `deleteAt` | When it was last used (a turn, a secret write, a stop or a reset), and when [retention](#retention-and-idle) deletes it if it stays unused, or `null`. |

| `state`          | Holds when                                                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `failing`        | Its pod failed or was lost, or a session's latest turn failed.                                                                        |
| `input_required` | A session waits on a person (an approval, an answer, or an uncertain call), or a required secret slot has no value (`secret_unset`). |
| `working`        | A turn runs.                                                                                                                           |
| `sleeping`       | Nothing to do.                                                                                                                         |

Accept values you do not know in `state` and `compute.state`.

## Stop, reset and disk versions

| Call                               | HTTP                                            | Does                                                                                              |
| ---------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `sandboxes.stop(id)`               | `POST /v1/sessions/{id}/sandbox/stop`           | Stop its pod and keep the volume. The session's next turn starts it again.                       |
| `sandboxes.reset(id)`              | `POST /v1/sessions/{id}/sandbox/reset`          | A new pod on a new, empty volume, with its setup and input files. The way out of `sandbox_lost`. |
| `sandboxes.snapshot(id)`           | `POST /v1/sessions/{id}/sandbox/snapshot`       | Keep `/workspace` as a new disk version. An unchanged disk makes none (`unchanged: true`).       |
| `sandboxes.restore(id, version)`   | `POST /v1/sessions/{id}/sandbox/restore`        | Put a version (or `"latest"`) back: on a new volume, before its next turn (`pending`).           |
| `sandboxes.versions(id)`           | `GET /v1/sessions/{id}/sandbox/versions`        | The disk versions, newest first, and the folder artifact that holds them.                        |
| `sandboxes.deleteVersion(id, n)`   | `DELETE /v1/sessions/{id}/sandbox/versions/{n}` | Delete one disk version.                                                                          |

Stop and reset need a pod (`400` on kind `none`). All of them wait for the sandbox's turns:
while a turn runs, or another copy holds the disk, they answer `409 sandbox_busy`, as does a
turn start while a snapshot or restore copies the disk. Retry after `Retry-After`.

### Disk versions

A version holds files with their modes and times, links and empty directories, at most 200,000
entries and 10 GiB by default, within the Tenant's artifact limits; a version's
`runtime.limits.disk` may set less. Read a version's tree, files and diffs through
[`client.files`](files.md) with the `artifactId` from `versions(id)`. A pod whose volume is
lost and that has a version starts again from the latest one. Kind `none` has no disk.

The first time a sandbox's pod is ready, the Runtime records the image it pulled by digest
(`compute.pod.imageDigest`). Every later pod of that sandbox, after a stop, a relaunch or a
reset, runs that digest: a tag that moves never changes what it runs.

## Secrets

A session's vault holds the secrets its shell and MCP servers use, and its subagents' and
flows' sessions use them too. It takes the secret slots of the version its sandbox follows.
Write a slot's value after the session opens and before the turn that needs it:
`client.secrets.put(sessionId, name, { value })` (`PUT /v1/sessions/{id}/secrets/{name}`).
See [Secrets and credentials](credentials.md).

```sh
printf %s "$GITHUB_TOKEN" | npx nylorun sessions secrets put ses_01 GITHUB_TOKEN
```

## Files

A session's files are artifacts: the files it uploaded and saved.
`client.files.list({ sessionId })` lists them. Its `/workspace` disk is something else: the
sandbox's files, which only its sandbox tools read and write, and which
[disk versions](#disk-versions) keep. See [Files](files.md).

## Events

`client.sandboxes.events(sessionId, { from, types, since, until })`
(`GET /v1/sessions/{id}/sandbox/events`, `nylorun sessions sandbox events <session>`) reads the
sandbox's own events, numbered from 0, at most `environmentEventItems` (1000) per call: `from`
reads on.

| Events                                                                                | When                                                                                                                                                    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sandbox.created`, `.attached`, `.detached`, `.deleted`                               | Made (with `keep`), a session started running on it or left it, deleted (`reason`: `session` or `deleteAfter`).                                       |
| `sandbox.running`, `.resumed`, `.suspended`, `.relaunched`, `.lost`, `.reset`, `.failed` | Its pod's life. `.suspended` says why (`stop`, `idle` or `drain`). A failed setup command is a `sandbox.failed` with its exit code and the end of its output. |
| `sandbox.repointed`                                                                   | Its session moved to another agent version: `from`, `to`, and `kept: true` (the disk).                                                                |
| `sandbox.egress`                                                                      | One connection it opened. See below.                                                                                                                    |

Each connection a pod opens to the internet, allowed or refused, is one `sandbox.egress`
event. It carries the host, port, `outcome` (`allowed` or `refused`), the `reason` for a
refusal, bytes up and down, the duration, `mode` (`credential` for a host a
[shell credential](credentials.md#shell-credentials) is bound to, else `tunnel`), and
`runningTurns`: the `{ sessionId, turnId }` of each turn running when it opened, at most 16. It
never carries a header value, a path or a body.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const connections = await client.sandboxes.events("ses_01", {
  types: ["sandbox.egress"],
  since: "2026-12-01T09:00:00Z",
  until: "2026-12-01T09:05:00Z",
});
```

Every sandbox's events, in commit order, are on the Management API; see
[Events](events.md#sandbox-events).

## Retention and idle

Two operator settings of the Tenant, set with `PUT /v1/tenant/sandbox`, decide how long a
session's compute and data stay:

| Setting                 | Does                                                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `limits.idle`           | Stop a pod after this long without a turn (15 minutes by default). The volume is kept; the next turn starts it again. A version's `runtime.lifecycle.idle` may set less.                           |
| `lifecycle.deleteAfter` | Delete every session with `keep: false` once its sandbox has gone this long unused (no turn, change, secret write, stop or reset), with its sandbox. Off by default. A kept session never is.     |

The sandbox view's `deleteAt` says when retention deletes it. A version's
`runtime.lifecycle.deleteAfter` is ignored, with the publish warning
`lifecycle_delete_after_ignored`. See [Runtime limits](limits.md).

## Access

An application key reaches every session's sandbox. Acting for a person with
[`client.as()`](../build/README.md#serve-your-users) or with a trusted issuer's token,
`sessions:own` reaches the sandboxes of that person's own sessions; any other is `404`. See
[Identity and access](../self-hosting/identity.md).

## Errors

| Code                  | Status | When                                                                                   |
| --------------------- | ------ | -------------------------------------------------------------------------------------- |
| `computer_invalid`    | `400`  | A `computer` host is outside the Tenant's network limit.                               |
| `sandbox_busy`        | `409`  | A turn runs, or a disk copy holds it. Retry after `Retry-After`.                       |
| `sandbox_lost`        | `409`  | Turn start: its pod's volume or node is gone. Reset it.                                |
| `sandbox_unavailable` | `409`  | Turn start: it was deleted, or it runs a pod and the Runtime has no sandbox pods.      |
| `limit_exceeded`      | `409`  | Open: the Tenant holds as many sandboxes as it allows.                                 |

## CLI

```sh
npx nylorun sessions sandbox get ses_01
npx nylorun sessions sandbox snapshot ses_01
npx nylorun sessions sandbox restore ses_01 latest
npx nylorun sessions sandbox events ses_01 --types sandbox.egress --since 2026-12-01T09:00:00Z
npx nylorun sessions secrets put ses_01 GITHUB_TOKEN
```

`stop`, `reset`, `versions`, `delete-version` and `computer` do the rest. See
`npx nylorun sessions sandbox --help`.

## Studio

A session's **Agent** tab has a **Sandbox** view: its state, whether it is kept (or when an
unused one is deleted), and **Stop compute** and **Reset disk…** in its ⋯. Its tabs are
**Overview** (its agent version, what its tools get from its secrets, its disk and the sessions
on it), **Files**, **Disk** (its disk versions; **Snapshot now**), **Activity** (its events) and
**Secrets** (its secret slots; **Set value** asks only for the value). See
[Studio](studio.md#a-sessions-sandbox).

## Next step

- [Secrets and credentials](credentials.md): Write the values a session's tools use.
- [Sessions](sessions.md): Open, group and move sessions.
