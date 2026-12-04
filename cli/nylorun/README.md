# nylorun

Sets up and runs local Nylorun Tenants (the Runtime and Studio, in Docker
Compose, one Tenant per project), and is the client of a Tenant's APIs, local or
remote. It needs nothing in your project; run it with `npx` in the project's
directory:

```sh
npx nylorun start   # create (first run) and start this project's Tenant, and the Project link
npx nylorun stop    # stop it; volumes (and the Tenant's data) are kept
```

A local Tenant is one installation: one Runtime with its own Postgres, Restate
and S2, serving exactly that Tenant, and its name is the Tenant's name.
`nylorun start` in a project creates the project's Tenant (the Runtime creates
it on its first start) and links the project to it; anywhere else, it starts
the Tenant `default`. Projects that must not share agents, credentials or
history run separate Tenants. The `tenant`, `agents`, `workspaces` and `apply` commands act on a
Tenant over its APIs, so they work on a remote installation too
([below](#remote-installations)). Depends on `@nylorun/core`,
`@nylorun/admin` and `@nylorun/agents` among Nylorun packages and never imports
`@nylorun/runtime`; `start`, `stop` and the `local` commands load neither
`@nylorun/agents` nor `@nylorun/admin`.

Prerequisites, installed by the developer (nylorun never downloads them): Node
24 or newer, and Docker with Compose v2 ([Docker
Desktop](https://www.docker.com/products/docker-desktop/),
[OrbStack](https://orbstack.dev), [Colima](https://github.com/abiosoft/colima) or
another engine). On Windows, install them inside
[WSL2](https://learn.microsoft.com/windows/wsl/install); native Windows is not
supported.

```sh
npx nylorun doctor                 # Node 24+, Docker, Compose v2, and the Tenant's health
```

## Commands

The installation's lifecycle is a handful of top-level commands; everything else
is in a group that follows the API it uses. Every group and command takes `--help`
(or `-h`), which prints its own usage and exits 0.

```sh
nylorun up|start [--tenant <name>] [--no-link] [--no-studio] [--allow-downgrade] [--studio-embed-origin <origin>]... [--studio-embed-origin-reset] [--restate-ui]
                                   # create (first run) and start the Tenant; link the project; print the URLs
                                   # --restate-ui (or NYLORUN_RESTATE_UI=1): publish Restate's UI on loopback for this start
nylorun down|stop [--tenant <name> | --all]   # stop the containers (--all: every Tenant's); keep volumes
nylorun status [--tenant <name>] [--json]   # the Tenant, its Host root and id, services, endpoints, Runtime health
nylorun studio [--tenant <name>] [--no-open]   # sign a browser in to Studio on the Tenant; starts it if needed
nylorun doctor [--json]            # prerequisites and the Tenant's health
nylorun doctor sandbox [--tenant <name>] [--json]   # the sandbox backend the Tenant's Host offers

# apply, agents, workspaces, sessions, artifacts: the Runtime API (an application key, or NYLORUN_TOKEN)
# every one takes --tenant <name>, and --as <subject> [--scope <scope>]... to act for a person
nylorun init <path> [--description <text>] [--example]   # write <path>/AGENT.md, a new agent folder named after the last segment
nylorun check [<dir>...] [--fix] [--explain] [--json]  # compile each agent folder offline: every problem by file, line and column; --fix makes the fixable ones' edits; --explain prints each engine feature on, and what it adds
nylorun apply [<dir>...] [--dry-run] [--if-match <n>] [--watch [--save]]   # plan, then publish each folder (AGENT.md or agent.manifest.json), its files uploaded
nylorun chat <agent>[@<n>] [--workspace <id|session>] [--session <id>] [--message <text>]   # send each line (or --message), print each reply
nylorun migrate v8 <agent.json> [--runtime <environment-manifest.json>] [--name <name>] [--out <dir>]   # the three files from a v7 manifest; reads no Runtime
nylorun migrate folder <dir> [--out <dir>]   # the agent folder of a three-file folder; reads no Runtime
nylorun migrate folder <dir> --to 2   # make an agent folder agent-folder/2, declaring what it gets today
nylorun migrate folder <dir> --to 3   # make an agent-folder/2 folder agent-folder/3, with the Runtime's plugins
nylorun migrate pod [<dir|file>]   # rewrite runtime kind virtual (removed) to pod in its JSON files; names code to change by hand
nylorun export --folder <name>[@<n>] [--out <dir>]   # the agent folder of a published agent (JSON or TypeScript)
nylorun pull <name>[@<n>] [--out <dir>]   # the folder a version was published from, byte for byte
nylorun agents list [--json]       # name, latest version, runtime kind, harness, sessions
nylorun agents get <name>[@<n>] | versions <name> | diff <name> <from> <to> | rm <name>
nylorun workspaces list [--metadata <key=value>]... [--keep | --no-keep] [--state <s>] [--limit <n>] [--cursor <c>] [--json]
nylorun workspaces get|stop|reset|rm|snapshot|versions <id>   # rm deletes every session in it too
nylorun workspaces create [--metadata <key=value>]... [--owner <user>] [--no-keep]   # a new ws_… id
nylorun workspaces put <id> [--metadata <key=value>]... [--owner <user>] [--keep | --no-keep]   # create it, or change it
nylorun workspaces restore <id> <version|latest>
nylorun workspaces delete-version <id> <version>
nylorun workspaces events <id> [--from <n>] [--types <type,…>] [--since <time>] [--until <time>]
nylorun workspaces secrets list|get|put|rm <id> [<name>] [<secret.json|->]   # put without a file: a slot's value on stdin
nylorun sessions list [--agent <name>] [--workspace <id>] [--status <s>] [--owner <user>] [--metadata <key=value>]... [--limit <n>] [--cursor <c>] [--json]
nylorun sessions create --agent <name>[@<n>] [--workspace <id|session>] [--metadata <key=value>]... [--owner <user>] [--id <id>] [--info <json>] [--message <text>]
nylorun sessions get <id>
nylorun sessions rm <id> | rm --metadata <key=value>...   # with its history; its own workspace goes with it
nylorun sessions send <id> [<text>] [--data <json>] [--file <artifact>[@<version>]]... [--idempotency-key <k>] [--reject-if-busy]   # queued while a turn runs
nylorun sessions approve <id> <interaction> [--deny]
nylorun sessions respond <id> <interaction> <json>
nylorun sessions cancel <id> [--reason <text>]
nylorun sessions watch <id> [--follow] [--cursor <c>]   # events as JSON lines until interrupted
nylorun sessions history|usage|calls [--tool]|trace <id> …
nylorun sessions exec <id> [--timeout <s>] -- <command>...   # bash in the session's sandbox
nylorun artifacts list [--session <id>] [--label <key=value>]... [--limit <n>] [--cursor <c>] [--json]
nylorun artifacts get|tree|diff|link|rm <id> …
nylorun artifacts upload <file|-> [--name <name>] [--content-type <type>] [--session <id>] [--label <key=value>]... [--to <id>]
nylorun artifacts download <id> [--version <n>] [--output <file>]
nylorun artifacts zip <id> [--version <n>] --output <file>

# tenant: the Tenant's settings (Management API, a management key)
nylorun tenant reset [--sessions|--workspaces|--all] [--yes] [--tenant <name>]
nylorun tenant keys put <id> [--management] [--tenant <name>]   # create or rotate key <id>; prints it once
nylorun tenant keys list [--tenant <name>] [--json]   # id, role, when issued
nylorun tenant keys rm <id> [--tenant <name>]         # it stops working at once
nylorun tenant signing-keys list|rotate [--force]|revoke <kid> [--tenant <name>]
nylorun tenant models catalog|providers|get [--tenant <name>] [--json]   # the models the Runtime knows, the providers with a credential, the Tenant's model
nylorun tenant models set [--tenant <name>]           # sign in to a model provider and set the Tenant's model
nylorun tenant models set --provider <id> --model <id> [--base-url <url>] [--tenant <name>]   # the same, with an API key piped in on stdin (CI)
nylorun tenant models set --provider google-vertex --model <id> --host-identity --project <id> --location <location>   # the Host's Google identity, no key
nylorun tenant models select <provider> [--model <id>] [--tenant <name>]   # use another provider that has a credential
nylorun tenant usage [--scope tenant|manifest|turn] [--id <id>] [--period day|month|total] [--tenant <name>]   # calls, tokens and cost (JSON); manifest: the sessions of agent <id>
nylorun tenant calls [--after <cursor>] [--limit <n>] [--tenant <name>]   # every recorded model call as NDJSON, until caught up
nylorun tenant budgets [get | put <file|->] [--tenant <name>]       # the model spend caps: tenant, manifest (id: its name) or turn
nylorun tenant tool-policy [get | put <file|->] [--tenant <name>]   # the Tool Gate's rules
nylorun tenant settings sandbox|artifacts|skills|limits [get | put <file|->] [--tenant <name>]   # workspaces' sandboxes, artifact store and skill settings, Runtime limits
nylorun tenant coverage --agent <name>[@<n>] --workspace <id> [--tenant <name>] [--json]   # which secret of the workspace's vault each MCP server would get
nylorun tenant mcp inspect <url> [--server <name>] [--workspace <id>] [--sse] [--tenant <name>] [--json]

# local: the Tenants on this machine (Docker and kubectl)
nylorun local ls [--json]          # the Tenants on this machine, with their state, memory and URLs
nylorun local delete <tenant> --yes   # remove a Tenant: containers, volumes, Host root and vault key
nylorun local logs [service] [--tenant <name>] [-f] [--tail <n>]   # postgres, restate, s2-lite, rustfs, gateway, runtime, harness, studio, sandboxes
nylorun local reset [--tenant <name>] [--yes]   # delete the Tenant's volumes, Tenant directory and vault key; the next start creates it anew
nylorun local sandbox enable [--context <name>] [--tenant <name>] [--backend agent-sandbox|substrate] [--host-address <ip>] [--bind-address <ip>] [--probe-ports <allowed>,<denied>] [--no-pull]
nylorun local sandbox disable [--tenant <name>] [--delete-namespace]
nylorun local sandbox status [--tenant <name>] [--json]   # pods on a Kubernetes context (see Sandboxes)
nylorun local telemetry [status|enable|disable]   # Studio's anonymous usage analytics
```

`up` and `down` are the Docker Compose spellings of `start` and `stop`: `down`
stops the containers and keeps the volumes, so no Tenant data is lost. A command
that moved into a group, or was removed, exits 2 naming its replacement:
`nylorun logs`, `ls`, `delete`, `reset` and `telemetry` are under `local` (and
`sandbox enable|disable|status`); `nylorun key` and `mcp` are under `tenant`;
`nylorun sandbox ls|rm` and `nylorun environments` are `nylorun workspaces`;
`nylorun agent-manifests` is `nylorun agents`, the named, versioned definitions;
`nylorun agents save` and `apply --agent` are `nylorun apply`, which publishes;
`nylorun configure` is `nylorun tenant models set`. The verbs of the Agents of
protocol 16–18 under `nylorun agents` (`put`, `stop`, `reset`, `snapshot`,
`restore`, `secrets`, `events`) name `nylorun workspaces <verb>`; `pin`, `track`,
`fork`, `restart`, `triggers`, `runs` and `memories` are gone, since a session
keeps the version it opened on and memory and triggers are not served.
`nylorun dev`, `nylorun env` and the MCP OAuth `connect` subcommand of
`nylorun tenant mcp` (protocol 10: write a key or a gateway credential as a
workspace's secret instead) are gone.

The package's second command, `nylo`, was the Runtime client until nylorun took
its commands. It still ships, and a later release removes it: it names the
`nylorun` command that replaced each of its own and exits 2:

| `nylo` | `nylorun` |
| --- | --- |
| `nylo status` | `nylorun status` |
| `nylo reset [--sessions\|--environments\|--all]` | `nylorun tenant reset …` |
| `nylo access signing-keys …` | `nylorun tenant signing-keys …` |
| `nylo configure` | `nylorun tenant models set` |
| `nylo doctor sandbox` | `nylorun doctor sandbox` |
| `nylo env` | none: the SDKs read the Project link themselves |

## Tenants

Every command acts on one Tenant, chosen in this order:

1. `--tenant <name>`;
2. `NYLORUN_TENANT`;
3. the Tenant in the project's link (`.nylorun/link.json`, found from the
   working directory upwards);
4. for `start` in a project: the project directory's name, lowercased, with
   characters outside `[a-z0-9_-]` as `-`, and a suffix (`-2`, `-3`, …) when a
   Tenant of that name was created for another project directory;
5. outside a project, or `start --no-link`: the Tenant `default`.

In a project without a link, the commands other than `start` exit 2 and list
the Tenants on this machine. A name is lowercase letters, digits, `-` and `_`;
a Tenant id (`tn_…`) is refused: pass the Tenant's name (`nylorun local ls` lists
them).

Each Tenant has its own Host root `~/.nylorun/tenants/<name>/`, Compose project
`nylorun-<name>` (`NYLORUN_COMPOSE_PROJECT` overrides it), volumes, network and
ports. `NYLORUN_HOME` replaces the whole Host root (the Tenant's name then
comes from its `tenant.json`, the project directory or the Host root's own
name). nylorun 0.4 kept Host roots in `~/.nylorun/stacks/`: the first command
of this release moves them to `~/.nylorun/tenants/`, keeping their Compose
projects and volumes.

### Several Tenants

Tenants run side by side, each on its own ports, containers, network and
volumes ([The containers](#the-containers)); a running Tenant uses about
1.2 GB. Each Studio is on its own port, `http://localhost:<port>`, with its own
session cookie, so two Studios in one browser stay signed in;
`nylorun studio --tenant <name>` opens any Tenant's Studio signed in. `nylorun local ls`
lists them with their state, the memory their containers use (`MEMORY`: the sum
of `docker stats` over the containers labelled `dev.nylorun.tenant=<name>`, `-`
when stopped; `memoryBytes` in `--json`, `null` when stopped or unknown), the
Runtime's URL and Studio's:

```text
TENANT   STATE    MEMORY  RUNTIME                STUDIO                 PROJECT
api      running  1.2 GB  http://localhost:8790  http://localhost:4162  /Users/me/api
default  stopped  -       http://localhost:8787  http://localhost:4161  -
```

When other Tenants are running, `start` says so after its summary, on stderr
(without the size when Docker does not report it):

```text
Also running: default, api (about 2.4 GB). "nylorun stop --all" stops them all.
```

`nylorun stop --all` stops every running Tenant on this machine, keeping their
volumes; it cannot be combined with `--tenant` (exit 2).

A Tenant created by nylorun 0.5 keeps its data in volumes Compose named
`<project>_postgres`, `<project>_restate`, `<project>_s2` and
`<project>_workspaces`; this release names them `<project>-postgres`, … (see
[The containers](#the-containers)). `start` on such a Tenant exits 3 without
starting it, naming the old volumes: run `nylorun local reset --tenant <name>` to
start it fresh. `reset` and `delete` also remove the old volumes (and the old
network `<project>_default`).

A Tenant refuses only a Runtime older than its own database: `start` records
the pinned Runtime version in `host.json` (`runtimeVersion`) and exits 5 when
this nylorun pins an older one. Update nylorun, or pass `--allow-downgrade`
when both versions use the same database schema (otherwise the Runtime reports
the Tenant unavailable, `schema-too-new`). With `NYLORUN_RUNTIME_IMAGE` set,
the image's version is unknown: `start` does not check it and keeps the
recorded version.

## The Project link

`nylorun start` in a project waits until the Tenant is open
(`/ready`), then writes, in a `.nylorun/` directory (mode 0700, with
its own `.gitignore` of `*`):

- `link.json`: `{ "format": 3, "tenant", "tenantId", "hostUrl", "hostId" }`.
  `tenant` is the local Tenant's name; the Tenant id is information only:
  nothing in a request selects a Tenant.
- `credentials.json` (mode 0600): `{ "format": 1, "applicationKey",
  "principalId", "managementKey", "managementPrincipalId" }`, the application
  key `project` (for the Runtime API) and the management key
  `project-management` (for the Management API). A later `start` keeps the file
  while both keys still reach the Tenant (one authenticated read each);
  otherwise it writes the Tenant's `project` and `project-management` keys,
  which the Host root keeps in `project-credentials.json` (mode 0600) so every
  checkout linked to the Tenant shares them, or puts new ones through
  `nylorun-operate keys`. A file from an earlier release, with only an
  application key, keeps it and gains the management key.

Later starts reuse the Tenant and rewrite the link only when the Tenant's name,
URL, Host or id changed (after `nylorun local reset`, for example). When it writes a
new link, `start` seeds the Tenant from the project's `.env`: the model credential
(`MODEL_PROVIDER`, `MODEL`, `MODEL_PROVIDER_API_KEY`, `MODEL_PROVIDER_BASE_URL`,
or `.nylorun/auth.json`), unless the Tenant has a model or
`NYLORUN_DEV_MODEL=fixture`. `.env` never configures the containers.
`NYLORUN_SANDBOX` chooses nothing any more: every sandbox is a pod. A Tenant with
no sandbox pods yet gets a line saying so after `start`.

A fresh clone or a second worktree has no link: `nylorun start` there creates a
new Tenant, or `nylorun start --tenant <name>` attaches it to an existing one so
both share it. `--no-link` starts a Tenant without linking the working
directory (scripts). A link of an older nylorun (format 0 to 2) counts as no
link: `start` replaces it.

No key is derived from the admin key but Studio's. A project holds the
application key `project` and the management key `project-management`; a key
an older nylorun derived for it keeps working while it authenticates and is
replaced by the application key otherwise.

## Keys

Every Tenant serves the Runtime API, which takes **application keys**, and the
Management API (`/v1/tenant/*`), which takes **management keys**
([Identity and access](../../docs/self-hosting/identity.md#keys)). On a local Tenant,
`nylorun tenant keys` manages both through `nylorun-operate` in its runtime
container, so only this machine can issue a management key. On a remote
installation ([below](#remote-installations)) it manages application keys
through the Management API, and refuses `--management`.

`nylorun tenant keys put <id>` creates the application key `<id>` (or rotates it:
the previous key stops working at once) and prints it once on stdout; with
`--management` it puts a management key. `nylorun tenant keys list [--json]`
shows each key's id, role and when it was issued, never the keys; `nylorun
tenant keys rm <id>` deletes one. Ids match `^[a-z][a-z0-9-]{0,31}$`; `studio`
belongs to Studio and `bootstrap` to `NYLORUN_MANAGEMENT_KEY_FILE`, and both are
refused. Putting an id that holds the other role is refused. Give each app server
its own application key. On a local Tenant, the `tenant` and Runtime API
commands use the linked project's keys, or the keys `cli` and `cli-management`
they put once and keep in `<Host root>/cli-credentials.json` (mode 0600).

## MCP servers

An agent names its MCP servers by URL, and may name the runtime section's
secret slot each one authenticates with (`credential`); a session gets a
credential for a URL from the workspace it runs in
(`createSession({ agent, workspace })`): a secret of that workspace's vault, a
`bearer` token or a `headers` map, with `via` and an identity header when an MCP
gateway holds each person's sign-in. A session opened without a workspace gets
one of its own, with an empty vault, so put the secrets in a workspace and open
the sessions there. Write it with
`nylorun workspaces secrets put <id> <name>` (a slot's value on standard input) or
`nylorun workspaces secrets put <id> <name> <secret.json|->` (the secret's JSON
comes from a file or standard input, never the command line; for a slot, only
`{ "value": … }` or `{ "headers": { … } }`), with `--via <url>` and
`--tool-prefix <prefix>` for this installation's routing of a `bearer` or
`headers` secret (Host feature `secret-routing`: the write's `via` wins over the
slot's, the slot's tool prefix over the write's),
`client.workspaces.secrets.put(id, name, secret)` of `@nylorun/agents` (the
Runtime API, an application key) or in Studio.
The whole flow, with gateway recipes, is in
[Docker Compose reference](../../docs/self-hosting/docker-compose.md#mcp-servers).

`nylorun tenant mcp inspect <url>` shows what a remote MCP server offers before an
agent names it, through the Tenant's Management API
(`POST /v1/tenant/mcp/preview`, with the management key). The Runtime connects
with workspace `<id>`'s credential for `<url>` when `--workspace <id>` names one
(without it, no credential is sent), lists the tools within 15 s and calls none. It
prints a table of each tool's model name, input schema size, hints
(`read-only`, `destructive`, `idempotent`) and description, then the tools
renamed for the model. `--server` is the server name your manifest uses (default:
the host's name, `linear` for `mcp.linear.app`); `--sse` speaks the older SSE
transport; `--json` prints the Runtime's answer. A server that answers `401`
needs a credential: it says so, and names the server's sign-in from its
protected-resource metadata, since such a server needs a key in a workspace's
secrets or an MCP gateway that holds each person's sign-in. A server it cannot list exits 1 with
the reason (`mcp.unreachable` for an address the Runtime refuses).

## The containers

`nylorun start` writes `compose.yaml` and `.env` (mode 0600) under
`~/.nylorun/tenants/<name>/docker/` on every start; `.env` keeps the ports and
secrets chosen on the first run. The services are `postgres`, `restate`,
`s2-lite`, `rustfs`, `gateway`, `runtime`, `harness` and `studio`. Container, network and volume
names are global on the Docker engine, so each carries the Tenant's Compose
project, and each has the label `dev.nylorun.tenant: <name>`. For Tenant `shop`:

| Thing | Name |
| --- | --- |
| Containers | `nylorun-shop-postgres`, `nylorun-shop-restate`, `nylorun-shop-s2-lite`, `nylorun-shop-rustfs`, `nylorun-shop-gateway`, `nylorun-shop-runtime`, `nylorun-shop-harness`, `nylorun-shop-studio` |
| Networks | `nylorun-shop` (egress, published ports), `nylorun-shop-store` (internal: the stores), `nylorun-shop-harness` (the harness, the runtime and the gateway) |
| Volumes | `nylorun-shop-postgres`, `nylorun-shop-restate`, `nylorun-shop-s2-lite`, `nylorun-shop-rustfs`, `nylorun-shop-workspaces` |

The `harness` container (the Runtime image as `--service harness`) runs agent
turns and workspaces, apart from the `runtime` container. It holds only the
harness token (`NYLORUN_HARNESS_TOKEN` in `.env`) and mounts only the Tenant
directory's `sandboxes/`. `NYLORUN_HARNESS=in-process` in `.env` rolls back to running them in the
`runtime` container (no `harness` container); `nylorun status` shows which.

Postgres initialises the Tenant's database with C collation. Restate runs with
its own defaults. A running Tenant uses about 1.2 GB, most of it Restate; stop
the Tenants you are not using (`nylorun stop`, or `nylorun stop --all`). The Runtime and Studio images are pinned by
this release (`package.json` `nylorun.runtime` and `nylorun.studio`);
`NYLORUN_RUNTIME_IMAGE` and `NYLORUN_STUDIO_IMAGE` override them (local builds,
CI). Ports publish on loopback only: the Runtime on `8787` and Studio on
`4161`, or free ports chosen on the
Tenant's first start, avoiding the ports other Tenants keep, and kept in its
`.env`. Restate's UI and admin API (unauthenticated) are not published; `nylorun
start --restate-ui` (or `NYLORUN_RESTATE_UI=1`) publishes them for that start on
`9070` (or the port kept in `.env`), and the next start without it closes them.

`start`, `status`, `ls` and `nylorun studio` give Studio as
`http://localhost:<port>` (`studio.url` in `status --json`). Studio has no
password, and `start` opens no browser: it prints the URLs and says to run
`nylorun studio` to sign a browser in (`--no-open` is accepted and ignored).
`nylorun studio` asks the Studio container for a single-use login token with the
admin key (`POST /_studio/login-tokens`) and opens
`http://localhost:<port>/login?token=…` on the Tenant's page in the browser.
That sets a session cookie for 30 days, which survives Studio restarts, so the
printed URL keeps working in that browser. The token itself is never printed
unless no browser starts; `nylorun studio --no-open` prints the login URL (it
works once, for two minutes) instead.
Studio needs no login on its published loopback address (`localhost` or
`127.0.0.1` at its port): a browser on this machine is served as signed in. A
host behind a sign-in proxy and an embedding app keep their sign-in.

Browsers share cookies across the ports of one host, so each Tenant's Studio
sets its own session cookie, `nylorun_studio_<name>`
(`NYLORUN_STUDIO_SESSION_COOKIE`): signing in to one Studio does not sign you
out of another.

### Embedding Studio in a desktop app

A desktop or web app can show Studio inside its own window, in an iframe loaded
from Studio's URL (`studio.url` in `nylorun status --json`). Embedding is
opt-in: only exact origins listed in `NYLORUN_STUDIO_FRAME_ANCESTORS` (in
`~/.nylorun/tenants/<name>/docker/.env`) may frame it, and the list is empty by
default. Add the app's origins once with `nylorun start --studio-embed-origin
<origin>` (for example `app://localhost`, or a dev server's
`http://localhost:1420`); the list is kept across starts until
`--studio-embed-origin-reset`, and `nylorun status` shows it under `Embeds`.
Wildcards are refused. A Tenant started by an older nylorun keeps the origins it
had.

The app's backend mints a single-use login token for the Tenant with
`mintStudioLoginToken` from `@nylorun/admin` (it needs the admin key), and its
page passes the token to Studio by `postMessage`. The message contract is
`@nylorun/agents/studio-embed`.

### Telemetry

Studio reports anonymous page views to Google Analytics, so we can see which
parts of it are used. A page view carries the route's shape only: every Tenant,
agent and session id becomes `:id` (`/tenants/:id/agents/:id/sessions/:id`)
and the query is dropped. Nothing you send to agents, no names, keys or
responses, and no Google signals or ad personalization are collected. Studio
loads no analytics inside an embedding app, or when the browser sends Do Not
Track or Global Privacy Control.

It is on by default, and `nylorun start` says so the first time. Turn it off on
this machine with `nylorun local telemetry disable` (kept in
`~/.nylorun/telemetry.json`), or for one start with `NYLORUN_TELEMETRY_DISABLED=1`
or `DO_NOT_TRACK=1`. It is always off when `CI` is set. `nylorun start` decides
on every start and writes the result to `NYLORUN_STUDIO_ANALYTICS_ID` in
`docker/.env` (empty when off); `nylorun local telemetry` reports the current choice.

## Sandboxes

A session gets a sandbox from the workspace it runs in
(`createSession({ agent, workspace })`; protocol 19): a workspace has its own id
(`PUT /v1/workspaces/{id}`, `client.workspaces` in `@nylorun/agents`), a sandbox
with its `/workspace` disk and one vault of secrets, and outlives its sessions
when it is kept (`keep`). It names no agent: its sandbox follows the version of
the session that runs in it, so sessions running at once in one workspace need
the same sandbox settings (`409 workspace_sandbox_mismatch`). A session opened
without one gets a workspace of its own, deleted with its last session. Every
sandbox is a pod: kind `pod` runs in a pod on the Tenant's Kubernetes cluster
(below); kind `none` has no sandbox, and an agent with no runtime section is
kind `none`. Kind `virtual`, an emulated shell in the Runtime's harness, was
removed: `nylorun migrate pod` rewrites it in a project's files.

`nylorun workspaces list` lists the Tenant's workspaces with whether each is
kept, its kind, the agent version its sandbox runs, state, sessions, owner and
metadata; `nylorun workspaces rm <id>` deletes one, with every session in it, its
files and vault (refused while a turn runs in it). Neither starts a stopped
Tenant (exit 3). The Tenant's limits for workspaces
(`limits.environments`, `idle`, resources, network) are `PUT /v1/tenant/sandbox`
on the Management API (`nylorun tenant settings sandbox`).

### Pods on a cluster

`nylorun local sandbox enable [--context <name>]` prepares a Kubernetes context for the
Tenant's sandboxes as pods ([agent-sandbox](https://github.com/kubernetes-sigs/agent-sandbox)
v1.0.10). Without `--context` it uses a local cluster: `kind-nylorun` (made with
`kind create cluster --name nylorun`), else OrbStack's (`orbstack`) or Docker
Desktop's (`docker-desktop`), never the kubeconfig's current context; with none,
it says how to make one. `nylorun doctor` reports which it would use. It only
touches the context it uses. It installs the pinned agent-sandbox controller
when the cluster has none (and refuses another version), creates the namespace
`nylorun-sbx-<tenant>` with a ServiceAccount limited to Sandbox lifecycle, proves
with a probe that the cluster enforces NetworkPolicy (and refuses it otherwise),
lets pods reach only three ports on the Docker host, and adds the `sandboxes`
service to the Tenant: the one container holding the cluster credentials
(`<Host root>/sandboxes/`). On kind under Linux, pass `--host-address 172.17.0.1`.
The probe publishes two free ports on the Docker host. Behind a firewall that
opens only named ports to the pods, such as a cloud VPC's, pass two of them with
`--probe-ports <allowed>,<denied>`. Open both, so that only NetworkPolicy can
block the denied one.
A context that runs an earlier pin, such as v1.0.5, is refused too: upgrade its
controller yourself with `kubectl apply --server-side -f
https://github.com/kubernetes-sigs/agent-sandbox/releases/download/v1.0.10/sandbox.yaml`,
then run `enable` again.
`nylorun local sandbox disable` removes the service (`--delete-namespace` also deletes
the namespace and every sandbox in it). Sessions run in a pod when their
agent's `runtime.kind` is `pod`.

### Pods on Agent Substrate (preview)

`nylorun local sandbox enable --context <name> --backend substrate` runs the Tenant's pods as
[Agent Substrate](https://github.com/agent-substrate/substrate) v1.0 actors instead
(a preview). Actors suspend to a snapshot of their memory and resume where they stopped, which suits
sessions that are short and mostly asleep. The cluster needs Kubernetes 1.37 with Substrate v1.0
installed (its `ate-system` namespace and `api` Service): a kind cluster on Docker Desktop, made
with Substrate's own kind script, works. `enable` refuses a context without Substrate.

It only touches the context you name. It creates the namespace `nylorun-sbx-<tenant>` and a
ServiceAccount allowed only what the sandboxes service uses (its state ConfigMaps, a token for
itself, a port-forward to Substrate's API, Substrate's trust bundles, and reading worker pods),
and adds a `hosts` entry
to CoreDNS so that actors resolve the Tenant's edge, `nylorun-sbx-<tenant>.edge.nylorun.internal`,
to the Docker host. The edge is a TLS front in the `sandboxes` container, published on two host
ports (8793 and 8794 by default), through which actors reach the Harness API and the gates; its
certificate is made for that name and its CA is given to each actor. Then, as one of Substrate's
owners (a 10-minute token for `ate-system/ate-client`, deleted after use), it makes the Tenant's
atespace with the sandboxes service as its editor.

Each workspace's network (preset, hosts, suffixes) becomes its actors' egress policy: only the edge
and the allowed hosts resolve and connect.

A worker pod that stops (`kubectl drain`, a node upgrade or scale-down, a WorkerPool rollout, a
deleted pod) gives its actors 30 minutes to be suspended. The sandboxes service suspends each of
the Tenant's actors on it, with its memory and files, and resumes the running ones on another
worker; the workspace records `workspace.suspended` with reason `drain`, and nothing is lost. A spot node
that is reclaimed (15 s to 2 min) or a node that dies still crashes its actors, which go back to
their last suspend, so don't run workers on spot nodes. An actor created by an earlier release
keeps an engine that exits on that signal; reset the workspace's pod to update it.

Keys reach commands through Substrate's own egress:
a command sends its stand-in (`Authorization: Bearer nylorun_managed`) with no proxy, and
Substrate's egress replaces the header on each request to a host the workspace has a key for, asking
the keys provider, which asks the Tenant. `enable` deploys the keys provider in `ate-system`
(`nylorun-keys-provider`, from the sandboxes image), publishes a third edge port (8795 by
default) for it, and keeps its token in `docker/.env` (`NYLORUN_EGRESS_KEYS_TOKEN`). Substrate's
egress must be installed asking it:
`ate-setup deploy ate-system` and `deploy atenet` with
`--credential-provider='[{"name":"keys.nylorun.dev","address":"nylorun-keys-provider.ate-system.svc:50051"}]'`.
Without that, `enable` says so and keys stay off. A person's connected keys come from the outside
credential source the shell names (`NYLORUN_CREDENTIAL_PROVIDER_URL` and `_TOKEN`), which must
answer `/v1/fetch` and be reachable from the cluster. Builds and tags are not on Substrate yet. `nylorun local sandbox status` names the backend, the atespace, the edge and whether keys are on.
`disable` works as for agent-sandbox; the atespace stays until you delete it with Substrate's
tools.

## Host root

The **Host root** is `~/.nylorun/tenants/<name>/`, or `NYLORUN_HOME`. It is
bind-mounted into the Runtime and Studio containers, and holds `tenant.json`
(`{ "format": 1, "name", "project"? }`: the Tenant's name and the project it
was created for), `host.json` (the client-facing host and port),
`host-credentials.json` (the admin key, mode 0600), `project-credentials.json`
and `cli-credentials.json` (the keys `project` and `project-management`, `cli`
and `cli-management`, mode 0600, when they were put), the Docker Compose files in `docker/`, the Tenant directory `tenant/` (homes, logs) and `keys/vault-kek`,
the Tenant's vault key, which only the gateway container mounts. The Tenant's data lives in its Postgres, Restate and S2 volumes.

`nylorun local reset` deletes the selected Tenant's volumes, `tenant/` and `keys/`, and keeps
its files and ports; the next start creates the Tenant anew (with a new id) and
relinks the project. `nylorun local delete <tenant> --yes` removes the Tenant's
containers, volumes and Host root: the vault key (KEK) and all its data go with it.

## Remote installations

The `apply`, `agents`, `workspaces`, `sessions`, `artifacts` and `tenant` commands,
`status` and `doctor sandbox` act on a Tenant over its APIs. Without `--tenant`, they act on the installation the
environment names, when it names one for their API:

| Variables | Acts on |
| --- | --- |
| `NYLORUN_RUNTIME_URL` and `NYLORUN_MANAGEMENT_KEY` | `status`, `doctor sandbox` and `tenant` (the Management API) |
| `NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY` | `apply`, `agents`, `workspaces`, `sessions` and `artifacts` (the Runtime API) |
| `NYLORUN_RUNTIME_URL` and `NYLORUN_TOKEN` | the same, with an identity provider's token in place of the key: the person it names, with the scopes it grants |

`NYLORUN_RUNTIME_URL` alone is an app's and names nothing, as for
`createAdmin` in `@nylorun/admin`. Otherwise they act on the local Tenant
`--tenant` names, else the linked project's, else the default one, while it runs;
they never start it. An installation serves one Tenant, so nothing else selects
it. The SDKs read the [Project link](#the-project-link) (or the two variables)
themselves, so the project's `npm run dev` and `npm start` need no Nylorun tool.
For a process outside the project, give it a key of its own (`nylorun tenant
keys put <id>`) and the Runtime URL that `nylorun status` prints.

### Acting for a person

An application key acts for the whole Tenant. `--as <subject>` on a Runtime API
command sends `Nylorun-Subject` and `Nylorun-Scopes`, as `client.as(subject)` of
`@nylorun/agents` does, so the Runtime limits the command to that person's own
sessions and to the scopes given (`--scope`, repeatable; default
`sessions:own`; the others are `agents:read`, `agents:publish`, `workspaces:read`
and `workspaces:write`, and `agents:write` and `agent-manifests:write` are refused
with their new names, `workspaces:write` and `agents:publish`). Use it to see what one person sees, or to act on their sessions
from a terminal.

### Agents: `apply`

An **agent** (protocol 19) is a named, versioned definition, its agent manifest:
one document with a harness section (instructions, tools, skills, MCP servers,
plugins) and a runtime section (kind, image, network, setup, files, secret
slots). Author it as an agent folder, one folder per agent:

```
agents/support/AGENT.md        # frontmatter (name, description), then the instructions
agents/support/mcp.json        # MCP servers; "Authorization": "Bearer ${GITHUB_TOKEN}" names a slot
agents/support/runtime.json    # kind, network, secrets (optional)
agents/support/skills/<skill>/SKILL.md, files/**
agents/support/agents/<id>.md   # a subagent (agent-folder/4), offered to support as the tool its name names
agents/support/plugins/<name>/ # a vendored Agent Plugin: its skills and mcp.json servers; its other files are mounted with it
```

A small one, with two remote MCP servers: the orders service's and GitHub's. `AGENT.md`:

<!-- doc-test: folder support AGENT.md -->
```markdown
---
name: support
description: Answers questions about a customer's orders.
---
Answer questions about the customer's orders. Look an order up with lookup_order before you
answer a question about it. When the customer reports a bug, find the matching GitHub issue.
```

`mcp.json`, in Agent Plugins syntax; `${ORDERS_TOKEN}` and `${GITHUB_TOKEN}` name the
slots the servers authenticate with, sent as bearer tokens, never values. The model knows the
orders server's tool as `orders__lookup_order`:

<!-- doc-test: folder support mcp.json -->
```json
{
  "mcpServers": {
    "orders": {
      "type": "streamable-http",
      "url": "https://orders.example.com/mcp",
      "headers": { "Authorization": "Bearer ${ORDERS_TOKEN}" }
    },
    "github": {
      "type": "streamable-http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

With no `runtime.json`, the compiler derives both slots (`ORDERS_TOKEN` and
`GITHUB_TOKEN`, each bound to its URL) and says so; write their values in the
workspace its sessions run in, `nylorun workspaces secrets put <workspace> <name>`.

`nylorun init agents/support` writes the `AGENT.md`; `nylorun check agents/support`
compiles the folder offline with the Runtime's compiler and prints every problem
as `file:line:column severity: message`, exiting 1 when it does not compile.
A problem one edit fixes ends `(fixable with --fix)`: an unknown key with one
did-you-mean (`memmory` for `memory`), CRLF line ends, and `secrets` in a
`SKILL.md`. `nylorun check --fix agents/support` makes those edits, and only
those: it renames the key where it is, keeping every other byte; makes the line
ends LF; and moves the secrets to `AGENT.md`'s `skills` block, as
`nylorun migrate folder` writes it. It prints each change, then checks again. It
leaves a file whose bytes changed since it was checked, and a `runtime.json`
that `extends` another; without `--fix`, `check` writes nothing.
`nylorun apply agents/support` checks it the same way (sending nothing when it
does not compile), plans it, prints the compiler's notes (such as a slot derived
from `mcp.json`) and publishes it, uploading its files by hash; the Runtime keeps the
folder as the version's source. `--dry-run` also prints the compiled manifest. A
change only to a file outside the agent, such as a README, is `unchanged`.

**What the engine adds (`agent-folder/2`).** An `agent-folder/1` folder (no `format`,
the default) gets every engine feature by default: with a computer in `runtime.json`, the six
sandbox tools, `save_artifact` and the outputs folder; always `read_artifact`; and its MCP tools
deferred behind `tool_search` past a share of the context window. A folder with
`format: agent-folder/2` gets only what it declares. Memory, skills, `loop` and
`runtime.selfWake` declare their parts as before; `engine:` declares the rest:

<!-- doc-test: folder declared AGENT.md -->
```markdown
---
name: declared
description: Answers from the docs it is given.
format: agent-folder/2
engine:
  artifacts: { read: true }
  toolSearch: false
---
Answer from the documents in the conversation.
```

`engine.sandbox` lists any of `bash`, `read`, `write`, `edit`, `grep` and `glob`;
`artifacts.save`, `outputs` and `sandbox` need a computer; and `engine.instructions.<block>`
replaces a text block's wording with a Markdown file under `engine/` (the blocks are `skills`,
`sandbox`, `skill_folder`, `artifacts_save`, `outputs`, `artifacts_read`, `wake`, `triggers`,
`memory`, `plan`, `connection` and `tool_search`; memory's rule that outside text is data stays).
`engine.triggers: true` offers the root agent the `triggers` tool: it sets up its own schedules,
one-time runs and follow-ups (`list`, `create`, `delete`); the Runtime publishes no new
version that uses it (below). A subagent declares its own `engine:`, a subset of its parent's, and never `triggers`. The compiled manifest lists the
blocks the agent gets, with their versions and hashes (`harness.engine.blocks`).
`nylorun check --explain` prints each feature on, and the tools and blocks it adds;
`previewTurn(manifest)` in `@nylorun/agents` returns the exact system text and tool list.
`nylorun migrate folder <dir> --to 2` writes the declarations that keep what an `agent-folder/1`
folder gets, so nothing changes until you remove a line.

**The Runtime's plugins (`agent-folder/3`).** A v3 folder names the Runtime's features
as plugins instead of keys:

```yaml
format: agent-folder/3
plugins: [nylorun-memory, nylorun-triggers, nylorun-plan, nylorun-interactions, nylorun-artifacts, nylorun-sandbox]
mcpServers:
  nylorun:
    tools: { save_artifact: { enabled: false } }   # one plugin tool turned off
engine: { outputs: true, toolSearch: false }        # the harness's own, as in v2
```

Their tools reach the model as the server `nylorun` (`nylorun__memory`, `nylorun__bash`…), with
the declared plugins' words and skills, and each call's effect is the one it was in v2. The plugins
follow the Runtime installed, so they take no version. `nylorun-interactions` adds `ask`, a
question to whoever gave the agent its task. `nylorun migrate folder <dir> --to 3` writes the
plugins that keep an `agent-folder/2` folder's tools and features.

The Runtime publishes no version that uses memory or triggers: a folder that declares
`memory`, `engine.triggers`, `nylorun-memory` or `nylorun-triggers`, or whose `runtime.json` has
`triggers` or `selfWake: true`, still compiles, and `nylorun apply` refuses it, as the Runtime
does (`400 builtin_unavailable`), naming what to remove.

The loop from an empty folder to an answer:

```
nylorun init agents/hello --example   # AGENT.md and mcp.json, explained in its README.md
nylorun apply agents/hello            # publish it: its next version
nylorun chat hello                    # a session on it: send each line, print each reply; --message <text> sends one
```

`init <path>` names the agent after the path's last segment. The first run in a
project (the nearest directory with `.git`) also writes `.gitattributes`
(`* text=auto eol=lf`), ignores `.nylorun/credentials.json` in `.gitignore`, and
maps the folder files to their JSON Schemas in `.vscode/settings.json`, merged
into the file that is there. `check --json` prints
`{ "folders": [{ path, ok, manifest?, diagnostics }] }` for CI, each fixable
diagnostic with its `fix`; with `--fix`, each folder also lists what was `fixed`
and what was `unfixed`, with why. A plan's change
to the instructions prints their text diff. `apply --watch` checks and plans
again on each change, and publishes only with `--save` (for a development agent:
each publish is a new version that new sessions run).

`.nyloignore` in a folder names, in gitignore syntax, what packing leaves out.
`runtime.json` may say `"extends": "../../platform/pod.runtime.json"`: `apply`
and `check` merge that file under it (the folder's keys win, objects merge,
arrays replace), send the merged `runtime.json`, and name the files it came from
in `.nylorun/origin.json`.

A flow runs as a tool an agent calls: its folder is one of the agent's subagents,
`agents/<id>/`. A folder with `flow.json` is a flow: its stages name agents of its own
one `agents/` by id (an `agents/<id>/` with a `flow.json` of its own is a sub-flow), and its
`AGENT.md` has frontmatter only (and may set `inputSchema`). The Runtime refuses a
folder with `flow.json` at its root (`manifest_is_flow`): a flow is never an
agent of its own. A stage that calls a tool is an agent whose `mcp.json` declares the
server: HTTP tools are no longer supported, so `tools/<name>.json`, and a stage or a loop's
`verify` that names one (`"tool": "<name>"`), is the error `http_tool_removed`. The agent `desk` calls a two-stage chain, `brief`:

<!-- doc-test: folder desk AGENT.md -->
```markdown
---
name: desk
description: Briefs the team on a topic.
---
Pass the topic the person asks about to brief as the task, then reply with the brief it returns.
```

<!-- doc-test: folder desk agents/brief/AGENT.md -->
```markdown
---
name: brief
description: Researches a topic, then writes a short brief on it. Give it the topic as the task.
---
```

<!-- doc-test: folder desk agents/brief/flow.json -->
```json
{ "chain": [{ "agent": "researcher" }, { "agent": "writer" }] }
```

<!-- doc-test: folder desk agents/brief/agents/researcher/AGENT.md -->
```markdown
---
name: researcher
description: Lists what matters about the topic.
---
List the five facts about the topic a newcomer most needs, each with one sentence of context.
```

<!-- doc-test: folder desk agents/brief/agents/writer/AGENT.md -->
```markdown
---
name: writer
description: Writes the brief.
---
Write a brief of at most 200 words from the facts you are given, for a reader new to the topic.
```

[`examples/agents/repo-brief-folder/`](../../examples/agents/repo-brief-folder/)
is an agent and the whole flow it calls as a folder: a switch, a map, a parallel stage,
a loop, and remote MCP servers its researcher, writer and publisher call. Each subagent is the agent's tool `<id>`, called with
`{ task }`, one level deep (a flow's stages are the flow's own). In `format: agent-folder/4` a subagent is one file,
`agents/<id>.md`, named by its frontmatter `name` whatever the file is called, as Claude Code and
Cursor name theirs: it gets the root's `skills/`, `mcp.json` servers and
Runtime plugins a subagent can use, and narrows them with `tools`,
`disallowedTools`, `skills` and `mcpServers` (`tools: [read, grep, glob]`); a
file with `flow: ./<id>.flow.json` is driven by that flow. Older formats write a
subagent as a folder, `agents/<id>/`, and `nylorun migrate folder <dir> --to 4`
turns each into a file. `plugins/<name>/`
folds a plugin's skills and `mcp.json` servers in as `.plugin()` does, read as
[Agent Plugins 1.0.0](https://agent-plugins.org) says. Only `plugin.json` refuses
a plugin (`plugin_invalid`): it needs `"$schema":
"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"`, a valid `name` and
fields of the right types; an unknown field is a warning. Servers come from the
plugin's root `mcp.json` only (Claude Code's `.mcp.json` is not read), which needs
`"$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"`: without
it, the plugin has no servers and a warning. A server that is not valid or that
the Runtime does not run (`stdio`, Claude Code's `"type": "http"`, which Agent
Plugins writes `streamable-http`) is skipped with a warning, `sse` loads with a
deprecation warning, and a plugin's headers are sent as written: `${NAME}` names a
slot only in the agent's own `mcp.json`, so give a plugin's server its slot with
`credential` in `AGENT.md`'s `mcpServers` block. A skill that does not conform to
Agent Skills is skipped with a warning. The plugin's other files (another client's
hooks or commands, say) are kept with the source and mounted with it. A plugin's
`agents/*.md` are such files too: Agent Plugins brings skills and MCP servers, and
subagents are the agent's own `agents/<id>.md`, which inherit the plugin's skills and
servers with the rest of the library. `nylorun check` prints a line per plugin with
the skills and servers it brings and how many of its files are mounted.

`nylorun pull support[@3] [--out <dir>]` writes back the folder a version was
published from, byte for byte. A version published as JSON or from TypeScript has none:
`nylorun export --folder support[@3] [--out <dir>]` writes its folder from the
manifest instead (instructions as Markdown, `mcp.json`, triggers,
`runtime.json`, subagents as `agents/<id>/`, and a flow as `flow.json` with its
agents), says whether it compiles back to the same manifest, and notes what it
writes differently (a skill's files, which the manifest names by hash only, are
left to copy in). Neither writes over a file with other bytes.

Or as three files (deprecated: `apply` warns, and `nylorun migrate folder
agents/triage --out <dir>` writes the agent folder, with its skills, offline):

```
agents/triage/agent.manifest.json     # { "manifestSchemaVersion": 8, "name": "triage",
                                      #   "harness": "./harness.manifest.json",
                                      #   "runtime": "../../shared/runtime.manifest.json" }
agents/triage/harness.manifest.json   # instructions, tools, "skills": "./skills",
                                      # "mcpServers": "./mcp.json", "plugins": ["../../plugins/github"],
                                      # "credentials": { "linear": "linear" }, "requires": { "sandbox": "any" }
agents/triage/skills/<skill>/SKILL.md
shared/runtime.manifest.json          # kind, image, "files": [{ "path": "/workspace/kit", "from": "./kit" }], secrets
```

`nylorun apply agents/triage` composes the folder as `composeManifest` of
`@nylorun/agents` does (each path relative to the file that names it; skills,
plugins and `from` folders hashed; `credentials` set on the servers and HTTP
tools it names; `requires` checked against the runtime and left out), prints the
plan (`triage: version 2 → 3`, then each change as `section path op`, warnings
and errors) and publishes it under `If-Match` set to the version it planned
against, uploading the files the Runtime does not hold (`PUT /v1/files/sha256:…`).
A manifest whose sections do not fit, or whose runtime misses what its harness
`requires`, is an error: nothing is published and the command exits 1. `--dry-run`
prints the plans only; `--if-match <n>` publishes only over version `n`.
`nylorun apply agents/` applies every subfolder with an `AGENT.md` (or an
`agent.manifest.json`); every folder compiles, or composes, before anything is
sent.

`nylorun agents list` shows each agent's latest version, runtime kind, harness
and the sessions on it; `get <name>[@<n>]` prints a version, `versions <name>` its
history, `diff <name> <from> <to>` what changed between two versions' sources,
and `rm <name>` deletes it (refused while a session runs a version of it,
`409 agent_in_use`). Open a session on it with `nylorun sessions create --agent
<name>` (its latest version) or `--agent <name>@<n>`; the session keeps that
version for its life. `--workspace <id>` runs it in a workspace (`nylorun
workspaces put <id>`, which holds the secrets), or in another session's workspace
when it names a session; without one, the session gets a workspace of its own.

`nylorun migrate v8 agent.json [--runtime box.json] [--out agents/triage]`
writes the three files from an agent manifest v7 and the environment manifest v1 its sessions ran in: the environment
manifest's fields become the runtime file, its `harness` the harness file's `id`,
and v7's `requires` stays in the harness file for `apply` to check. With no
environment manifest the kind is `pod` when the agent has skills or requires a
sandbox, else `none`; an environment manifest of kind `virtual`, or with no kind,
becomes `pod`. It overwrites no file and
prints the gaps to fix before `apply`. The three files are deprecated: `nylorun
migrate folder agents/triage --out <dir>` then writes them as an agent folder.

### `local reset` or `tenant reset`

Both reset a Tenant, in different ways:

| | `nylorun local reset` | `nylorun tenant reset` |
| --- | --- | --- |
| Acts on | the local Tenant on this machine, through Docker | the Tenant, local or remote, through the Management API with a management key |
| Deletes | all the Tenant's data: volumes, `tenant/` and the vault key; the next `start` creates it anew, with a new id, and relinks the project | the sessions with the workspaces they made for themselves (the default), the workspaces with their vaults, disks and sessions (`--workspaces`) or all the data, agents included (`--all`), after draining work in flight; the Tenant, its keys and the Project link are kept |

`nylorun tenant reset --all` asks first; pass `--yes` when not in a terminal.
`nylorun local reset` asks too, or takes `--yes`.

### `nylorun tenant models set`

Lists the Tenant's model catalog (`GET /v1/tenant/models`), asks for a provider,
a model and its sign-in (an API key, or the provider's OAuth), and sets the
Tenant's model provider (`PUT /v1/tenant/model`). The sign-in flows come from
`@earendil-works/pi-ai`, about 100 MB with its provider SDKs, which no other
command needs, so it is not a dependency of nylorun and `npx nylorun` stays
small. When it does not resolve beside nylorun, the first `nylorun tenant models
set` installs the version nylorun was tested with, with npm and without install
scripts, into `~/.nylorun/lib/pi-ai-<version>/` (under `NYLORUN_HOME` when that
is set), and later runs reuse it. Studio's model settings, and `.env` at
`nylorun start`, set the provider without it.

For CI, `--provider` and `--model` (and `--base-url` for an OpenAI-compatible
endpoint, provider `custom`) set an API key without prompts or pi-ai. The key is
read from stdin, never from the arguments, so it stays out of the shell's
history and the process list; a terminal on stdin is refused (exit 2). OAuth
providers need the prompts.

```sh
printenv OPENAI_API_KEY | nylorun tenant models set --provider openai --model gpt-5
```

On a Host whose operator lends its identity (`NYLORUN_MODEL_HOST_IDENTITY=google-vertex`),
`--host-identity` with `--project` and `--location` sets a `google-vertex` model with no key: the
Runtime calls Agent Platform with the Host's Google Application Default Credentials.

```sh
nylorun tenant models set --provider google-vertex --model gemini-4-argon \
  --host-identity --project my-project --location global
```

`nylorun tenant models select <provider>` switches to another provider that
already has a credential, keeping its model (or `--model`) and endpoint.

### Files in, files out

`budgets`, `tool-policy`, `settings sandbox`, `settings artifacts`,
`settings skills` and `settings limits` are documents: `get` (the default)
prints one as JSON, and `put <file>` (or `put -` for stdin) replaces the whole
document with the JSON body in the file, the Management API's request body
(`PUT /v1/tenant/budgets`, `/tool-policy`, `/sandbox`, `/artifacts`, `/skills`,
`/limits`). The body is checked against its schema before anything is sent; one
that does not parse exits 2. What `budgets`, `tool-policy`, `settings artifacts`,
`settings skills` and `settings limits` print, `put` takes back (their `updatedAt` and
`usedBytes` are dropped), so they can be kept in a repository and applied from
CI:

```sh
nylorun tenant tool-policy get > tool-policy.json   # edit it, then
nylorun tenant tool-policy put tool-policy.json
```

`settings sandbox get` prints what the Host offers, the Tenant's settings as
stored (`config`: only what it set, the body `put` takes) and the settings in
force (`effective`: every default filled in, sizes in MiB). Its `put` takes the
settings alone (`limits`, `lifecycle`, `engine`, `placement`), or what `get`
printed, of which it puts back `config`, so no default becomes a setting:

```sh
nylorun tenant settings sandbox get > sandbox.json   # edit its config, then
nylorun tenant settings sandbox put sandbox.json
```

`settings limits` is the Tenant's Runtime limits: the sizes, counts and
deadlines the Runtime holds what crosses it to, such as `recordEntryBytes`,
`requestBodyBytes`, `environmentLabels`, `pageItems` and `modelRequestMs` (each
one, with its default and ceiling, in DEPLOYMENT.md's Runtime limits; `httpToolTimeoutMs` is
still accepted and no longer used). A
limit left out of a `put` takes its default; one above its ceiling (S2's 1 MiB
record, the Harness API's 64 MiB frame, a JavaScript timer) is refused, and the
error names the ceiling.

`nylorun tenant calls` prints each recorded model call as one JSON line, page
after page, until it is caught up, then the cursor on stderr: pass it as
`--after` to read only the newer calls. A call may come twice across runs;
deduplicate by `id`.

### The CLI's own waits

How long `nylorun start` waits for the stack, how often it polls, the healthchecks
it writes into the Compose file and the waits of `nylorun local sandbox` are the
CLI's tuning: a JSON object in `NYLORUN_CLI_TUNING`, each value left out keeping
its default (`{"stack":{"healthWaitMs":120000}}`). DEPLOYMENT.md ("The CLI") lists
them. The Runtime's own are `NYLORUN_TUNING`, which `nylorun start` passes on.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Generic failure, including a missing Docker or Compose v2 |
| 2 | Usage error (including no Tenant selected, or `local delete` without `--yes`), or a removed or moved command |
| 3 | `status`: the Runtime is not answering; `tenant`, `agents`, `apply`, `local sandbox`: the local Tenant is not running; `stop`/`local logs`: no Tenant yet; `local delete`: no such Tenant; `start`: a Tenant created by nylorun 0.5 (reset it) |
| 4 | The Runtime port is held by another Host |
| 5 | `up`/`start`/`studio`: this nylorun pins a Runtime older than the one that last ran the Tenant; update nylorun, or `start --allow-downgrade` |
| 7 | The containers, the Tenant or Studio did not become ready (an unavailable Tenant's cause is printed) |
| 130 / 143 | SIGINT / SIGTERM (also `tenant models set` cancelled) |

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Docker missing or not running | Install or start Docker Desktop, OrbStack or Colima; `nylorun doctor` checks |
| `426` from the Runtime | Upgrade nylorun (`npx nylorun@latest start`), or pin a matching older set |
| `Refusing to start Runtime …` (exit 5) | Upgrade nylorun (`npx nylorun@latest start`); `--allow-downgrade` only when both Runtimes share the database schema |
| `Tenant … is unavailable` (exit 7) | Follow the repair it names; `nylorun local logs runtime` |
| Port conflict | Change `NYLORUN_PORT` / `NYLORUN_STUDIO_PORT` in `~/.nylorun/tenants/<name>/docker/.env` |
| Logs | `nylorun local logs runtime -f` |
| Studio login expired | `nylorun studio` |
| Which Studio is which | `nylorun local ls` lists each Tenant's Studio URL; `nylorun studio --tenant <name>` opens one signed in |
| `Tenant … was created by nylorun 0.5` (exit 3) | `nylorun local reset --tenant <name>` (its data starts fresh) |
| `tenant`, `agents` or `apply`: the Tenant is not running or not open | `npx nylorun start`, then `npx nylorun status`, which shows the cause and its `repair` |
| No management key for a remote installation | Set `NYLORUN_MANAGEMENT_KEY`; on the Runtime's machine `nylorun tenant keys put <id> --management` issues one |
| `403 key_role_mismatch` | The key belongs to the other API: a management key for the Management API, an application key for the Runtime API |
| Old Project link refused | `npx nylorun start` in the project |

See [migration notes](../../docs/upgrading/migration.md).
