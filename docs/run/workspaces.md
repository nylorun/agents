# Workspaces

Give sessions a place to run: a sandbox with its `/workspace` disk and a vault of secrets, shared by many sessions or one session's own.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();

// One workspace per person: get-or-create in one call.
const workspace = await client.workspaces.put("users/alice/triage", {
  owner: "alice",
  metadata: { team: "web" },
});

// The agent's runtime declares the slot GITHUB_TOKEN: the first session moves the value into it.
await client.workspaces.secrets.put(workspace.id, "GITHUB_TOKEN", { value: process.env.ALICE_GITHUB_TOKEN! });

const session = await client.createSession({
  agent: "triage",
  workspace: workspace.id,
  ownerUserId: "alice",
});

await session.input("Sort the new issues", { idempotencyKey: crypto.randomUUID() });
```

A workspace is where [sessions](sessions.md) run: an id, your `metadata`, a vault of
[secrets](credentials.md) for its MCP servers and its shell, and one sandbox with its own
`/workspace` disk. It names no agent: its sandbox follows the [agent](agents.md) version of the
sessions that run in it. Your app picks what a workspace serves: one session, one person
(`users/<id>/...`), or one project (`projects/acme`).

A session that names no workspace gets [one of its own](#a-workspace-of-its-own). Create a
workspace when sessions should share a disk or credentials, or when you want to write its
secrets yourself.

## Create a workspace

| Call                                   | HTTP                          | Does                                                                                                                                                         |
| -------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `client.workspaces.create(input)`      | `POST /v1/workspaces`         | A new workspace with an id the Runtime makes (`ws_…`). With `idempotencyKey`, a retry answers the workspace the first request made.                         |
| `client.workspaces.put(id, input)`     | `PUT /v1/workspaces/{id}`     | Get-or-create: creates the workspace with your id, or answers the one with that id. On an existing one, `metadata` replaces its metadata, and `keep` and `owner` set theirs. |
| `client.workspaces.patch(id, patch)`   | `PATCH /v1/workspaces/{id}`   | Changes its `metadata`, `keep` or `owner`.                                                                                                                   |
| `client.workspaces.get(id)`            | `GET /v1/workspaces/{id}`     | The workspace. See [State](#state).                                                                                                                          |
| `client.workspaces.list(filter)`       | `GET /v1/workspaces`          | Every workspace with all the `metadata` entries given, and the `keep` and `state` given. `page({ ..., limit, cursor })` pages it.                            |

| Field            | Meaning                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `metadata`       | Your own key-value pairs to filter on, within the Runtime limits on labels (32 entries by default; see [Runtime limits](limits.md#labels)).                    |
| `keep`           | `true` (the default for a workspace you create): it stays until you delete it. `false`: the Tenant's [retention](#retention-and-idle) may delete it once unused. |
| `owner`          | The [owner guard](#owner-guard). `null` clears it.                                                                                                            |
| `from`           | On create only: `{ workspace, version }`, start the disk from another workspace's [disk version](#disk-versions) (`version` may be `"latest"`).               |
| `idempotencyKey` | On `create` only: the same key answers the same workspace.                                                                                                     |

An id you choose is up to 200 characters of `/`-separated segments of letters, digits, `.`, `_`
and `-`; it is sent percent-encoded as one path segment (`users%2Falice%2Ftriage`). A new
workspace has no sandbox (`kind: "none"`) until a session on a version with a pod opens in it.
The Tenant holds at most `limits.environments` workspaces (100 by default; one more is
`409 limit_exceeded`), an operator setting of `PUT /v1/tenant/sandbox`.

## A workspace of its own

A session opened without `workspace` gets a workspace of its own, with a `ws_` id and
`keep: false`. A person's session (acting for a person, or with a trusted issuer's token) gets
the owner guard set to that person. Deleting the session deletes its workspace when no other
session is left in it (`workspaceDeleted` in the answer), and the Tenant's
[retention](#retention-and-idle) deletes one that goes unused.

To run a second session in the same workspace, name the first session as `workspace`: a session
id there means that session's workspace (a workspace with that id wins).

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const first = await client.createSession({ agent: "triage", message: "Clone acme/app and list its open TODOs." });
const second = await client.createSession({ agent: "reviewer", workspace: first.id });
```

