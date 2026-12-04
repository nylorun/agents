# Local Tenants

Start, stop, inspect, and reset one Nylorun installation per project.

```sh
npx nylorun start
```

In a project, the first `start` creates the Tenant, writes the Project link, seeds the model
provider from `.env`, starts the containers, and prints the Runtime and Studio URLs. Later
starts reuse that Tenant. Outside a project, `start` starts the Tenant `default`.

| Command | What it does |
| --- | --- |
| `start` (alias `up`) | Create on first run, start the containers, print the URLs. |
| `stop` (alias `down`) | Stop the containers. Volumes stay. `--all` stops every Tenant. |
| `status [--json]` | The Tenant, its id, services, endpoints, and Runtime health. |
| `studio [--no-open]` | Sign a browser in to Studio. |
| `doctor [--json]` | Node, Docker, Compose v2, the cluster, and the Tenant's health. |
| `local ls [--json]` | The Tenants on this machine, with their state, memory in use, and URLs. |
| `local logs [service] [-f] [--tail <n>]` | Container logs. |
| `local reset [--yes]` | Delete this Tenant's data. The next start creates it anew. |
| `local delete <tenant> --yes` | Remove the Tenant: containers, volumes, Host root, and vault key. |
| `local sandbox enable\|disable\|status` | Run the Tenant's sandboxes as pods on a Kubernetes cluster. |
| `local telemetry [status\|enable\|disable]` | Studio's anonymous usage analytics. |
| `tenant reset [--sessions\|--workspaces\|--all]` | Clear sessions, workspaces, or all data through the Management API. The Tenant and its keys stay. |
| `tenant keys put <id> [--management]` | Create or rotate a key; prints it once. |

Every command and flag is on the [CLI](cli.md) page.

`start` takes `--tenant <name>`, `--no-link`, `--no-studio`, `--allow-downgrade`,
`--restate-ui`, `--studio-embed-origin <origin>`, and `--studio-embed-origin-reset`. It passes
these variables from its shell to the Runtime's containers:

- `NYLORUN_PUBLIC_URL` (default `http://localhost:<port>`), the URL the Runtime's sign-in
  metadata names. Set it to a reverse proxy's URL when one is in front.
