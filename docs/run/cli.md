# CLI

Every `nylorun` and `npm create @nylorun/agent` command and flag.

Two tools. `nylorun` runs local Tenants and is the client of a Tenant's APIs, local or remote.
`npm create @nylorun/agent` writes a project.

## `npx nylorun`

```text
npx nylorun <command>
```

The installation's lifecycle, and writing, checking, and publishing agents, are top-level
commands. Everything else is in a group named after what it manages. Every command and group
takes `--help` (or `-h`), which prints its usage and exits 0. `nylorun --version` prints the
version.

| Group | Acts through | Credential |
| --- | --- | --- |
| [`agents`](#agents) | Runtime API | An application key, or `NYLORUN_TOKEN` |
| [`workspaces`](#workspaces) | Runtime API | An application key, or `NYLORUN_TOKEN` |
| [`sessions`](#sessions) | Runtime API | An application key, or `NYLORUN_TOKEN` |
| [`artifacts`](#artifacts) | Runtime API | An application key, or `NYLORUN_TOKEN` |
| [`tenant`](#tenant) | Management API | A management key |
| [`local`](#local) | Docker and kubectl on this machine | None |

## The installation

| Command | Flags | Notes |
| --- | --- | --- |
| `start` (alias `up`) | `--tenant <name>`, `--no-link`, `--no-studio`, `--allow-downgrade`, `--studio-embed-origin <origin>` (repeats), `--studio-embed-origin-reset`, `--restate-ui` | Starts the project's Tenant, creating it and the Project link (`.nylorun/link.json`, `credentials.json`) on the first run, and prints the Runtime and Studio URLs. It opens no browser. `--tenant` attaches to, or creates, a named Tenant. `--no-link` starts the default Tenant (or `--tenant`'s) without linking the directory. `--restate-ui` (or `NYLORUN_RESTATE_UI=1`) publishes Restate's UI on loopback for this start. The embed origins are in [Studio](studio.md). |
| `stop` (alias `down`) | `--tenant <name>` or `--all` | Stops the Tenant's containers (`--all`: every Tenant's). Volumes stay. |
| `status` | `--tenant <name>`, `--json` | The Tenant, its id, services, endpoints, and Runtime health. |
| `studio` | `--tenant <name>`, `--no-open` | Signs a browser in to Studio on the Tenant, starting the Tenant if it is stopped. `--no-open` prints the login URL instead. |
| `doctor` | `--json` | Checks Node, Docker and Compose v2, the cluster sandboxes would use, and the Tenant's health. |
| `doctor sandbox` | `--tenant <name>`, `--json` | The sandbox backend the Tenant's Runtime offers. |

See [Local Tenants](tenants.md).

## Write and publish agents

```sh
npx nylorun init agents/triage
npx nylorun check agents/triage
npx nylorun apply agents/triage --dry-run
npx nylorun apply agents/triage
npx nylorun chat triage
```

| Command | Flags | Notes |
| --- | --- | --- |
| `init <path>` | `--description <text>`, `--example` | Writes `<path>/AGENT.md`, an agent folder named after the path's last segment, with its description and instructions. `--example` also writes `mcp.json` and a `README.md` that explains it. |
| `check [<dir>...]` | `--fix`, `--explain`, `--json` | Compiles each agent folder (default `.`) offline, with the Runtime's compiler, and prints every problem by file, line, and column, then what each Agent Plugin under `plugins/` brings. Exits 1 when a folder does not compile. Reads no Runtime. |
| `apply [<dir>...]` | `--dry-run`, `--if-match <n>`, `--watch`, `--save` | Plans, then publishes the agent each folder describes (default `.`) as its next version, with its files. |
| `chat <agent>[@<n>]` | `--workspace <id\|session>`, `--session <id>`, `--message <text>`, `--owner <user>` | Talks to an agent: sends each line of standard input (or `--message` once) and prints each reply as it comes. |
| `export --folder <name>[@<version>]` | `--out <dir>` | Writes an agent folder from a published version's manifest (its latest, or `<version>`), and says whether it compiles back to the same manifest. |
| `pull <name>[@<version>]` | `--out <dir>` | Writes the folder a version was published from, byte for byte. A version published as JSON or from TypeScript has none: use `export --folder`. |
| `migrate v8 <agent.json>` | `--runtime <environment-manifest.json>`, `--name <name>`, `--out <dir>` | Writes the three manifest files from an agent manifest v7 (or a workflow manifest v3) and the environment manifest v1 its sessions ran in. Reads no Runtime. |
| `migrate folder <dir>` | `--out <dir>` | Writes the agent folder of a three-file folder (`agent.manifest.json`). Reads no Runtime. |
| `migrate folder <dir> --to 2\|3\|4\|plugin` | | Rewrites an agent folder in place as `agent-folder/2`, `agent-folder/3`, `agent-folder/4`, or an agent plugin (manifest v9), only when nothing the agent gets changes. Reads no Runtime. |
| `migrate pod [<dir\|file>]` | | Rewrites runtime kind `virtual` (removed) to `pod` in the JSON files under `<dir>` (default `.`), or in `<file>`, and names source files that set the kind in code. Reads no Runtime. |

`check`:

- A folder holds `AGENT.md`. A folder without one checks each subfolder that has one.
- A problem one edit fixes ends `(fixable with --fix)`: an unknown key with one did-you-mean,
  CRLF line ends, and secrets in a `SKILL.md`. `--fix` makes those edits, prints each, and checks
  again; without it, `check` writes nothing. A file that changed since it was checked is left as
  it is.
- `--explain` prints each engine feature the agent and its subagents get, with the tools and text
  blocks each adds.
- `--json` prints `{ "folders": [{ path, ok, manifest?, diagnostics }] }` for CI.

`apply`:

- It checks each folder offline, as `check` does, and sends nothing when one does not compile.
  A folder may hold `agent.manifest.json` instead of `AGENT.md` (the deprecated three-file
  format). A folder with neither applies each subfolder that has one.
- Each agent is planned first: the version it moves from and to, each change (section, path,
  op), warnings, and errors. With no errors its next version is published under `If-Match` set
  to the version planned against (0 for a new agent), its skills', plugins', and runtime files
  uploaded first. Any error publishes nothing and exits 1.
- `--dry-run` prints the plans, and each folder's compiled manifest, and publishes nothing.
- `--if-match <n>` publishes only over version `n`, for one folder.
- `--watch` checks and plans again on each change to the folders, until interrupted; with
  `--save`, it also publishes each change. Each publish is a new version.
- A version that uses memory, triggers, or wakes is refused, as the Runtime refuses it
  (`builtin_unavailable`), naming what to remove.
- New sessions run the version published; a session keeps the version it opened on.

`chat`:

- `chat <agent>` opens a new session on the agent's latest version, `chat <agent>@<n>` on
  version `n`.
- `--workspace` runs the new session in that workspace, or in that session's workspace (default:
  a workspace of its own).
- `--session <id>` uses that session, opening it with that id when it does not exist, so a
  conversation is kept across runs.
- `--owner` sets the session's owner (default `--as`, else `$USER`).
- To send JSON input, use `sessions send <id> --data <json>`.

`export` and `pull` write into `--out` (default `./<name>`) and never write over a file with
other bytes. See [Agent manifests](../build/agent-manifests.md).

## Which installation

A command acts on one local Tenant, chosen in this order:

1. `--tenant <name>`
2. `NYLORUN_TENANT`
3. The Tenant in the Project link (`.nylorun/link.json`, found from the working directory
   upwards)
4. For `start` in a project: the directory's name
5. Outside a project, or `start --no-link`: `default`

In a project without a link, every command but `start` exits 2 and lists the Tenants on this
machine. On a local Tenant, the API commands use the project's keys, or the keys `cli` and
`cli-management` that they create once. They never start a stopped Tenant (exit 3).
`NYLORUN_HOME` sets the Tenant's Host root (default `~/.nylorun/tenants/<name>`).

Without `--tenant`, these variables point the API commands at a remote installation:

| Variables | Acts on |
| --- | --- |
| `NYLORUN_RUNTIME_URL` and `NYLORUN_MANAGEMENT_KEY` | `status`, `doctor sandbox`, and `tenant` |
| `NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY` | `apply`, `chat`, `export`, `pull`, `agents`, `workspaces`, `sessions`, and `artifacts` |
| `NYLORUN_RUNTIME_URL` and `NYLORUN_TOKEN` | The same, with your identity provider's token in place of the key: the person it names, with the scopes it grants |

`NYLORUN_RUNTIME_URL` alone is an app's setting and names nothing.

The Runtime API commands act for a person with `--as <subject>`, as `client.as(subject)` does:
the Runtime limits the command to that person's own sessions and to the scopes given.
`--scope <scope>` repeats; the default is `sessions:own`, and the scopes are `agents:read`,
`agents:publish`, `workspaces:read`, `workspaces:write`, and `sessions:own`.

## Input and exit codes

A usage error exits 2 before any request is sent. A secret or an API key never comes from the
command line: it is read from standard input or a file, so it stays out of shell history and the
process list.

| Code | Meaning |
| --- | --- |
| 0 | Success. |
| 1 | Failure, including a missing Docker or Compose v2, a folder that does not compile, or an `apply` whose plan has errors. |
| 2 | Usage error, including no Tenant selected, or a moved or removed command. |
| 3 | The Runtime is not answering, or the local Tenant is not running or does not exist. |
| 4 | The Runtime port is held by another Host. |
| 5 | This `nylorun` pins an older Runtime than the Tenant last ran. |
| 7 | The containers, the Tenant, or Studio did not become ready. |
| 130 / 143 | SIGINT / SIGTERM. |

## `agents`

The Tenant's agents: named, versioned definitions. Publish one with [`apply`](#write-and-publish-agents); open
a session on one with `chat <name>` or `sessions create --agent <name>`. Every command takes
`--tenant <name>` and `--as <subject>`.

| Command | Flags | Notes |
| --- | --- | --- |
| `list` | `--json` | Each agent's latest version: its runtime kind, harness, and the sessions on it. |
| `get <name>[@<n>]` | | An agent's latest version, or version `n`, as JSON. |
| `versions <name>` | | Its versions, with the sessions on each. |
| `diff <name> <from> <to>` | | What changed between two versions' sources: files added, removed, and changed. |
| `rm <name>` | | Deletes every version. Refused while a session pins one (`409 agent_in_use`). |

See [Publishing agents](agents.md).

## `workspaces`

The Tenant's workspaces: where sessions run, each with an id, metadata, a vault, and a sandbox
with its `/workspace` disk. A session opened without one gets a workspace of its own
(`keep: false`), deleted with its last session. Every command takes `--tenant <name>` and
`--as <subject>`.

| Command | Flags | Notes |
| --- | --- | --- |
| `list` | `--metadata <key=value>` (repeats), `--keep` or `--no-keep`, `--state <state>`, `--limit <n>`, `--cursor <c>`, `--json` | Id, whether it is kept, kind, the agent version its sandbox runs, state, sessions, owner, and metadata. |
| `get <id>` | | The workspace, as JSON. |
| `create` | `--metadata <key=value>` (repeats), `--owner <user>`, `--no-keep` | A new workspace with an id the Runtime makes (`ws_…`). |
| `put <id>` | `--metadata <key=value>` (repeats), `--owner <user>`, `--keep` or `--no-keep` | Creates it, or finds it and replaces its metadata, owner, or `keep`. |
| `stop <id>` | | Stops its sandbox. |
| `reset <id>` | | Resets its disk. |
| `rm <id>` | | Deletes it with every session in it, its sandbox, files, and vault. Refused while a turn runs in it. |
| `snapshot <id>` | | Keeps a version of its disk. |
| `versions <id>` | | Its disk versions. |
| `restore <id> <version\|latest>` | | Puts a version of its disk back. |
| `delete-version <id> <version>` | | Deletes a disk version. |
| `events <id>` | `--from <n>`, `--types <type,…>`, `--since <time>`, `--until <time>` | Its events as JSON: its lifecycle, and `workspace.egress` for every connection, naming the turns running. |
| `secrets list <id>` | | Its secrets' names, types, and bindings; never a value. |
| `secrets get <id> <name>` | | One secret, without its value. |
| `secrets put <id> <name>` | `--via <url>`, `--tool-prefix <prefix>` | The value of a slot its agents declare, piped in on standard input. |
| `secrets put <id> <name> <secret.json\|->` | `--via <url>`, `--tool-prefix <prefix>` | Creates or replaces a secret: `{"type": "bearer", …}`, or a slot's `{"headers": {…}}` or `{"value": …}`, read from a file or standard input. |
| `secrets rm <id> <name>` | | Deletes a secret. |

`--via` and `--tool-prefix` route a `bearer` or `headers` secret: where its requests go (over
the slot's `via`) and the gateway's tool prefix. See [Workspaces](workspaces.md) and
[Secrets and credentials](credentials.md).

## `sessions`

The Tenant's sessions, each on an agent version in a workspace. Every command takes
`--tenant <name>` and `--as <subject>`.

| Command | Flags | Notes |
| --- | --- | --- |
| `list` | `--agent <name>`, `--workspace <id>`, `--status <status>`, `--owner <user>`, `--metadata <key=value>` (repeats), `--limit <n>`, `--cursor <c>`, `--json` | `--agent`: the sessions of that agent. `--workspace`: the sessions in that workspace. |
| `create --agent <name>[@<n>]` | `--workspace <id\|session>`, `--metadata <key=value>` (repeats), `--owner <user>`, `--id <id>`, `--info <json>`, `--message <text>` | Opens a session on an agent (its latest version, or version `n`, kept for the session's life), in a workspace (an id, or a session's id for that session's workspace; default one of its own). `--message` sends its first message. Prints its id. |
| `get <id>` | | The session: agent version, workspace, status, active turn, and what it waits for. |
| `rm <id>` | | Deletes the session with its history. Refused while its turn runs. A workspace of its own goes with its last session. |
| `rm --metadata <key=value>...` | | Deletes every session with that metadata. |
| `send <id> [<text>]` | `--data <json>`, `--file <artifact>[@<version>]` (repeats), `--idempotency-key <k>`, `--reject-if-busy` | Starts a turn with text, JSON data, or files (artifacts). While a turn runs, the message waits in the session's queue, or is refused with `--reject-if-busy`. |
| `approve <id> <interaction>` | `--deny` | Approves, or denies, a held tool call. |
| `respond <id> <interaction> <json>` | | Answers a question the agent asked. |
| `cancel <id>` | `--reason <text>` | Cancels the running turn. |
| `watch <id>` | `--follow`, `--cursor <c>` | The session's events as JSON lines until interrupted. `--follow` adds the sessions of agents it uses as tools. |
| `history <id>` | `--agent <a>`, `--limit <n>`, `--cursor <c>` | Its history. |
| `usage <id>` | `--turn <id>` | Tokens and cost. |
| `calls <id>` | `--tool`, `--turn <id>`, `--limit <n>`, `--cursor <c>` | Model calls, or tool calls with `--tool`. |
| `trace <id> <turn>` | | The turn's spans as OTLP JSON. |
| `exec <id> -- <command>...` | `--timeout <s>` | Runs a command in the session's sandbox (bash) and exits with its exit code. |

See [Sessions](sessions.md).

## `artifacts`

The Tenant's file artifacts. Every command takes `--tenant <name>` and `--as <subject>`.

| Command | Flags | Notes |
| --- | --- | --- |
| `list` | `--session <id>`, `--label <key=value>` (repeats), `--limit <n>`, `--cursor <c>`, `--json` | Newest first: id, kind, name, latest version, owner. |
| `get <id>` | | The artifact and its versions, as JSON. |
| `upload <file\|->` | `--name <name>`, `--content-type <type>`, `--session <id>`, `--label <key=value>` (repeats), `--to <id>` | Uploads a file as a new artifact, or as the next version of `--to`. Prints its id. |
| `download <id>` | `--version <n>`, `--output <file>` | The bytes, to a file or standard output. |
| `tree <id>` | `--version <n>` | A folder artifact's files. |
| `diff <id>` | `--version <n>`, `--from <n>` | What changed between two versions of a folder. |
| `zip <id> --output <file>` | `--version <n>` | A folder artifact as a zip. |
| `link <id>` | `--version <n>`, `--expires-in <s>`, `--file <path>` | A capability link anyone holding it may download from. |
| `rm <id>` | | Deletes the artifact and its versions. |

See [Files](files.md).

## `tenant`

The Management API of the Tenant, with a management key: the local Tenant `--tenant` names
(else the linked project's, else the default one), or the installation that
`NYLORUN_RUNTIME_URL` and `NYLORUN_MANAGEMENT_KEY` name. Every command takes `--tenant <name>`.

| Command | Flags | Notes |
| --- | --- | --- |
| `reset` | `--sessions`, `--workspaces`, `--all`, `--yes` | Clears the Tenant's sessions, with the workspaces they made for themselves (the default); its workspaces, with their vaults, disks, and sessions; or all its data, agents included. The Project link and keys stay. See [Reset a Tenant](tenants.md#reset-a-tenant). |
| `keys put <id>` | `--management` | Creates application key `<id>` (a management key with `--management`, on the Runtime's machine only), or rotates it: the old key stops working. Prints the key once. |
| `keys list` | `--json` | The Tenant's keys: id, role, when issued; never the keys. |
| `keys rm <id>` | | Deletes the key; it stops working at once. |
| `signing-keys list` | | The Tenant's token signing keys. |
| `signing-keys rotate` | `--force` | Rotates the signing key. `--force` ends outstanding links and run tokens. |
| `signing-keys revoke <kid>` | | Revokes a previous or standby key. |
| `models catalog` | `--json` | Every provider and model the Runtime knows. |
| `models providers` | `--json` | The providers with a credential, and the one in use. |
| `models get` | `--json` | The Tenant's model. |
| `models set` | | Signs in to a model provider and sets the Tenant's model. See [Models](models.md). |
| `models set --provider <id> --model <id>` | `--base-url <url>` | The same with an API key piped in on standard input, for CI. |
| `models set --provider google-vertex --model <id> --host-identity --project <id> --location <location>` | | The same with the Host's Google identity and no key, on a Host whose operator sets `NYLORUN_MODEL_HOST_IDENTITY`. |
| `models select <provider>` | `--model <id>` | Uses a provider that already has a credential (default: its model). |
| `usage` | `--scope tenant\|manifest\|turn`, `--id <id>`, `--period day\|month\|total` | What model calls used and cost, as JSON. `--scope manifest --id <name>`: the sessions of agent `<name>`. |
| `calls` | `--after <cursor>`, `--limit <n>` | Every recorded model call, one JSON line each, until caught up. Prints the cursor to resume from on standard error. |
| `budgets [get \| put <file\|->]` | | The model spend caps: scope `tenant`, `manifest` (with `id` an agent's name), or `turn`. `put` replaces them all. |
| `tool-policy [get \| put <file\|->]` | | The [tool policy](tool-policy.md)'s rules. `put` replaces them all. |
| `settings sandbox [get \| put <file\|->]` | | The workspaces' sandbox settings: limits, lifecycle, stop grace, placement. `put` takes `get`'s output back. |
| `settings artifacts [get \| put <file\|->]` | | The artifact store's limits. |
| `settings skills [get \| put <file\|->]` | | The most bytes one skill may hold. |
| `settings limits [get \| put <file\|->]` | | The [Runtime limits](limits.md): sizes, counts, and deadlines. |
| `coverage --agent <name>[@<n>] --workspace <id>` | `--json` | Which secret of workspace `<id>`'s vault each MCP server of the agent would get in a session there. |
| `mcp inspect <url>` | `--server <name>`, `--workspace <id>`, `--sse`, `--json` | Lists a remote MCP server's tools, with workspace `<id>`'s credential for `<url>` (none without it): model names, schema sizes, renames, or that it needs a person's sign-in. Calls no tool. |

`budgets`, `tool-policy`, and `settings` are documents. `get` (the default) prints one as JSON.
`put <file>`, or `put -` for standard input, checks the body against its schema before sending
it and replaces the whole document. What `get` prints, `put` takes back, so a document can live
in a repository and be applied from CI:

```sh
npx nylorun tenant tool-policy get > tool-policy.json
npx nylorun tenant tool-policy put tool-policy.json
```

`settings sandbox get` prints the settings as stored (`config`) and in force (`effective`); its
`put` takes the settings alone, or what `get` printed, of which it puts back `config`.
`settings limits get` prints every limit in force, defaults included, so putting that file back
fixes today's defaults as the Tenant's own values. Keep only the limits you change.

On a remote installation, `tenant keys` manages application keys only and refuses
`--management`.

## `local`

The Tenants on this machine, through Docker Compose and kubectl.

| Command | Flags | Notes |
| --- | --- | --- |
| `ls` | `--json` | The Tenants on this machine, with their state, memory in use, and URLs. |
| `delete <tenant> --yes` | | Removes a Tenant: containers, volumes, and its Host root, with the vault key. |
| `logs [service]` | `--tenant <name>`, `-f`, `--tail <n>` | Container logs. Services: `postgres`, `restate`, `s2-lite`, `rustfs`, `gateway`, `runtime`, `harness`, `studio`, and `sandboxes`. |
| `reset` | `--tenant <name>`, `--yes` | Deletes the Tenant's data: volumes, `tenant/`, and the vault key. The next start creates it anew. |
| `sandbox enable` | `--context <name>`, `--tenant <name>`, `--backend agent-sandbox\|substrate`, `--host-address <ip>`, `--bind-address <ip>`, `--probe-ports <allowed>,<denied>`, `--no-pull` | Runs the Tenant's sandboxes as pods on that kubeconfig context (default `kind-nylorun`, else `orbstack` or `docker-desktop`), with agent-sandbox v1.0.10, or as Agent Substrate actors (`--backend substrate`, a preview). |
| `sandbox disable` | `--tenant <name>`, `--delete-namespace` | Stops the sandboxes service and forgets the cluster. |
| `sandbox status` | `--tenant <name>`, `--json` | The cluster, the sandboxes service's readiness, and what it reports. |
| `telemetry [status\|enable\|disable]` | | Studio's anonymous usage analytics: on unless disabled, `NYLORUN_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`, or `CI`. |

See [Local Tenants](tenants.md) and [Kubernetes](../deploy/kubernetes.md).

## The CLI's own waits

How long `nylorun` waits for the local stack, how often it polls, the healthchecks it writes
into the Compose file, and the waits of `nylorun local sandbox` are its tuning: one JSON object in
`NYLORUN_CLI_TUNING`, in the shell that runs `nylorun`. A setting left out keeps its default. An
unknown key, or a value of the wrong kind, stops the command (exit 2).

```sh
NYLORUN_CLI_TUNING='{"stack":{"healthWaitMs":120000}}' npx nylorun start
```

Its groups are `stack` (the waits and polls of `start`), `compose` (Postgres's
`walKeepSizeMb` and each service's healthcheck), and `sandbox` (the waits of
`local sandbox`). On a slow machine, raise `stack.healthWaitMs` and the `harness` healthcheck's
`retries` first. The Runtime's own timings are its [Host tuning](../deploy/vm.md#host-tuning)
(`NYLORUN_TUNING`), and the sizes and deadlines a Tenant is held to are its
[Runtime limits](limits.md).

## Moved and removed commands

A command that moved, or was removed, exits 2 naming what to use:

| Command | Use |
| --- | --- |
| `nylorun agent-manifests …` | `nylorun agents …` |
| `nylorun apply --agent` | `nylorun apply`, then `nylorun chat <agent>` or `nylorun sessions create --agent <name>` |
| `nylorun agents put`, `stop`, `reset`, `snapshot`, `restore`, `secrets`, `events`, `delete-version` | `nylorun workspaces …` |
| `nylorun agents pin`, `track` | Removed: a session keeps the version it opened on. Open one on a version with `sessions create --agent <name>@<n>`. |
| `nylorun agents fork`, `restart` | Removed: a workspace's sandbox follows the version of the session that runs in it. |
| `nylorun agents triggers`, `runs`, `memories` | Removed: memory and triggers are not in this release. |
| `nylorun environments …` | `nylorun workspaces …` |
| `nylorun sandbox ls\|rm` | `nylorun workspaces list\|rm` |
| `nylorun sandbox enable\|disable\|status` | `nylorun local sandbox …` |
| `nylorun logs`, `ls`, `delete`, `telemetry` | `nylorun local …` |
| `nylorun reset` | `nylorun local reset` (the local Tenant's data) or `nylorun tenant reset` (sessions or workspaces, through the Management API) |
| `nylorun key`, `keys` | `nylorun tenant keys put\|list\|rm` |
| `nylorun mcp inspect <url>` | `nylorun tenant mcp inspect <url>` |
| `nylorun configure` | `nylorun tenant models set` |
| `nylorun access` | `nylorun tenant signing-keys list\|rotate\|revoke` |
| `--environment` on `sessions create` | `--agent <name>` and `--workspace <id>` |
| `--manifest` on `sessions` | `--agent <name>` |
| `--environment` or `--agent` on `tenant mcp inspect` | `--workspace <id>` |

`nylorun dev`, `serve`, `runtime`, and `env` were removed; each says what to do instead.

`nylo`, the package's second command, still ships, and a later release removes it. Each `nylo`
command exits 2 naming the `nylorun` command that replaced it.

`@nylorun/cli` is `nylorun` under another name: `npx @nylorun/cli <command>` runs
`nylorun <command>`, with the same help, output, and exit codes. Install one of the two
globally, not both: each provides `nylorun`.

## `npm create @nylorun/agent`

```text
npm create @nylorun/agent@beta <directory> [--yes]
```

Writes the starter project and installs its dependencies. It starts nothing. See
[Your project](../project.md).

## Next step

- [Local Tenants](tenants.md): How start, reset, and delete differ.
- [Agent manifests](../build/agent-manifests.md): Every file of the folders `init`, `check`, and `apply` take.
