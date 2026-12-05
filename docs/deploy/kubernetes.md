# Kubernetes

Run workspaces' sandboxes on a cluster, or the whole Runtime with its Helm chart.

Every sandbox is a pod on Kubernetes: a workspace whose session runs an agent of
`runtime.kind: "pod"` gets one pod with its own `/workspace` volume. There are two ways to give a
Tenant a cluster:

| Setup                                                         | The Runtime runs                              | Sandboxes run                                                                 |
| ------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------- |
| A local Tenant with a cluster: `nylorun local sandbox enable` | With Docker Compose ([Docker Compose](vm.md)) | As agent-sandbox pods, or as [Agent Substrate](substrate.md) actors (preview) |
| The Helm chart `nylorun-runtime`                              | On the cluster                                | As Agent Substrate actors ("computers")                                       |

## Sandboxes for a local Tenant

```sh
kind create cluster --name nylorun
npx nylorun local sandbox enable
npx nylorun local sandbox status
```

`enable` installs the sandboxes service (agent-sandbox) against a kubeconfig context: `--context`
names one, else it uses `kind-nylorun`, `orbstack`, or `docker-desktop`. Run it once per Tenant.
Optional flags: `--tenant`, `--host-address`, `--bind-address`, `--probe-ports`, `--no-pull`. On
Linux, create the kind cluster with `networking.apiServerAddress: "172.17.0.1"` in a config file,
so the Tenant's containers reach its API server, and pass `--host-address 172.17.0.1`.
`npx nylorun local sandbox disable` stops the service; `--delete-namespace` removes the namespace
and every pod in it.

Without a cluster, a session on a pod agent is refused with `409 workspace_unavailable`, whose
message says what to run. `npx nylorun doctor sandbox` reports the cluster the Tenant would use.

`--backend substrate` runs the sandboxes as Agent Substrate actors instead, on a cluster with
Substrate installed. It is a preview: see [Agent Substrate](substrate.md).

