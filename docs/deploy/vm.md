# Docker Compose

Run one Tenant on one machine with `nylorun start` and Docker Compose.

One Tenant, started with `nylorun start`. Compose runs the Runtime and its stores. There are no
replicas. Sandboxes run as pods on a Kubernetes cluster the Tenant is given once; see
[Kubernetes](kubernetes.md). The full reference is
[Runtime deployment](../self-hosting/docker-compose.md).

```sh
npx nylorun start --tenant app
npx nylorun local sandbox enable --tenant app
```

## Provision

Install Node 24 and Docker Compose v2. A running Tenant uses about 1.2 GB, most of it Restate.
For sandboxes, give the machine a Kubernetes cluster, such as
[kind](https://kind.sigs.k8s.io) on the same Docker engine.

```sh
npx nylorun start --tenant app
npx nylorun status
```

`start` opens no browser; it prints the Runtime and Studio URLs. Reach Studio through an SSH
tunnel to its loopback port. Studio uploads a message's attachments through its own server, which
sets no size cap of its own: each upload is held to the Tenant's artifact limits (100 MiB per
file by default).

## Reverse proxy

`nylorun start` publishes the Runtime on `127.0.0.1` only. Put a TLS reverse proxy on the same
machine:

| Rule                                                                                   | Why                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listen with TLS; forward to `127.0.0.1:<port>`                                         | The application key travels on every request.                                                                                                                                                                                                                                                                                                                                                     |
| Rewrite `Host` to `localhost:<port>`                                                   | The Runtime answers `421` to any other `Host`.                                                                                                                                                                                                                                                                                                                                                    |
| Forward only `/health`, `/ready`, `/.well-known/oauth-protected-resource`, and `/v1/*` | Nothing else is the Runtime or Management API. The well-known document tells OAuth clients where to sign in.                                                                                                                                                                                                                                                                                      |
| Never proxy Studio or Restate                                                          | They stay on the machine.                                                                                                                                                                                                                                                                                                                                                                         |
| Do not buffer responses                                                                | Event streams stay open with a keepalive every 15 seconds.                                                                                                                                                                                                                                                                                                                                        |
| Allow request bodies as large as the largest upload you allow                          | An artifact upload is up to the Tenant's artifact file limit (100 MiB by default). A skill or runtime file that `nylorun apply` or `client.agents.publish()` uploads is up to the Tenant's skill limit (2 GiB by default), and an agent's files are up to its `folderBytes` limit (50 MiB by default) together. An AG-UI or A2A message carries files inline, about 28 MiB at the default limits. |
| Pass `Authorization` and `Nylorun-*` through                                           | Your app sets those headers.                                                                                                                                                                                                                                                                                                                                                                      |
| Pass `401` answers and `WWW-Authenticate` through unchanged                            | A refused key or token is a `401` with a `Bearer` challenge; clients need both.                                                                                                                                                                                                                                                                                                                   |
| Start the Runtime with `NYLORUN_PUBLIC_URL` set to the proxy's URL                     | The OAuth metadata names it: `NYLORUN_PUBLIC_URL=https://runtime.example.com npx nylorun start`. Without it, it names `http://localhost:<port>`.                                                                                                                                                                                                                                                  |

```text
runtime.example.com {
	@api path /health /ready /.well-known/oauth-protected-resource /v1/*
	handle @api {
		reverse_proxy 127.0.0.1:8787 {
			header_up Host localhost:8787
			flush_interval -1
		}
	}

	handle {
		respond 404
	}
}
```

| Placement | Certificate                                                                                   |
| --------- | --------------------------------------------------------------------------------------------- |
| Same LAN  | Tailscale, or a local CA (`tls internal`) whose root the app server trusts. Never plain HTTP. |
| Internet  | A public certificate. Prefer a private path (VPN or the same network) over a public endpoint. |