To keep a workspace a session made, `patch(id, { keep: true })`.

## Sessions that share a workspace

Sessions in one workspace share its sandbox and its `/workspace` disk, live: a file one session
writes is there for the next command of every other, and the last write wins. They run their
turns at the same time, one turn per session. Which sessions work on one disk, and when, is your
app's call: give work that must not share files its own workspace. A flow an agent calls runs,
with its agents, in sessions in the caller's workspace.

A workspace runs one sandbox, so the sessions running in it at the same time need the same
sandbox settings: `kind`, `image`, `resources`, `network`, `setup`, `files` and the harness.
The Runtime checks this when a session opens and at every turn start:

* **The same settings.** The session runs in the sandbox as it is.
* **Other settings, while another session in the workspace has a turn** (running, or waiting on
  an approval or a question): `409 workspace_sandbox_mismatch`. `details` names the sessions
  running (`running`), the version the sandbox runs (`sandboxAgent`) and the settings that differ
  (`differs`), and `fix` says what to do: wait for those turns or cancel them, or open the
  session in another workspace.
* **Other settings, with no other turn.** The workspace is repointed to the new session's
  version: its sandbox runs that version's settings from its next start, on the same volume, so
  `/workspace` is kept. A running pod is stopped first, and setup runs again: keep it
  idempotent. The workspace gets a `workspace.repointed` event (`from`, `to`).
* **Storage** is fixed once a workspace has a volume: a version that asks for another
  `storage` is `409 workspace_sandbox_mismatch` (`differs: ["storage"]`). Open it in a new
  workspace.
* **A version with no sandbox** (`kind: "none"`) never conflicts: it runs with no sandbox tools
  and leaves a pod as it is.

The view's `sandboxAgent` names the version the sandbox was last pointed at, and `sandbox` its
settings.

### The workspace's own computer settings

A workspace can hold its own `computer` settings, so the computer is the workspace's and not
whichever version's last started a turn. Each setting it holds replaces the version's for every
session in it; a setting it leaves out still follows the version:

| Setting | What |
| --- | --- |
| `image` | A name in the Runtime's image map (`default`), or an image reference |
| `network.allowedHosts` | Host names, `*.domain` patterns, or `*` for every host. Each must fit the Tenant's network limit |
| `setup` | Commands run on each new disk, and again once after they change, before a turn |
| `env` | Plain variables every command and setup command gets (not secrets: use the vault for those). A vault variable of the same name wins |

```bash
curl -X PATCH "$RUNTIME/v1/workspaces/ws_01" -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  -d '{"computer": {"network": {"allowedHosts": ["pypi.org", "files.pythonhosted.org"]},
       "setup": [{"command": "uv venv /workspace/.venv"}], "env": {"LOG_LEVEL": "info"}}}'
```

Set them with `PUT`, `POST` or `PATCH /v1/workspaces/{id}` (`null` clears them), or with
`computer` when a session opens with no `workspace`, for the workspace it gets. Sessions on
versions that differ only in these settings then share the computer with no repoint and no
`409`. A change applies from the computer's next start: a running computer isn't stopped.
Variables apply from the next turn. A host outside the Tenant's limit is `400 computer_invalid`.

## Owner guard

With `owner` set, only sessions with that owner may run in the workspace. It is checked when a
session opens and at every turn start:

| Caller                                                        | Another owner's session gets         |
| ------------------------------------------------------------- | ------------------------------------ |
| Application key                                               | `403 workspace_owner_mismatch`       |
| Acting for a person (`client.as()`, a trusted issuer's token) | `404 workspace_not_found`            |

Set the guard on every workspace that holds a person's own token: every session in a workspace
uses all its secrets.

## State

`get(id)` answers the workspace's view:

| Field                    | Meaning                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `metadata`, `keep` | As set.                                                                                                                                                 |
| `owner`                  | The owner guard, or `null`.                                                                                                                             |
| `kind`                   | Its sandbox's kind now: `pod`, or `none` before a session with a sandbox ran in it.                                                                     |
| `sandboxAgent`           | `{ name, version }`: the agent version its sandbox was last pointed at, or `null`.                                                                      |
| `sandbox`                | What its sandbox runs: that version's runtime section, resolved.                                                                                       |
| `state`                  | The first of `paused`, `failing`, `input_required`, `working` and `sleeping` that holds.                                                               |
| `attention`              | Every state that holds, highest first, each with its `reason` and the `sessionId` behind it.                                                            |
| `compute.state`          | Its sandbox's: `ready`, `creating`, `running` or `stopped`. `compute.pod.imageDigest` is the image digest its pod runs.                                 |
| `disk`                   | `latestVersion`, and the snapshot, restore or seed copying the disk now (`operation`).                                                                 |
| `limits`                 | The artifact, skill and disk limits in force: `sandboxAgent`'s, else the Tenant's.                                                                     |
| `sessions`               | The sessions in it (acting for a person, only theirs).                                                                                                 |
| `lastUsedAt`, `deleteAt` | When it was last used (a turn, a secret write, a stop or a reset), and when [retention](#retention-and-idle) deletes it if it stays unused, or `null`. |

| `state`          | Holds when                                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| `failing`        | Its pod failed or was lost, or a session's latest turn failed.                                                  |
| `input_required` | A session waits on a person (an approval, an answer, or an uncertain call), or a required secret slot has no value (`secret_unset`). |
| `working`        | A turn runs.                                                                                                     |
| `sleeping`       | Nothing to do.                                                                                                   |

Accept values you do not know in `state` and `compute.state`.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const waiting = await client.workspaces.list({ state: "input_required", metadata: { team: "web" } });
for (const workspace of waiting) console.log(workspace.id, workspace.attention);
```

## Stop, reset and disk versions

| Call                                  | Does                                                                                                                                      |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `stop(id)`                            | Stop its pod and keep the volume. The next turn of a session in it starts it again.                                                       |
| `reset(id)`                           | A new pod on a new, empty volume, with its setup and input files. The way out of `workspace_lost`.                                        |
| `snapshot(id)`                        | Keep `/workspace` as a new disk version. An unchanged disk makes none (`unchanged: true`).                                                |
| `restore(id, version)`                | Put a version (or `"latest"`) back: on a new volume, before its next turn (`pending`).                                                    |
| `versions(id)`                        | The disk versions, newest first, and the folder artifact that holds them.                                                                 |
| `deleteVersion(id, n)`                | Delete one disk version.                                                                                                                  |
| `put(newId, { from })`                | Create a workspace whose disk starts as another's version. Its vault starts empty.                                                        |

Stop and reset need a pod (`400` on a workspace of kind `none`). All of them wait for the
workspace's turns: while a turn runs, or another copy holds the disk, they answer
`409 workspace_busy`, as does a turn start while a snapshot or restore copies the disk. Retry
after `Retry-After`.

### Disk versions

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const { version } = await client.workspaces.snapshot("projects/acme");

await client.workspaces.restore("projects/acme", version);
await client.workspaces.put("projects/acme-try", { from: { workspace: "projects/acme", version } });
```

A version holds files with their modes and times, links and empty directories, at most 200,000
entries and 10 GiB by default, within the Tenant's artifact limits; a version's
`runtime.limits.disk` may set less. Read a version's tree, files and diffs through
[`client.artifacts`](files.md) with the `artifactId` from `versions(id)`. A pod whose volume is
lost and that has a version starts again from the latest one. Kind `none` has no disk.

The first time a workspace's pod is ready, the Runtime records the image it pulled by digest
(`compute.pod.imageDigest`). Every later pod of that workspace, after a stop, a relaunch or a
reset, runs that digest: a tag that moves never changes what it runs.

## Secrets

A workspace's vault holds the secrets its sessions' MCP servers and shell use. A workspace takes
the secret slots of the version its sandbox follows. Write a slot's value before the first
session or after: one written before is moved into its slot when that session opens. See
[Secrets and credentials](credentials.md).

```sh
printf %s "$GITHUB_TOKEN" | npx nylorun workspaces secrets put users/alice/triage GITHUB_TOKEN
```

## Files

The files of a workspace are artifacts: the files its sessions uploaded and saved, and the
files you upload into it with no session. `client.artifacts.list({ workspace: id })`
(`GET /v1/artifacts?workspace=<id>`) lists them, and `client.artifacts.upload(body, { name,
workspace: id })` (`POST /v1/artifacts?workspace=<id>`) uploads one into it. Its `/workspace`
disk is something else: the sandbox's files, which only its sessions' sandbox tools read and
write, and which [disk versions](#disk-versions) keep. See [Files](files.md).

## Events

`client.workspaces.events(id, { from, types, since, until })`
(`GET /v1/workspaces/{id}/events`, `nylorun workspaces events <id>`) reads the workspace's own
events, numbered from 0, at most `environmentEventItems` (1000) per call: `from` reads on.

| Events                                                                                      | When                                                                                                              |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `workspace.created`, `.attached`, `.detached`, `.deleted`                                   | Made (with `keep` and `metadata`), a session opened in it or left it, deleted (`reason`: `delete`, `session` or `deleteAfter`). |
| `workspace.running`, `.resumed`, `.suspended`, `.relaunched`, `.lost`, `.reset`, `.failed` | Its pod's life. `.suspended` says why (`stop`, `idle` or `drain`). A failed setup command is a `workspace.failed` with its exit code and the end of its output. |
| `workspace.repointed`                                                                       | A session pointed its sandbox at another agent version: `from`, `to`, and `kept: true` (the disk).                |
| `workspace.egress`                                                                          | One connection its sandbox opened. See below.                                                                      |

Each connection a pod opens to the internet, allowed or refused, is one `workspace.egress`
event. It carries the host, port, `outcome` (`allowed` or `refused`), the `reason` for a
refusal, bytes up and down, the duration, `mode` (`credential` for a host a
[shell credential](credentials.md#shell-credentials) is bound to, else `tunnel`), and
`runningTurns`: the `{ sessionId, turnId }` of each turn running when it opened, at most 16. It
never carries a header value, a path or a body. To see the connections around one turn, read
the egress events in the turn's time window and match `runningTurns`:

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const connections = await client.workspaces.events("projects/acme", {
  types: ["workspace.egress"],
  since: "2026-12-01T09:00:00Z",
  until: "2026-12-01T09:05:00Z",
});
```

Every workspace's events, in commit order, are on the Management API; see
[Events](events.md#workspace-events).

## Delete a workspace

`client.workspaces.delete(id)` (`DELETE /v1/workspaces/{id}`, `nylorun workspaces rm <id>`)
deletes the workspace and everything in it: every session in it with its history (`sessions`,
how many), its vault with every secret, its sandbox and disk, its disk versions, and the files
uploaded into it. The usage ledger keeps their model calls. While a session in it has a turn
running it is refused with `409 workspace_busy`, naming the sessions in `details`: cancel them
first. A workspace that is gone answers `deleted: false`.

## Retention and idle

Two operator settings of the Tenant, set with `PUT /v1/tenant/sandbox`, decide how long a
workspace's compute and data stay:

| Setting                 | Does                                                                                                                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `limits.idle`           | Stop a pod after this long without a turn (15 minutes by default). The volume is kept; the next turn starts it again. A version's `runtime.lifecycle.idle` may set less.                                                    |
| `lifecycle.deleteAfter` | Delete every workspace with `keep: false` once it has gone this long unused (no turn, change, secret write, stop or reset), with every session in it. Off by default. A workspace with `keep: true` is never deleted by it. |

The view's `deleteAt` says when retention deletes a workspace. A version's
`runtime.lifecycle.deleteAfter` is ignored, with the publish warning
`lifecycle_delete_after_ignored`. See [Self-hosting: workspaces](../self-hosting/docker-compose.md#workspaces)
and [Runtime limits](limits.md).

## Access

An application key reaches every workspace. Acting for a person with
[`client.as()`](../build/README.md#serve-your-users), reading a workspace takes `sessions:own`,
`workspaces:read` or `workspaces:write`, and creating, changing, stopping, resetting or deleting
one, or writing its secrets, takes `workspaces:write`; the view then lists only that person's
sessions. A trusted issuer's token reaches the ids its identity file's `workspaces` grants
(`users/{sub}/*`, say) and the workspaces whose owner guard is its subject; any other is
`404 workspace_not_found`, and a token that no longer reaches a session's workspace gets
`403 workspace_not_granted` at the turn start. See
[Identity and access](../self-hosting/identity.md).

## Errors

| Code                         | Status | When                                                                                                                   |
| ---------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------- |
| `workspace_not_found`        | `404`  | No workspace has that id (and, for a session's `workspace`, no session you reach does).                               |
| `computer_invalid` | `400` | A `computer` host is outside the Tenant's network limit. |
| `workspace_sandbox_mismatch` | `409`  | A session needs other sandbox settings than another session's running turn. See [Sessions that share a workspace](#sessions-that-share-a-workspace). |
| `workspace_busy`             | `409`  | A turn runs, or a disk copy holds it. Retry after `Retry-After`.                                                       |
| `workspace_lost`             | `409`  | Turn start: its pod's volume or node is gone. Reset it.                                                               |
| `workspace_unavailable`      | `409`  | Turn start: it was deleted, or it runs a pod and the Runtime has no sandbox pods.                                     |
| `workspace_owner_mismatch`   | `403`  | A session of another owner than its owner guard.                                                                       |
| `workspace_not_granted`      | `403`  | Turn start: a trusted issuer's token no longer reaches it.                                                             |
| `limit_exceeded`             | `409`  | Create: the Tenant holds as many workspaces as it allows.                                                             |

## CLI

```sh
npx nylorun workspaces create --metadata team=web            # prints the new ws_ id
npx nylorun workspaces put users/alice/triage --owner alice
npx nylorun workspaces list --metadata team=web --state input_required
npx nylorun workspaces get users/alice/triage
npx nylorun workspaces snapshot users/alice/triage
npx nylorun workspaces restore users/alice/triage latest
npx nylorun workspaces events users/alice/triage --types workspace.egress --since 2026-12-01T09:00:00Z
npx nylorun workspaces rm users/alice/triage
```

`stop`, `reset`, `versions`, `delete-version` and `secrets list|get|put|rm` do the rest. See
`npx nylorun workspaces --help`.

## Studio

In Studio, a workspace is a filter of the sessions list: its **Workspace** filter picks every
workspace, the kept ones (**New workspace** creates one there), or one by id. One workspace
picked shows a header above its sessions: whether it is kept (or when an unused one is
deleted), when it was last used, its agent version and metadata, with **New session here**.
Its tabs are **Sessions**, **Files**, **Disk** (its disk versions; not for kind `none`),
**Activity** (its events) and **Vault** (its secret slots; **Set value** asks only for the
value). Its menu edits its metadata and owner, keeps it or stops keeping it, stops or resets
its compute, and deletes it. A session's **Agent** tab shows the workspace it runs in. See
[Studio](studio.md#a-workspace).

## Next step

- [Secrets and credentials](credentials.md): Write the values a workspace's sessions use.
- [Sessions](sessions.md): Open sessions in a workspace.