`npx nylorun local sandbox status --json` reports the cluster, readiness, and what the service
sees. The controller applies a NetworkPolicy so pod egress matches the agent's allowlist. On a
slow cluster, give the CLI's waits more time with its `sandbox` tuning group, such as
`NYLORUN_CLI_TUNING='{"sandbox":{"rolloutWaitSeconds":600}}'` (see
[The CLI's own waits](../run/cli.md#the-clis-own-waits)).

## Pod sandboxes

Publish an agent whose runtime section is a pod, then open sessions on it in a workspace:

<!-- doc-test: typescript -->

```ts
import { Agent, createClient } from "@nylorun/agents";

const client = await createClient();
const analyst = Agent({ id: "analyst" }).instructions(
  "Analyse the project's data and explain what you find.",
);

await client.agents.publish({
  agent: analyst,
  runtime: {
    kind: "pod",
    image: "node:24",
    network: { allowedHosts: ["registry.npmjs.org", "github.com"] },
    storage: "10GiB",
    lifecycle: { idle: "15m" },
  },
});

await client.workspaces.put("projects/acme");
const session = await client.createSession({
  agent: "analyst",
  workspace: "projects/acme",
  message: "Summarise last week's numbers.",
});
```

In an agent folder, the same runtime section is `runtime.json`, published with
`npx nylorun apply`. See [Publishing agents](../run/agents.md).

Egress is limited to the hosts you list, within the Tenant's `limits.network`; a pod also takes
`*.example.com` patterns. Private networks, loopback, the host, and cloud metadata are always
blocked.

The sessions in one workspace share its pod and its `/workspace`, and run their turns at the same
time: one turn per session, and their sandbox commands overlap; each session's commands keep
their order. Sessions running at once in one workspace need the same sandbox settings, else
`409 workspace_sandbox_mismatch`. Stop, reset, snapshot, restore, and delete answer
`409 workspace_busy` while any turn runs.

`client.workspaces.stop(id)` stops the pod and keeps its volume; `reset(id)` gives it a new,
empty volume with its setup and input files. A pod that is idle for its idle time (the agent's
`lifecycle.idle`, at most the Tenant's `limits.idle`) stops, and the next turn starts it again.
`npx nylorun workspaces list` and `npx nylorun workspaces rm <id>` list and delete workspaces. See
[Workspaces](../run/workspaces.md).

A pod's disk can start prepared with setup commands and input files, and every workspace's disk
keeps versions, within the runtime section's `limits.disk`. A pod whose volume is lost starts
again from its latest version.

## New versions on a pod

A session keeps the agent version it opened on. A new version reaches new sessions only. When a
session on another version opens in a workspace and no turn runs there, the workspace is pointed
at that version (`workspace.repointed`): a running pod stops, and the next start applies the new
runtime section (image, resources, network, setup, files) on the same volume, so `/workspace` is
kept. Setup runs again when its commands or files changed, so keep setup idempotent. A different
`storage` is refused once the workspace has a volume. See [Workspaces](../run/workspaces.md).

## Images by digest

The first time a workspace's pod is ready, the Runtime records the image it pulled by digest,
`compute.pod.imageDigest` in the workspace's view. A stop, a relaunch, or a reset runs that
digest again, never another image pushed under the same tag. A version that changes `image`
pulls the new tag at the pod's next start. Only a digest from the requested image's repository is
recorded, so an image loaded onto a node without a registry (such as with
`kind load docker-image`) pins nothing.

## Computer images

A pod runs any Linux image you name, best pinned by digest. The image needs no Nylorun engine:
the Runtime copies its engine in, or on Agent Substrate mounts the computer agent, at each start.
Put the tools your agents use most in the image, point installers at the home (`/workspace`), and
list the hosts they download from in `network.allowedHosts`.

The nodes pull the image themselves. For a private image, publish it where the nodes can read it
with their own identity, or copy each digest into the cluster's own registry (`crane copy` keeps
the digest) and map the repository to it with the sandboxes service's `imageMirrors`, which the
Helm chart sets as `sandboxes.imageMirrors`. The pod pulls from the mirror, and the workspace's
view still names the image you asked for. [Computer images](../self-hosting/computer-images.md)
has a recipe for a coding computer.

## Tenant limits

What every sandbox runs must fit the Tenant's sandbox settings: how many workspaces the Tenant
holds, the idle stop, the hosts and resources an agent may ask for, a pod's stop grace, the
retention of workspaces with `keep: false`, and harness placement. Set them with a management key
(`admin.settings.sandbox.put()`, `nylorun tenant settings sandbox put`, `PUT /v1/tenant/sandbox`).
Every setting and its default is in [Sandbox settings](../run/limits.md#sandbox-settings).

A sandbox gets at least `pods.memoryFloorMiB` of memory (128 MiB by default,
[Host tuning](vm.md#host-tuning)); a smaller `memory` rounds up.

## Harness placement

A session whose agent has a pod runs our harness in the pod on a local Tenant's cluster; on the
Helm chart, and for every other session, the harness runs in the Runtime's harness container.
`placement` limits where each harness may run, keyed by harness id, with `"*"` for the rest. A
`put` replaces every setting, so start from the stored `config`:

<!-- doc-test: typescript -->

```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();
const { config } = await admin.settings.sandbox.get();
await admin.settings.sandbox.put({
  ...config,
  placement: {
    nylorun: { hosts: ["harness-container", "sandbox"] },
    minimal: { hosts: ["sandbox"] },
    "*": { hosts: [] },
  },
});
```

| Host                | Where                            |
| ------------------- | -------------------------------- |
| `harness-container` | The Runtime's harness container. |
| `sandbox`           | A pod.                           |

A session whose harness may not run where its agent needs is refused at open with
`409 placement_refused`. `"*": { hosts: [] }` refuses every harness the map does not name.

## Custom harnesses

A harness of your own runs as a pod agent's image. Its agent names it in `harness`
(`harness.id` in an agent manifest), with `runtime.kind: "pod"` and an `image`; a publish without
them is `422 manifest_inconsistent`.

<!-- doc-test: typescript -->

```ts
import { Agent, createClient } from "@nylorun/agents";

const client = await createClient();

await client.agents.publish({
  agent: Agent({ id: "minimal-box" }).instructions("Answer briefly."),
  harness: "minimal",
  runtime: { kind: "pod", image: "harness-minimal:dev" },
});
```

- The image is the pod's entrypoint, with nothing copied in. It speaks Harness API 5, says the
  agent's `harness.id` in `hello`, and joins with the pod's join token; it needs no harness token
  of its own.
- Load the image where the cluster can pull it.
- On the Helm chart, a custom harness runs outside the computer, through the Harness API, and its
  image is the computer.

The `harness-minimal` example in
[nylorun/agents](https://github.com/nylorun/agents/tree/main/examples/harness-minimal) is a
complete, working harness. To write one, see [Harness](../build/harness.md) and
[Harness API](../build/harness-api.md).

## Egress events

Each connection a pod opens through the egress gateway is one `workspace.egress` event on the
workspace's events, allowed or refused. It carries the host, port, outcome, bytes, and duration,
the sessions and turns running when it opened, and for a refusal its `reason`: a host not in
`network.allowedHosts`, a port other than 443 or 80, a private address, too many tunnels, or a
name that does not resolve. It never carries a header value, a URL path, or a body. Session logs
and traces hold no egress: read a turn's with
`client.workspaces.events(id, { types: ["workspace.egress"], since, until })` or
`npx nylorun workspaces events <id> --types workspace.egress`. See
[Workspaces](../run/workspaces.md).

## Shell credentials

A skill's CLI in a pod authenticates with a
[shell credential](../run/credentials.md#shell-credentials) whose value never enters the pod. The
skill's `secrets` name the secrets it reads (in `AGENT.md`, the `skills` block lists them), which
must be `environment_secret` or `environment_variable` slots of the agent's runtime section
(`422 manifest_inconsistent` otherwise). The values live in the workspace's vault. In the pod, an
`environment_secret` variable reads `nylorun_managed`.

Pods trust the installation's egress CA: `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`,
`REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO`, and `AWS_CA_BUNDLE` point at a bundle of
the public roots plus that CA. For HTTPS on port 443 to a host in a secret's `allowedHosts`, the
egress gateway terminates TLS, sets the secret's header on each request, and forwards it over
verified TLS. The host must also be in the runtime section's `network.allowedHosts`. Every other
host stays an opaque tunnel.

A CLI that pins certificates or ignores those variables cannot use this path, and HTTP/2-only and
WebSocket endpoints are not served on it. When the secret cannot be released, the CLI gets a
`502` and `npx nylorun local logs gateway` shows `egress_credential_refused`. On Agent Substrate,
Substrate's egress asks the keys provider instead; see [Agent Substrate](substrate.md#network).

## The Helm chart

The chart [`charts/nylorun-runtime`](../../charts/nylorun-runtime/README.md), version
`0.62.1-beta` (the Runtime `0.62.1-beta`), installs the Runtime into an Agent Substrate cluster:
the runtime, gateway, harness, Studio, the sandboxes service and the sandbox gateway, Restate, S2,
and optionally Postgres and RustFS. Postgres and the object store are settings: a managed service,
or the bundled ones.

On the chart, a workspace's sandbox is a **computer**: the loop runs in the harness container,
and the sandbox's commands and files run in its own Substrate actor, any image, reached through
the sandbox gateway. In the actor, the computer agent (`ghcr.io/nylorun/computer`, mounted at
`/nylo`) serves them. Agents, sessions, workspaces, and `runtime.json` are the same as on any
other Runtime.

```sh
kubectl label namespace nylorun ate.dev/api-access=true
helm install nylorun ./charts/nylorun-runtime -n nylorun --create-namespace -f values.yaml
```

Before you install, you need Kubernetes 1.37 with Agent Substrate v1.0, the namespace labelled
for Substrate's API, the sandbox gateway in Substrate's router allowlist, and, unless bundled, a
Postgres with logical replication and an S3-compatible bucket. The chart README lists each step
and every value. The values you most likely set:

| Value                                                | Default            | Meaning                                                                                |
| ---------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------- |
| `images.runtime`, `.studio`, `.sandboxes`            | The chart's tags   | Pin by digest in production.                                                           |
| `tenant.name`                                        | `default`          | The Tenant, created on the first start.                                                |
| `tenant.creation`                                    | `false`            | Its management key may create hosted Tenants in the same database (`/v1/tenants`).     |
| `publicUrl`                                          | The ingress's host | The URL clients use, and the OAuth resource.                                           |
| `postgres.url` or `.existingSecret`                  | Bundled            | An external Postgres.                                                                  |
| `objectStore.endpoint`, `.bucket`, `.existingSecret` | Bundled RustFS     | An external S3 API.                                                                    |
| `extraEnv.runtime`, `.gateway`, `.harness`           | None               | More variables, such as `NYLORUN_TUNING`, `NYLORUN_MODEL_HOST_IDENTITY`, and `OTEL_*`. |
| `computer.agent`, `computer.image`                   | `go`, the chart's  | What serves a computer.                                                                |
| `sandboxes.imageMirrors`                             | None               | Image repository mirrors in the cluster's own registry.                                |
| `keysProvider.enabled`                               | Off                | Shell credentials at Substrate's egress.                                               |

The chart makes its secrets once and keeps them (`helm.sh/resource-policy: keep`). Back up the
Secret `<release>-secrets`: without its vault key, the workspaces' secrets cannot be read. The
Runtime API's admin key is in it (`adminKey`); Studio has no public route, so reach it with a
port-forward. Identity, keys and hosted Tenants on the chart are in
[Identity and access](../self-hosting/identity.md#on-kubernetes).

The chart does not install Agent Substrate or its node pools, and runs one replica of the runtime
and the gateway.

## Telemetry

The runtime and the gateway each serve Prometheus metrics on `/metrics`, port `9464`: on the
chart, the `metrics` port of the `<name>-runtime-internal` and `<name>-gateway` Services. Point a
scrape job, or a `ServiceMonitor`, at that port. To export metrics and spans over OTLP as well,
set the standard variables on both:

```yaml
extraEnv:
  runtime: &otel
    - { name: OTEL_EXPORTER_OTLP_ENDPOINT, value: http://otel-collector.monitoring:4318 }
    - name: OTEL_EXPORTER_OTLP_HEADERS
      valueFrom: { secretKeyRef: { name: otlp, key: headers } }
    - { name: OTEL_TRACES_SAMPLER, value: parentbased_traceidratio }
    - { name: OTEL_TRACES_SAMPLER_ARG, value: "0.25" }
  gateway: *otel
```

With `metrics.from` set, only the pods it names may scrape the port; Studio always may, for
**Tenant › Traffic**. The metrics, the variables, and content capture are on
[Monitor](monitor.md).

## Upgrading

Protocol 19 starts from an empty database: publish your agents again and create the workspaces
your sessions share. On a chart install whose computers ran the engine, changing
`computer.agent` gives each computer a new volume from its latest disk version: take a disk
version of each workspace first (`POST /v1/workspaces/{id}/snapshot`). See
[Upgrades](vm.md#upgrades) and the [migration notes](../upgrading/migration.md).

## Next step

- [Workspaces](../run/workspaces.md): Where sessions run, and what their sandbox keeps.
- [Docker Compose](vm.md): Run the Runtime with Docker Compose.
- [Agent Substrate](substrate.md): Run a local Tenant's sandboxes as Substrate actors.
