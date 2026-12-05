# Studio

Open the local dashboard to run sessions and see a Tenant's agents, workspaces, and settings.

`nylorun start` prints Studio's URL, `http://localhost:4161` by default. Open
it in a browser on the same machine: Studio needs no login on its loopback
address. To sign a browser in from the terminal:

```sh
npx nylorun studio
```

`nylorun studio` starts the Tenant if needed and opens Studio signed in for 30
days. Behind a sign-in proxy, or embedded in another app, Studio keeps that
sign-in.

Studio is the dashboard for one Tenant, and each Tenant has its own port. Its
pages live under `/tenants/<id>`, and `/` redirects there. It opens on the
sessions. A Tenant with no agents and no sessions shows its name, id, and the
Runtime's status until the first agent is published.

Studio is one more client: everything it does, the CLI and the SDK do too.

## Sidebar

| Item                   | Opens                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| The Tenant, at the top | [The Tenant](#the-tenant) page (`/tenant`), with its short id and the Runtime's status.                                                         |
| **New session**        | The [new-session picker](#new-session).                                                                                                         |
| **Sessions**           | The [sessions](#sessions) (`/sessions`). The eight newest are listed under it, each with a status dot. A count shows how many wait on a person. |
| **Agents**             | The [agents](#agents) (`/agents`). Each agent is listed under it with its latest version.                                                       |

Workspaces have no item of their own: they are a filter of the sessions. See
[A workspace](#a-workspace).

The header's **Refresh** reads the open page again.

## Sessions

The sessions list (`/sessions`) has one row per [session](sessions.md),
newest activity first: its id, the agent version it pinned (`triage@3`), its
workspace, who started it, its last activity, and its status. Search it, or
filter by **Agent**, **Workspace**, and **Status** (`?agent=<name>`,
`?workspace=<id>`, `?status=`). A row's ⋯ has **Open**, **Show its
workspace**, **New session in its workspace…**, and **Copy session id**.

The **Workspace** filter has three choices:

| Choice              | Shows                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| **All**             | Every session.                                                                                          |
| **Kept workspaces** | The sessions in [kept](workspaces.md) workspaces (`?workspaces=kept`). **New workspace** makes one.     |
| One workspace       | The sessions in it (`?workspace=<id>`), below [its header](#a-workspace). Find it by id or metadata, or type its id and press Enter. |

A session row's workspace opens that filter too. **New workspace** makes a kept
workspace: its **ID**, **Owner (optional)** (the owner guard,
`local-developer` by default), **Metadata**, and the **Agent** and
**Version** its first session runs. **Create workspace** makes it and opens
that session.

### New session

**New session** opens the picker. It asks:

| Field       | Sets                                                                                    |
| ----------- | --------------------------------------------------------------------------------------- |
| **Agent**   | The agent to run.                                                                       |
| **Message** | The session's first message. **⌘/Ctrl+Enter** starts the session.                       |
| **Files**   | Files uploaded into the session and sent with its first message. See [Files](files.md). |

**Advanced options**, folded, hold the rest with their defaults. Their header
says the defaults (`Its own workspace · Latest version`), or only the choices
that differ:

| Field                   | Sets                                                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Workspace**           | **Its own** (the default, not kept), **An existing workspace** (found by id or metadata), or **An earlier session's workspace**. |
| **Version**             | **Latest**, or an earlier version. A session stays on the version it started on.                                                 |
| **Metadata (optional)** | The session's own keys, one `key=value` per line.                                                                                |

**Start** opens the session as `local-developer`, uploads the files into it,
sends the message, and shows its page. With no message and no files, the
session opens waiting for one. This is `PUT /v1/sessions/{id}` with `agent`,
`workspace`, and `metadata`; see [Sessions](sessions.md) and
[Workspaces](workspaces.md). A refusal shows the Runtime's message and its
fix. For example, `409 workspace_sandbox_mismatch` means another session in
that workspace is running a version with other sandbox settings.

The picker also opens from an agent (**New session on vN…**), a workspace's
**New session here**, and a session row's ⋯, set to that version or
workspace; Advanced options then open on their own, so that choice shows.

With no agent yet, the Agent field says **No agents yet** and how to publish
one: **Upload folder** on [Agents](#agents), or `nylorun apply`. **Create an
agent** opens Agents. The rest of the picker waits.

## Session

A session's page is `/sessions/<id>`. Its header shows the session's id (click
to copy), its status, the context the agent sent at its last model call, and a
link to its workspace (the sessions list, filtered on it). A button hides the inspector; the browser remembers the
choice.

The chat opens at the newest message. Assistant replies render as Markdown,
and a message shows its time and a ⋯ menu (**Copy text**, **View event**) on
hover. **Enter** sends and **Shift+Enter** adds a line. While a turn runs, the
button stops the turn, as `session.cancel()` does. To attach files, use the
paperclip, or paste or drop them onto the message box. Studio uploads each file
into the session and sends the message as text and file parts. See
[Files](files.md). The model picker under the box sets this session's own
model; **Tenant model** clears it. See [Models](models.md).

Each tool call shows its tool, its server or skill, and its plugin. An MCP tool
shows as `server / tool`, with the name the model called it by when that
differs, such as `github / create_issue (as github__create_issue)`. A tool call
whose result was stored as an artifact links to it.

A turn paused by the [tool policy](tool-policy.md) shows an approval card for
each held call: its tool, why it is held, and its input. **Approve** sends that
exact call; **Deny** fails it to the model as `tool.denied`. See
[Control](control.md).

### Inspector

The inspector has four tabs, the same for an agent and a flow:

| Tab        | Shows                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Agent**  | **Version**: the agent version the session pinned, named `name@n`, laid out as a spec or as JSON. **Workspace**: where the session runs. It shows the workspace (with **Open workspace**), whether it is kept, its sandbox, harness, and allowed hosts, what its MCP servers get from the workspace's secrets, its disk, the connections its sandbox opened during this session's turns, and the other sessions in it. Read-only. |
| **Files**  | **Workspace**: the files of the workspace the session runs in, from every session there and its uploads. **This session**: the session's own files. A file opens in the artifact inspector.                                                                                                                                                                                                                                         |
| **Events** | **Log**: history and live events, in three views: **Agent** (what the agent saw and did), **Runtime** (what the Runtime did to the session), and **All**. Filter by agent and type, and export as JSON or CSV. **Trace**: a turn's [trace](traces.md) as a waterfall; a span's **Open event** opens its log row, and an event's **Open trace** opens its turn. A flow adds **Progress** (its stages, live) and **Iterations**, and opens on Progress. See [Events](events.md). |
| **Usage**  | What the session cost: tokens by kind (cached, uncached, cache write, output), one bar per model call, compactions, the calls by turn, and subagents. A call's **View event** opens it in the Events tab. See [Models](models.md).                                                                                                                                                                                                     |

`?inspector=` names the tab and `?view=` its view. Older names still open their
place: `manifest` opens Agent (`view=deployed` its Workspace view),
`environment` opens Agent's Workspace view, `record` and `artifacts` open
Files, and `tree` and `iterations` open the Events tab's flow views.

## Agents

The agents list (`/agents`) has one row per [agent](agents.md): its name and
description, its latest version (marked when published from a folder), the
kind of sandbox its sessions get (`pod` or `none`), how many workspaces' sandboxes
were last pointed at it, and when it was saved. Search by name or description,
and filter by **Kind**, **Driven by** (Model loop or Flow), and **Workspaces**
(In use or None yet).

A row opens the agent beside the list (`/agents/<name>?version=<n>`), with a
**Version** picker, its description, the workspaces whose sandbox runs it, and
three views:

| View         | Shows                                                                                                                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Spec**     | The version as a readable spec: its harness section, then its runtime section, one line each. A line opens its part of the manifest as JSON. A flow's stages are drawn first.                                                         |
| **Source**   | The folder the version was published from, read-only, as a tree. Each file is marked when it was added or changed since the version before; removed files come last. A file opens as text, or as its size. A JSON version has no source. |
| **Sessions** | The sessions on the version shown, or on any version, each with its version, workspace, and status.                                                                                                                                    |

The agent's ⋯ has **New session on vN…**, **New workspace from vN…** (makes a
workspace whose first session runs that version), **View JSON**, and **Copy
name**.

Agents are not edited in Studio. Edit the agent's folder and publish its next
version with `nylorun apply`, or with **Upload folder…** on the list's toolbar.
Upload folder picks a directory in the browser, leaves out `.git`, `.hg`,
`.svn`, and `node_modules` as `nylorun apply` does, uploads the files the
Runtime does not hold yet, and shows the plan: what would change, its errors
and warnings, and the compiler's diagnostics by file, line, and column.
**Save vN** publishes it, refused if another publish came in between, and
opens its Source view. The folder needs an `AGENT.md` at its top. See
[Agents](agents.md) and [Agent manifests](../build/agent-manifests.md).

Studio does not delete agents. Use `nylorun agents rm`.

## A workspace

With one workspace picked in the **Workspace** filter, the sessions list
(`/sessions?workspace=<id>`) has a header above it. The header shows the
workspace's id (with a copy button), its state, whether it is kept or its
sessions' own (and when an unused one is deleted, its `deleteAt`), when it was
last used, the agent version its sandbox was last pointed at, its kind, its
owner, and its metadata. It has **New session here** and a ⋯ menu:

| Action                                         | Does                                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Edit metadata and owner…**                   | Change its metadata and owner guard.                                                     |
| **Keep until deleted** / **Stop keeping it…**  | Set `keep`. A workspace that is not kept is deleted once unused for the Tenant's retention. |
| **Stop compute**                               | For a pod: stop its sandbox.                                                             |
| **Reset disk…**                                | For a pod: start it again on a new, empty volume.                                        |
| **Delete workspace…**                          | Delete it, its vault, its disk, its disk versions, and every session in it. The confirm says how many sessions. While a session in it runs a turn, the Runtime refuses (`409 workspace_busy`): cancel the turn first. |

Its tabs (`?tab=`) each hold one table. A row opens its details on the right.
It opens on **Sessions**:

| Tab          | Shows                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sessions** | The sessions list, filtered on it.                                                                                                                            |
| **Files**    | What its sessions made and were sent, what was uploaded into it, and the input files its sandbox copies in.                                                   |
| **Disk**     | Its disk versions, newest first. **Snapshot now** keeps one; a row's **Browse**, **Restore…**, and **Delete…**. Not shown for kind `none`.                   |
| **Activity** | Its `workspace.*` events, newest first: its lifecycle and the connections its sandbox opened, filtered by type and result.                                    |
| **Vault**    | Its [secrets](credentials.md): each slot the agent version declares, with its type, what uses it, and whether it is set. **Set value** asks only for the value. Values are never shown. A secret no slot declares can only be deleted. |

## The Tenant

Selecting the Tenant at the top of the sidebar opens its page (`/tenant`). Its
header names the Tenant, its id, the model it runs, its sandbox, and how many
workspaces and sessions it holds. Its ⋯ has **Copy Tenant ID** and the resets,
each after a confirm, as `nylorun tenant reset` does (see
[Local Tenants](tenants.md)):

| Action                 | Deletes                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| **Reset sessions…**    | Every session, and every workspace a session made for itself. Agents, kept workspaces, and settings stay. |
| **Reset workspaces…**  | Every workspace, with its vault, its disk, and every session in it. Agents and settings stay.             |
| **Reset everything…**  | Every session, workspace, agent, and artifact, with model usage and budgets. Models, settings, tool policy, limits, and keys stay. |

A reset waits for the turns in progress to end.

The tabs follow in the order a turn meets them. The page opens on **Status**:

| Tab             | Shows                                                                                                                                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**      | The Tenant's checks (store, scheduler, model, schema), what runs it (harness, sandbox, event streams), and what it holds, each row linked to the tab that configures it.                              |
| **Models**      | The providers it has a credential for, the model it runs, and what each model reads. **Add Provider** connects one. See [Models](models.md).                                                          |
| **Compute**     | The sandbox the Runtime chose, the backends it found, the most an agent's runtime section may ask for, where harnesses may run, and what artifacts and skills may hold. **Edit compute settings…** saves only what it changes. |
| **Tool policy** | The [tool policy](tool-policy.md)'s rules, strictest first. A row opens one to edit; **Add rule** adds one. The policy is saved whole.                                                                 |
| **Limits**      | The [Runtime limits](limits.md) by group, each beside its default, a changed one in bold. A row opens one to edit; **Reset to default** drops it.                                                     |
| **Usage**       | What model calls used today, this month, and in all, and the budgets with what each period used. **Add budget** adds one. See [Models](models.md).                                                   |
| **Traffic**     | How the Runtime is running, read from the runtime's and the gateway's `/metrics` every 10 seconds. Nothing is stored. See [Monitor](../deploy/monitor.md#in-studio).                                 |
| **Keys**        | The application keys and signing keys, read-only. Make, rotate, and revoke them with `nylorun tenant keys` and `nylorun tenant signing-keys`.                                                           |
| **Audit**       | The Tenant's audit, newest first, each event with who acted. A type filter and **Load more**. See [Monitor](../deploy/monitor.md#audit).                                                              |

## Artifacts

An artifact opens from where it belongs: a session's **Files** tab, or a
workspace's **Files** or **Disk** tab. The inspector shows a numbered version
with its owner, its **Preview**, its **Versions**, and the **Changes** between
versions, and downloads it. `/artifacts` lists every artifact the Tenant
holds, newest first, filtered by kind, session, and labels. The sidebar has no
item for it.

## Old links

Links from earlier Studios still open their place. `/workspaces/<id>` opens
`/sessions?workspace=<id>`, and `/workspaces` opens `/sessions?workspaces=kept`.
`/agents/<workspace>/sessions/<id>` opens `/sessions/<id>`. `/environments`,
`/sandboxes`, and an `/agents/<id>` link with a workspace tab open the
workspaces on the sessions list. `/agent-manifests` opens `/agents`.
`/settings` opens the Tenant page.

## Embed Studio

An app can show Studio in an iframe. Embedding is opt-in: add the app's exact
origins once with `nylorun start --studio-embed-origin <origin>` (for example
`app://localhost`). The list is kept until `--studio-embed-origin-reset`, and
`nylorun status` shows it under `Embeds`.

1. Frame Studio's URL with `?embed=1`. Studio hides its own branding.
2. The app's backend mints a single-use login token with
   `mintStudioLoginToken` from `@nylorun/admin`. It needs the admin key, so it
   never runs in the page.
3. The page sends the token to Studio by `postMessage` in an `init` message.
   `init` can also carry a theme and a route.

The messages are typed by `@nylorun/agents/studio-embed`
(`StudioEmbedMessageSchema`). Studio sends `ready`, `session` once it has
redeemed a token, `route.changed` for each page it shows, `token.expiring` when it needs a new token, `open.external`
for a link that leaves Studio, and `error`. The app sends `init`,
`token.refresh`, `theme.changed`, and `navigate`. `studioRoute(tenant, place)`
builds a route for `init` and `navigate`:

<!-- doc-test: typescript -->
```ts
import { studioRoute } from "@nylorun/agents/studio-embed";

const route = studioRoute("ten_123", { session: "support-42" });
console.log(route); // /tenants/ten_123/sessions/support-42
```

## Security

Studio is for operators on this machine.

* It listens on loopback only (`127.0.0.1:4161` by default).
* No Runtime, admin, or Tenant key reaches the browser.
* Reach it on another machine through an SSH tunnel. Do not publish the port.

## Telemetry

Studio sends anonymous Google Analytics page views by default. A page view
carries the route's shape only, with every id replaced. It is off in CI, inside
an embedding app, and when the browser sends Do Not Track or Global Privacy
Control. Turn it off on this machine with:

```sh
npx nylorun local telemetry disable
```

`NYLORUN_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1` also disable it for one start.

## Next step

- [Sessions](sessions.md): Open sessions from code.
- [Workspaces](workspaces.md): Share a sandbox, files, and secrets between sessions.
- [Monitor](../deploy/monitor.md): Send the Runtime's telemetry to your own tools.
