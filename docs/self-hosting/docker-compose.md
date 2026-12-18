# Runtime deployment

This release supports one machine: the **local Tenant** that `nylorun start`
runs for a project (the Runtime, its gateway and harness, Studio, Postgres, Restate,
s2-lite and RustFS, as Docker Compose project `nylorun-<tenant>`), an installation that
serves that one **Tenant**, and the services the application's agents call as
tools (remote MCP servers) on the same machine or reachable from it.

```sh
npx nylorun start
npm run build
npm start
```

`nylorun start` in the project starts its Tenant (creating it and the Project
link the first time), or leaves it running when it already is, and
prints the Runtime and Studio URLs. `npm start` runs
`node dist/src/main.js`, which publishes the application's agents to the
Runtime and opens a session, using two variables: `NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY`, or through
the Project link. The Runtime runs no code of the application's during a session:
an agent's tools are remote MCP servers' (and agents used as tools), whose URLs must be
reachable from the Runtime (the local Tenant's containers map `localhost` to
this machine). In the project the SDK reads the Project link that `nylorun
start` wrote; a supervisor that starts the app elsewhere sets the two variables
instead, with a key of the app's own (`nylorun tenant keys put <id>`) and the
Runtime URL that `nylorun status` prints. The application does not
start the Tenant, Studio or a file watcher; start the Tenant first
(`nylorun start`), under the same supervisor if you use one.

Keep the Tenant's **Host root** (`~/.nylorun/tenants/<tenant>/`, or `NYLORUN_HOME`)
private and persistent across ordinary restarts: `tenant.json`, `host.json`, the admin key in
`host-credentials.json`, the Docker setup in `docker/` (`compose.yaml` and `.env`), the
Tenant directory `tenant/`, and the vault key in `keys/vault-kek`. Back up the
vault key with the Postgres volume: the Tenant's stored credentials cannot be
read without it. The Tenant's data lives in its
Docker volumes: Postgres (its database, schemas `nylorun` and
`nylorun_streams`), s2-lite (session history), Restate, RustFS (the Object store) and
the sandboxes' files. Keep
each Project's `.nylorun/link.json` and `credentials.json` private as well;
model credentials live in the Tenant's vault. `nylorun stop` stops the
containers and keeps the volumes; `nylorun local reset` deletes the volumes, the
Tenant directory and the vault key, so the next start creates a new Tenant; `nylorun local delete
<tenant>` removes its containers, volumes and Host root altogether.

Do not reuse the old Hono, Worker, Vercel, or exported-fetch recipes with the
new Runtime. They described the previous host and are not supported deployment
paths for this beta.

To run an installation for a team with your own identity provider and secret
store, read [Identity and access](./identity.md): the front doors, application
and management keys, the identity file, credentials, Studio behind a sign-in proxy, CORS,
private addresses and backups, with a runnable stack in
[examples/self-host](../../examples/self-host/README.md).

## Serving people through an app server