- The `OTEL_*` export variables and `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`. Unset, the
  Runtime exports no traces. See [Traces](../deploy/vm.md#traces).
- `NYLORUN_TUNING`, the Runtime's [Host tuning](../deploy/vm.md#host-tuning).

On a slow machine, give `start` itself longer waits with `NYLORUN_CLI_TUNING`; see
[The CLI's own waits](cli.md#the-clis-own-waits).

## Names

A command acts on one Tenant, chosen in this order:

1. `--tenant <name>`
2. `NYLORUN_TENANT`
3. The Project link
4. For `start` in a project: the directory's name
5. Otherwise: `default`

A name is lowercase letters, digits, `-`, and `_`. Several Tenants run side by side, each with
its own containers, network, volumes, and ports; a running Tenant uses about 1.2 GB.
`nylorun local ls` lists them.

## Project link

`nylorun start` in a project writes `.nylorun/` (with its own `.gitignore`):

- `link.json`: the Tenant's name and id, and the Runtime's URL.
- `credentials.json`: the application key `project` (Runtime API) and the management key
  `project-management` (Management API).

The SDKs and the CLI read the link from the nearest `.nylorun/`, searching upward from the
working directory. A fresh clone or a second worktree has no link: `nylorun start` there creates
a new Tenant, and `nylorun start --tenant <name>` links it to an existing one. `--no-link` starts
a Tenant without linking the directory. Deleting `.nylorun/` unlinks the project and keeps the
Tenant.

## Host root

The Tenant's Host root is `~/.nylorun/tenants/<name>/`, or `NYLORUN_HOME`. It holds the
Tenant's files (`tenant.json`, `host.json`), the admin key and the keys the CLI made, the Docker
Compose files in `docker/` (with the ports and secrets in `docker/.env`), the Tenant directory
`tenant/`, and `keys/vault-kek`, the vault key, which only the gateway container mounts. The
Tenant's data lives in its Docker volumes.

## Ports and data

| Listener | Default |
| --- | --- |
| Runtime | `127.0.0.1:8787` |
| Studio | `127.0.0.1:4161` |

Free ports are chosen when those are taken, and kept in the Tenant's `docker/.env`. Restate's UI
is published only with `--restate-ui`.

Containers: `runtime`, `gateway`, `harness` (all the Runtime image), `studio`, `postgres`,
`restate`, `s2-lite`, `rustfs`, and `sandboxes` once `nylorun local sandbox enable` has run.

## Sandboxes

Every sandbox is a pod on Kubernetes. Let the Tenant use a cluster once:

```sh
kind create cluster --name nylorun   # once per machine
npx nylorun local sandbox enable     # once per Tenant
```

`enable` uses the context `kind-nylorun`, else `orbstack`, else `docker-desktop`, never the
kubeconfig's current context; `--context <name>` names another. It installs the pinned
agent-sandbox controller when the cluster has none, creates the namespace
`nylorun-sbx-<tenant>`, checks that the cluster enforces NetworkPolicy, and adds the `sandboxes`
container to the Tenant. On kind under Linux, create the cluster with
`networking.apiServerAddress: "172.17.0.1"` and pass `--host-address 172.17.0.1`.
`nylorun local sandbox status` reports the cluster and the sandboxes service's readiness;
`disable` removes the service (`--delete-namespace` also deletes every sandbox).

Without a cluster, a session on an agent of kind `pod` is refused with
`409 workspace_unavailable`, and the message says what to run. An agent of kind `none` needs no
cluster. See [Kubernetes](../deploy/kubernetes.md) and
[Agent Substrate](../deploy/substrate.md) for `--backend substrate`.

## Keys

Every Tenant serves two APIs on its one URL, and each takes its own kind of key:

| API | Routes | Key | Client |
| --- | --- | --- | --- |
| Runtime API | `/v1/*` but `/v1/tenant/*` | Application key | `@nylorun/agents` |
| Management API | `/v1/tenant/*` | Management key | [`@nylorun/admin`](../reference/admin-sdk.md) |

The other API answers `403 key_role_mismatch`. A management key never acts for a person.

```sh
npx nylorun tenant keys put backend            # an application key for an app server
npx nylorun tenant keys put ops --management   # a management key
npx nylorun tenant keys list
```

Each key prints once. Only this machine issues management keys. A management key can issue
application keys (`admin.keys.put(id)`).

## Upgrades

Each `nylorun` release pins its images. `start` refuses to run an older Runtime than the Tenant
last ran (exit 5). Pass `--allow-downgrade` only when both versions share a database schema.
Protocol 19 starts from an empty database: see [Compatibility](../compatibility.md#upgrading).

## Reset a Tenant

Two commands reset a Tenant, in different ways:

| | `nylorun local reset` | `nylorun tenant reset` |
| --- | --- | --- |
| Acts on | The local Tenant on this machine, through Docker. | The Tenant, local or remote, through the Management API with a management key. |
| Deletes | All the Tenant's data: volumes, the Tenant directory, and the vault key. The next `start` creates it anew, with a new id, and relinks the project. | The sessions, with the workspaces they made for themselves (the default); the workspaces, with their vaults, disks, and sessions (`--workspaces`); or all the data, agents included (`--all`), after work in flight drains. |
| Keeps | Its files and ports. | The Tenant, its keys, and the Project link. |

Both ask first; pass `--yes` when not in a terminal. In Studio, the ⋯ menu of the
[Tenant page](studio.md#the-tenant) has **Reset sessions…**, **Reset workspaces…**, and
**Reset everything…**, which reset as `nylorun tenant reset` does. `nylorun local delete <name>
--yes` removes the Tenant entirely, vault key included.

## Remote installations

`apply`, `chat`, `export`, `pull`, the `agents`, `workspaces`, `sessions`, `artifacts`, and
`tenant` groups, `status`, and `doctor sandbox` act on a Tenant over its APIs, so they work on
an installation on another machine too. Without `--tenant`, they act on the installation these
variables name:

| Variables | Acts on |
| --- | --- |
| `NYLORUN_RUNTIME_URL` and `NYLORUN_MANAGEMENT_KEY` | `status`, `doctor sandbox`, and `tenant` (the Management API) |
| `NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY` | `apply`, `chat`, `export`, `pull`, `agents`, `workspaces`, `sessions`, and `artifacts` (the Runtime API) |
| `NYLORUN_RUNTIME_URL` and `NYLORUN_TOKEN` | The same, with your identity provider's token in place of the key |

```sh
export NYLORUN_RUNTIME_URL=https://runtime.example.com
export NYLORUN_MANAGEMENT_KEY=...   # from your secret store
npx nylorun status
npx nylorun tenant keys put backend
```

`NYLORUN_RUNTIME_URL` alone names nothing. On a remote installation, `tenant keys` manages
application keys only; management keys are issued on the Runtime's machine. The `local`
commands always act on this machine.

## Hosted Tenants

A Runtime can also host Tenants of its own in one database, when its operator turns on
`NYLORUN_TENANT_CREATION=on` (chart `tenant.creation`). Its management key creates, lists, and
deletes them at `/v1/tenants`, and a request reaches one by naming it in the `Nylorun-Tenant`
header, with that Tenant's own keys. The CLI and the SDKs do not send the header: they act on
the Runtime's own Tenant. See [Hosted Tenants](../self-hosting/identity.md#hosted-tenants).

## Next step

- [Models](models.md): Set the Tenant's model provider.
- [CLI](cli.md): Every command and flag.
