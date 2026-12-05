# @nylorun/studio

The Studio server: the session dashboard and the trusted Runtime proxy on one
origin. It ships only as the `ghcr.io/nylorun/studio` image, which each local
Tenant runs as its `studio` Compose service. This workspace package is private
and is not published to npm. It depends only on `@nylorun/agents` and
`@nylorun/admin` among Nylorun packages.

## Using Studio

Developers never install this package. `nylorun` runs it for each Tenant:

```sh
npx nylorun start      # starts the project's Tenant, including Studio, and opens it signed in
npx nylorun studio     # signs a browser in
npx nylorun status     # reports Studio's health and URL
npx nylorun local logs studio
```

Studio publishes on loopback (`127.0.0.1:4161` by default) and the CLI opens it
as `http://localhost:<port>`. Each local Tenant's Studio has its own port and
session cookie; `nylorun studio --tenant <name>` opens any of them signed in.

## Login and access

Studio on this machine needs no sign-in: a request on the published loopback
address (`localhost` or `127.0.0.1` at Studio's port) with no session is served
as signed in, for the whole Tenant and no subject. A host in
`NYLORUN_STUDIO_ALLOWED_HOSTS` (a sign-in proxy) and an embedded Studio keep
their sign-in, below.

1. The CLI asks Studio for a login token: `POST /_studio/login-tokens` with the
   Host's admin key. The token is 256 random bits, single-use, and valid for
   two minutes. Its login URL is on the origin the CLI called (`localhost` or
   `127.0.0.1`).
2. The CLI opens `/login?token=…` (optionally `&next=/tenants/<id>`) in the
   browser and prints only Studio's origin. Studio consumes the token, sets an
   `HttpOnly`, `SameSite=Strict` session cookie for 30 days and redirects to
   `next` or `/`.
3. Except for an existing public Runtime artifact capability download, every `/_studio/*` request needs that cookie (or an embedded session's
   bearer, or the loopback address). The dashboard's files carry no data and the `/` redirect names only
   the Tenant id, so they need none. The `Host` header must be `localhost` or
   `127.0.0.1` on the published port, or a host in
   `NYLORUN_STUDIO_ALLOWED_HOSTS` (any other answers `421`);
   state-changing requests must carry the request's own `Origin`; Studio never
   sends CORS headers.
4. The session cookie (`nylorun_studio_session`, or
   `NYLORUN_STUDIO_SESSION_COOKIE`) is `v1.<issued>.<nonce>.<signature>`, an
   HMAC-SHA256 with a key derived from the admin key. Studio keeps no session state, so a
   session survives container restarts and ends after 30 days or when the admin
   key changes (`nylorun local reset`).
5. Behind a sign-in proxy, a request with no session that carries a JWT
   (`X-Forwarded-Access-Token`, or an `Authorization` bearer that is not a
   Studio session) signs in once the Runtime's `GET /v1/me` verifies it and
   reports the `studio` scope: Studio sets the same cookie, as
   `v3.<claims>.<signature>` naming the subject (for its log of state
   changes) and ending no later than the token. Without the scope it answers
   `403`; a token the Runtime refuses gets `401`. See
   [Studio behind a sign-in proxy](../docs/self-hosting/docker-compose.md#studio-behind-a-sign-in-proxy).

Studio serves its installation's one Tenant: there is no Tenant list, picker
or create. It reads the Tenant from the Runtime's `GET /v1/tenant` with its own
key, and `/` redirects to `/tenants/<id>`. While the Host cannot open its
Tenant, `/` answers `503` and points to `nylorun status` for the cause, the
dashboard shows the same, and Studio asks the Runtime again on the next request. The `/tenants/<id>` routes
and the `tenant` claim of embed login tokens stay (the embed contract); they
must name that Tenant, and any other id is an unknown Tenant (`404`).

A Tenant with no workspaces and no sessions shows its name, full Tenant id and Runtime
connection status, with a short link to the documentation; the workspaces appear when the
first is made. Existing sessions open with their original owner, agent and workspace.
The dashboard calls the Runtime through
`/_studio/tenants/<id>/runtime/…`, which the server forwards with Studio's key
(`deriveStudioToken(adminKey)`, derived from the admin key in memory; role
`studio`, which reaches the Runtime API and the Management API) and no
`Nylorun-Tenant` header. No installation Runtime, admin or Tenant key ever reaches
the browser.

Studio lists the Tenant's agents, sessions and workspaces, sends text, displays completed
assistant responses and tool inputs/results, restores history, observes
canonical SSE events, and cancels a turn. Every session runs an agent version, which it
pins when it opens and keeps, in a workspace (protocol 19). Studio has a page for each:

| Route | Page |
| --- | --- |
| `/sessions`, `/sessions/<id>` | The sessions, and one session |
| `/sessions?workspaces=kept`, `/sessions?workspace=<id>&tab=` | The sessions in kept workspaces, and one workspace above the sessions in it |
| `/agents`, `/agents/<name>?version=<n>` | The agents, and one agent's versions beside them |
| `/tenant?tab=` | The Tenant's configuration |
| `/artifacts` | Every artifact the Tenant holds |

Each id or name is one percent-encoded segment. Studio opens on the sessions (`/`
redirects to `/sessions`). The sessions list shows every session, newest activity first:
the agent version it pinned, its workspace, who started it, its last activity and its
status, filtered by `?agent=<name>`, a workspace and `?status=`. The **Workspace** filter
is every workspace, the kept ones (`?workspaces=kept`), or one (`?workspace=<id>`), found by
id or metadata or typed; it filters the list Studio read whole, as the sidebar does. Last
activity is the session's last committed event, else when it opened; a Runtime without
`session-reads` shows no times. One workspace picked shows [its header](#workspaces) above
the list.
Each session (`/sessions/<id>`) shows chat beside an inspector of four tabs, one per kind
of data and the same for agent and workflow sessions: **Agent** (the version it runs and
where), **Files** (what it and its workspace hold), **Events** (what happened) and
**Usage** (what it cost). `?inspector=` names the tab and `?view=` its view. **Agent** has
two views. **Version** (`view=version`) shows the loop manifest the session pinned when it
opened
(`GET /v1/sessions/{id}/manifest`, Host feature `session-reads`; without it, the harness
section of the agent version it pinned), named `name@version`, and says when the agent
has a newer version: a session keeps the version it started on, and a new session takes
the latest. It
lays the manifest out as the agent and Tenant pages do, one line per item (a line opens its
JSON below it), with a flow agent's stages drawn atop it and, when its workspace has a
sandbox, the sandbox's tools. **Workspace** (`view=workspace`) shows where it runs (below).
**Files** lists, in its **Workspace** view (the default), the files of the workspace the
session runs in: every session's there and its uploads (`GET /v1/artifacts?workspace=`),
since sessions in one workspace share its `/workspace`; its **This session** view
(`view=session`) lists the session's own. **Events** is the session's
event log; a workflow session adds **Progress** (its tree, live) and **Iterations**,
and opens on Progress.
**Usage** shows the session's recorded model usage (tokens in and out, cache reads
and writes, reasoning tokens, cost and model calls) and each model call, read again
when a turn ends. The header's inspector button hides the inspector and gives the
chat the whole width; the browser remembers the choice. A chat message shows its
time while it is hovered or focused.

The sidebar has **New session** and two groups, and each group's name opens its page:
**Sessions** lists the most recent sessions, each with a dot for its status, and a count of
those that wait on a person; **Agents** lists each agent with its latest version. Workspaces
have no item: they are a filter of the sessions. The sidebar's header shows the Tenant and the Runtime's
status, and selecting the Tenant opens its page (`/tenant`), which holds its models and the
rest of its configuration.
### New session

**New session**, at the top of the sidebar and on the sessions list, opens the picker. It asks
the **Agent**, a **Message** (⌘/Ctrl+Enter starts the session) and **Files**. **Advanced
options**, folded, hold the rest with their defaults, and their header says them
(`Its own workspace · Latest version`) or only the choices that differ:

- where it runs (**Workspace**): **Its own** (the default; not kept, so it goes with the
  session, or once unused for the Tenant's retention), **an existing workspace** (found by
  id or metadata, with whether it is kept and, if not, when it is deleted: `deleteAt`), or
  **an earlier session's workspace**;
- the **Version**: the latest by default, or an earlier one (a session stays on the version
  it started on);
- the session's metadata, one `key=value` per line.

**Start** sends `PUT /v1/sessions/{id} { agent, workspace?, metadata? }` (owner
`local-developer`; `workspace` is a workspace id, or a session id meaning its workspace),
uploads the files into the session (`POST /v1/artifacts?sessionId=`), sends the message as
text and file parts, and opens the session; with no message and no files it opens waiting for
one. A refusal shows the Runtime's message and its fix: a
`409 workspace_sandbox_mismatch`, while a session in that workspace runs a version with
other sandbox settings, says to wait for its turn, cancel it, or open the session in
another workspace. A session that opened but whose message was refused stays; **Start** sends
the message again. A workspace's **New session here**, a session's ⋯, and an agent's
**New session on vN…** open the picker on that workspace, session's workspace or version,
with Advanced options open so that choice shows.
A workspace whose owner guard names another owner offers none.
With no agent yet the picker still opens: its Agent field says **No agents yet**, how to publish
one (**Upload folder** on Agents, or `nylorun apply`) and links to Agents (**Create an agent**);
the rest waits.

A session's **Agent** tab, in its **Workspace** view, shows where it runs: its workspace (linked to the
sessions list filtered on it), whether it is kept, its kind, state and compute, the agent version the session opened on beside the
one its sandbox was last pointed at, the harness, sandbox and allowed hosts, what its MCP
servers get from the workspace's secrets
(`POST /v1/tenant/credential-coverage { agent, workspace }`: covered, or no credential), its latest disk version, the connections its sandbox opened
while this session's turns ran, and the other sessions in it. It only reads: a
reset, a restore or a secret change applies to every session in the workspace, so
those stay on the workspace's header. The tab names before still open their place:
`?inspector=manifest` opens Agent (`view=deployed` its Workspace view), `environment` its
Workspace view, `record` and `artifacts` open Files, and `tree` and `iterations` open
Events' workflow views.

### Embedding

An app that embeds Studio (`?embed=1`) opens a page with `init.route` or `navigate`, and
Studio reports each page it shows in `route.changed`. A session's page is
`/tenants/<id>/sessions/<sessionId>`, its own canonical route (it no longer moves under its
workspace); `/agents/<name>`, `/workspaces/<id>` and the lists are the others.
`studioRoute(tenant, place)` from `@nylorun/agents/studio-embed` builds them. An embed route
holds no query, so a workspace's stays `/workspaces/<id>` (and the list `/workspaces`):
Studio opens it as the sessions list filtered on it, and reports `route.changed` with
`/tenants/<id>/sessions`.

Tool calls show the tool by its identity: an MCP tool as `server / tool` (the server's own name
for it), with the name the model called it by when that differs, such as
`github / create_issue (as github__create_issue)`; any other tool by the model's name.
A session paused on a tool call the Tenant's tool policy holds shows an approval card with the
tool by the same identity (and what the model called it), why it is held and its input, with
**Approve** and **Deny**. Token streaming is deferred.

### Attachments

The message card's paperclip, a paste or a drop attaches files; each shows as a chip
(an image's thumbnail, else a file icon, with its name and size) until the message is
sent. Any file goes, whatever the active model reads (protocol 15): the agent's
harness decides how its model sees each one, and tells the model when it cannot read
one. Studio sends files as they are: it resizes and converts nothing. On **Send** each new file is uploaded into the session
(`POST /v1/artifacts?name=…&sessionId=…` through the proxy, which checks the session
exists, or `?workspace=…` for a workspace that exists, needs a `Content-Length` and streams the bytes, refusing a file over
`maxUploadBytes` when the Studio server sets one; it has no default, so a file is held only to
the Tenant's artifact limits, `/v1/tenant/artifacts`), then the message goes as text and file parts
(`session.inputParts`). When the message fails, the draft and its chips stay, and a
resend reuses the files already uploaded. In the chat, a message's files
show their name, type and an image's thumbnail, and open the artifact.

The Tenant page's **Models** tab shows each connected provider's model's **Inputs** (protocol 12): what its
catalog reads (its `inputs` less `addableInputs`) checked and fixed, and what the
operator may add (`addableInputs`: images, PDF, Office documents, audio or video,
as the model's API carries them) as checkboxes that call `models.setInputs()`. A type
the model neither reads nor may add is not shown. The custom endpoint's form sets
Images, PDF, Audio and Video in `settings.inputs` (text only when none).

## Workspaces

A workspace (protocol 19) is where sessions run: its sandbox (kind `pod`, a sandbox on
the Tenant's cluster, or `none`), one vault of secrets, versions of its disk, and the
sessions in it. It names no agent: its sandbox follows the agent version of the sessions
that run in it. One Studio makes is kept until it is deleted; one a session made for
itself (`keep: false`) goes with its last session or the Tenant's retention.

Studio reads the Tenant's workspaces whole (`GET /v1/workspaces`) for the sessions list's
**Workspace** filter and the new-session picker; a workspace is not a page of its own. With
**Kept workspaces** picked (`/sessions?workspaces=kept`), the toolbar has **New workspace**
(`PUT /v1/workspaces/{id} { owner?, metadata? }`): its id, owner guard (`local-developer` by
default) and metadata, and the agent and version its first session runs, which opens next.

With one workspace picked (`/sessions?workspace=<id>`), a header above the list shows its id
(with a copy button), its state, whether it is kept (and, when it is not, when it is deleted
if unused: `deleteAt`), when it was last used (its latest session activity or `lastUsedAt`),
the agent version its sandbox was last pointed at (linked to it), its kind, owner guard and
metadata, with **New session here** and a ⋯ menu: **Edit metadata and owner**
(`PATCH /v1/workspaces/{id}`), **Keep until deleted** or **Stop keeping it…**
(`PATCH … { keep }`), **Stop compute** and **Reset disk** for a pod, and **Delete
workspace**, which deletes every session in it too (`DELETE /v1/workspaces/{id}`); its
confirmation names how many sessions go with it, and a refusal (`409 workspace_busy` while
a session in it runs a turn) shows the Runtime's message and its fix. The app header's
Refresh reads the workspace and its open tab again; the breadcrumb names it.

Its tabs (`?tab=`) are one full-width table each, of single-line rows, with a search,
filter menus and a count; a row's actions are behind its ⋯ and a row opens its
details in a panel on the right. It opens on its sessions:

- **Sessions**: the sessions list, filtered on it. None is marked special.
- **Files**: what its sessions made and were sent, and what was uploaded into it
  (`GET /v1/artifacts?workspace=<id>`), and the input files its sandbox copies in,
  filtered by source and session; a row opens the artifact inspector.
- **Disk** (not for kind `none`): its disk versions, newest first. **Snapshot now**
  (the toolbar's ⋯) keeps one; a row's **Restore** puts one back (a pod gets a new
  volume seeded before the next turn), **Delete** removes one, and **Browse** (or the
  row) opens the version in the artifact inspector (files and changes), since the
  versions are versions of a folder artifact the workspace owns.
- **Activity**: its events, newest first, read on from the last one it holds: its
  lifecycle (`workspace.*`) and the connections its sandbox opened
  (`workspace.egress`), filtered by type and result; a row opens the event.
- **Vault**: the slots the agent version its sandbox was last pointed at declares, each
  with its type, what in the harness uses it and whether the vault holds a value.
  Everything but the value is the agent's, so **Set value** asks only for it (a token, a
  secret value, a variable's value, or a headers slot's name and value rows) and sends
  `PUT /v1/workspaces/{id}/secrets/{name} { value }` (or `{ headers }`); the panel shows
  what the agent says of the slot (its description, what uses it, where it is sent and
  how, and whether it is required). A secret no slot declares can only be deleted.
  Secret reads return names, types and bindings, never values.

The tabs it had before still open their place: `?tab=overview` opens Sessions,
`artifacts` Files, `secrets` Vault and `events` Activity; `setup`, `manifest`, `triggers` and `memory`
open Sessions.

## The Tenant

`/tenant` is the Tenant's page; the Tenant at the top of the sidebar opens it. Its
header names the Tenant, its id, the model it runs, its sandbox and how many workspaces and
sessions it holds (`GET /v1/tenant`); its ⋯ copies the id and resets the Tenant
(**Reset sessions…**, **Reset workspaces…**, **Reset everything…**, each after a confirm:
`POST /v1/tenant/reset { scope, activeWork: "drain" }`). One row of tabs follows, in
the order a session's turn meets them (`?tab=`; it opens on **Status**):

- **Status**: the Tenant's checks (store, scheduler, model, schema), what runs it
  (harness, sandbox, event streams) and what it holds (workspaces, sessions, uncertain
  effects), each row linked to the tab that configures it.
- **Models**: the providers it has credentials for, the one it runs, and each model's
  inputs, below.
- **Compute**: the sandbox the Runtime chose and the backends it probed, the most an
  agent's runtime section may ask for (allowed hosts, resources, idle, stop grace, how
  many workspaces), where harnesses may run, and what artifacts and skills may hold
  (`GET /v1/tenant/sandbox`, `/artifacts`, `/skills`). **Edit compute settings…** saves only the parts it changes (`PUT` each): the
  sandbox settings it puts are the stored ones (`config`) with the changed fields set, so
  `placement` and every setting left to its default stay as they were.
- **Tool policy**: the rules the Tool Gate applies to every MCP tool call,
  strictest first (effect, tool, manifest, when, reason; `GET /v1/tenant/tool-policy`).
  A row opens it to edit; **Add rule** adds one; the policy is saved whole
  (`PUT /v1/tenant/tool-policy`). A rule names an agent, so it covers every session
  of it: an agent beside the list notes the rules on each MCP server, read only.
- **Limits**: the Runtime limits by area, each beside its default (a changed one in
  bold), searched and filtered by group and by whether it changed
  (`GET /v1/tenant/limits`). A row opens it to edit, in its unit (`10 MiB`, `15 min`);
  **Reset to default** drops it. Only the limits that differ from their defaults are
  saved (`PUT /v1/tenant/limits`).
- **Usage**: what model calls used today, this month and in all
  (`GET /v1/tenant/usage`), and the budgets that cap them, each with what its period
  used (`GET /v1/tenant/budgets`); a row edits one, **Add budget** adds one, and they
  are saved whole (`PUT /v1/tenant/budgets`). `nylorun tenant calls` exports every call.
- **Keys**: the application keys and the signing keys, read only
  (`GET /v1/tenant/keys`, `/signing-keys`): they are made, rotated and revoked with
  `nylorun tenant keys` and `nylorun tenant signing-keys`, so Studio cannot lock out
  an application or end its tokens.

`/settings`, `/settings/overview` and `/settings/models` open the page and its Models
tab.

### Agents

The agents page (`/agents`) lists the Tenant's agents (`GET /v1/agents`) in single-line rows:
each name with its description, latest version, the kind of sandbox its sessions get
(`flow · …` for a flow), how many workspaces' sandboxes were last pointed at it and when
it was published (and by whom, on hover), searched by name or description and filtered by
kind, type (model loop or flow) and whether a workspace runs it; a version published from
an agent folder is marked beside its number. A row opens the agent beside the list
(`/agents/<name>?version=<n>`; the list keeps its name, version,
kind and workspaces, and shows beside it only where both fit): a version picker, its
description, the workspaces whose sandbox runs it (each linked to its page, with the
version), and two views of the version. **Spec** is the version as a readable spec, its
**Harness** section (instructions, tools or a flow's agents, skills, MCP servers; a
flow's stages drawn as a diagram first) then its **Runtime** section (compute, lifecycle,
network, setup and input files, vault slots, limits), one line each; a line opens its
part of the manifest as JSON. **Source** (`&view=source`) is the agent folder the version
was published from, read only: its files as a tree, each marked when it was added or
changed since the version before (`source/diff`), with the removed ones last; a file
opens beside it, its text (up to 256 KiB) or, for one that is not text, its size. A
version published as JSON has no source, and says so. **Sessions** (`&view=sessions`) lists
the sessions on the version shown, or on any version, each with its workspace and status.
Its ⋯ opens the new-session picker on the version shown (**New session on v<n>…**), makes a workspace
whose first session runs it (**New workspace from v<n>…**), shows the whole manifest as
JSON, or copies its name. `/agent-manifests`, `/agent-manifests/<name>` and the Tenant's
Manifests tab before (`/tenant?tab=manifests&selected=<name>`) open it so too.

Agents are not edited in Studio: edit an agent's folder in its repository, and publish
its next version with `nylorun apply` or **Upload folder…**. Upload folder picks a
directory in the browser and leaves out `.git`, `.hg`, `.svn` and `node_modules`, as
`nylorun apply` does. Studio hashes each file (SHA-256, WebCrypto), uploads the ones the
Runtime does not hold (`HEAD`, then `PUT /v1/files/sha256:<hex>`), and sends the folder by
hash for the plan (`PUT /v1/agents/{name}?dryRun=true`,
`application/vnd.nylorun.folder+json`): what a save would change, its errors and warnings,
and the compiler's diagnostics by file, line and column. **Save v<n>** saves it under
`If-Match`, so a save in between is refused, and opens its Source view. The manifest takes
the name `AGENT.md`'s frontmatter gives it, or else the directory's.

Old links redirect, including in embeds: `/workspaces/<id>?tab=…` to
`/sessions?workspace=<id>&tab=…`, and `/workspaces` to `/sessions?workspaces=kept`
(`?keep=false` to `/sessions`; the list's other filters are dropped); a session's page
under its workspace (`/agents/<workspaceId>/sessions/<id>`) to `/sessions/<id>`; a
workspace's page and list from when they lived at `/agents` (`/agents/<id>?tab=…`,
`/agents?state=…`) to that workspace or the kept ones; `/environments/<id>` and
`/environments?selected=<id>&tab=…` to the workspace, `/environments` to the kept ones,
`/settings/credentials?environment=<id>` and `/vault?environment=<id>` to its Vault tab
(without one, to the kept ones), and `/sandboxes` to the kept ones. Pages keep their
selection and tabs in the URL.

## Artifacts

Artifacts open from where they belong: a session's Files tab, a
workspace's Files and Disk tabs; the sidebar has no entry for
them. `/artifacts` is every artifact the Tenant holds, newest first, 50 at a
time with **Load more** (`GET /v1/artifacts?limit=50`, Host feature
`artifact-reads`), filtered by kind, session and labels (`?kind=`,
`?sessionId=`, repeated `?label=key=value`). Each row names its owner: a session
(linked to it), a workspace's disk (`artifact.agentId`, linked to its Disk tab), or
the Tenant itself, such as an input file an application uploaded for a pod. A Host
without `artifact-reads` gets a session lookup instead, and Studio never reads the
unbounded list. Any artifact also opens by id
(`/artifacts?selected=<id>&version=<n>`), which keeps existing and embedded
links working.

The inspector pins a numbered version and shows metadata (with its owner),
version history, bounded previews, exported folder files and changes between
adjacent versions. Session artifact events and versioned message file parts open
that exact version, as do the artifacts a harness stored a large tool result in: a tool call
links each artifact its result names (`{artifactId, version, size}`, whole or per part). Text previews stop at 256 KiB; raster images at 10 MiB. HTML
and SVG appear as escaped source. Downloads stream through the proxy as
attachments using a 60-second capability minted by the existing Runtime API,
including in embeds. No full-file browser buffer is used for downloads. Studio
never accesses databases, Kubernetes or object storage. Uploads are a message's
attachments only; deletion and sharing are deferred.

Run `npm run check --workspace @nylorun/studio` for package and unit checks, and
`npm run test:e2e --workspace @nylorun/studio` for public-API browser fixtures
(requires Playwright Chromium).

## Design

The dashboard uses shadcn/ui on the Zinc base color, zinc and white everywhere, and color only in
charts, which take the Sage scale (`--chart-1` to `--chart-5` in
`web/src/index.css`). State is a grey dot and a word (`web/src/lib/status.ts`):
the darker the dot, the more it needs you. Nylorun's type ships in the image,
with no font request to a third party: Space Grotesk for headings, DM Sans for
text and JetBrains Mono for ids.

## The image

```sh
docker build -f studio/Dockerfile -t nylorun-studio:dev .   # from the repository root
NYLORUN_STUDIO_IMAGE=nylorun-studio:dev nylorun start        # run it for the Tenant
```

The container entry is `dist/server-main.js`:

| Variable | Meaning |
| --- | --- |
| `NYLORUN_RUNTIME_URL` | The Runtime, e.g. `http://runtime:4000` (required) |
| `NYLORUN_ADMIN_KEY_FILE` | `host-credentials.json`, mounted read-only (required) |
| `PORT` | Listen port inside the container (default `3000`) |
| `NYLORUN_STUDIO_PUBLIC_PORT` | The published loopback port the browser uses |
| `NYLORUN_STUDIO_ALLOWED_HOSTS` | Extra `Host` values Studio serves behind a sign-in proxy, comma-separated, such as `studio.acme.dev` (default none). See [Studio behind a sign-in proxy](../docs/self-hosting/docker-compose.md#studio-behind-a-sign-in-proxy) |
| `NYLORUN_STUDIO_SESSION_COOKIE` | The session cookie's name, `[A-Za-z0-9_-]+` (default `nylorun_studio_session`). `nylorun start` sets `nylorun_studio_<tenant>`: browsers share cookies across ports, so Studios on one host need their own |
| `NYLORUN_STUDIO_FRAME_ANCESTORS` | Exact origins that may frame the dashboard (default none) |
| `NYLORUN_STUDIO_ANALYTICS_ID` | Google Analytics measurement id for anonymous page views (default none: no analytics). `nylorun start` sets it unless telemetry is off; see [Telemetry](../cli/nylorun/README.md#telemetry) |

`npm run build` type-checks and builds the server (`dist/*.js`) and the
dashboard (`dist/web`). `startStudioServer()` is exported for tests.

For repository development, see [CONTRIBUTING](../CONTRIBUTING.md).