To put agents in front of people, run your own **app server**: it signs people in, holds an
application key, and calls the Runtime API for each person with
`client.as(subject, { scopes })` or the AG-UI handler
([sdks/agents/README.md](../../sdks/agents/README.md#acting-for-a-person-app-servers); a
complete web backend is in
[examples](../../examples/README.md#an-agent-in-your-web-app-ag-ui)). The Runtime
enforces the scopes and each subject's ownership of sessions itself. Sessions
run **agents**, each on a sandbox of its own: the app server publishes agents, opens each session
with the agent and `metadata` that groups it (a person, a project), writes each session's secrets
on the Runtime API, and starts a new session's disk from an earlier one's with `from` when work
carries over ([Sessions and their sandboxes](#sessions-and-their-sandboxes),
[Credentials](#credentials)).

- Keep the Runtime off the network. An app server on the same machine calls
  `http://localhost:<port>` (the URL `nylorun start` prints). An app server
  container joins the Tenant's Compose network and calls `http://runtime:4000`,
  which the Runtime already accepts as a `Host`. An app server on another
  machine reaches it through a reverse proxy:
  [Reaching the Runtime from another machine](#reaching-the-runtime-from-another-machine).
- Never publish the Runtime, Studio or Restate ports beyond loopback, and keep
  Studio for operators (loopback, an SSH tunnel, or
  [a sign-in proxy](#studio-behind-a-sign-in-proxy)). Restate's UI is not
  published at all unless you ask for it (`nylorun start --restate-ui`). Leave
  `NYLORUN_STUDIO_FRAME_ANCESTORS` empty on servers (the default): no page may
  frame Studio. Embedding is opt-in: `nylorun start --studio-embed-origin
  <origin>` lists the exact origins of the app that frames it.
- The app server drops every `Nylorun-*` header its own clients send, never
  forwards `Origin` (the Runtime refuses keys from browsers), and
  terminates TLS for its clients.
- The application key stays on the server; clients get nothing. Give each
  server its own application key (`npx nylorun tenant keys put <name>`, or
  `admin.keys.put(name)` in `@nylorun/admin` with a management key), so you can
  rotate or delete one without touching the others; the Runtime keeps only its
  hash. An app server needs no management key and never the admin key: an
  application key reaches only the Runtime API, so a leaked one cannot reset the
  Tenant, change its settings or rotate signing keys. It can publish agents
  and open and delete sessions and write their secrets, but no key reads a secret back. No key is derived from the admin
  key but Studio's: an earlier Host's derived keys are no longer registered, and
  those already in a database keep working as ordinary application keys until
  you replace them.
- Removing a person is the app server's decision: it stops acting for them and
  closes their open streams.

### A2A and push notifications

Every agent is served over A2A 1.0 (JSON-RPC) at `POST /v1/a2a/agents/{name}` (or `name@n`,
percent-encoded, for a version), for a subject (an application key with `Nylorun-Subject` and
`Nylorun-Scopes: sessions:own`), under the
[Nylorun A2A profile v2](../a2a/profile/v2.md) (Host feature
`a2a-profile-v2`). Its card, at `GET .../card`, lists this Runtime's own JSON-RPC interface at
`NYLORUN_PUBLIC_URL` (else the origin the request reached); a gateway lists its own. Each
context opens a session of its subject's on the agent, with a sandbox of its own. AG-UI
(`/v1/ag-ui/agents/{name}`) does the same per thread.

- **Push notifications.** A caller gives a push config (`SendMessage`'s
  `configuration.taskPushNotificationConfig`, or `CreateTaskPushNotificationConfig`), and every
  update of the task is POSTed to its URL as one A2A `StreamResponse`, at least once, signed with
  Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`) and carrying the
  config's token as `X-A2A-Notification-Token`. A push that fails is retried with backoff for
  `a2a.pushMaxAgeMs` (24 hours), then dropped. Two settings (Runtime config `a2a.push`):

  | Variable | Runtime config | What it does |
  | --- | --- | --- |
  | `NYLORUN_A2A_PUSH_SECRET` | `a2a.push.secret` | The installation's Standard Webhooks secret, `whsec_` and the base64 of at least 24 bytes, that signs every push. Receivers verify with it. Unset: no push notifications (`pushNotifications: false`) |
  | `NYLORUN_A2A_PUSH_ALLOW_HOSTS` | `a2a.push.allowHosts` | Comma-separated `host:port`s (`host:*` for any port) a push, or a file `url` part the Runtime fetches, may reach although they are private, loopback or link-local, such as a receiver on the Docker bridge (`172.17.0.1:18787`). Every other private address is refused, whatever `NYLORUN_ENDPOINT_PRIVATE` says |

  Keep the secret in your secret store, as you keep the other `NYLORUN_*` secrets.
- **Files.** A message's `url` file parts are fetched (within `inlineFileBytes`, under the same
  address rule) and stored as the context's artifacts; the files a task writes come back as
  artifacts whose `url` points at `GET /v1/a2a/files/{artifactId}/versions/{version}`, served
  only to the same subject.
- **Long tasks.** A blocking `SendMessage` waits at most `a2aWaitMs`; send `returnImmediately`
  with a push config instead.

## Calling the Runtime from browsers and apps

A browser or a mobile app can call the Runtime itself, without carrying its
requests through your app server: it presents the JWT your identity provider
gave the person, and the Runtime trusts that provider through the identity
file ([Trusted issuers](#trusted-issuers)). There is no toggle and no browser
key: a request with an `Origin` and a trusted issuer's token is served like a
server's. Application keys are server secrets, refused with
an `Origin` (`403 origin_rejected`).

The Runtime sends no CORS headers. Put it behind a reverse proxy that answers
preflights and adds `Access-Control-Allow-Origin` for your app's origins only
([Reaching the Runtime from another machine](#reaching-the-runtime-from-another-machine));
an `OPTIONS` request that reaches the Runtime gets `204` with no CORS header,
so a page talking to it directly fails its preflight. A page served over HTTPS
can only call a Runtime served over HTTPS. Turn and rate limits per person
belong at the proxy too.

## Trusted issuers

The Runtime can accept JWTs from your own identity provider (Keycloak, Auth0,
Entra ID…) as bearers, from servers and browsers alike, with no Nylorun token
to mint (optional feature `trusted-issuers`). List the issuers in
`<Host root>/identity.yaml`; `nylorun start` then points the runtime at it
(`NYLORUN_IDENTITY_FILE=/nylorun/identity.yaml`). Elsewhere, set
`NYLORUN_IDENTITY_FILE` to the file's path. A change takes a restart.

```yaml
issuers:
  - name: keycloak
    issuer: https://sso.acme.dev/realms/eng      # the tokens' iss, exactly
    audience: https://agents.acme.dev            # the aud they must carry: the Runtime's public URL
    jwks: https://sso.acme.dev/realms/eng/protocol/openid-connect/certs  # or keys: [<PEM>, …]
    # Optional, with their defaults: {sub}, { claim: scope }, every scope but studio.
    subject: "u:{sub}"                           # the owner of the person's sessions; scalar claims only
    scopes: { claim: nylorun_scopes }            # or { fixed: [sessions:own, agents:read] }
    allowedScopes: [agents:read, sessions:own, studio]
    agents: [support]                            # the agents its tokens open sessions on; absent reaches none
```

- Tokens must be RS256, ES256 or EdDSA, no longer than a request's headers may be (Node's `http.maxHeaderSize`, 16 KiB), with `exp`; how long they live is
  the identity provider's setting.
  Their scopes are the claim's, limited to `allowedScopes` (`agents:read`,
  `sessions:own`, and `studio`, an operator scope for Studio); a token never
  publishes agents (`agents:publish` is an app server's scope). `agents` lists
  the agents its tokens may open sessions on, by name, or `*`. A token reaches its
  subject's own sessions and their sandboxes. A file with `workspaces` grants or
  the scopes `workspaces:read` and `workspaces:write` (protocol 19–20), an
  `agents` entry with `/`, `agents:write` or `agent-manifests:write` (protocol 18)
  stops the runtime, naming what to do
  ([Identity and access](identity.md#upgrading-to-protocol-21)), as does one
  that says `environments:` (protocol 15) or `sandboxes:` (protocol 10).
- A malformed file stops the runtime, naming the issuer and the field; a
  subject template must reference a claim, or everyone would be one person. A
  key the file does not define (such as `maxLifetime`, removed in protocol 9)
  is ignored and logged as `identity_file_key_ignored`.
- The Runtime publishes the issuers as OAuth protected resource metadata at
  `/.well-known/oauth-protected-resource` (RFC 9728), in the file's order, and
  every `401` points there. Set `NYLORUN_PUBLIC_URL` so its `resource` is the
  URL clients use.
- The runtime fetches only the configured JWKS URLs, without following
  redirects, and caches the keys. While a JWKS is unreachable, cached keys keep
  working and a token with a new `kid` gets `401 issuer_unavailable`; an
  unreachable JWKS never stops the boot.
- From a browser, the Runtime adds no CORS headers: your reverse proxy answers
  CORS. Only a token's expiry ends it (an open event stream ends then too);
  keep them short-lived, and revoke people at your identity provider.
- `GET /v1/me` shows what a token renders to (`via: issuer:<name>`), for any
  credential.

## Studio behind a sign-in proxy

Studio serves operators on loopback, where it needs no sign-in. To open it to a team, put a sign-in proxy
such as [oauth2-proxy](https://oauth2-proxy.github.io/oauth2-proxy/) in front
of it, signed in against an issuer from the identity file
([Trusted issuers](#trusted-issuers)).

1. Give the people who may use Studio the `studio` scope: list `studio` in the
   issuer's `allowedScopes`, and put it in their tokens' scope claim (or in
   `fixed`). Studio admits only tokens that carry it.
2. Run the proxy on the Studio machine, with Studio's published port as its
   upstream (`NYLORUN_STUDIO_PORT` in the Tenant's `docker/.env`) and the
   access token passed on:

   ```sh
   oauth2-proxy --provider=keycloak-oidc --oidc-issuer-url=https://sso.acme.dev/realms/eng \
     --upstream=http://127.0.0.1:<studio port> --pass-access-token=true \
     --pass-host-header=true --http-address=0.0.0.0:4180 …
   ```

   `--pass-access-token` sends the token as `X-Forwarded-Access-Token`; the
   token must be a JWT whose `iss` and `aud` match the identity file. When your
   provider's access tokens are opaque, pass the ID token with
   `--pass-authorization-header` instead and set the issuer's `audience` to the
   client id.
3. Start the Tenant with the proxy's host name, comma-separated if there are
   several: `NYLORUN_STUDIO_ALLOWED_HOSTS=studio.acme.dev nylorun start`. Studio
   then accepts that `Host` beside `localhost` and `127.0.0.1`; the proxy must
   pass the browser's `Host` through. Set it on every start: it is read from
   the environment, not kept.

Studio sends each forwarded token to the Runtime's `GET /v1/me` before it trusts
it. A token with the `studio` scope gets Studio's usual session cookie, which
names the person for Studio's log of state changes and ends no later than the
token; nothing else is kept. Without the scope Studio answers `403`; a token
the Runtime refuses gets `401`. Admitted people see the whole Tenant, as an
operator does. The cookie is `Secure` when the proxy sends
`X-Forwarded-Proto: https`; serve the proxy over HTTPS.

## Reaching the Runtime from another machine

When your app server runs on another machine (a laptop reaching a Mac mini on
the LAN, or a cloud backend reaching a server), put a reverse proxy in front of
the Runtime on the Runtime's machine. `nylorun start` publishes the Runtime on
`127.0.0.1` only and accepts only its own `Host` names, so the proxy is the one
way in. Nothing in the Runtime changes but the URL it names itself by.

| Proxy rule | Why |
| --- | --- |
| Listen with TLS; forward to `127.0.0.1:<port>` (the port `nylorun start` prints) | A key travels on every request |
| Rewrite `Host` to `localhost:<port>` | The Runtime answers `421` to any other `Host` |
| Start the Runtime with the proxy's URL: `NYLORUN_PUBLIC_URL=https://runtime.example.com nylorun start` | A2A agent card URLs and the OAuth `resource` name it; without it they name `http://localhost:<port>` |
| Forward to the Runtime port only (`NYLORUN_PORT`); never Studio or Restate | Studio is for operators, behind its own sign-in proxy; Restate's UI has no authentication |
| Forward only `/health`, `/ready`, `/.well-known/oauth-protected-resource` and `/v1/*` | Nothing else is the Runtime API or the Management API; the well-known document tells OAuth clients where to sign in |
| Optional: answer `/v1/tenant/*` with `403` unless the request comes from your operator networks | Defense in depth for the Management API, on top of the key role |
| Pass every other header through: `Authorization`, `Nylorun-Protocol`, `Nylorun-Subject`, `Nylorun-Scopes`, and `Origin` | Your app server sets the `Nylorun-*` headers. The Runtime refuses keys sent with an `Origin` |
| Answer CORS yourself, for your app's origins only, when browsers call the Runtime: preflights (`OPTIONS`) and `Access-Control-Allow-Origin`; allow `Authorization`, `Content-Type`, `Nylorun-Protocol`, `Nylorun-Client` and `Last-Event-ID`, and expose `Retry-After` and `WWW-Authenticate` | The Runtime sends no CORS headers (protocol 7); browsers present a trusted issuer's token |
| Allow request bodies as large as the Tenant's upload limits: an artifact (`POST /v1/files`, 100 MiB by default, `/v1/tenant/files`) and a skill file (`PUT /v1/definition-files/sha256:…`, 2 GiB by default, `/v1/tenant/skills`). Caddy sets no limit; nginx's `client_max_body_size` is 1 MiB unless you raise it | A smaller limit refuses uploads, and `nylorun apply` and `agents.publish` for an agent with skill files |
| Don't buffer responses; allow idle streams | Event streams are long-lived SSE with a keepalive every 15 seconds |
| Restrict source addresses where you can; rate-limit at the edge | Limits scanning and guessing |

A [Caddy](https://caddyserver.com) configuration that does all of this
(replace the name and `8787` with your host name and the port `nylorun start`
prints):

```caddyfile
runtime.example.com {
	# Optional: the Management API only from your operator networks (replace the
	# range). One handle runs per request, the first that matches, so keep this
	# block first: a bare `respond` would run after the proxy, not before it.
	@management {
		path /v1/tenant /v1/tenant/*
		not remote_ip 10.20.0.0/16
	}
	handle @management {
		respond "Blocked by the reverse proxy" 403
	}

	@api path /health /ready /v1/*
	handle @api {
		reverse_proxy 127.0.0.1:8787 {
			# The Runtime answers only its own Host names.
			header_up Host localhost:8787
			# Event streams: flush every write.
			flush_interval -1
		}
	}

	handle {
		respond 404
	}
}
```

TLS by placement:

| Placement | Certificate | Notes |
| --- | --- | --- |
| Same LAN | Tailscale: name the site after the machine (`mac-mini.<tailnet>.ts.net`) and Caddy fetches its certificate from the local Tailscale daemon. Or a local CA (`tls internal`) whose root the app server trusts (`NODE_EXTRA_CA_CERTS`) | Never plain HTTP on a LAN or Wi-Fi: it exposes the key. With Tailscale, accept only the tailnet: add `@outside not remote_ip 100.64.0.0/10` with `handle @outside { respond 403 }` as the first block |
| Internet | A public certificate: Caddy obtains one automatically for a public DNS name | Prefer a private path (Tailscale, a VPN or the same cloud network) over a public endpoint; publish publicly only when the backend cannot join one |

On the app server's machine:

- Use an **application key**, never the admin key or a management key. On the
  Runtime's machine, `npx nylorun start` in the app's project starts the app's
  installation and links it. Give the app server a key of its own:
  `npx nylorun tenant keys put app-server` there prints one once.
  Keep the key in the app server's secret store.
- Set `NYLORUN_RUNTIME_URL` to the proxy's URL (`https://runtime.example.com`)
  for the client; keep `NYLORUN_SERVER_KEY` as printed. The MCP servers the
  agents call must be at URLs the Runtime's machine can reach (the
  app server's address on the network, or a tunnel); allow that traffic.
- To check a placement end to end, run the remote check from a checkout of this
  repository on the app server's machine, against an installation made for it:

  ```sh
  npm ci && npm run build --workspace @nylorun/core --workspace @nylorun/agents
  node scripts/acceptance/remote.mjs --placement lan --fixture-model \
    --tools-url https://tunnel.example.com --tools-port 3000
  ```

  `--tools-url` is where the Runtime reaches the check's tool service (the HTTP
  tool its agent calls), which listens on `--tools-port` on the app server's
  machine (a tunnel, or the machine's address when the Runtime can reach it).
  The check verifies the proxy rules, runs a chat with an approval, drops the
  connection and reattaches, then keeps an event stream open through ten idle
  minutes (`--idle-minutes`) and checks that the Runtime still calls the tool
  afterwards. `--fixture-model` switches the Tenant's model calls to the
  Runtime's deterministic fixture model.

This is one Runtime on one server, operated by hand: no replicas, managed
backups, Helm charts or upgrade automation.

## Sessions and their sandboxes

<a id="agents"></a>A session runs an **agent** ([below](#agents-definitions)), a
named, versioned definition, and owns its **sandbox** (protocol 21): a computer with its
`/workspace` disk (or none), disk versions, and a vault of secrets, made when the session opens and
deleted with it. Open one with `PUT /v1/sessions/{id}` (`{ "agent": "analyst" }`, under an id the
app chooses; to keep one conversation going, reuse it). `metadata` groups sessions (a person, a
project): `GET /v1/sessions?metadata.k=v` lists them. `from: { session, version }` starts a new
session's disk from a disk version of another of the caller's sessions; `keep: true` keeps it past
retention. The subagents and flow steps a session opens run on its sandbox. Upgrading from
protocol 19 or 20, where sessions ran in workspaces:
[migration notes](../upgrading/migration.md#sessions-own-their-sandboxes-protocol-21). The whole
API is on [Sandboxes](../run/sandboxes.md); what follows is what an operator sets and sees.

- **What its sandbox runs.** A session pins its agent version when it opens (`name`, the latest
  now, or `name@n`), and the version's runtime section says what the sandbox runs: kind `pod`, a
  container with its own volume on the Tenant's cluster, once sandbox pods are enabled
  (`nylorun local sandbox enable`); or `none` (also a version with no `runtime` section), a vault
  and no compute, for agents that use only remote MCP servers. `GET /v1/sessions/{id}/sandbox`
  shows it: the runtime section (`image`, `resources` and `storage` for pods,
  `network.allowedHosts`, `lifecycle`, `setup`, `files`, `limits`, `secrets` slots), resolved
  against the Tenant's limits. Subagents running at once on one sandbox need the same sandbox
  settings, else `409 sandbox_mismatch`; with no turn running, the sandbox follows the version that
  runs next (`sandbox.repointed`): a running pod stops, and the next start applies the new runtime
  on the same volume, so `/workspace` is kept and a changed setup runs again on it (keep setup
  idempotent). A different `storage` is refused once the sandbox has a volume. Kind `virtual` was
  removed: publishing it is `400 virtual_sandbox_removed`.
- **Egress** is limited to the hosts the runtime allows, within the Tenant's `limits.network`;
  private networks, loopback, the host and cloud metadata endpoints are always blocked. Each
  connection a pod opens, allowed or refused, is one `sandbox.egress` event on
  `GET /v1/sessions/{id}/sandbox/events?types=sandbox.egress` (host, port, outcome, bytes,
  duration and the turns running when it opened; never headers, paths or bodies). Session logs
  and turn traces hold no egress.
- **Limits**: `limits.artifacts.fileBytes` and `limits.artifacts.totalBytes` cap the artifacts
  of a session and its disk versions, and `limits.skills.totalBytes` the files one skill of an
  agent may hold (checked when the agent is published). Each is at most the Tenant's
  (`PUT /v1/tenant/files`, `PUT /v1/tenant/skills`; a higher one is `400`), and one left out
  is the Tenant's as it is when checked. The sandbox view's `limits` says what is in force. The
  Tenant holds at most `limits.environments` sandboxes (default 100), set with
  `PUT /v1/tenant/sandbox` (Tenant setting `environments.config`).
- **The computer's image**: any Linux image, pinned by digest. The Runtime copies or mounts its
  engine (or the computer agent) in; no image carries it, and `engine.images` is retired.
  [Computer images](computer-images.md) says what an image needs, how to build one for a coding
  computer, and how a cluster pulls it from its own registry (`imageMirrors`). The first time a
  sandbox's pod is ready, the Runtime records the image it pulled by digest
  (`compute.pod.imageDigest`), and every later pod of that sandbox on the same image runs that
  digest: a tag that moves never changes what it runs. An image loaded onto the node without a
  registry pins nothing.
- **Idle**: `lifecycle.idle` stops a pod after that long without a turn (at most the Tenant's
  `limits.idle`, default 15 minutes; a short one such as `60s` suits Agent Substrate, whose
  computers wake in about a second). A version's `lifecycle.deleteAfter` is ignored, with the
  publish warning `lifecycle_delete_after_ignored`: retention is the operator's (below).
- **Turns**: a session and its subagents share `/workspace` and may run turns at the same time;
  one turn per session, and the last write wins. Stop, reset, snapshot and restore wait until no
  turn runs (`409 sandbox_busy`).
- **State**: the sandbox view's `state` is `working`, `sleeping`, `input_required`, `failing` or
  `paused`, with `attention` naming the sessions behind it, and `compute.state` its computer's
  (`ready`, `creating`, `running`, `stopped`).
- **Who reaches it**: an application key reaches every session's sandbox; a token acting for a
  person reaches the sandboxes of that person's own sessions (`sessions:own`).
- **Retention** (operator setting, off by default): `PUT /v1/tenant/sandbox` with
  `{"lifecycle": {"deleteAfter": "90d"}}` deletes every session with `"keep": false` (the
  default) once its sandbox has gone that long unused (no turn, change, secret write, stop or
  reset), with its history, vault and disk. The sandbox view's `deleteAt` says when.
  `PATCH /v1/sessions/{id}` with `keep` changes it. Leave `deleteAfter` out to turn retention
  off. Idle compute stops after the Tenant's `limits.idle`, set the same way.
- **Setup and input files** (pods): `files` copies versions of Tenant-wide
  artifacts in (a file artifact at its `path`, a folder artifact under it), then
  `setup` runs its commands in order (`/bin/sh -c`, in `cwd`, default
  `/workspace`; `timeout` default 10m, at most the Tenant's `setupCommandMs`, 30m by
  default; at most `environmentSetupCommands` and `environmentFiles` of them, 16 each by
  default: [Runtime limits](#runtime-limits)), with the
  sandbox's variables and secrets (as the sentinel) and its egress. They run
  once per disk, and again when the sandbox follows a version whose setup or files
  differ: when the pod's volume is new (created or reset), before its
  first turn; a resume keeps what they made. A failed command fails the pod (`observed: failed`, reason
  `setup: command N …`, with its exit code and the end of its output in the
  `sandbox.failed` event) and the turn waiting for it; the next turn start
  runs the setup again.
- **Disk versions** (Host feature `environment-disk-versions`): between turns,
  `POST /v1/sessions/{id}/sandbox/snapshot` keeps a version of the disk
  (`/workspace`, and a pod's `/harness` but the engine's own files) as a version
  of a folder artifact the sandbox owns: files with their modes and times,
  links and empty directories, each file's bytes stored once across versions.
  An unchanged disk makes no version (`unchanged: true`). `POST .../restore`
  with `{ version }` (or `"latest"`) puts one back: the pod gets a new volume
  seeded from the version before its next turn (`disk.operation` in the view
  until then). `GET .../versions` lists them, `DELETE .../versions/{n}` deletes
  one, and their trees, files, diffs and zips read through
  `/v1/files/{file}/versions/{n}/…`. A pod whose volume is lost and
  that has a version gets a new volume seeded from the latest one, instead of
  refusing turns until a reset. A snapshot or restore during a turn is
  `409 sandbox_busy`; a version holds at most 200,000 entries and 10 GiB, within
  the Tenant's artifact total. Deleting the session deletes its versions.
- **A computer wakes on its first command.** A turn on a computer that sleeps reaches
  its model without waking it; the run's first command wakes it (`sandbox.starting`, then
  `sandbox.running`), and only a failed computer is asked to run by a turn. Before an idle suspend
  the Runtime asks the computer whether a command still runs (`GET /v1/activity`): a command
  that outlives its turn, such as a build, keeps the computer awake until none has started or
  ended for the idle period, and commands end by their own timeout. It then measures the
  computer's disk (`du` of `/workspace` and `/skills`, at most 20 s, at most once an hour) and
  records it as `diskBytes` on `sandbox.suspended`; the host log has `computer suspended` (with
  `diskBytes` when measured) and `computer ready` (with `waitedMs`), and the sandboxes service
  logs `substrate suspended` (with `ms`, or the error).
- **A computer's awake time, for metering.** Each time a pod becomes ready (created, resumed,
  restarted, or moved off a draining worker, cause `drain`) its sandbox's stream gets
  `sandbox.resumed`; its awake time ends at the same sandbox's next `sandbox.suspended`,
  `.failed`, `.lost`, `.reset`, `.deleted` or `.resumed`. An event's `time` is when its
  transaction committed, and each names its `sessionId`.
  `GET /v1/tenant/sandbox-events?types=…&after=…` (management key;
  `admin.tenant.exportSandboxEvents()`) returns every sandbox's events in safe transaction order:
  a reader that keeps `next` misses none and repeats none, so a meter can pair them into
  intervals and price them as it likes. The Runtime meters nothing itself. A Tenant reset of its
  sessions deletes their sandboxes' events: collect them first.

`POST /v1/sessions/{id}/sandbox/stop` and `.../reset` stop a pod or give it a new, empty volume,
and `DELETE /v1/sessions/{id}` removes the session with its history, sandbox, vault, disk and
files (refused while a turn runs, `409 session_busy`); `DELETE /v1/sessions?metadata.<key>=<value>`
deletes every match. `npx nylorun sessions sandbox` and `npx nylorun sessions secrets` do the
same from the command line (Runtime API, an application key), and `npx nylorun doctor sandbox`
reports the sandbox backend in use. Each sandbox's lifecycle events (`sandbox.created`,
`.attached`, `.detached`, `.deleted`, `.repointed`, a pod's `.running`, `.suspended`, `.lost`,
…) are at `GET /v1/sessions/{id}/sandbox/events`; a session's own log records `sandbox.attached`,
`sandbox.starting`, `sandbox.running`, `sandbox.stopped` and `sandbox.command_completed`.

### Agents (definitions)

<a id="agent-manifests"></a>An **agent** (protocol 19; an agent manifest, v8) is one named, versioned document with what runs inside
the agent loop and what the Runtime provides around it: `harness`, the harness's `id` (`nylorun`,
ours, by default), `instructions`, `tools`, `skills`, `mcpServers`, `plugins`, `outputSchema`,
the agent's `model` (below) and the harness's own `loop` settings (ours reads `plan`: `true`
offers the agent `update_plan`, whose calls are `plan.updated` events; and `connections`: `true`
offers it `request_connection`, which pauses the turn on an interaction whose `metadata.kind` is
`connection`); and `runtime`, the
kind of sandbox its sessions run in and what it gets (`image`, `network`, `setup`, `files`, `limits`, `lifecycle` and
the secret slots, `secrets`). Its JSON Schema is
`https://docs.nylorun.com/schemas/agent-manifest/v8.6.json` (v8 with `harness.model`,
`harness.roles`, `harness.engine` with `triggers` and `plugins`, `harness.memory.index`, a secret
slot's `toolPrefix`, `runtime.limits.triggers` and a tool's `plugin`, the Agent Plugin an agent
used as a tool came from, Host feature `plugin-subagents`; `v8.5.json` is the same without a
tool's `plugin`, `v8.4.json` without `harness.roles` too, `v8.3.json` without `harness.engine.plugins` too, `v8.2.json` the same without `harness.engine.triggers` and
`limits.triggers`, `v8.1.json` without `harness.engine`, `harness.memory.index` and `toolPrefix`
too, and `v8.json` without `harness.model` too)
(`@nylorun/core/schemas/agent-manifest.json`; clients drop `$schema` before they publish):

```json
{
  "$schema": "https://docs.nylorun.com/schemas/agent-manifest/v8.json",
  "manifestSchemaVersion": 8,
  "name": "analyst",
  "harness": {
    "instructions": ["Analyse the data you are given with pandas, and show your numbers."]
  },
  "runtime": {
    "kind": "pod",
    "image": "python:3.13-slim",
    "network": { "allowedHosts": ["pypi.org", "files.pythonhosted.org", "api.github.com"] },
    "setup": [{ "command": "pip install pandas", "timeout": "10m" }],
    "secrets": {
      "GH_TOKEN": { "type": "environment_secret", "allowedHosts": ["api.github.com"], "required": true }
    }
  }
}
```

- **Publishing.** `PUT /v1/agents/{name}` (`client.agents.publish()`, which takes a built agent
  and a runtime section too; `nylorun apply`) writes its next version, or answers the latest
  `unchanged` when nothing differs. It needs `agents:publish` acting for a person.
  `If-Match: <version>` refuses the publish (`412 manifest_changed`) when someone published since
  you read it (`0` for an agent that does not exist yet), and every version records who published
  it (`savedBy`), from Studio, the CLI or the SDK alike. `?dryRun=true` (`agents.plan()`,
  `nylorun apply --dry-run`) publishes nothing and answers the plan: each change by section and
  path, every reason the publish would be refused, and warnings (an image tag rather than a
  digest, kind `pod` with no sandbox pods). **A publish moves no session**: new sessions take the
  latest version, and a session keeps the version it opened on for its life (open one on a given
  version with `name@n`).
- **The agent's model.** `harness.model` (`model:` in `AGENT.md`) names the model the agent runs
  on, `<provider>/<model>` such as `anthropic/claude-sonnet-4-5` (the provider's id, a `/`, then
  the model's id, which may hold a `/` of its own; at most 200 characters). A session opened on a
  version that names one starts with it as its own model, as if `PUT /v1/sessions/{id}/model`
  had chosen it, when the provider is connected and its catalog lists the model (any model for
  `custom`); otherwise the session has no model of its own and the Tenant's applies, and nothing
  fails. Only a new session takes it: an open session keeps its model when a later version names
  another, and an explicit choice replaces it. Agents under `agents/` run on the root agent's.
  Host feature `agent-model`.
- **Model roles.** `harness.roles` (`roles:` in `AGENT.md`) maps a role's name (a lowercase
  letter, then up to 31 lowercase letters, digits and `-`) to a model, `<provider>/<model>`, so one
  agent can run a conversation on a fast model and a build on a coding model:

  ```yaml
  model: anthropic/claude-haiku-4-5
  roles:
    builder: anthropic/claude-sonnet-4-5
  ```

  A session opened with `role` (`PUT /v1/sessions/{id}` with `"role": "builder"`,
  `client.createSession({ role })`, or an A2A message's `metadata.role` when it opens the context)
  starts on that role's model, through the same checks as `harness.model`: a provider that is not
  connected, or a model its catalog does not list, falls back to the Tenant's model. Its model
  record says `source: "role"` and the `role`. A role the version does not declare is
  `400 unknown_role` (A2A: `InvalidParams`); no role is the version's `model`. The role is fixed
  once the session exists. Host feature `model-roles`.
- **Its sections must fit.** The Runtime checks the two against each other and refuses every
  gap at once (`422 manifest_inconsistent`, `details.gaps`): a custom harness needs
  `runtime.kind` `pod` with an `image`; an MCP server's `credential` must name a `bearer` or
  `headers` slot of `runtime.secrets` bound to its exact URL; a skill's `secrets`
  must name `environment_secret` or `environment_variable` slots; skills need a sandbox
  (`pod`). It also refuses what the Tenant's limits do not allow, files it does not
  hold, a tool that runs your code, a tool's `approval` (the Tenant's
  [tool policy](#tool-policy) decides), and an HTTP tool: a tool with `http`, a flow's HTTP
  stage or a Loop's HTTP verifier, an embedded agent's included, is
  `400 http_tools_removed` ([HTTP tools](#http-tools-are-no-longer-supported)).
- **Flows are tools agents call** (Host feature `flows-as-tools`). A flow (workflow manifest v3:
  a chain, Switch, Parallel, Map and Loop over agents and verifier agents) is a subagent
  whose body is the flow: a `harness.tools` entry whose `agent` is the flow, `.subagents(flow)`
  in TypeScript, `agents/<id>/flow.json` in a folder. The agent calls it with `{ task }`, and the
  Runtime runs the flow itself, in its own process, in a session linked to the call, on the
  caller's sandbox, each stage's agent in a session of its own; the flow's output is the tool's
  result. A flow is never an agent's own definition: a publish whose harness section is one
  (`kind: "workflow"`, or a folder with `flow.json` at its root) is `400 manifest_is_flow`.
  The flow limits `flowConcurrency`, `flowMapItems` and `flowLoopIterations`
  ([Runtime limits](#runtime-limits)) hold each flow turn.
- **Agent folders.** Author a manifest as a folder (format `agent-folder/1`; or
  `agent-folder/2`, which declares every engine feature it uses in `engine:`):
  `AGENT.md` (frontmatter `name` and `description`, optionally `model: <provider>/<model>` and
  `roles`, the instructions below), `mcp.json` (Agent
  Plugins syntax; `Authorization: Bearer ${NAME}` names a `bearer` slot, derived for the server's
  URL when `runtime.json` declares none), `runtime.json` (which may `"extends"` a shared file),
  `skills/<name>/`, `files/**`, subagents in
  `agents/<id>/` (a flow the agent calls is one, with its `flow.json`) and vendored Agent Plugins
  in `plugins/<name>/`, read as Agent Plugins 1.0.0 says (a `plugin.json` without its `$schema` is
  refused; a server or skill Nylorun cannot load is a warning and skipped); a
  `.nyloignore` leaves files out. The [CLI's README](../../cli/nylorun/README.md#agents-apply)
  shows each. Each kind of file has a JSON Schema at
  `https://docs.nylorun.com/schemas/agent-folder/v1/<kind>.json` (`runtime.2`, `tool`, `mcp` and
  `flow`, and `agent-md.5` and `trigger-md` for the frontmatter), exported as
  `@nylorun/core/schemas/agent-folder-<kind>.json`.
  `nylorun init <path>` writes one, `nylorun check` compiles it offline and prints every problem by
  file, line and column, and `nylorun apply` (or `publishFolder` in `@nylorun/agents`) sends it by
  hash with `Content-Type: application/vnd.nylorun.folder+json`. The Runtime compiles it with the
  same compiler (`@nylorun/core/folder`; `422 folder_invalid` when it does not compile) and keeps
  it as the version's source: `GET /v1/agents/{name}/versions/{v}/source` lists its
  files, `.../source/files/{path}` returns one, and `GET /v1/agents/{name}/source/diff?from=&to=`
  lists the files added, removed and changed between two versions' sources. A change outside the
  agent, such as a README, answers `unchanged`. What a folder may hold is the Tenant's
  [Runtime limits](#runtime-limits) `folderFiles`, `folderBytes` and `folderTextFileBytes`.
  `nylorun pull` writes back the folder a version was published from, and `nylorun export --folder`
  writes one for a version published as JSON. The analyst above as a folder, with a skill that reads
  `GH_TOKEN` ([Credentials for skills](#credentials-for-skills)):

  <!-- doc-test: folder analyst AGENT.md -->
  ```markdown
  ---
  name: analyst
  description: Analyses data with pandas.
  skills:
    github-issues:
      secrets: [GH_TOKEN]
  ---
  Analyse the data you are given with pandas, and show your numbers.
  ```

  <!-- doc-test: folder analyst skills/github-issues/SKILL.md -->
  ```markdown
  ---
  name: github-issues
  description: Lists a repository's open issues with the gh CLI.
  ---
  Run `gh issue list --repo <owner/repo> --state open --json number,title,labels` and count the
  issues by label.
  ```

  <!-- doc-test: folder analyst runtime.json -->
  ```json
  {
    "kind": "pod",
    "image": "python:3.13-slim",
    "network": { "allowedHosts": ["pypi.org", "files.pythonhosted.org", "api.github.com"] },
    "setup": [{ "command": "pip install pandas", "timeout": "10m" }],
    "secrets": {
      "GH_TOKEN": { "type": "environment_secret", "allowedHosts": ["api.github.com"], "required": true }
    }
  }
  ```
- **Three files (deprecated).** A manifest may still be authored as `agent.manifest.json`, naming a
  `harness.manifest.json` (whose `credentials` maps a server to its slot, and whose
  `requires` the composer checks) and a `runtime.manifest.json` that many agents may share, by
  path. `nylorun apply <dir>` and `composeManifest(dir)` in `@nylorun/agents` compose them into
  one document and upload the files they name; their JSON Schemas are
  `@nylorun/core/schemas/harness-manifest.json` and `runtime-manifest.json`, and `nylorun
  migrate v8` writes them from a v7 agent manifest and an environment manifest. `apply` and
  `composeManifest` warn on them: `nylorun migrate folder <dir>` writes the agent folder of a
  three-file folder, offline.
- **Secret slots.** `runtime.secrets` declares what its sessions need from their own
  vault: each name, its type, its binding (`allowedHosts` and `inject`, or `url`, `via` and
  `identity`), whether it is required, and a description; never a value. Write a value with
  `PUT /v1/sessions/{id}/secrets/{name}` and `{ "value": "…" }` (or `{ "headers": { … } }`) for
  a slot the session's agent version declares: the binding comes from the slot, so app code cannot
  widen where a key goes. A new session's vault starts empty: write its secrets before its first
  turn needs them.
- **Files by hash.** A `files` entry may name files by content hash instead
  of an artifact version: `{ "path": "/workspace/kit", "files": { "bin/run.sh":
  "sha256:…" } }` copies each file under `path` before `setup` runs. Upload
  each one first with `PUT /v1/definition-files/sha256:<hex>` (at most the Tenant's skill
  limit, `PUT /v1/tenant/skills`, default 2 GiB);
  `runtimeFiles(path, contents)` in `@nylorun/agents` hashes them and
  `agents.publish(manifest, { files: kit.bytes })` uploads what the Runtime
  lacks, as it does a skill's files. An agent by hash moves to another installation with its
  files.
- **Versions and deleting.** `GET /v1/agents` lists each agent's latest,
  `GET .../{name}/versions` every version with how many sessions pinned it (`agents`), and
  `DELETE` removes all of them, refused while a session pins one (`409 agent_in_use`). Model
  budgets of scope `manifest` (`PUT /v1/tenant/budgets`) cap an agent's calls by its name.

### The session queue

- **The session queue.** A message to a session whose turn runs is queued and starts the next
  turn (protocol 17); `delivery: "reject"` answers `409 session_busy` instead. AG-UI refuses it,
  as before: a run is the turn it starts (`RUN_ERROR` `session_busy`). A2A queues it too and
  answers with the task that will take it (`SUBMITTED`); `metadata.delivery: "reject"` asks for
  `UnsupportedOperationError` with reason `CONTEXT_BUSY` ([A2A](#a2a-and-push-notifications)).
  A session message's `delivery: "steer"` (Host feature `steer`), or A2A's
  `metadata.delivery: "steer"` (Host feature `a2a-steer`), has the running turn take the message
  before its next step; the A2A task answered says `metadata.delivery: "steered"`, or `"queued"`
  when the message started a turn or waits as a queued one.
- **Limits.** `sessionQueuedMessages` and `queuedStartMs` ([Runtime limits](#runtime-limits)).
- **A refused start.** When the turn that ends leaves queued messages whose sandbox refuses to
  start the next turn (its disk being copied, its pod lost), the messages wait and the
  Tenant sweep tries the start again (every 30 seconds, Host tuning `sweep.queueRetryMs`, and at
  once when a disk copy ends). After `queuedStartMs` (15 minutes) they fail with `queue.failed`; a
  refusal no retry changes fails them at once. A2A answers and pushes the task `FAILED`, and
  `CancelTask` takes a queued task out of the queue (`CANCELED`) (Host feature `queue-recovery`).


<a id="triggers-webhooks-and-wakes"></a><a id="agent-memory"></a>**Triggers, webhooks, wakes and
agent memory are not served.** Publishing an agent with `runtime.triggers`,
`runtime.selfWake: true`, `harness.engine.triggers` or `harness.memory` (an agent plugin's or a
folder's `nylorun-triggers` or `nylorun-memory`) is `400 builtin_unavailable`, with the fields in
`details.fields` and what to remove in `fix`; a dry run lists it among its errors. Their routes
(`/v1/agents/{id}/triggers`, `/runs`, `/memories`, `/v1/webhooks/{id}`, `/v1/runs/stream`) are
gone. A session opened on such a version before keeps its history; its next turn is
`409 builtin_unavailable`.

## Postgres for session events

Postgres holds the record of every session event (`nylorun_streams.session_events`), and
the Runtime's stream relay feeds s2-lite from it over **logical replication**. A local
Tenant starts Postgres with the settings it needs; a Postgres you run yourself needs them
too:

| Setting | Value | Why |
| --- | --- | --- |
| `wal_level` | `logical` | The relay reads committed events from a replication slot. Changing it restarts Postgres |
| `max_replication_slots`, `max_wal_senders` | at least 2 (the default 10 is enough) | One slot, `nylorun_stream_relay`, and `nylorun_trace_export` when traces are exported |
| `max_slot_wal_keep_size` | a few GB (`nylorun start` uses 4GB) | A stuck relay cannot fill the disk; a lost slot only costs a reconciliation |
| The Runtime's role | `REPLICATION`, plus read access to `nylorun_streams` | The relay reads the Tenant's events (a local Tenant's `nylorun` role is a superuser) |

On a managed Postgres, turn on its logical replication option (for example
`rds.logical_replication` on RDS). With S2 down, commits continue and the slot keeps their
WAL; the relay catches up in order when S2 returns.

Postgres also carries the Runtime's control bus: a cancel or a sessions reset reaches every
Runtime process through `LISTEN`/`NOTIFY` on the channel `nylorun_control`, never through
S2. Each process holds one connection of its own for it (`application_name`
`nylorun-control`). Connect the Runtime to Postgres directly or through a pooler in session
mode: a pooler in transaction mode (PgBouncer's default) does not deliver notifications, and
a cancel then reaches another process only through the 5-second poll.

## Traces

[Observability](observability.md) is the guide to what the Runtime records and measures, for
developers and for operators; this section is the trace export's reference.

Each turn is one OpenTelemetry trace, derived from the session log: a root span
`invoke_agent <agent>` for the turn, and a child span for every model call (`chat <model>`)
and tool call (`execute_tool <tool>`), plus a marker for each pause
and answer. Egress connections are not in a turn's trace: each is a `sandbox.egress` event
on its sandbox's stream (`GET /v1/sessions/{id}/sandbox/events`), naming the turns running. Attribute names follow the OTel
GenAI semantic conventions at one pinned commit (`nylorun.semconv.genai` on the resource); the
rest are `nylorun.*`. Span ids are derived from the log under a key the Tenant keeps (its
setting `trace.key`), so exporting the same turn twice, or reading it from the route, gives the
same ids.

Export is off until an OTLP endpoint is set on the `runtime` container. `nylorun start` passes
these variables to it, and to the `gateway`, from the shell it runs in (a collector on your
machine is `host.docker.internal`). The same endpoint takes the processes' live spans and metrics
([Observability](observability.md#for-operators-telemetry-and-health) lists them, with
sampling and `/metrics`):

| Variable | Meaning |
| --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | The collector's OTLP/HTTP base URL; spans go to `<url>/v1/traces` as JSON |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | The full traces URL instead |
| `OTEL_EXPORTER_OTLP_HEADERS` | `key=value` pairs separated by commas (values percent-encoded), sent with every post |
| `OTEL_SERVICE_NAME` | `service.name` on the resource; default `nylorun-runtime` (before this release, `nylorun`) |
| `OTEL_RESOURCE_ATTRIBUTES` | More resource attributes, `key=value` pairs |
| `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` | The content spans carry: `NO_CONTENT` (the default) or `SPAN_ONLY`, every kind, as structured values. `EVENT_ONLY` and `SPAN_AND_EVENT` act as `NO_CONTENT` and `SPAN_ONLY`, with a warning; an unknown value is `NO_CONTENT`, with a warning |
| `NYLORUN_TRACE_CONTENT` | Deprecated, read for this release only when the switch above is unset: the kinds, any of `user`, `outputs`, `tool-results`, `errors` |
| `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` | Deprecated likewise: `true` turns on all four kinds |

- **Off the hot path.** With an endpoint, the process running core reads committed events
  from its own replication slot, `nylorun_trace_export` (the slot is created at start; one
  process reads it at a time), and posts batches of up to 512 spans, or every 2 s. No turn waits
  for it. Without an endpoint there is no slot.
- **A collector that is down costs only its spans.** A `429`, a `5xx` or a lost connection is
  tried three times with backoff, then the batch is dropped and logged as
  `trace_export_dropped {spans}` and counted on `nylorun.telemetry.dropped`
  (`exporter="projector"`), and the slot moves on anyway, so Postgres keeps no WAL for the
  collector. Read the turns it missed from `GET /v1/sessions/{id}/turns/{turnId}/trace` and post
  them to the collector's `/v1/traces` to backfill.
- **What leaves.** By default a span carries references (`nylorun.event.cursor` points at the
  log event), never content. With `SPAN_ONLY`, content is `gen_ai.input.messages`,
  `gen_ai.output.messages`, `gen_ai.tool.call.arguments` (a tool call's input, from the model
  message that asked for it), `gen_ai.tool.call.result` and error messages, recorded as structured
  OTLP values (`arrayValue`, `kvlistValue`), each text in them cut at the Tenant's `traceContentBytes` (8 KiB by default, [Runtime limits](#runtime-limits)). A span never carries
  a credential value (the log holds none), a prompt (the log holds none), a person's id
  (`ownerUserId`, a subject, who approved), an identity header or an idempotency key.
- **Trace context.** A command, an AG-UI run or an A2A message sent with a `traceparent` joins the
  caller's trace: the turn's root span is a child of the caller's span, or, with an endpoint set,
  of the Runtime's server span for that request, itself the caller's child. The turn hands its own
  context on: to the harness (`TurnStart.trace`), to MCP servers as `traceparent`
  on the call's requests, and to sandbox commands as `TRACEPARENT`.
- **Lag** is not reported yet: watch `nylorun_trace_export` in `pg_replication_slots`.

## The Object store

A local Tenant keeps file bytes in an **Object store**: RustFS, one node on one
drive, in the `rustfs` container on the `nylorun-<tenant>-rustfs` volume. Its
image is pinned by digest and upgraded only with a release. The Runtime reaches
it only through the S3 API (its `BlobStore` seam) and uses no RustFS-specific
feature, so S3 or any S3 server can replace it. Postgres stays the record: an
object counts only once a row in the Tenant's database refers to it. Back the
volume up with the Postgres volume.

- RustFS has no published port and no web console. Clients upload and download
  through the Runtime's API, never from RustFS directly.
- Its credential is the access key `nylorun` and a secret key that `nylorun start`
  generates once and keeps in `docker/.env` (`NYLORUN_OBJECT_STORE_SECRET_KEY`,
  mode 0600). Only the `runtime` and `gateway` containers receive it, as
  `NYLORUN_OBJECT_STORE_ENDPOINT`, `NYLORUN_OBJECT_STORE_ACCESS_KEY` and
  `NYLORUN_OBJECT_STORE_SECRET_KEY`. Studio, Postgres, Restate and s2-lite never see it.
- The runtime creates the bucket (`nylorun`, or `NYLORUN_OBJECT_STORE_BUCKET`) when
  it starts. `NYLORUN_OBJECT_STORE_REGION` sets the signing region (default
  `us-east-1`).
- A Runtime without `NYLORUN_OBJECT_STORE_ENDPOINT` (an embedded or ephemeral
  Runtime, tests) keeps the bytes on disk, under the Tenant directory's `blobs/`.
- `nylorun local logs rustfs` shows its log. RustFS uses about 75 MB of memory when idle.

## The gateway: model and tool calls

A local Tenant runs the Runtime image twice (the combined packing). The `runtime`
container runs the `core` and `loop` services: the APIs, Studio's backend and
the agent loop. The `gateway` container runs `gates`, the Model Gate: it reads
the Tenant's model credential from its vault and calls the provider. The loop
sends every vault-backed model call to it (`NYLORUN_GATES_URL`) and never holds
a model credential.

- The gateway has no published port; only the runtime and the harness reach it,
  on the Compose networks. It accepts two credentials:
  - **Core's credential**, `NYLORUN_GATES_TOKEN` from `docker/.env`. `nylorun start`
    generates it once and keeps it, and only the runtime container holds it. It
    is the only credential for vault writes and token signing, and it covers MCP
    requests the runtime makes outside a turn (closing a connection, for example).
  - **Run tokens**, the credential of the agent loop. Each time the runtime
    takes a session to advance it, it mints a short-lived token (15 minutes,
    renewed while the advance runs) naming that session, its turn and agent,
    and its ownership lease. Model calls accept only a run token, and the
    gateway takes the call's session, turn and agent from it, never from the
    request. Remote MCP calls use it too. Once the turn is cancelled, a new turn
    starts or another runtime takes the session over, the gateway refuses calls
    under the old token with `409 run_stale`. A run token never reaches vault
    writes or token signing.
- It mounts only the Host root's `tenant/` and `keys/` directories, read-only
  (the Tenant's homes and its vault key), never `host-credentials.json`, and
  writes nothing there. It is not ready until `keys/vault-kek` is there;
  `nylorun start` writes it once, and moves the key a Host root of an earlier
  release kept in `tenant/vault-kek`.
- It reaches model servers on this machine (Ollama, for example) at
  `host.docker.internal`.
- While it is down, model calls fail with a retryable `transient` outcome and
  the session takes the next message; reads, commands and Studio keep working.
  `nylorun doctor` and `nylorun status` report it, and `nylorun local logs gateway`
  shows one `model_call` line per call (never the prompt, the output or a key).
- A model call outlives the runtime that sent it: if the runtime is killed or
  restarted mid-call, the gateway finishes the call and keeps its outcome for
  30 minutes, and the restarted runtime picks it up instead of calling the
  provider again. A gateway restart loses calls in flight.
- A connected provider's key can be tested on request, in force or not:
  `POST /v1/tenant/providers/{provider}/test` makes one short call to its model, once and without
  retries, and answers `{ "ok": true }`, or `ok: false` with a `code` (`auth` for a rejected key)
  and a `message`. Saving a key never waits on it. `DELETE /v1/tenant/providers/{provider}`
  removes a provider and its key; when it was the model in force, the Tenant falls back to another
  connected provider, or has none.
- The gateway records every call in the Tenant's usage ledger
  (`GET /v1/tenant/usage`) and enforces the Tenant's hard caps
  (`PUT /v1/tenant/budgets`): once a cap is reached the turn fails with
  `model.budget_exhausted`. Prices come from pi-ai's model catalog, so cap a
  custom endpoint, which counts as $0, in tokens.
- The gateway reads the files a call names from the Object store, and sends a model only what it
  reads (protocol 12): its catalog's inputs plus those you add with `PUT /v1/tenant/models/inputs`
  (`admin.models.setInputs`), or a custom endpoint's `settings.inputs`, text only by default. A
  message may name any file (protocol 15): the harness learns what the model reads in
  `turn.start.model`, inlines text, and tells the model about a file it does not read; the gate
  refuses a part the model cannot take (`unsupported_input`). A file goes to the model only in the
  turn that brought it;
  later turns name it by a reference line, and the model reads it again with `read_input` (or at
  its path under `/workspace/inputs` with a sandbox).
- A custom endpoint behind a model gateway (LiteLLM, for example) can carry headers that are not
  credentials (#493). `settings.headers` go on every call, and `settings.callHeaders` take their
  value per call from the calling session (a subagent's, from the session whose sandbox it runs
  on): one of its metadata entries (`{ "from": "session.metadata", "key": "org" }`), its id
  (`session.id`) or its owner when it is a person (`session.owner`). A source with no value sends
  no header. A Runtime that serves several orgs' sessions can then name each call's
  org, so the gateway attributes and budgets it while the call is made:

  ```json
  { "provider": "custom", "model": "claude", "baseUrl": "https://litellm.internal/v1",
    "auth": { "type": "api_key", "key": "<the gateway's key>" },
    "settings": { "callHeaders": { "x-nylorun-org": { "from": "session.metadata", "key": "org" } } } }
  ```

  They are settings, read back by `GET /v1/tenant/model`, never secrets: neither map may set
  `authorization` (the auth sends it), a hop-by-hop or transport header, or `Nylorun-*`, and a
  name appears once across both. A Runtime that serves one org needs none of this: the gateway's
  key already names the org.
- A Compose file you write yourself must run both containers: in a container,
  a Runtime that runs `loop` refuses to start without `NYLORUN_GATES_URL` and
  `NYLORUN_GATES_TOKEN`. A proxy between the two must allow an idle request of
  at least 630 s, because the gate answers only when the call has finished.

The gateway is also the Tool Gate. Tool calls that leave the loop cross it, so
the runtime container never holds an MCP credential or calls a tool's server:

- **Remote MCP servers** (`streamable-http` and `sse`): the gateway opens the
  connection, authorizes it from the session's vault and runs
  `tools/list` and `tools/call`. `nylorun local logs gateway`
  shows one `mcp_request` line per request, never arguments, results or
  credentials. Nylorun accepts remote MCP servers only: there are no stdio
  servers to run.
- The gateway carries `NYLORUN_ENDPOINT_LOOPBACK` (and any other
  `NYLORUN_ENDPOINT_*` setting) and reaches MCP servers on this machine at
  `host.docker.internal`.
- A remote MCP call outlives the runtime that sent it, like a model call: a
  restarted runtime picks up its answer. The gateway records each call in the
  `tool_crossings` table before it reaches the server. A call a gateway restart
  interrupted is sent again with the same key, its effect id
  (`_meta["nylorun/idempotency-key"]`), up
  to three sends; then it fails to the model as `tool.interrupted`. Honor the key
  to make a side effect safe to repeat.

The gateway also runs `keys`, the only process that reads the vault key: it
runs every vault write that touches a secret (writing a session's
secret, setting and selecting the host model), signs every token
(capability links, run and host tokens, signing-key rotation) and runs MCP tool
previews, which send a vault credential. The runtime reaches
it at `NYLORUN_KEYS_URL` (by default the gateway's `NYLORUN_GATES_URL`) and
never reads the key: Compose covers `keys/` and `docker/` in the runtime
container with empty read-only mounts. While the gateway is down, those
requests answer `503 keys_unavailable`.

The combined packing suits one developer on one machine: the gateway holds
every secret of the Tenant in one process. Kubernetes splits it into separate
services in a later release.

## Runtime limits

How large, how many and how long what crosses the Runtime may be is the Tenant's Runtime
limits: `GET`/`PUT /v1/tenant/limits` (a management key; `admin.settings.limits`,
`nylorun tenant settings limits`). A `PUT` replaces them all: a limit left out takes its
default. No size, count or deadline a Tenant meets is fixed in code; what stays fixed is a
dependency's or a standard's (below the tables).

What a harness must respect, sent in `turn.start.limits`:

| Limit | What it holds | Default | Ceiling |
| --- | --- | --- | --- |
| `recordEntryBytes` | One event's payload, or one effect outcome, in a session's record; a transcript edit fills events up to it | 960 KiB | 960 KiB: S2's 1 MiB record, less room for the event's envelope |
| `modelCallBytes` | A model call's body at the Model Gate | 32 MiB | About 512 MiB: one JavaScript string |
| `modelFileBytes` | One file the Model Gate sends a model | 8 MiB | About 384 MiB: its base64 in one string |
| `toolAnswerBytes` | An MCP tool's answer the Tool Gate keeps, and the tool bodies it reads | 8 MiB | 32 MiB: half a 64 MiB Harness API frame |
| `harnessStateBytes` | A custom harness's state per session | 256 KiB | 32 MiB: half a frame |
| `chunkBytes` | One chunked Harness API answer or upload chunk (a skill file's range, an artifact's), and one range of a disk copy | 16 MiB | 48 MiB less 64 KiB: its base64 in one frame |
| `folderEntries` | The files of one folder version a harness writes (our harness's `outputs` folder) | 10,000 files | About 5 million: entries of a manifest read as one string |

What only the Runtime checks:

| Limit | What it holds | Default | Ceiling |
| --- | --- | --- | --- |
| `requestBodyBytes` | A Runtime or Management API request's JSON body (`413` past it) | 1 MiB | About 512 MiB: one string |
| `messageParts` | Parts (text and files) of one user message | 32 | One request body |
| `pageItems` | Items one page of a listing holds (`limit`); a larger `limit` gets this many, and a page with none the route's default (50, or this when lower) | 200 | About 179 million: one response body |
| `exportPageItems` | Calls one page of `GET /v1/tenant/calls/model` holds (default page 200, or this when lower) | 1,000 | One response body |
| `environmentEventItems` | Events one read of a sandbox's events returns; `from` reads on | 1,000 | One response body |
| `inlineFileBytes` | One file a message carries inline (AG-UI, A2A); such an endpoint reads one file's base64 and `requestBodyBytes` more | 20 MiB | About 384 MiB: its base64 in one string |
| `a2aWaitMs` | How long a blocking A2A `SendMessage` waits before it answers `WORKING` | 5 min | About 24.8 days: a JavaScript timer |
| `errorExcerptChars` | How much of a failed MCP server's answer an error quotes | 2,000 characters | About 160,000: one record entry, escaped |
| `traceContentBytes` | One content attribute of an exported span | 8 KiB | 960 KiB: one record entry |
| `environmentLabels` | Metadata entries on one session, checked whenever they are set | 32 | One request body |
| `artifactLabels` | Labels on one artifact, checked when it is uploaded | 32 | One request body |
| `labelKeyChars` | The longest label key (a session's metadata or an artifact's label) | 63 characters | One request body |
| `labelValueChars` | The longest label value | 256 characters | One request body |
| `environmentSetupCommands` | Setup commands in one manifest's runtime section | 16 | One request body |
| `environmentFiles` | Input file entries in one manifest's runtime section | 16 | One request body |
| `environmentFilesPerEntry` | Files one input file entry by hash names | 1,000 | One request body |
| `environmentSecretSlots` | Secret slots one manifest's runtime section declares | 64 | One request body |
| `manifestDescriptionChars` | An agent manifest's `description` | 1,024 characters | One request body |
| `secretDescriptionChars` | A secret slot's `description` | 500 characters | One request body |
| `secretValueChars` | The value of an `environment_secret` or `environment_variable`, checked when it is written | 8,192 characters | One request body |
| `secretHosts` | Hosts one `environment_secret` may be sent to (`allowedHosts`), in a write or a slot | 32 | One request body |
| `setupCommandChars` | One setup command | 4,096 characters | 43,690: one argument of `/bin/sh -c`, which Linux takes up to 128 KiB (`MAX_ARG_STRLEN`), at 3 UTF-8 bytes a character |
| `sessionSetupSteps` | Setup steps of its own one session's sandbox holds (`steps`, given when it opens or added later) | 50 | One request body |
| `setupCommandMs` | The longest `timeout` a setup command may ask for (a command's default is 10 minutes) | 30 min | A JavaScript timer |
| `setupOutputChars` | The end of a failed setup command's output its event keeps | 4,096 characters | One record entry, escaped |
| `setupReasonChars` | The end of that output a failed pod's reason quotes | 500 characters | One record entry, escaped |
| `setupCommandExcerptChars` | The start of the command the reason quotes | 80 characters | One record entry, escaped |
| `diskVersionEntries` | Entries in one version of a sandbox's disk (a manifest may set less: `limits.disk.versionEntries`) | 200,000 | About 1.9 million: one disk listing in a Harness API frame |
| `diskVersionBytes` | Bytes of files in one disk version (`limits.disk.versionBytes`) | 10 GiB | A JavaScript number |
| `diskLeaseMs` | How long a disk copy's lease lasts unrenewed (renewed every quarter of it) | 2 min | A JavaScript timer |
| `diskPodWaitMs` | How long a disk copy waits for a pod's engine to connect | 60 s | A JavaScript number |
| `modelRequestMs` | The longest one provider request may take | 600 s | A JavaScript timer |
| `modelIdleMs` | A provider stream's silence before the attempt is retried | 300 s | A JavaScript timer |
| `modelAttempts` | Attempts per model call, the first included | 3 | A JavaScript number |
| `modelRetryDelayMs` | The delay before the second attempt (doubling, with jitter) | 2 s | A JavaScript timer |
| `modelProviderRetries` | Retries the provider SDK makes within one attempt | 2 | A JavaScript number |
| `modelRetryDelayMaxMs` | The longest delay the provider SDK waits before one | 60 s | A JavaScript timer |
| `toolAttempts` | Sends of an MCP tool call, across crashes and lost hops, before `tool.interrupted` | 3 | A JavaScript number |
| `httpToolTimeoutMs` | No longer used: HTTP tools are no longer supported. Still accepted and returned, and ignored | 300 s | A JavaScript timer |
| `mcpSnapshotBytes` | What a session pins of its MCP servers' tools and instructions, which every `turn.start.mcp` carries; a server past it is left out, with a diagnostic | 4 MiB | 16 MiB: a quarter of a Harness API frame |
| `mcpPreviewMs` | How long an MCP tool preview may take | 15 s | A JavaScript timer |
| `mcpMetadataBytes` | The protected-resource metadata document a preview reads | 64 KiB | One string |
| `toolRules` | Rules in the Tenant's tool policy (`PUT /v1/tenant/tool-policy`) | 200 | One request body |
| `toolRuleFieldChars` | A rule's `tool`, `server` or `agent` selector, and a `when` path | 200 characters | One request body |
| `toolRuleTextChars` | A rule's `reason`, and a `matches` expression | 500 characters | One request body |
| `modelBudgets` | Model budgets the Tenant sets (`PUT /v1/tenant/budgets`) | 100 | One request body |
| `flowConcurrency` | Effects one flow turn runs at once; the rest wait their turn | 8 | A JavaScript number |
| `flowMapItems` | Items one map stage fans out to (`map.too-many-items` past it) | 1,000 | A JavaScript number |
| `flowLoopIterations` | Iterations one loop stage runs (`loop.too-many-iterations` past it) | 100 | A JavaScript number |
| `folderFiles` | Files in one agent folder, checked when it is saved (`413 limit_exceeded` past it) | 2,000 | One request body |
| `folderBytes` | Bytes of an agent folder's files together (`413 limit_exceeded` past it) | 50 MiB | A JavaScript number |
| `folderTextFileBytes` | One Markdown or JSON file of an agent folder the compiler reads (`422 folder_invalid` past it) | 1 MiB | One string |
| `sessionQueuedMessages` | Messages one session's queue holds while its turn runs or waits (`429 queue_full` past it) | 100 | A JavaScript number |
| `queuedStartMs` | How long queued messages wait for a sandbox that refuses their turn's start (a disk copy, a lost pod) before they fail (`queue.failed`) | 15 min | A JavaScript number |
| `triggersPerAgent` | Accepted and unused: triggers are not served | 20 | One request body |
| `triggerMinIntervalMs` | Accepted and unused: triggers are not served | 60 s | A JavaScript number; floor 60 s (cron is minute grained) |
| `triggerRunsPerHour` | Accepted and unused: triggers are not served | 60 | A JavaScript number |
| `triggerJitterPercent` | Accepted and unused: triggers are not served | 10 | 50 |
| `triggerJitterMaxMs` | Accepted and unused: triggers are not served | 5 min | A JavaScript timer |
| `triggerPromptChars` | Accepted and unused: triggers are not served | 8,000 characters | One record entry, escaped |
| `triggerRunRetentionMs` | Accepted and unused: triggers are not served | 30 days | A JavaScript number; floor 24 h (runs dedupe repeated fires) |
| `wakeMaxAheadMs` | Accepted and unused: wakes (`selfWake`) are not served | 30 days | A JavaScript number; a long wait is armed in steps |
| `wakeNoteChars` | Accepted and unused: wakes (`selfWake`) are not served | 2,000 characters | One record entry, escaped |
| `webhookBodyBytes` | Accepted and unused: webhook triggers are not served | 256 KiB | 960 KiB: the payload goes into one record entry |
| `memoryBytes` | Accepted and unused: memory is not served | 100 KiB | 32 MiB: a memory reaches a harness in one Harness API frame |
| `memoriesPerAgent` | Accepted and unused: memory is not served | 10,000 | A JavaScript number |
| `memoryIndexLines` | Accepted and unused: memory is not served | 200 | A JavaScript number |
| `memoryIndexBytes` | Accepted and unused: memory is not served | 25 KiB | 16 MiB: it crosses in `turn.start` |

A limit above its ceiling, or under its floor, is `400`, naming the bound and why, and nothing changes.
Each limit is read where it is checked, so a new value holds for the next request, write, call
or turn. Past one, a write into the record is `413 limit_exceeded`
(`details.limit: "recordEntryBytes"`) to an API client, and `limit_exceeded` to a harness; a
turn whose harness reports more fails. A manifest's setup and input files are checked when it
is saved, a session's metadata whenever it is set, and a secret's value and hosts when it is
written; a session opened before a limit was lowered keeps running, within the lower limit where one
applies at run time (a setup command's timeout, a disk version).

Model calls cross the gates, whose hop has its own timeout (host
configuration): a `modelRequestMs` longer than it is cut there.

What stays fixed, because a dependency or a standard fixes it: S2's 1 MiB record, the Harness
API's 64 MiB frame, the longest JavaScript string and timer; a token's size (a bearer or a
capability link arrives in a request's headers, which Node caps at `http.maxHeaderSize`), and a
page cursor's, which arrives in a URL; an artifact name's 255 characters and a folder path's
1,024 (`NAME_MAX`, and macOS's `PATH_MAX`, the file systems a sandbox's disk lives on), a link
target's 4,096 (Linux's `PATH_MAX`), and a skill file's path within that under its mount
folder; W3C `tracestate`'s 512 characters; a model-facing tool name's 64 characters (what every
provider takes); a `Content-Type`'s 255 (RFC 6838's two 127-character names). An identifier's
grammar is the protocol's, so its length is too: a session's id (200), a subject (200), a
manifest's name (64), a credential's name (64), a harness id (63), an application key's id and
an issuer's name (32), an idempotency key (256), the Harness API's ids (512). A custom endpoint's `contextWindow` and `maxTokens`
default to 32,768 and 8,192 (`settings` of `PUT /v1/tenant/model`), and a trusted issuer's
JWKS fetch has its own settings in the identity file (`jwksFetch`).

## Host tuning

The Runtime's own timings, retries, poll intervals and internal sizes are the Host tuning:
one JSON object in `NYLORUN_TUNING`, read once when a process starts. Set only what you
change; everything left out keeps its default, which is the value the Runtime used before it
was a setting. An unknown key, a value of the wrong kind, or one past its ceiling stops the
process with the key's path in the message, such as `NYLORUN_TUNING: tenant.openTimeoutMs: Too
small: expected number to be >=1`.

```sh
NYLORUN_TUNING='{"tenant":{"openTimeoutMs":60000},"sweep":{"intervalMs":2000}}' nylorun start
```

`nylorun start` passes `NYLORUN_TUNING` from its shell to the runtime, gateway and harness
containers. Set it the same for every container of a deployment: each reads the groups it
uses. Core hands a sandbox pod's engine the `harness`, `engine` and `tls` groups you set, as JSON
of at most 4096 bytes (the most the sandboxes service puts in one of a pod's variables).

Every value in milliseconds (`…Ms`) is a whole number from 1 (0 where the table says so) to
2,147,483,647, the longest delay a Node timer takes. A backoff (`…Retry`, `…Backoff`,
`harness.reconnect`) is `{ "minMs", "maxMs" }`: the first wait, doubled after each failure up
to the longest, with `minMs` at most `maxMs`. Tenant-facing limits are not here: they are the
[Runtime limits](#runtime-limits) and the Tenant's settings.

The `gates` group also holds the Model Gate's reasoning effort: `effortDefault` (default
`medium`), the level a model call that names none is sent at, and `effortMax` (default `max`), the
highest level any call is sent at. Each is `low`, `medium`, `high`, `xhigh` or `max`; see
[Reasoning effort](../run/models.md#reasoning-effort).

```sh
NYLORUN_TUNING='{"gates":{"effortDefault":"low","effortMax":"high"}}' nylorun start
```

### Kept as constants

These are fixed by a standard or a dependency, so they are ceilings the tuning is checked
against, not settings: Node's longest timer (2^31 - 1 ms); S3's part sizes (5 MiB to 5 GiB) and
its 1024-byte object key; S2's batch of 1000 records and 1 MiB; the sandboxes service's longest
`?wait=` (30 s) and its 4096-byte pod variables; the
`sandbox.egress` event's 16 running turns (its contract); W3C Trace Context's 512-character
`tracestate`; the 24-hour floor of a wake's dedupe key; and
Postgres's 65,535 bind parameters a statement, which bound `postgres.contentBatchRows`. Token
lifetimes are checked against each other: `keys.runTokenTtlSeconds` and
`keys.hostTokenTtlSeconds` at most `keys.tokenTtlMaxSeconds`, `keys.runTokenRenewSeconds`
below the run token's, the host token's longer than `harness.podRenewMs`, and
`execution.advanceDeadlineMs` below `restate.inactivityMs`.

### Keys, the Harness API and the API

| Setting | Default | What it sets |
| --- | --- | --- |
| `keys.bodyBytes` | 1 MiB | The largest request body the keys service reads |
| `keys.timeoutMs` | 30 s | How long core waits for the keys service to answer one call |
| `keys.leafBackdateMs` | 5 min | How far before now an egress leaf certificate is valid from (0 allowed) |
| `keys.leafLifetimeMs` | 1 h | How long a leaf certificate egress-gate presents is valid |
| `keys.caBackdateMs` | 1 h | How far before now the egress CA is valid from (0 allowed) |
| `keys.caLifetimeDays` | 3650 | How many days a new egress CA is valid |
| `keys.tokenTtlMaxSeconds` | 900 | The longest life of a token the Runtime signs (a user's access token, a capability link; a longer `expiresIn` gets this); a key rotation waits it out |
| `keys.runTokenTtlSeconds` | 900 | How long a run token lives |
| `keys.runTokenRenewSeconds` | 300 | A lease re-mints its run token with less than this left |
| `keys.hostTokenTtlSeconds` | 900 | How long a pod's host and egress tokens live |
| `keys.tokenLifetimeSlackSeconds` | 60 | How far a token's `exp` may be past its `iat` beyond its lifetime (0 allowed) |
| `keys.clockToleranceSeconds` | 30 | The clock skew accepted on a token's times, the Runtime's and a trusted issuer's (0 allowed) |
| `harnessApi.joinBodyBytes` | 8 KiB | The largest `host/join` or `host/renew` body |
| `harnessApi.reportBodyBytes` | 64 KiB | The largest setup report a pod's engine posts |
| `harnessApi.closeGraceMs` | 1 s | How long the listener waits for connections to close before it ends them (0 allowed) |
| `harnessApi.offerWaitMs` | 10 s | How long a run offered to the harnesses waits for one to take it |
| `harnessApi.podOfferWaitMs` | 60 s | How long a pod sandbox's segment waits for its engine |
| `harnessApi.loopbackConnectTimeoutMs` | 10 s | How long the Tenant's own harness has to connect to its loopback listener |
| `harnessApi.loopbackBackoff` | 50 ms to 500 ms | How the Tenant's own harness reconnects to it |
| `harnessApi.rolloverSteps` | 50 | A turn ends its segment after this many steps and goes on in a new one |
| `harnessApi.rolloverMs` | 20 min | ...or after this long, well inside the advance deadline |
| `api.agUiHeartbeatMs` | 15 s | How often an AG-UI event stream sends a heartbeat |
| `api.eventStreamKeepaliveMs` | 15 s | How often a session event stream sends a keepalive |
| `api.eventStreamStallMs` | 1 min | How long an event stream waits for its client to take what it was sent before it closes the connection |
| `host.shutdownGraceMs` | 10 s | How long shutdown waits for requests in progress (0 allowed) |
| `host.readinessTimeoutMs` | 2 s | The bound on one `/ready` pass |
| `host.operateReadyTimeoutMs` | 5 s | How long `nylorun-operate status` waits for the running Host's `/ready` (it reads the container's `NYLORUN_TUNING`) |
| `host.credentialLockPollMs` | 25 ms | How often the project credential store's writer checks its lock... |
| `host.credentialLockAttempts` | 100 | ...and how many times before it gives up |
| `objectStore.partSizeBytes` | 8 MiB | One part of a multipart upload: 5 MiB to 5 GiB |
| `objectStore.attempts` | 3 | Tries of a request answered `5xx` or `429`, or unreachable |
| `objectStore.retryBaseMs` | 100 ms | The wait after the first failed try, doubled after each |
| `objectStore.bucketRetry` | 1 s to 5 s | How core retries creating the bucket while the store starts |
| `objectStore.bucketAttempts` | 10 | Tries at creating the bucket before core logs it unavailable |

### The Tenant, its sweep and Durable Session Execution

| Setting | Default | What it sets |
| --- | --- | --- |
| `tenant.openTimeoutMs` | 30 s | The bound on opening the Tenant; a slower open fails with `open-timeout` |
| `tenant.openRetry` | 1 s to 30 s | Retries of an open that failed outside the Tenant |
| `tenant.ownerLeaseMs` | 30 s | An advance's ownership lease, renewed every third |
| `tenant.busyRetryMinMs` | 25 ms | The shortest retry of an advance whose session another owns |
| `tenant.unavailableRetryMs` | 1 s | How soon an advance no harness took is tried again |
| `tenant.drainTimeoutMs` | 30 s | How long a reset or a drain waits for running turns |
| `tenant.statusTimeoutMs` | 5 s | How long status waits for the execution's stuck invocations |
| `tenant.signingKeyRotationGraceMs` | 60 s | Added to the longest token lifetime before a previous signing key may go (0 allowed) |
| `tenant.retryAfterSeconds` | 5 | The `Retry-After` of a request refused while its sandbox is busy or pods are not ready |
| `tenant.seedLeaseMs` | 10 min | How long a pending disk seed of a sandbox holds the disk before another process may take it over |
| `sweep.intervalMs` | 5 s | The delay between sweep passes of the Tenant |
| `sweep.batchSize` | 100 | Rows one sweep query reads at a time |
| `sweep.signalRetentionMs` | 1 h | How long a control signal is kept |
| `sweep.outboxGraceMs` | 30 s | How old an outbox row is before the sweep delivers it (0 allowed) |
| `sweep.orphanScanMs` | 60 s | How often the orphan scan and the stale pod check run |
| `sweep.drainBudgetMs` | 2 s | How long one pass may spend on the outbox, and on orphaned sessions |
| `sweep.armConcurrency` | 16 | Tenant sweeps the Host arms at once when it starts |
| `sweep.outboxAttempts` | 10 | Failed deliveries after which an outbox row is parked |
| `sweep.outboxRetry` | 5 s to 10 min | The wait after an outbox row's failed delivery |
| `sweep.stalePodMs` | 60 s | How long a pod row may go unchanged before the sweep reconciles it |
| `sweep.turnEndRetentionMs` | 35 days | How long a deleted session's turn ends stay for the turn-end export (`GET /v1/tenant/turn-ends`) |
| `sweep.turnEndPruneMs` | 1 h | How often the sweep deletes the turn ends past `sweep.turnEndRetentionMs` |
| `a2a.pushRetry` | 5 s to 10 min | The wait after an A2A push's failed delivery, doubled after each |
| `a2a.pushMaxAgeMs` | 24 h | How long an A2A push is retried before it is dropped (the change feed covers it) |
| `a2a.pushTimeoutMs` | 10 s | How long one A2A push's request may take |
| `a2a.pushConfigRetentionMs` | 7 days | How long a finished task's push configs are kept |
| `webhooks.retry` | 5 s to 10 min | The wait after an agent webhook's failed delivery, doubled after each |
| `webhooks.maxAgeMs` | 24 h | How long an agent webhook delivery is retried before it is given up |
| `webhooks.timeoutMs` | 10 s | How long one agent webhook delivery's request may take |
| `webhooks.logRetentionMs` | 7 days | How long delivered and given-up deliveries stay in the delivery log |
| `webhooks.outputBytes` | 16 KiB | The largest turn output a `turn.completed` delivery carries; a larger one is left out |
| `mcpServer.waitMs` | 50 s | How long an MCP tool call waits for a run to settle before it answers `working` |
| `mcpServer.pollMs` | 500 ms | How often an MCP tool call reads its run while it waits |
| `triggers.lateGraceMs` | 2 min | Accepted and unused: triggers are not served |
| `triggers.intervalCheckFires` | 100 | Accepted and unused: triggers are not served |
| `triggers.webhookToleranceMs` | 5 min | Accepted and unused: triggers are not served |
| `execution.advanceDeadlineMs` | 50 min | How long one advance may run before its signal aborts; below `restate.inactivityMs` |
| `execution.advanceGraceMs` | 30 s | How long an aborted advance has to settle before it is abandoned (0 allowed) |
| `execution.stopGraceMs` | 30 s | How long stopping waits for running handlers; keep it at the advance grace (0 allowed) |
| `execution.dedupeRetentionMs` | 24 h | How long a wake's dedupe key merges repeated wakes; at least 24 h |
| `execution.memoryRetryMs` | 50 ms | The in-process execution's first retry of a throwing handler |
| `execution.memoryAttempts` | 5 | The in-process execution's attempts before it reports a handler |
| `restate.sendRetryMs` | 10 s | How long one send through the ingress keeps retrying; under `sweep.outboxGraceMs` |
| `restate.sendBackoff` | 100 ms to 2 s | Its waits |
| `restate.sendTimeoutMs` | 10 s | How long the ingress may take to accept one send |
| `restate.inactivityMs` | 1 h | How long an invocation may run without journal progress; above the longest segment |
| `restate.abortMs` | 1 h | How long after that Restate aborts the attempt |
| `restate.handlerRetry` | 100 ms to 30 s | Retries of a handler that throws |
| `restate.handlerAttempts` | 70 | Its attempts before the invocation is paused |
| `restate.registrationDeadlineMs` | 60 s | How long `start` keeps registering the Worker while Restate comes up |
| `restate.registrationBackoff` | 100 ms to 2 s | Its waits |
| `restate.registrationRequestTimeoutMs` | 30 s | How long one registration request may take |
| `restate.queryTimeoutMs` | 10 s | How long one admin query may take |
| `restate.closeGraceMs` | 2 s | How long stopping lets Restate read answers before it drops connections (0 allowed) |
| `restate.staleSweepIntervals` | 3 | A sweep chain is stale past this many sweep intervals... |
| `restate.staleSweepMinMs` | 60 s | ...and never sooner than this |
| `restate.stuckListDefault` | 100 | Stuck invocations one status lists by default... |
| `restate.stuckListMax` | 1000 | ...and at most |

### Postgres and Durable Streams

| Setting | Default | What it sets |
| --- | --- | --- |
| `postgres.poolSize` | 10 | The Tenant pool's connections |
| `postgres.statementTimeoutMs` | 60 s | The pool's statement timeout (0 turns it off) |
| `postgres.idleInTransactionTimeoutMs` | 60 s | The pool's idle-in-transaction timeout (0 turns it off) |
| `postgres.closeTimeoutSeconds` | 5 | Seconds closing a pool waits for its queries (0 allowed) |
| `postgres.idleTimeoutSeconds` | 30 | Seconds an idle pooled connection stays open |
| `postgres.connectTimeoutSeconds` | 10 | Seconds a connection may take to open |
| `postgres.readPoolSize` | 4 | The read pool's connections (`nylorun-reads`) |
| `postgres.readConnectTimeoutSeconds` | 2 | Seconds a read connection may take to open |
| `postgres.readStatementTimeoutMs` | 2 s | The read pool's statement and idle-in-transaction timeouts |
| `postgres.readCloseTimeoutSeconds` | 2 | Seconds closing the read pool waits (0 allowed) |
| `postgres.controlPollMs` | 5 s | How often the control bus reads back signals it may have missed |
| `postgres.controlWindowSeconds` | 120 | How far back a read-back looks; longer than the poll |
| `postgres.controlRetry` | 100 ms to 5 s | How the control bus listens again after its connection ends |
| `postgres.replicationRetryMs` | 5 s | How soon the stream relay and trace projector try again to take their slot |
| `postgres.replicationPoolSize` | 2 | The replication service's connections (the stream relay, the trace projector) |
| `postgres.contentBatchRows` | 1000 | Rows one statement writes or looks up when a folder version or a manifest names many files; at most 16,383 (Postgres's 65,535 parameters, four a row) |
| `streams.retry` | 100 ms to 2 s | Session stream reads, basin deletions and repairs |
| `streams.basinRetryMaxMs` | 5 s | The longest wait between two basin repairs |
| `streams.basinRepairCooldownMs` | 1 s | A repair this soon after the last waits for the next failure (0 allowed) |
| `streams.basinLogEveryFailures` | 10 | A repair that keeps failing is logged on its first failure and every this many after |
| `streams.feedCheckMs` | 30 s | How often every session stream is checked against its session |
| `streams.retireGraceMs` | 60 s | How long a retired basin stays for readers that have not moved (0 allowed) |
| `streams.retireAttempts` | 5 | Attempts to delete a retired basin before the next open tries again |
| `streams.probeTimeoutMs` | 2 s | How long a streams probe waits |
| `streams.relayRetry` | 50 ms to 2 s | The stream relay's retries of a failed append |
| `streams.relayBatchRecords` | 500 | Records per relay append, at most 1000 (S2) |
| `streams.relayBatchBytes` | 768 KiB | Bytes per relay append, at most 1 MiB (S2) |
| `streams.relayReconcileConcurrency` | 8 | Sessions the relay reconciles at once |
| `streams.relayHeadsPage` | 500 | Session heads the relay reads a page at a time |
| `streams.s2Retry` | 100 ms to 2 s | S2 reads retried |
| `streams.s2ConflictAttempts` | 6 | Attempts of an append that loses a `transaction_conflict` race |
| `streams.s2ConflictRetryMs` | 25 ms | Its first wait, doubled, with jitter |
| `streams.s2BasinRetryMs` | 500 ms | The first wait while a basin's deletion finishes |
| `streams.s2BasinDeletionWaitMs` | 2 min | How long creating a basin waits for its deletion to finish |

### The gateway and egress-gate

| Setting | Default | What it sets |
| --- | --- | --- |
| `gates.clientTimeoutMs` | 630 s | How long the loop's connection to the gate may stay silent; above the 600 s provider timeout |
| `gates.shortTimeoutMs` | 2 s | How long a cancel or a close may take |
| `gates.keepAliveMs` | 30 s | TCP keepalive of the loop's connections to the gate |
| `gates.requestTimeoutMs` | 660 s | The gate listener's request timeout; above `gates.clientTimeoutMs` |
| `gates.probeTimeoutMs` | 2 s | How long the gate's database probe may take |
| `gates.mcpIdleMs` | 15 min | How long the gate's MCP connections may sit unused |
| `gates.errorMessageChars` | 2000 | How much of an MCP connection's unexpected error the loop is told |
| `gates.mcpSweepMinMs` | 1 s | Idle MCP connections are swept every `gates.mcpIdleMs`, at least this often... |
| `gates.mcpSweepMaxMs` | 60 s | ...and at most this long apart |
| `gates.toolCrossingTtlMs` | 24 h | How long a settled tool call crossing is kept |
| `gates.toolCrossingPruneMs` | 1 h | How often old crossings are pruned |
| `gates.drainMs` | 10 s | How long the gate drains calls in progress when it stops (0 allowed) |
| `gates.drainPollMs` | 50 ms | How often it checks meanwhile |
| `gates.inflightTtlMs` | 30 min | How long a settled model call is kept for a retry to join |
| `gates.inflightMax` | 10,000 | How many are kept, the oldest settled dropped first |
| `gates.effortDefault` | `medium` | The reasoning effort a model call that names none is sent at (`low`, `medium`, `high`, `xhigh` or `max`); models that don't reason get none |
| `gates.effortMax` | `max` | The highest reasoning effort any model call is sent at; `GET /v1/tenant/models` lists levels up to it |
| `egress.maxTunnelsPerSandbox` | 64 | Tunnels one sandbox may hold open at once |
| `egress.idleMs` | 5 min | A tunnel with no traffic for this long is closed |
| `egress.cacheMs` | 5 s | How long a sandbox's epoch and allowlist are reused (0 allowed) |
| `egress.cacheEntries` | 4096 | How many sandboxes' are kept |
| `egress.connectTimeoutMs` | 10 s | How long the gate waits for the upstream connection |
| `egress.headersTimeoutMs` | 10 s | The proxy listener's header timeout |
| `egress.requestTimeoutMs` | 15 s | The proxy listener's request timeout |
| `egress.credentialsHeadersTimeoutMs` | 60 s | The header timeout of a tunnel whose TLS the gate terminates for a bound secret |
| `egress.credentialsMaxSockets` | 8 | The upstream sockets one such tunnel opens at once |
| `credentialProvider.cacheMs` | 15 s | How long a sandbox's answer from the [credential provider](#an-outside-credential-provider) (its hosts, or its variables) is reused (0 allowed) |
| `credentialProvider.sessionCacheMs` | 30 s | How long a session's answer from the provider (its variables, or one credential) is reused at most; a credential whose `expiresAt` comes first is kept until then (0 allowed) |
| `credentialProvider.retryMs` | 5 s | How long a failed answer (nothing) is reused before the provider is asked again (0 allowed) |
| `credentialProvider.timeoutMs` | 3 s | How long one call to the provider may take |
| `credentialProvider.cacheEntries` | 4096 | How many sandboxes' answers are kept, and how many sessions' answers |

### Sandbox pods, harnesses and traces

| Setting | Default | What it sets |
| --- | --- | --- |
| `pods.readyDeadlineMs` | 5 min | How long a pod may take to be ready before its start fails |
| `pods.pollMs` | 2 s | How often a pod that is changing is checked |
| `pods.unreachableRetryMs` | 5 s | How soon a pod is checked again when the sandboxes service did not answer |
| `pods.readyCacheMs` | 5 s | How long the sandboxes service's readiness answer is reused (0 allowed) |
| `pods.reconcileRetryMs` | 5 s | How soon a reconcile whose apply failed runs again |
| `pods.requestTimeoutMs` | 20 s | One request to the sandboxes service |
| `pods.readyProbeTimeoutMs` | 3 s | Its `/ready` probe |
| `pods.waitMs` | 30 s | How long a `?wait=` request waits; the service takes 30 s at most |
| `pods.waitSlackMs` | 10 s | Added to a `?wait=` request's timeout for its answer to arrive (0 allowed) |
| `pods.enginePollMs` | 250 ms | How often a disk copy or a seed checks whether a pod's engine has connected |
| `pods.memoryFloorMiB` | 128 | The least memory a sandbox gets; a manifest or a Tenant limit asking less rounds up |
| `harness.pingMs` | 30 s | How often core pings a harness's WebSocket |
| `harness.silenceMs` | 90 s | How long either end may hear nothing before it drops the connection |
| `harness.reconnect` | 500 ms to 10 s | How a harness reconnects to core's Harness API, with jitter |
| `harness.handshakeTimeoutMs` | 10 s | How long the WebSocket handshake may take |
| `harness.reconnectStopMs` | 5 s | How long a lost connection's runs have to wind down (0 allowed) |
| `harness.stopMs` | 10 s | How long stopping a harness container waits for its runs (0 allowed) |
| `harness.podStopMs` | 7 s | ...and a pod's engine, inside the pod's stop grace (0 allowed) |
| `harness.runTokensMax` | 10,000 | The sessions whose last run token a harness keeps |
| `harness.tenantsPollMs` | 5 s | How often the harness asks which hosted Tenants to connect to as well |
| `harness.mcpSweepMs` | 60 s | How often a harness closes idle MCP connections |
| `harness.mcpIdleMs` | 15 min | How long one may sit unused |
| `harness.mcpListPages` | 100 | The most `tools/list` pages one MCP server's listing reads (discovery and previews); later pages are left out |
| `harness.mcpDiagnosticChars` | 500 | How much of an MCP connection's error its discovery diagnostic keeps |
| `harness.helperCommandTimeoutMs` | 60 s | How long one of the Runtime's own commands in a sandbox may take (folders, skill mounts, tool helpers) |
| `harness.helperCommandExcerptChars` | 120 | How much of such a command a failure quotes |
| `harness.scrubMinChars` | 8 | The shortest credential value scrubbed from what a tool, command or model returns; every process that scrubs reads it |
| `harness.execCommandChars` | 500 | How much of a command an `sandbox.command_completed` event keeps |
| `harness.agentsMdFileBytes` | 32 KiB | The most of one AGENTS.md file in a session's workspace the model reads after a sandbox tool call; the rest is cut at a line |
| `harness.agentsMdCallBytes` | 64 KiB | The most AGENTS.md text one sandbox tool call adds; the rest come at the agent's next call in those folders. `0` turns AGENTS.md off for the installation |
| `harness.agentsMdFolders` | 32 | The most folders one sandbox tool call is looked up for: the workspace, a file tool's path, the words of a `bash` command that name a file or folder |
| `harness.commandStreamBytes` | 4 MiB | The local sandbox backend: what it keeps of each of a command's output streams |
| `harness.podRenewMs` | 5 min | How often a pod's engine renews its host and egress tokens |
| `harness.podRenewEarlyMs` | 60 s | It renews before a call when its token expires sooner than this (0 allowed) |
| `harness.podJoinTimeoutMs` | 15 s | How long `host/join` and `host/renew` may take |
| `harness.podRequestTimeoutMs` | 5 min | How long another host call (setup, files) may take |
| `harness.networkPolicyTimeoutMs` | 120 s | How long a pod's engine waits for its NetworkPolicy before it starts |
| `harness.networkProbeMs` | 1 s | One probe of an address the policy blocks |
| `harness.networkPauseMs` | 250 ms | The pause after a probe that connected (0 allowed) |
| `harness.networkConfirmations` | 3 | Failed probes in a row that prove an address blocked |
| `harness.wakeNetworkProbeMs` | 150 ms | One probe on a wake, when the pod's disk already holds the engine's volume id |
| `harness.wakeNetworkConfirmations` | 1 | Failed probes in a row that prove an address blocked on a wake; an address that answers turns it into the full check |
| `harness.setupRetryPollMs` | 5 s | How often a failed setup of a sandbox's pod asks whether to run again |
| `harness.setupAfterSeedPollMs` | 1 s | How often the setup of a sandbox whose disk starts from a version asks whether that version is written |
| `harness.setupReportTailChars` | 4096 | The characters of a failed setup command's output its report keeps |
| `traces.timeoutMs` | 10 s | How long one OTLP request may take |
| `traces.retries` | 3 | Tries after the first, for a `429`, a `5xx` or a lost connection (0 allowed) |
| `traces.backoffMs` | 500 ms | The wait before the first retry, doubled after each |
| `traces.batchSpans` | 512 | Spans per post |
| `traces.batchDelayMs` | 2 s | How long a span waits for its batch to fill |
| `traces.queuedSpansMax` | 8192 | Spans that may wait while a post is out; past it they are dropped |
| `traces.turnCacheSize` | 1024 | Turns whose trace the projector keeps |
| `traces.retryMs` | 1 s | How soon the projector reads again when Postgres did not answer |
| `tls.profile` | `cnsa` | Every process's TLS defaults: `cnsa` (post-quantum hybrid and P-384 key exchange, AES-256-GCM-SHA384 suites, TLS 1.2 at least) or `default` (Node's own), for a server that offers none of `cnsa`'s. See [Algorithms and TLS](./cryptography.md). A pod's engine gets it with `harness` and `engine` |
| `tls.outboundProfile` | `compatible` | Requests to developer URLs (webhooks, A2A push, remote MCP servers, fetched files): `compatible` (the `cnsa` groups first, then X25519 and P-256; AEAD suites only) or `cnsa`. See [Algorithms and TLS](./cryptography.md#requests-to-developer-urls) |

### Our engine

`engine` holds the options of our engine (`createHarness` in `@nylorun/harness`), which a harness
container, a pod's engine and the Tenant's own harness pass to it. Nothing is set by default:
each option left out is the engine's own default, listed with `createHarness` in
[harness/src/api/harness.ts](../../harness/src/api/harness.ts).

| Setting | Engine default | What it sets |
| --- | --- | --- |
| `engine.maxRuns` | 64 | Runs held at once by a harness process |
| `engine.transcriptCacheMb` | 256 | The transcript cache's budget, in MiB |
| `engine.artifactPageBytes` | 32 KiB | The most bytes one `read_result` or `read_input` page holds |
| `engine.skillReadBytes` | 10 MiB | The most bytes of one skill file read into the model's context |
| `engine.leaseRetryMs` | 100 ms | How soon a failed `lease` request is sent again |
| `engine.resendDelaysMs` | `[1000, 2000, 4000]` | The waits before each resend of a tool call whose gate hop lost its answer; the last repeats |
| `engine.partialOutputChars` | 4000 | How much of a failed agent-as-tool's last output its parent sees |
| `engine.flowValueChars` | 80 | How much of a value a flow's failure message quotes |
| `engine.compaction` | `DEFAULT_COMPACTION_CONFIG` | `threshold` (175,000; an agent may set its own in `harness.loop.compaction`), `coldCacheGcMs` (3,600,000; `0` disables), `maskThreshold` (125,000), `maskShare` (0.72), `maskKeepTurns` (2), `maskKeepToolSteps` (6), `maskMinToolChars` (600), `maskMinSavingsTokens` (10,000), `keepTokens` (20,000), `keepShare` (0.3), `reserveTokens` (8,192), `maxReserveTokens` (16,384), `maxReserveShare` (0.25), `clipChars` (2,000), `summaryOverheadTokens` (1,024), `imageTokens` (1,600), `fileBytesPerToken` (8), `fileTokensMax` (100,000), `minChunkTokens` (1,000), `minSummaryTokens` (256), `summaryShare` (0.8), `charsPerToken` (4), `agentsMdBytes` (65,536; the AGENTS.md text a compaction carries word for word, `0` none) |
| `engine.sandboxTools` | `DEFAULT_SANDBOX_TOOL_LIMITS` | The `bash` timeouts and output, `read`, `grep` and `glob` counts |
| `engine.mcpTools` | `DEFAULT_MCP_TOOL_CONFIG` | When MCP tools are deferred, and `tool_search`'s limits |
| `engine.programTools` | `calls` 200, `concurrentCalls` 8 | How many tool calls one command's program may make, and how many run at once ([programmatic tool calling](../build/programmatic-tools.md)) |
| `engine.toolResults` | `DEFAULT_TOOL_RESULT_CONFIG` | Inline caps, previews (the smallest a stub keeps, `minPreviewBytes`, 64) and the step budget of tool results |

### The CLI

`nylorun`'s own waits are its tuning, one JSON object in `NYLORUN_CLI_TUNING` in the shell that
runs it, read each time a value is used; what is left out keeps its default (the value it used
before), and an unknown key or a value that is not a positive whole number stops the command.

```sh
NYLORUN_CLI_TUNING='{"stack":{"healthWaitMs":120000},"compose":{"healthchecks":{"harness":{"retries":180}}}}' nylorun start
```

| Group | Settings (defaults) |
| --- | --- |
| `stack` | `probeTimeoutMs` (3 s), `healthWaitMs` and `tenantWaitMs` (60 s), `pollMs` (500 ms), `operateEveryPolls` (10), `composeWaitSeconds` (300) and `studioWaitSeconds` (120) for `docker compose up --wait-timeout`, `loginWaitMs` (15 s), `loginRequestMs` (5 s), `keyCheckMs` (10 s), the key file's `lockWaitMs` (30 s), `lockStaleMs` (60 s) and `lockPollMs` (100 ms), `portAttempts` (20), `seedRequestMs` (15 s) |
| `compose` | `walKeepSizeMb` (4096: Postgres's `max_slot_wal_keep_size`), and `healthchecks.<service>` `{ intervalSeconds, timeoutSeconds, retries }` for `postgres`, `restate`, `rustfs` and `studio` (2, 5, 30), `gateway` and `runtime` (2, 5, 60), `harness` (2, 5, 90), `sandboxes` (5, 5, 24) |
| `sandbox` | `kubectlTimeoutMs` (300 s) and `kubectlMarginMs` (20 s), `manifestDownloadMs` (60 s), `crdWaitSeconds` (60), `rolloutWaitSeconds` (180), `tokenWaitMs` (60 s), `pollMs` (1 s), `composeWaitSeconds` (120), `infoRequestMs` (5 s), `probeWgetSeconds` (3), `probeExecMs` (20 s), `probeReadySeconds` (180), `policyTimeoutMs` (30 s), `prepullMs` (300 s), `prepullPollMs` (2 s), the probe pods' `probeGraceSeconds` (1, 0 allowed), `probeCpu` (`200m`) and `probeMemory` (`64Mi`) |

## MCP servers

An agent names its remote MCP servers by URL, and its manifest never holds a
secret: at most a slot, its runtime section's `secrets` entry bound to that URL, which a server's
`credential` names. Whoever opens a session decides, per URL, how it reaches each
one, with a credential in the session's vault. The same manifest can then use a key on
a laptop and an MCP gateway in production. For each server:

1. **Write a credential** for its URL into the session ([Credentials](#credentials)), or none
   for a public server.
2. **Preview its tools** with that credential ([Previewing a server](#previewing-a-server)).
3. **Set its tools** in the agent's manifest: which are enabled and which are deferred
   ([Tools, results and errors](#tools-results-and-errors)). Which calls wait for a person is the
   Tenant's tool policy ([Tool policy](#tool-policy)).
4. **Open the session and write its secrets** before its first turn needs them. Check first that
   they cover the agent ([Checking an agent's credentials](#checking-an-agents-credentials)).

An agent with only remote MCP servers needs no sandbox: save its manifest with no
runtime section (or kind `none`), and its sessions' sandboxes have a vault and no compute. Upgrading from
protocol 15, which had Environments: [migration notes](../upgrading/migration.md#agents-from-one-manifest-protocol-16-harness-api-5);
from protocol 10, which had user and installation vaults:
[migration notes](../upgrading/migration.md#environments-replace-sandboxes-and-vaults-protocol-11-a-fresh-start);
from protocol 9, which had an MCP OAuth connect and a credential resolver:
[migration notes](../upgrading/migration.md#mcp-credentials-from-vaults-only-protocol-10).

### HTTP tools are no longer supported

An agent reaches an API through a remote MCP server that serves it as tools, or through a skill
that calls it from the sandbox. A manifest with an HTTP tool (a tool with `http`), a flow's HTTP
stage (a tool node with `http`) or a Loop's HTTP verifier (`verify: { http }`), an embedded
agent's included, is refused at save with `400 http_tools_removed`, whose message names the tool
and says what to write instead; a dry run lists it among its `errors`. An agent folder's
`tools/<name>.json`, and a `flow.json` stage or `verify` that names one (`{ "tool": "<name>" }`),
is the compiler error `http_tool_removed`. A flow stage that called a tool becomes an agent stage
whose agent has the MCP server, and a Loop's verifier a verifier agent.

A version published with HTTP tools before still reads, and so do its sessions, whose calls of such a tool fail to the model with
`tool.unavailable` and the reason. The Runtime limit `httpToolTimeoutMs` is still accepted and
ignored. [Migration notes](../upgrading/migration.md#http-tools-removed) show how to move a tool
to a remote MCP server.

### Credentials

A session's MCP credentials come from its own vault: the slot a server names (`credential`),
else the credential bound to the URL the agent names. Its subagents and flow steps use the vault
of the session whose sandbox they run on. Each session has exactly one vault, created and deleted
with it; there is no vault shared between sessions, so a key many sessions use is written into
each.

Secrets are written on the Runtime API, by name: `PUT /v1/sessions/{id}/secrets/{name}`
(`client.secrets.put` in `@nylorun/agents`), with an application key, or acting for the person
who owns the session (`sessions:own`). `GET .../secrets` lists names, types and bindings, and
`DELETE .../secrets/{name}` removes one. When the manifest declares the slot, send only
`{ value }` (or `{ headers }`): the type and binding below come from the slot. A credential for a
tool is bound to one URL, the one the manifest names, and its name is a label (1–64 letters,
digits, `.`, `_` and `-`). It is one of three types:

| `type` | Body | Sends |
| --- | --- | --- |
| `bearer` | `{ type: "bearer", url, value }` | `Authorization: Bearer <value>` |
| `headers` | `{ type: "headers", url, headers: { … } }` | Every header of the map: an `x-api-key`, two keys at once (Datadog's API and application keys), or a scheme other than `Bearer` |
| `workload` | `{ type: "workload", url, via }` | `Authorization: Bearer <the Runtime's workload token>`, to `via` only ([The workload token](#the-workload-token)). It holds no value |

Either kind may add:

- **`via`**: where the requests go instead of `url`, such as a gateway. The manifest's URL still
  picks the credential, and tool names and diagnostics keep the manifest's server name. It is an
  `https` URL (plain `http` only to a loopback host) with no userinfo, query string or fragment,
  and the Host's address policy applies to it.
- **`toolPrefix`** (with `via`; Host feature `gateway-credentials`): what the gateway puts before
  each tool name it lists, such as LiteLLM's `github-`. The Runtime takes it off, so tool names
  (`github__create_issue`), a manifest's `tools` settings and tool policy rules name the server's
  own tools whether or not a gateway is in between, and calls each tool by the name the gateway
  listed. A listed tool that lacks the prefix keeps its name, and the server's discovery diagnostic
  names it. A manifest's `bearer` or `headers` slot may name it too, with or without a `via`
  (Host feature `secret-routing`), so an agent folder names how tools are listed and each
  installation binds where requests go; a slot's value write may also add it
  (`{ "headers": { … }, "toolPrefix": "github-" }`) when there is a `via`. The slot's prefix wins:
  a write that names another is accepted, and the Runtime logs a warning.
- **Routing a slot** (Host feature `secret-routing`): a `bearer` or `headers` slot's value write
  may add `via` (`{ "headers": { … }, "via": "http://localhost:4100/mcp/web" }`), with the same
  rules as above. At each request the secret's `via` wins, else the slot's `via` of the version
  the session runs, else none (the request goes to the slot's `url`); the slot's `url` still picks the
  credential. So a folder holds no deployment's endpoints: its slot names the server's own URL (or
  a fixed name such as `https://tools.bot.nylorun/delegate`), and each installation routes it.
  `GET .../secrets` shows the `via` and `toolPrefix` in force.
- **`identity: { header }`**: a header that carries the session owner's subject, for a gateway
  that keeps each person's accounts ([Reaching a person's accounts](#reaching-a-persons-accounts)).

Write one in Studio, with `@nylorun/agents`, with `npx nylorun sessions secrets put`, or with
`PUT /v1/sessions/{id}/secrets/{name}`:

```ts
await client.secrets.put("acme-1", "tickets", {
  type: "headers",
  url: "https://mcp.tickets.example/mcp",
  headers: { "x-api-key": process.env.TICKETS_KEY!, "x-account-id": process.env.TICKETS_ACCOUNT! },
});
```

- Values are sealed with the vault key and write-only. No answer, event or log line holds one: a
  credential is listed with its header names, `via`, `toolPrefix` and identity header only.
- A `PUT` to an existing name replaces the credential: its value, URL, `via`, `toolPrefix` and
  identity header together. The next request uses the new value.
- One URL has at most one credential per session: a second `bearer` or `headers` credential
  for the same URL is `409 credential_conflict` at the write.
- The transport's own headers (`Content-Type`, `Accept`, `Mcp-Session-Id`, …), `Idempotency-Key`
  and `Nylorun-*` are refused. A credential header replaces a manifest header of the same name.
- An MCP server with no credential in the session's vault is called without one: a server that
  needs one answers `401`, and `mcp.discovered` reports it for that session, naming the server's
  URL and that none was sent in `credential`.

### Reaching a person's accounts

Nylorun holds no OAuth client, refreshes no token and asks no credential resolver (protocol 10).
A tool call acts either as the installation or as a person. What to add depends on what the
server takes:

| The server takes | The credential | In |
| --- | --- | --- |
| A key the person made, such as a personal access token (GitHub, Linear, Supabase) | `bearer` or `headers` | Each of the person's sessions that uses the server |
| Only the person's sign-in, with OAuth (Notion, Slack, Gmail) | A gateway credential: the MCP gateway's key, `via` and an identity header | Each session that uses the server |
| A client id and secret, exchanged for a short-lived token (MongoDB Atlas, Google service accounts) | A gateway credential | Each session that uses the server |

In a survey of the 50 most used remote MCP servers (2026-10-07), half, and 7 of the top 10, took
only a person's sign-in, so an MCP gateway is how most installations reach a person's tools.

#### A person's own key

Open the person's session, and write their key into it (the slot its manifest declares for the
server's URL, here `linear`):

```ts
await client.createSession({ id: "alice-inbox", agent: "triage", ownerUserId: "alice", metadata: { user: "alice" } });
await client.secrets.put("alice-inbox", "linear", { value: process.env.ALICE_LINEAR_KEY! });
```

A key acts as whoever made it: put a person's own token only in that person's sessions, and a key
that acts for the organization in the sessions your app opens for everyone.

#### A gateway credential

An MCP gateway holds each person's sign-ins, refreshes their tokens, and asks a person who has not
connected an account yet to do so (most gateways return a link in the tool result, or through
MCP's URL elicitation, and the model passes it on). The installation reaches the MCP gateway
with one key, and the Runtime names the person in a header:

```ts
await client.secrets.put("u_7c41-web", "notion", {
  type: "bearer",
  url: "https://mcp.notion.com/mcp", // what the manifest names
  value: process.env.GATEWAY_KEY!, // the gateway's key
  via: "https://gateway.internal/mcp/notion", // where the requests go
  identity: { header: "X-User-Id" }, // the session owner, filled in by the Runtime
});
```

For a session owned by `u_7c41`, Nylorun's Tool Gate sends:

```http
POST https://gateway.internal/mcp/notion
Authorization: Bearer <the gateway's key>
X-User-Id: u_7c41
```

- The identity header carries the session's `ownerUserId` as the Runtime stores it: the subject
  your app server names, or the `sub` of a trusted issuer's token. Set up the MCP gateway to know
  your people by that id.
- A session owned by `installation` (a scheduled or service session) sends no identity header.
  Check that your MCP gateway does not treat a missing id as an administrator or a default user.
- The value comes from the session record. Nothing the model or a manifest says changes it: the
  run token names no owner, and a manifest header of the same name is replaced.
- The MCP gateway's key can name any person. No call reads it back from a vault, and a `PUT`
  that changes its `via` must send a value too, so whoever can write a session's secrets cannot
  redirect a key they do not hold. Give it only the scopes your agents need, and rotate it like
  any other key (write it again into each session that holds it).
- Every tool argument and result passes through the MCP gateway.
- A `401` from the MCP gateway is `credential_rejected` to the model, and is not retried. So is an
  answer in which the MCP gateway reports that the server behind it answered `401`, even when the
  MCP gateway itself answers `200`. LiteLLM does this for a token the provider revoked: a
  `tools/list` with no tools and `"auth_required"` for the server in
  `_meta["litellm.ai/server_outcomes"]`, and a failed tool call whose text is `HTTPStatusError:
  Client error '401 Unauthorized'`. The server's discovery is then `failed`, so your product can
  ask the person to connect again. A server reached without `via` is never read this way.

**What is tested.** The Runtime's tests run this shape end to end against a fake MCP gateway
(`runtime/server/test/r2b-exit.test.ts`): the key and the identity header reach `via`, the header is
absent for an installation session, and tools keep the manifest's server name. The vendor recipes
below were written from each vendor's docs on 2026-10-07 and have **not** been tested. Check each
one against the vendor's current docs before you rely on it.

**Arcade** (hosted; untested). One API key, and the person's id in `Arcade-User-ID`. Arcade stores
and refreshes each person's tokens, and asks for consent with URL elicitation.

```json
{ "type": "bearer", "url": "<the server's own URL>", "value": "<Arcade API key>",
  "via": "https://api.arcade.dev/mcp/<slug>", "identity": { "header": "Arcade-User-ID" } }
```

**ToolHive vMCP** (self-hosted, Apache-2.0; untested). Holds each person's upstream OAuth and
injects it. It checks OAuth tokens at its front door, so give the Runtime a service token it
accepts. How a call names the person was not clear from its docs: check that before you add an
identity header.

```json
{ "type": "bearer", "url": "https://mcp.notion.com/mcp", "value": "<a service token ToolHive accepts>",
  "via": "https://toolhive.internal/notion/mcp" }
```

**Obot** (self-hosted, MIT; untested). Manages MCP OAuth with per-person and shared credentials,
reached with a scoped API key. As with ToolHive, check how a call names the person.

```json
{ "type": "headers", "url": "https://mcp.notion.com/mcp", "via": "https://obot.internal/mcp/notion",
  "headers": { "Authorization": "Bearer <Obot API key>" } }
```

**LiteLLM** (self-hosted, MIT; 1.106.0). Its per-server endpoint `/mcp/<server>` lists every tool
as `<server>-<tool>`, and no setting turns that off, so give the prefix. A token the provider
revoked comes back as HTTP 200 with `auth_required` in `_meta`, which the Runtime reports as
`credential_rejected` (above). Its custom auth decides which header names the person.

```json
{ "type": "headers", "url": "https://api.githubcopilot.com/mcp/", "via": "https://litellm.internal/mcp/github",
  "toolPrefix": "github-", "headers": { "Authorization": "Bearer <LiteLLM key>" },
  "identity": { "header": "<its user header>" } }
```

**Nylorun Cloud** (hosted; untested). Its MCP gateway takes a key per installation and the
identity header, and adds the person's credential from their connections. It is one gateway
among these: nothing in the open-source Runtime is specific to it.

```json
{ "type": "headers", "url": "<the server's own URL>", "via": "<the Cloud MCP gateway's URL>",
  "headers": { "x-api-key": "<installation key>" }, "identity": { "header": "<its user header>" } }
```

#### The workload token

A platform that runs Runtimes can give each installation a short-lived token and rotate it through
a file, so its gateways trust the workload instead of a stored key (#496). Vercel's OIDC token
(`VERCEL_OIDC_TOKEN_FILE`) is one. Point the Runtime at it:

| Variable | Value |
| --- | --- |
| `NYLORUN_WORKLOAD_TOKEN_FILE` | The token's file. The Runtime reads it at each use and keeps nothing, so a rotation applies to the next request with no restart. A missing, unreadable or empty file fails the request with a message naming the variable; nothing is sent without the token |
| `NYLORUN_WORKLOAD_TOKEN_ORIGINS` | The comma-separated origins the token may go to, such as `https://connections.example.com`: each `https` (`http` only to a loopback host) |

Set both on every container that makes the calls: in the local stack, the `gateway` container,
and the `runtime` container of a Runtime without the gates service. Mount the file read-only.

- **Tools.** A `workload` credential (`{ type: "workload", url, via, identity?, toolPrefix? }`)
  sends `Authorization: Bearer <token>` and, as any credential, the identity header to `via`. Its
  writer chooses `via`, so the Runtime sends the token only when `via`'s origin is in
  `NYLORUN_WORKLOAD_TOKEN_ORIGINS`, checked at each request; otherwise the server is `refused` at
  discovery. A `401` from the gateway is `credential_rejected`, with `gateway` naming its origin,
  so an expired or unrotated token shows. The gateway's report of an upstream `401` and its tool
  prefix apply as for any credential. It cannot fill a manifest's secret slot: write it to the
  session by URL.
- **The model.** `PUT /v1/tenant/model` with `{ "provider": "custom", "baseUrl": "…", "auth": { "type": "workload" } }`
  sends the token as the custom endpoint's bearer, read at each call. Only a custom endpoint takes
  it: its `baseUrl` is the operator's, so no origin list applies.

#### The Host's identity (Google)

A Runtime on Google Cloud can call Gemini on Agent Platform (Vertex AI) with its own identity, the
attached service account, instead of a stored API key.
That suits an organization whose policy forbids API keys. Lend it, as the operator, on the process
that runs the gates:

| Variable | Value |
| --- | --- |
| `NYLORUN_MODEL_HOST_IDENTITY` | The comma-separated providers whose models may use the Host's identity. Only `google-vertex` today. Unset: none, and a `host_identity` credential is refused |

`nylorun start` passes it from its shell to the `gateway` container. Then set the model, with no
key:

```sh
NYLORUN_MODEL_HOST_IDENTITY=google-vertex nylorun start
nylorun tenant models set --provider google-vertex --model gemini-4-argon \
  --host-identity --project <project id> --location global
```

That is `PUT /v1/tenant/model` with `"auth": { "type": "host_identity", "project": "…",
"location": "…" }`.

- **What it keeps.** No secret: only the project the calls go to and bill, and their location.
- **How it calls.** At each call, Google's client library finds the Host's Application Default
  Credentials: the file in `GOOGLE_APPLICATION_CREDENTIALS`, gcloud's application default
  credentials, or, on Google Cloud, the metadata server's service account. Grant that account
  `roles/aiplatform.user` in the project. It is the only credential the model gate finds outside
  the vault.
- **Who may use it.** Every Tenant on the Host. Lend it only on a Host that serves one
  organization.
- **When it's taken away.** Unset the variable and restart: each call on a stored `host_identity`
  model fails with `auth`, naming the variable.
- The token stays in the process that makes the call. It never reaches a sandbox (the sandbox's
  environment has no `NYLORUN_*` variable), the model, an event or a log, and is scrubbed from what
  a server or the provider echoes, like any credential value.

#### Gateways that mint something per person

Composio, Klavis, Smithery and Pipedream hold people's sign-ins too, but a call cannot name the
person with a header alone: each first mints something per person through its own API (a session
URL, a per-person server URL, a scoped token, or a token that expires within the hour). The
Runtime does not call those APIs. To use one, run a small proxy of your own in front of it:

- it accepts one key and the identity header from the Runtime;
- it mints, or takes from its cache, what the vendor needs for that person, and forwards the MCP
  request;
- the credential's `via` points at it, as for any gateway.

Keep the minted URLs and tokens out of logs, and out of any URL the Runtime sends (`via` takes no
query string). These were described from vendor docs on 2026-10-07 and have not been tested.

#### Servers that exchange a client id and secret

Some servers take a client id and secret that must be exchanged for a short-lived token (MongoDB
Atlas and Google service accounts, PayPal). A session's credential is a static header and the Runtime
refreshes nothing, so reach these through a gateway or a proxy that does the exchange, with a
`via` credential as above.

### Checking an agent's credentials

Before a session's first turn, ask what it would send, with a management key:

```ts
const coverage = await admin.coverage({ agent: "triage", session: "acme-1" });
for (const entry of coverage.entries) console.log(entry.status, entry.name, entry.message);
```

`POST /v1/tenant/credential-coverage` with `{ agent, session }` (Host feature
`credential-coverage`; `agent` is `name`, its latest version, or `name@n`) lists every remote MCP
server that version declares: its own and its subagents'. For each one, the
session's vault decides as a call would (the slot it names, else the same URL comparison):

| `status` | A session would |
| --- | --- |
| `covered` | Send `credential` (its session, its name and its `via`) |
| `missing` | Call an MCP server without a credential, which only a public server accepts |

`complete` is true when every entry is `covered`. Nothing reads a secret or calls a server.
Studio's session **Sandbox** tab runs this check for the session's agent version.

### Previewing a server

```sh
nylorun tenant mcp inspect https://mcp.linear.app/mcp --server linear --session acme-1
```

`nylorun tenant mcp inspect <url> --session <id>` connects with that session's credential for
the URL (its headers and `via`, never an identity header), or with none when you name no
session, lists the server's tools within 15 s, and calls none. So do
`admin.mcp.preview({ url, session })`, `POST /v1/tenant/mcp/preview` with
`{ url, session }` and **Preview tools** in Studio. It shows each tool's model name (as our harness names it for a manifest
naming the server `--server`; a custom harness names its own), its hints and the size of its
input schema, the tools renamed for the model, and the server's instructions. A server that answers `401` needs a credential: the preview says so and shows the
server's sign-in metadata (RFC 9728), so you know to add a key or reach it through a gateway. Use
it to choose which tools to enable, and whether a server is large enough to defer.

### Tools, results and errors

Set an MCP server's tools in the agent's manifest, keyed by the server's own tool names, with `"*"`
for the rest ([sdks/agents/README.md](../../sdks/agents/README.md)):

```ts
Agent({ id: "triage" }).mcp({
  github: {
    type: "streamable-http",
    url: "https://api.githubcopilot.com/mcp/",
    tools: {
      "*": { enabled: false }, // an allowlist: only the tools below
      search_issues: { enabled: true },
      create_issue: { enabled: true },
    },
  },
});
```

- **Enabled.** A disabled tool never reaches the model and is never called. A key that names no
  tool the server lists is reported in `mcp.discovered` (`unknownTools`), not refused.
- **Approval.** Not a manifest setting: the Tenant's [tool policy](#tool-policy) decides which
  calls wait for a person.
- **Deferred.** When an agent's MCP tools would take more than a tenth of the model's context
  window, our harness leaves them out of the model's tool list and gives it `tool_search` and
  `tool_call`, with a note naming each server. `deferred: true` or `false` on a tool, on `"*"` or
  on the server decides instead (a hint the session's harness follows). Our harness makes the
  choice once per session, so the tool list is the same at every step, even after the Tenant's
  model changes.
- **Names.** Our harness gives the model a tool as `server__tool`, with characters outside
  `[A-Za-z0-9_-]` replaced by `_` (a dotted `issues.create` is `github__issues_create`). The
  server is still called by its own name, and the tool policy, approvals and the tool call log
  name it by `server` and its own name.
- **Results.** Our harness stores a result past 32 KiB, and every image, audio or file part of
  one, as a record of the session (never listed), and the model gets a preview and the file's id.
  It reads on with `read_result`, 32 KiB a call. Records count toward the Tenant's file
  limits (`PUT /v1/tenant/files`). An answer past the Runtime limit `toolAnswerBytes`
  (8 MiB by default, [Runtime limits](#runtime-limits)) is not kept, and the Runtime records no
  outcome past `recordEntryBytes`.
- **Secrets.** A credential value a server echoes back is replaced with `[redacted]` before the
  model, an event or the Tool Gate's record sees it.

When a call fails, the model gets a failed tool result with a `code` and a `message` (and, for
an MCP call, `retryable`), and `tool.completed`'s `error` records the same:

| Code | When | Retryable |
| --- | --- | --- |
| `credential_rejected` | The MCP server or the MCP gateway answered `401`, or the MCP gateway reported that the server behind it did | No, and never retried: rotate the key, or have the person connect again at the MCP gateway |
| `mcp.unreachable` | The call was never sent: a refused address, DNS, a refused connection, TLS | Yes |
| `mcp.forbidden` | `403` | No |
| `mcp.error` | A JSON-RPC error, with its code in the message | No |
| `mcp.status` | Another HTTP error status | For `408`, `429`, `502`, `503` and `504` |
| `mcp.lost` | Sent, and the answer lost: the tool may have run, and the model decides whether to call it again | Yes |
| `mcp.too-large` | An answer past the Runtime limit `toolAnswerBytes` (8 MiB by default) | No |

A tool's own error result (`isError`) is `mcp.tool`. `tool_call` answers `tool.unknown` for a
name no deferred tool has, and `tool.invalid-arguments` for arguments that do not match the
tool's input schema, without running it. A `credential_rejected` error names the server, never
a value. A call of an HTTP tool, in a session pinned to a manifest version saved with one, is
`tool.unavailable`: [HTTP tools are no longer supported](#http-tools-are-no-longer-supported).

### Tool policy

Which MCP tool calls run, wait for a person, or are refused is the Tenant's tool
policy: yours to set, with a management key, for every agent and every harness at once.

<!-- doc-test: tool-policy -->
```bash
curl -X PUT "$NYLORUN_RUNTIME_URL/v1/tenant/tool-policy" \
  -H "Authorization: Bearer $NYLORUN_MANAGEMENT_KEY" -H "Content-Type: application/json" \
  -d '{"rules": [
        {"effect": "ask", "server": "github", "tool": "create_issue", "reason": "A person files issues"},
        {"effect": "deny", "server": "payments", "tool": "refund_*", "when": {"amount": {"gt": 10000}}},
        {"effect": "ask", "agent": "triage", "server": "github"}
      ]}'
```

`admin.toolPolicy.get()` and `.put({ rules })` do the same from `@nylorun/admin`. A rule matches
a call when every selector it sets matches: `tool` (the tool's own name: an MCP tool's name on
its server, such as `create_issue`; `*` matches any run of characters), `server` (an MCP
server's name), `kind` (`mcp`, or `runtime` for an operation the Runtime serves; a rule of kind
`http`, from before HTTP tools were removed, still reads and matches no call), `agent` (the agent that
calls it: its manifest's name, or a subagent's or a flow's id; the manifest's name also
matches its subagents' calls, so a rule for an agent covers the agents it uses as tools), and `when` (fields of the input by dotted path, each tested with `equals`, `in`, `gt`,
`gte`, `lt`, `lte` or `matches`). The strictest rule that matches decides, whatever their order;
a call no rule matches runs.

Name an MCP tool by `server` and `tool`, never by the name the model knows it by: a harness
chooses that name, and the policy never matches it. A `tool` with `__` in it (a model-facing
`server__tool` name) is refused with `400`. A policy stored before protocol 15 with such a rule
fails closed: every MCP tool call is denied with a reason naming the rule, and
`GET /v1/tenant/tool-policy` answers `409 request_rejected`, until you `PUT` the policy again
with `{"server": "github", "tool": "create_issue"}` in place of `{"tool": "github__create_issue"}`.

- **`deny`**: the call is never sent; the model gets `tool.denied`, with the rule's `reason`.
- **`ask`**: the turn pauses with the call's tool (an MCP call's `server` and `tool`, shown as
  `server / tool`), input and reason (`turn.paused`, and `GET /v1/sessions/{id}/calls/tool`
  shows it `held`). An `approve` command on the session sends
  that exact call; a refusal fails it to the model as `tool.denied`, unsent. Nothing holds a
  process while it waits: an approval can come a day later, or after a Runtime restart. Studio
  shows an approval card on the session.
- **`allow`**: the call runs.

The Runtime decides as it journals the call, before anything is sent, and the gateway runs only
a call the journal holds running, so no harness can skip the policy. A policy that cannot be read
refuses every call. Sandbox tools never cross the gateway: control their network side with the
runtime section's egress rules. A manifest no longer sets `approval`; a session pinned to one saved
with `approval: "always"` keeps it as an ask.

## Credentials for skills

A skill that runs a CLI (`gh`, `glab`, `aws`, `curl`) on a pod sandbox authenticates with
a credential whose value never enters the sandbox. Two more secret types live in the same
session vault as MCP credentials; for both, the secret's name is the variable's name
(`PUT /v1/sessions/{id}/secrets/GH_TOKEN`), and a skill names the ones it reads in its `secrets`
(in an agent folder, `AGENT.md`'s skills block: `skills: { github-issues: { secrets: [GH_TOKEN] } }`;
`secrets: [GH_TOKEN]` in a `SKILL.md`'s frontmatter is deprecated, still read with a warning, and
`nylorun migrate folder` moves it), which must be slots of these types in the manifest's runtime
section:

- **`environment_secret`** `{ type, value, allowedHosts, inject? }`: every command sees
  `$<name>` set to `nylorun_managed`, a fixed sentinel. When a command sends HTTPS to one of
  `allowedHosts` (exact host names, port 443), egress-gate sets the credential's header on each
  request: `inject.header` (default `Authorization`) with `inject.format` (default
  `Bearer {value}`; `{base64:…}` encodes a part, so `Basic {base64:x-access-token:{value}}`
  works). The value is read from the vault on every request, so a new value applies to the next
  one.
- **`environment_variable`** `{ type, value }`: a plain variable every command sees, such as a
  region or an organization name. Its value is not listed, but every command in the sandbox can
  read it.

```bash
# The slot GH_TOKEN of the agent's runtime section: { "type": "environment_secret", "allowedHosts": ["api.github.com", "github.com"] }
curl -X PUT "$RUNTIME/v1/sessions/alice-web/secrets/GH_TOKEN" \
  -H "Authorization: Bearer $NYLORUN_SERVER_KEY" -H "Nylorun-Protocol: 21" \
  -H "Content-Type: application/json" \
  -d '{"value":"ghp_…"}'
```

How it works: pods trust one installation egress CA (keys holds its key; the join answer
carries its certificate and the engine points `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`,
`REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO` and `AWS_CA_BUNDLE` at a bundle of the
public roots plus that CA). For a bound host, egress-gate terminates TLS 1.3 with a short-lived
P-384 leaf for that host ([Algorithms and TLS](./cryptography.md)), sets the header and forwards the request over verified TLS to the address it
checked. Every other host stays an opaque tunnel. A CLI that pins certificates or ignores those
variables cannot use this path; HTTP/2-only and WebSocket endpoints are not served on it.

A second `environment_secret` bound to a host another one already has is refused at the write
with `409 credential_conflict`. The session and the subagents on its sandbox get its secrets, so
write a person's own token only into their own sessions. A refused release is a `502` to the CLI and
an `egress_credential_refused` line in the gateway's log, never a session event. Write, replace
and delete them in Studio (type **Secret** or **Variable**), with
`client.secrets` in `@nylorun/agents`, or on the Runtime API.

### An outside credential provider

A platform that keeps people's keys itself, outside the Runtime, can hand them to egress-gate
instead of writing them into sessions' vaults (Host feature `credential-provider`). The Host's
operator names it on `nylorun start`:

| Setting | What it sets |
| --- | --- |
| `NYLORUN_CREDENTIAL_PROVIDER_URL` | The provider's base URL, `http` or `https`, such as `http://172.17.0.1:18793/edge/provider` |
| `NYLORUN_CREDENTIAL_PROVIDER_TOKEN` | The bearer the provider accepts: at least 16 printable characters |

`nylorun start` passes both from its shell to the `gateway` container (egress-gate) and the
`runtime` container (each segment's variables). For the pod sandbox of a session opened acting for a
person (its `owner`, that person's subject), the Runtime then calls, each with `Authorization: Bearer <token>`:

| Call | Body | Answer |
| --- | --- | --- |
| `POST <url>/v1/hosts` | `{ "agentId", "owner" }` | `{ "hosts": [...] }`: the hosts the owner's keys are bound to, each an exact host name or a `*.<suffix>` pattern such as `*.googleapis.com`, or `{ "host", "header" }` naming the header the key goes in (`Authorization` when not named) |
| `POST <url>/v1/environment` | `{ "agentId", "owner" }` | `{ "variables": [...] }`: the variables each command sees, each a name (set to `nylorun_managed`), `{ "name", "standIn" }` (set to that stand-in) or `{ "name", "value" }` (set to that plain value) |
| `ANY <url>/v1/forward/<path and query>` | One request of the sandbox's | The upstream's answer, streamed (agent-sandbox only; retires with egress-gate) |
| `POST <url>/v1/fetch` | `{ "agentId", "owner", "host" }` | `{ "value" }`: the whole header value of the owner's key for the host, `404` when there is none. Asked only by the keys provider beside Agent Substrate's egress, after the Runtime allowed the request; never by the Runtime |

A host the provider lists passes the sandbox's allowlist on port 443, inside the Tenant's egress
ceiling (`limits.network` of `environments.config`, when the Tenant sets one). egress-gate
terminates TLS for it as for a bound secret and sends each request to the forward route with the
sandbox's own headers, its `Authorization` or inject header included (the provider replaces it),
less `host` and any `nylorun-provider-*`, plus `nylorun-provider-host` (the host),
`nylorun-provider-agent`, `nylorun-provider-owner` and `nylorun-provider-token` (the provider's
token, kept apart from the sandbox's own `Authorization`). The provider sends it on to
`https://<host>/<path>`. The Runtime never sees a value. A secret of the session's vault bound to the
same host wins, and a vault variable of the same name stays. Answers are kept per sandbox for
`credentialProvider.cacheMs`. A sandbox with no owner (an application's session) is never asked
about. A provider that fails
answers nothing, so its hosts are refused as before (`host_not_allowed`), logged once as
`credential_provider_failed`.

On Agent Substrate (preview) no proxy is involved: each host the provider lists becomes an `https`
rule in the actor's egress policy, Substrate's egress asks the keys provider for each request's
header, the Tenant's egress-gate decides (`POST /nylorun/v1/egress/decide`, which allows the owner's
host with no value), and the keys provider calls `/v1/fetch`. The source must be reachable from
the cluster and its token is kept in the keys provider's Secret in `ate-system`. With the Helm
chart, set `keysProvider.outside.url` to the source and `keysProvider.outside.tokenSecret` to the
Secret in the release's namespace that holds its token; without them every person's key is
refused at the egress.

A `*.<suffix>` host matches as one in `network.allow` does: `*.googleapis.com` holds
`run.googleapis.com` and `a.b.googleapis.com`, never `googleapis.com` itself, and the forward
route's `nylorun-provider-host` is the host the sandbox addressed, never the pattern. An IP literal
or a malformed entry is dropped. A variable's `standIn` or `value` is 1 to 1,024 printable
characters with no control character or line break; an entry with anything else, or a name a shell
can't set, is dropped, and the first entry for a name wins. A `value` is set as it is, for a
setting beside a key (a team or a site), never a secret: the sandbox sees it. A names-only answer
from an older provider still works.

#### A session's credentials

With `NYLORUN_CREDENTIAL_PROVIDER_SESSIONS=on` as well (Host feature `session-credentials`), the
Runtime also asks the provider for each session's own credentials: its MCP servers' headers, its
model key, and the variables its shell's CLIs read. `nylorun start` passes the setting to the
`gateway` and `runtime` containers; with the Helm chart, set it in `extraEnv`. It needs the URL and
the token, or the Host refuses to start. Each call is a `POST` with `Authorization: Bearer <token>`
and has `credentialProvider.timeoutMs` to answer:

| Call | Body | Answer |
| --- | --- | --- |
| `POST <url>/v1/session/variables` | `{ "tenantId", "sessionId", "agent"? }` | `{ "variables": [{ "name", "hosts", "header"? }], "unavailable"?: [{ "name", "hosts", "header"?, "reason", "vault"? }] }`: each variable the session's commands see, the hosts its value may go to (exact names or `*.<suffix>` patterns) and the header it goes in (`Authorization` when not named). `unavailable` lists the variables the session's sandbox can't use: `reason` `none` when an org vault holds one but none the session attaches, or `needs_value` or `needs_sign_in` with the `vault`, the first attached vault holding it, which has no value. A name is in one list only. Names, hosts and header only, never a value |
| `POST <url>/v1/session/credential` | `{ "tenantId", "sessionId", "agent"?, "target" }` | For `{ "kind": "mcp", "url" }`, `{ "headers": { ... } }`; for `{ "kind": "model", "provider" }`, `{ "apiKey" }`; for `{ "kind": "variable", "name", "host", "header"? }`, `{ "value" }`, the whole header value (`header`, when sent, is the request header the command put the stand-in in, not the variable's own: answer `Bearer <value>` for `authorization` and the bare value for any other). Each may add `"expiresAt"`, an ISO time. `404 { "code": "not_found", "reason"?, "vault"? }` when there is none: `reason` is `none`, `needs_sign_in` or `needs_value`, and `vault` names the vault whose credential is not ready |

- **The agent.** `agent` is `{ "name", "version" }`, the agent manifest the session pinned, sent
  when the Host can read it. A provider can use it to answer with the agent's own credentials for a
  session it never saw opened, such as one an agent's A2A, MCP or AG-UI endpoint started. A
  provider that doesn't need it ignores it.
- **MCP servers.** A remote MCP server that no secret of the session's vault matches by URL is
  asked about with `{ "kind": "mcp", "url" }`, and its requests carry the headers. With none, the
  server is called without a credential, and its `401` is a tool error naming the server and, in
  `error.credential`, the server's URL without its query string or fragment, that none was sent, and the provider's `reason` and `vault`.
  A `401` at discovery names the same `credential` in the server's `mcp.discovered` entry.
- **The shell.** Each variable is set to the stand-in `nylorun_managed` in the session's commands.
  Its hosts pass the sandbox's allowlist on port 443, inside the Tenant's egress ceiling, and
  egress-gate terminates TLS for them as for a bound secret: a request to one of them gets the
  variable's header with the value `{ "kind": "variable" }` answers. A variable with no hosts is
  never sent anywhere. When several sessions run on a sandbox at once (a session and its
  subagents), the first (by id) whose variable lists the host is asked.
- **Unavailable variables.** Each variable in `unavailable` is set to the same stand-in, so a
  script runs as if it were there. When no session's variable may be set on a host but an
  unavailable one's hosts hold it, egress-gate terminates TLS for the host on 443 to read each
  request's header. A request whose variable's header (`Authorization` when not named) contains
  `nylorun_managed` is refused: a `502` whose body names the variable and says no vault of the
  session's sandbox has a value for it, `egress_credential_refused` with
  `credential_unavailable` in the gateway's log, and a
  [`credential.missing`](../run/events.md#egress-payloads) event with the `reason` and `vault`.
  An unavailable variable never makes a host reachable: a request that doesn't send the stand-in,
  such as a public one, goes on as it was sent only when the host is allowed otherwise
  (`network.allow`, the Agent owner's provider hosts, or a variable the session may use), and is
  otherwise refused as a host outside `network.allow` is, `403` with the same body, with no event.
  A provider
  that sends no `unavailable` (one older than this) changes nothing. Entries are read as
  `variables`' are; one with another `reason`, or a name `variables` holds, is dropped, and a
  `vault` that is not a short name is left out.
- **The model.** `PUT /v1/tenant/model` with `auth: { "type": "provider" }` (only on a Host with
  the feature, else `400`) keeps no key: each model call asks for `{ "kind": "model", "provider" }`
  for the session it belongs to. A provider test (`POST /v1/tenant/providers/{provider}/test`) is `409`, since there
  is no session to ask for.
- **Precedence.** A secret of the session's own vault, matched by URL or bound to the host, wins
  over the provider, and the provider is never asked.
- **Refusals.** Any other answer, a malformed one, or none within the timeout refuses the request
  with `credential_unavailable`: an MCP call fails with it, a model call fails as `auth` with a
  message that starts `credential_unavailable:` (retryable), and a shell request is a `502` with
  `egress_credential_refused` in the gateway's log. A model or variable credential the provider
  doesn't have (`404`) is refused the same way, not retryable for the model; a variable's is also
  a [`credential.missing`](../run/events.md#egress-payloads) event on the session, once per turn,
  variable and host, with the provider's `reason` and `vault`, as is a request that sends an
  unavailable variable's stand-in.
- **Cache.** Answers are kept in memory, per process, by tenant, session and target, for
  `credentialProvider.sessionCacheMs` or until `expiresAt` when that comes first; never after.
  Concurrent asks for the same one share a request, a failure is kept `credentialProvider.retryMs`,
  and at most `credentialProvider.cacheEntries` are kept. A `401` or `403` from an MCP server or a
  model provider on a credential the provider gave drops it, asks again and retries once.

Every model call, and every request that carries a credential (an MCP server's, or one egress-gate
set on a sandbox's request), is an [`egress.request`](../run/events.md#egress-payloads) event on the
session's record: the host, the method, the status, how long it took, where the credential came
from (`session`, `provider`, or `workspace` before protocol 21, and its name) and the TLS version, key exchange group and cipher,
never a value, a path or a body. A credentialed request whose key exchange is not post-quantum
(an ML-KEM group such as `X25519MLKEM768`) logs `egress.classical_key_exchange` once per host and
group.

When the provider's certificate is signed by a private CA, give the runtime and gateway containers
that CA with `NODE_EXTRA_CA_CERTS` (a PEM file mounted into both). With the Helm chart, set
`extraCaCerts` to the PEM (`--set-file extraCaCerts=ca.pem`): the chart keeps it in a ConfigMap,
mounts it read-only into the runtime and the gateway and sets `NODE_EXTRA_CA_CERTS`.

## The harness: agent turns, MCP servers and sandboxes

The `harness` container runs the Runtime image a third time, as `--service
harness`. It runs every agent turn's engine and the session's sandbox
(`bash`, `read`, `write` and the other sandbox tools), apart from
the runtime container, which keeps the Tenant's state and schedules the turns.
The runtime container runs no turn, no MCP server and no sandbox command.

- It connects to the runtime's Harness API (`ws://runtime:4200/nylorun/harness/v1`)
  with the harness token, `NYLORUN_HARNESS_TOKEN` from `docker/.env`, which
  `nylorun start` generates once and keeps. Only the runtime (which checks it)
  and the harness hold it; the Runtime API, the Management API and the gateway
  refuse it. The harness holds no other credential: no database, no Restate, no vault
  key, no gates token. Its model and remote MCP calls go to the gateway with the
  run token of the turn they belong to.
- It mounts only the Tenant directory's `sandboxes/` (the sandboxes' files) under
  `/harness`. It publishes no port and is healthy once it is
  connected (`nylorun status` shows `Harness  running, healthy, remote, 1
  connected`; `nylorun local logs harness` shows its log).
- If the harness container is killed mid model call, the gateway keeps the call
  and the restarted harness picks up its answer. A sandbox command in flight is
  lost with the container: it fails to the model as `tool.interrupted`, and
  nothing runs it twice. If the runtime restarts, the harness connects again and
  the turn finishes.
- **Rollback.** Set `NYLORUN_HARNESS=in-process` in `docker/.env` and run
  `nylorun start`: the runtime container runs turns, MCP servers and sandboxes
  itself again, and the harness container is removed. `NYLORUN_HARNESS=remote`
  (the default) brings it back; the setting is kept across starts.
- **Your own harness.** An agent manifest's `harness.id` names the harness that runs its
  sessions' turns (`nylorun` when unset). A harness of your own runs as a pod's `image`: a
  manifest that names one needs `runtime.kind` `pod` with an `image`, or its save is
  `422 manifest_inconsistent`. A session pins its version, and with it its harness, when it
  opens: to run another harness, publish a version that names it and open new sessions on it, or move a session to it.
  Subagents running at once on one sandbox need the same harness
  (`409 sandbox_mismatch`). See [Harness API](../reference/harness-api.md).

## Networks and Restate's UI

A local Tenant has three Compose networks:

| Network | Members | Purpose |
| --- | --- | --- |
| `<project>-store` (internal: no egress) | postgres, s2-lite, restate, rustfs, runtime, gateway | The stores and Restate, reached only by the runtime and the gateway |
| `<project>-harness` | harness, runtime, gateway | The harness reaches the Harness API and the gateway, nothing else; it keeps egress for `bash` |
| `<project>` (default) | runtime, gateway, studio, sandboxes | Egress and the published ports |

Restate's admin API and UI (port 9070) have no authentication, so they are not
published. `nylorun start --restate-ui` (or `NYLORUN_RESTATE_UI=1 nylorun
start`) publishes them for that start on `127.0.0.1:<NYLORUN_RESTATE_PORT>` and
prints the URL; the next start without the flag closes them again.

## Container images

Each release publishes the Runtime and Studio as multi-arch images
(`linux/amd64`, `linux/arm64`), tagged with the package version:

| Image | Built from |
| --- | --- |
| `ghcr.io/nylorun/runtime:<runtime version>` | `runtime/Dockerfile` (the `runtime`, `gateway` and `harness` containers) |
| `ghcr.io/nylorun/studio:<studio version>` | `studio/Dockerfile` |

`nylorun start` runs the versions its release pins (`cli/nylorun/package.json`
`nylorun.runtime` and `nylorun.studio`) beside the official Postgres, Restate,
s2-lite and RustFS images. `NYLORUN_RUNTIME_IMAGE` and `NYLORUN_STUDIO_IMAGE` replace
the pinned images, for example with a local build. Tags are never moved, and
there is no `latest` tag. Studio is not published to npm; it ships only as its
image.

Remote ingress, TLS, server deployment of these images (Compose on a server,
Helm), replicas, backups/migrations, crash recovery
qualification, and deployment automation are deferred. Local build and smoke
results do not establish those deployment guarantees.