Firewall so only the proxy port and your SSH port are reachable. More rules, such as keeping the
Management API to your operator networks and answering CORS, are in
[Reaching the Runtime from another machine](../self-hosting/docker-compose.md#reaching-the-runtime-from-another-machine).

When the Runtime trusts your identity provider's tokens (an identity file), it publishes those
issuers at `/.well-known/oauth-protected-resource`; without an identity file, that path is a
`404`. The document's `resource` is `NYLORUN_PUBLIC_URL`. Set it to the proxy URL clients use,
such as `https://runtime.example.com`, when you run `nylorun start`; without it, `nylorun start`
sets `http://localhost:<port>`.

An identity file names, for each issuer, the agents its tokens may open sessions on (`agents`)
and the workspaces they reach (`workspaces`):

```yaml
issuers:
  - name: keycloak
    issuer: https://sso.acme.dev/realms/eng
    audience: https://runtime.example.com
    jwks: https://sso.acme.dev/realms/eng/protocol/openid-connect/certs
    allowedScopes: [agents:read, sessions:own, workspaces:read, workspaces:write]
    agents: [support]
    workspaces: ["users/{sub}/*"]
```

- `agents` lists the agents an issuer's tokens may open sessions on: `*`, or agent names. An
  issuer without `agents` reaches no agent.
- `workspaces` lists workspace grants: exact ids, prefixes ending in `/*`, templates such as
  `{org_id}/*`, or `*`. A token also reaches the workspaces whose owner is its subject.
- A protocol 18 file (an `agents` entry holding `/`, or `agents` without `workspaces`), and the
  scopes `agents:write`, `agent-manifests:write`, `environments:write`, or `sandboxes:write`,
  stop the Runtime with a message naming the new spelling.
- A token never publishes agents: `agents:publish` is an application key's.
- A token may be up to 16 KiB, the most a request's headers hold.

Every field is in [Identity and access](../self-hosting/identity.md#the-identity-file).

## App server

Give the app server an application key of its own. On the Runtime's machine:

```sh
npx nylorun tenant keys put app-server
```

The key prints once; keep it in the app server's secret store. On the app machine, set:

| Variable              | Value                                                                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `NYLORUN_RUNTIME_URL` | The proxy URL, `https://runtime.example.com`. On the Runtime's machine, the Runtime URL `nylorun status` prints. |
| `NYLORUN_SERVER_KEY`  | The application key `tenant keys put` printed. Never a management key or the admin key.                          |

In the project directory on the Runtime's machine, the SDK reads the project link that
`nylorun start` wrote and needs neither variable.

Publish the agents from a deploy step: `npm start` in a generated project, or
`npx nylorun apply <dir>` with the two variables set. See [Publishing agents](../run/agents.md).
The app server runs no code for the Runtime: the remote MCP servers your agents call must be
reachable from the Runtime's machine. See [Serve your users](../build/README.md#serve-your-users).

## Private addresses

The gateway's requests to remote MCP servers that agents name, to a credential's `via`, and those
of MCP server previews follow these settings. Each is checked on the address actually connected
to, and no redirect is followed.

| Setting                     | Values                                                           | Default                       |
| --------------------------- | ---------------------------------------------------------------- | ----------------------------- |
| `NYLORUN_ENDPOINT_PRIVATE`  | `allow` or `refuse`: private, loopback, and link-local addresses | `allow`                       |
| `NYLORUN_ENDPOINT_HTTP`     | `allow` or `refuse`: plain `http` URLs                           | `allow`                       |
| `NYLORUN_ENDPOINT_LOOPBACK` | `docker-host`: `localhost` means the machine that runs Docker    | Unset; a local Tenant sets it |

On a server, set `NYLORUN_ENDPOINT_PRIVATE=refuse` and `NYLORUN_ENDPOINT_HTTP=refuse` on the
gateway and the runtime, so an MCP server's URL or a `via` cannot point the gateway at your
internal network. If your MCP servers live on a private network, keep `allow` and limit the
gateway's egress with your firewall instead.

## The workload token

A platform that runs Runtimes can give each one a short-lived token and rotate it through a file,
so its gateways trust the workload instead of a stored key. A
[`workload` credential](../run/credentials.md#the-workload-credential) sends the token to an MCP
gateway, and a [custom model endpoint](../run/models.md#the-workload-token) with
`auth: { type: "workload" }` sends it as the endpoint's bearer. Point the Runtime at the file:

| Variable                         | Value                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NYLORUN_WORKLOAD_TOKEN_FILE`    | The token's file. The Runtime reads it at each use and keeps nothing, so a rotation applies to the next request with no restart. A missing, unreadable, or empty file fails the request with a message naming the variable; nothing is sent without the token.                                                                          |
| `NYLORUN_WORKLOAD_TOKEN_ORIGINS` | The comma-separated origins a `workload` credential may send the token to, such as `https://connections.example.com`: each `https`, or `http` only to a loopback host. Checked at each request: a credential whose `via` has another origin is `refused` at discovery. The model endpoint needs no entry, since its `baseUrl` is yours. |

Set both on the `gateway` container, which makes model and tool calls, and on the `runtime`
container of a Runtime that runs without the gateway. Mount the file read-only.

`nylorun start` does not pass these variables to its containers yet, so a local Tenant cannot use
the workload token: set them in a Compose file or deployment you run yourself.

The token stays in the process that makes the call. It never reaches a sandbox (a sandbox's
environment has no `NYLORUN_*` variable), the model, an event, or a log, and it is scrubbed from
what a server or the provider echoes, like any credential value. A gateway that refuses it
answers `credential_rejected`, and the call's `tool.completed` names the gateway's origin in
`error.gateway`.

## Operate

| Service     | Role                                                                          |
| ----------- | ----------------------------------------------------------------------------- |
| `runtime`   | Runtime and Management API, and scheduling.                                   |
| `gateway`   | Model and tool calls, with the files a model call names. Holds provider keys. |
| `harness`   | Agent turns.                                                                  |
| `sandboxes` | The pods of the Tenant's sandboxes, once `local sandbox enable` ran.          |
| `studio`    | Operator dashboard on loopback.                                               |
| `postgres`  | Agents, workspaces, sessions and their event record, settings, and vaults.    |
| `restate`   | Session advancement.                                                          |
| `s2-lite`   | Event history.                                                                |
| `rustfs`    | File bytes.                                                                   |

```sh
npx nylorun status
npx nylorun local logs runtime -f
curl -sS http://127.0.0.1:8787/health
curl -sS http://127.0.0.1:8787/ready
```

`GET /health` reports version, protocol, and features. `GET /ready` checks the listener, Tenant,
Postgres, and Restate; it answers `503` until they are ready. It does not check S2: an S2 outage
affects only history and event-stream reads, and shows as `streams.reachable: false` in
`GET /v1/tenant`. See [Monitor](monitor.md).

A `500 internal_error` answer is logged as `request_failed` (`keys_request_failed` for a key
operation), with the method, the route's pattern, and the error's message and stack; never a
request body, header, or argument.

Configure the Tenant through the Management API (`/v1/tenant/*`) with a management key and
`@nylorun/admin`, or with `npx nylorun` on the machine. Sizes, counts, and deadlines that requests
run into are the Tenant's [Runtime limits](../run/limits.md), set the same way. Issue keys on the
machine:

```sh
npx nylorun tenant keys put backend            # the app server's application key
npx nylorun tenant keys put ops --management   # a management key, for @nylorun/admin
```

A self-hosted Runtime container runs the same jobs with
`nylorun-operate keys put <id> [--role management]` and `nylorun-operate status`.

## Host tuning

```sh
NYLORUN_TUNING='{"pods":{"readyDeadlineMs":600000}}' \
npx nylorun start --tenant app
```

The Runtime's own timings, retries, poll intervals, and internal sizes are its Host tuning: one
JSON object in `NYLORUN_TUNING`, read once when a process starts. Set only what you change;
everything left out keeps its default.

- `nylorun start` passes `NYLORUN_TUNING` from its shell to the runtime, gateway, and harness
  containers. Elsewhere, give every container of the deployment the same value: each reads the
  groups it uses. A pod's engine gets the `harness` and `engine` groups, as JSON of at most 4096
  bytes.
- An unknown key, a value of the wrong kind, or one past its ceiling stops the process with the
  key's path, such as `NYLORUN_TUNING: tenant.openTimeoutMs: Too small: expected number to be >=1`.
  `tenant.upgradeIdleMs` and `tenant.upgradeStartMs` no longer exist: a tuning file that sets
  them stops the Host at start, naming the key.
- A value in milliseconds (`…Ms`) is a whole number from 1 to 2,147,483,647. A backoff is
  `{ "minMs", "maxMs" }`: the first wait, doubled after each failure up to the longest.

| Group                | What it tunes                                                                    |
| -------------------- | -------------------------------------------------------------------------------- |
| `keys`               | Token lifetimes, clock tolerance, the egress certificates, and the keys service. |
| `harnessApi`         | The Harness API listener: joins, run offers, and segment rollover.               |
| `api`                | The AG-UI heartbeat and the event-stream keepalive.                              |
| `host`               | Shutdown grace and readiness checks.                                             |
| `objectStore`        | Multipart part size and retries.                                                 |
| `tenant`             | Opening the Tenant, leases, draining, and `Retry-After`.                         |
| `sweep`              | The Tenant's sweep and outbox.                                                   |
| `a2a`                | A2A push notifications: retries, timeouts, and retention.                        |
| `execution`          | Advance deadlines.                                                               |
| `restate`            | Sends, handler retries, and registration.                                        |
| `postgres`           | Pool sizes and timeouts, the control bus, and replication.                       |
| `streams`            | S2 and the stream relay.                                                         |
| `gates`              | Gateway timeouts, MCP connections, and model-call reuse.                         |
| `egress`             | Egress gateway tunnels and timeouts.                                             |
| `credentialProvider` | Calls to an outside credential provider.                                         |
| `pods`               | Sandbox pod readiness, polling, and the memory floor.                            |
| `harness`            | Harness connections, MCP listing, sandbox helpers, and pod setup.                |
| `traces`             | Trace export batching and retries.                                               |
| `engine`             | Our engine's options, such as compaction and tool results.                       |

The settings an operator is most likely to change:

| Setting                                                      | Default     | What it sets                                                                              |
| ------------------------------------------------------------ | ----------- | ----------------------------------------------------------------------------------------- |
| `tenant.retryAfterSeconds`                                   | 5           | The `Retry-After` of a request refused while its workspace is busy or pods are not ready. |
| `pods.readyDeadlineMs`                                       | 5 min       | How long a pod may take to be ready before its start fails.                               |
| `pods.memoryFloorMiB`                                        | 128         | The least memory a sandbox gets; a smaller request rounds up.                             |
| `keys.tokenTtlMaxSeconds`                                    | 900         | The longest life of a token the Runtime signs, such as a capability link.                 |
| `postgres.poolSize`                                          | 10          | The Tenant pool's connections.                                                            |
| `gates.clientTimeoutMs`                                      | 630 s       | How long a model or tool call's connection to the gateway may stay silent.                |
| `traces.batchSpans`, `traces.batchDelayMs`, `traces.retries` | 512, 2 s, 3 | Spans per export post, how long a span waits for its batch, and retries of a failed post. |

Every setting, with its default and ceiling, is listed in the
[Runtime deployment reference](../self-hosting/docker-compose.md#host-tuning). `nylorun`'s own
waits are `NYLORUN_CLI_TUNING`; see [The CLI's own waits](../run/cli.md#the-clis-own-waits).

## Traces

Each turn is one OpenTelemetry trace: a root span for the turn, named for the session's agent and
carrying the version the turn ran (`nylorun.manifest.version`), and a span for each model call
and tool call. A sandbox's network connections are not spans: each is a `workspace.egress` event
on its workspace's events (see [Workspaces](../run/workspaces.md)). Export is off until an OTLP
endpoint is set on the `runtime` container. `nylorun start` passes these variables to it, and to
the `gateway`, from the shell it runs in. The same endpoint takes the processes' live spans and
metrics; [Monitor](monitor.md) lists them, with `/metrics` and sampling:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://host.docker.internal:4318 \
OTEL_SERVICE_NAME=support-runtime \
npx nylorun start --tenant app
```

| Variable                                                                      | Meaning                                                                                                                     |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                                                 | The collector's OTLP/HTTP base URL. Spans go to `<url>/v1/traces` as JSON.                                                  |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`                                          | The full traces URL, instead of the base URL.                                                                               |
| `OTEL_EXPORTER_OTLP_HEADERS`                                                  | `key=value` pairs separated by commas (values percent-encoded), sent with every post.                                       |
| `OTEL_SERVICE_NAME`                                                           | `service.name` on the resource. Default `nylorun-runtime` (the gateway's `nylorun-gateway`).                                |
| `OTEL_RESOURCE_ATTRIBUTES`                                                    | More resource attributes, as `key=value` pairs.                                                                             |
| `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`                                  | The content spans carry: `NO_CONTENT` (the default) or `SPAN_ONLY`, every kind. See [Monitor, Content](monitor.md#content). |
| `NYLORUN_TRACE_CONTENT`, `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` | Deprecated: read for this release only when the switch above is unset.                                                      |

A collector on the same machine is `host.docker.internal` from the container. By default a span
carries references to the session log, never content; with `SPAN_ONLY`, each text is cut at the
Tenant's `traceContentBytes` ([Runtime limits](../run/limits.md), 8 KiB by default). A span never
carries a credential value, a person's id, an identity header, or an idempotency key.

- **Off the hot path.** The Runtime reads committed events from its own replication slot,
  `nylorun_trace_export`, created at start, and posts batches of up to 512 spans, or every 2
  seconds (`traces.batchSpans` and `traces.batchDelayMs` in [Host tuning](#host-tuning)). No turn
  waits for it. Without an endpoint there is no slot.
- **A collector that is down loses only its spans.** A `429`, a `5xx`, or a lost connection is
  tried three times with backoff (`traces.retries`); then the batch is dropped, logged as
  `trace_export_dropped`, and counted on `nylorun.telemetry.dropped` (`exporter="projector"`),
  and the slot moves on, so Postgres keeps no WAL for the collector.
- **Backfill.** Read the turns a collector missed from
  `GET /v1/sessions/{id}/turns/{turnId}/trace` (`session.trace(turnId)`) and post them to the
  collector's `/v1/traces`. The span ids are the same each time a turn is read or exported.
- **Lag** is not reported: watch `nylorun_trace_export` in `pg_replication_slots`.

Reading a turn's trace and passing `traceparent` in from your app are on
[Traces](../run/traces.md).

## Custom harnesses

A harness of your own runs only as a pod agent's image: its agent names it in `harness.id`, with
`runtime.kind: "pod"` and an `image`. It needs sandbox pods; see
[Kubernetes, Custom harnesses](kubernetes.md#custom-harnesses).

## Backups

Back up the Postgres and RustFS volumes together with `keys/vault-kek`. Postgres holds agents
(with the file list of each version published from files), workspaces, sessions and their event
record, session queues, settings, and the encrypted secrets of every vault. RustFS holds file
bytes, among them every file those versions were published from. Workspaces' secrets and the
model keys are sealed with the vault key: a restore without `keys/vault-kek` loses them. See
[Identity and access, Backups](../self-hosting/identity.md#backups).

`nylorun stop` keeps volumes. `nylorun local reset` deletes this Tenant's data.

## Upgrades

Upgrade `nylorun` and run `start`. The Runtime applies its database migrations at start. `start`
refuses to run an older Runtime than the Tenant last ran (`--allow-downgrade` overrides when both
Runtimes use the same database schema).

The Runtime speaks protocol 19 only: a protocol 16–18 client gets `426`. Upgrade `nylorun`, which
brings the Runtime and Studio, together with `@nylorun/agents` and `@nylorun/admin`. A newer SDK
against an older Runtime throws `IncompatibleRuntimeError`. Read
[Compatibility](../compatibility.md) before you upgrade.

> [!WARNING]
> **From protocol 18, start on an empty database**
>
> Protocol 19 offers no migration of protocol 18 data: agent manifests, Agents, their sessions,
> and their disks. Back up what you need with the old release, then start the new Runtime on a new
> database (`nylorun local reset`, or a new Tenant), publish your agents again, and create the
> workspaces your sessions share. Rewrite the identity file's grants (`agents` names agents,
> `workspaces` holds the grants) before the first start. See the
> [migration notes](../upgrading/migration.md#agents-sessions-and-workspaces-protocol-19).

`nylorun start` runs the `ghcr.io/nylorun/runtime` and `ghcr.io/nylorun/studio` images its
release pins. `NYLORUN_RUNTIME_IMAGE` and `NYLORUN_STUDIO_IMAGE` replace them, for example with a
local build.

| Setting                  | Meaning                                                                                                                                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NYLORUN_WORKER_VERSION` | The Worker's version on the `runtime` container: 1 to 64 letters, digits, `.`, `_`, or `-`. Default: the Runtime's version. Set it on an image you build whose Worker code changed without a new Runtime version. |

The image's entry point is `/app/runtime/server/dist/host/main.js`. A script that runs a file in
the image directly uses that path.

## Your own Postgres

A local Tenant starts Postgres with these settings already. A Postgres you run yourself needs
them too:

| Setting                                    | Value                                                | Why                                                                                     |
| ------------------------------------------ | ---------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `wal_level`                                | `logical`                                            | The Runtime reads committed events from replication slots.                              |
| `max_replication_slots`, `max_wal_senders` | At least 2 (the default 10 is enough)                | Two slots: `nylorun_stream_relay`, and `nylorun_trace_export` when traces are exported. |
| `max_slot_wal_keep_size`                   | A few GB (`nylorun start` uses `4GB`)                | A stuck slot cannot fill the disk.                                                      |
| The Runtime's role                         | `REPLICATION`, plus read access to `nylorun_streams` | The relay reads the Tenant's events.                                                    |

On a managed Postgres, turn on its logical replication option, for example
`rds.logical_replication` on RDS.

Connect the Runtime to Postgres directly or through a pooler in session mode. Cancels and session
resets reach every Runtime process through `LISTEN` and `NOTIFY`, which a pooler in transaction
mode (PgBouncer's default) does not deliver; a cancel then reaches another process only through a
5-second poll.

## Next step

- [Kubernetes](kubernetes.md): Run sandboxes on a cluster, or the Runtime with its Helm chart.
- [Monitor](monitor.md): Health, metrics, spans, and the audit.
