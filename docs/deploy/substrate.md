# Agent Substrate

Run a local Tenant's sandboxes as Agent Substrate actors (preview).

> [!WARNING]
> **Preview**
>
> Sandboxes on Agent Substrate are a preview for a local Tenant. Sandboxes run on agent-sandbox
> by default ([Kubernetes](kubernetes.md)), and nothing changes for a Tenant that does not pass
> `--backend substrate`. The Runtime's [Helm chart](kubernetes.md#the-helm-chart) always runs on
> Agent Substrate.

```sh
npx nylorun local sandbox enable --context <ctx> --backend substrate
npx nylorun local sandbox status
```

`--backend substrate` runs each session's sandbox as an
[Agent Substrate](https://github.com/agent-substrate/substrate) v1.0 actor instead of an
agent-sandbox Sandbox. An actor suspends to a snapshot of its memory and resumes where it
stopped, which suits sessions that are short and mostly asleep. Agents, sessions, sandboxes, and
the APIs are the same on either backend: see [Sandboxes](../run/sandboxes.md).

## Requirements

- Kubernetes 1.37 with Agent Substrate v1.0 installed: its `ate-system` namespace and its `api`
  Service. A kind cluster on Docker Desktop, made with Substrate's own kind script, works.
  `enable` refuses a context without Substrate.
- Pods that reach the Docker host. `enable` looks up `host.docker.internal` from a pod and
  refuses the context when it finds no address: pass `--host-address` with the Docker host's
  address as pods reach it (`172.17.0.1` for kind on Linux).

## What `enable` does

It touches only the context you name:

- It creates the namespace `nylorun-sbx-<tenant>` and a ServiceAccount allowed only what the
  sandboxes service uses: its state ConfigMaps, a token for itself, a port-forward to
  Substrate's API, Substrate's trust bundles, and watching worker pods so it can suspend actors
  on a node that is draining.
- It adds a `hosts` entry to CoreDNS, so that actors resolve the Tenant's edge,
  `nylorun-sbx-<tenant>.edge.nylorun.internal`, to the Docker host. When it cannot, it warns: add
  that name to the cluster's DNS yourself.
- The edge is a TLS front in the `sandboxes` container, through which actors reach the Harness
  API and the gates. It is published on host ports 8793 (Harness API), 8794 (gates), and 8795
  (keys) by default. Its certificate is made for the edge's name, and each actor is given its CA.
- As one of Substrate's owners, with a 10-minute token for `ate-system/ate-client` that it
  deletes after use, it makes the Tenant's atespace, with the sandboxes service as its editor.
- It deploys the keys provider, `nylorun-keys-provider` in `ate-system`, which Substrate's egress
  asks for a [shell credential's](../run/credentials.md#shell-credentials) header. See
  [Network](#network).

`--tenant`, `--host-address`, and `--bind-address` work as they do for agent-sandbox.
`npx nylorun local sandbox status` names the backend, the atespace, the edge, and whether keys are
on. `npx nylorun local sandbox disable` works as it does for agent-sandbox; the atespace stays
until you delete it with Substrate's tools.

## Check the backend

```sh
npx nylorun doctor sandbox
```

Its `pods` line names the backend, the context, the namespace, and whether the sandboxes service
is ready. The Management API answers the same in `cluster`: `backend` is `agent-sandbox` or
`substrate`, and on Agent Substrate `atespace` names the Tenant's atespace.

<!-- doc-test: typescript -->

```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();
const { cluster } = await admin.settings.sandbox.get();
console.log(cluster?.backend, cluster?.atespace); // "substrate" "nylorun-sbx-<tenant>"
```

In Studio, the Tenant page's **Compute** tab shows it. See
[Get the Tenant's sandbox backend](../reference/management-api.md#get-the-tenants-sandbox-backend-and-agent-compute-settings).

## Network

Each agent's `network.allowedHosts`, exact names and `*.example.com` patterns, becomes its
actors' egress policy: only the edge and the allowed hosts resolve and connect, each host on
ports 443 and 80.

Shell credentials need Substrate's egress to ask the keys provider. Substrate learns it at its
own install, with
`--credential-provider='[{"name":"keys.nylorun.dev","address":"nylorun-keys-provider.ate-system.svc:50051"}]'`;
`enable` checks that and never changes Substrate's install. Without it, `enable` says keys are
off, and a keyed host gets the secret's stand-in, not its value.

The keyed hosts are read each time a sandbox starts, resumes or resets, and checked again at
each turn start on a running one: the hosts of its session's secrets, those the outside
credential source lists for the agent's owner and, with a credential provider for sessions, the
exact hosts of the variables its sessions see (a `*.example.com` host can't be keyed one by one).
A host that only a variable the session can't use lists is keyed too, whatever the network
allows: a request that sends a key header there is refused with `403` (the keys provider is
refused, since Substrate's egress shows it no request) and the session gets a
[`credential.missing`](../run/events.md#egress-payloads) event naming the variable; a request
without a key header passes untouched. When a turn starts and the keyed hosts differ from what the
sandbox has (a vault given to the session, a credential added or its hosts edited), the Runtime
asks the sandboxes service for a keys-only apply: the actor's egress policy is replaced and the
sandbox runs on. Substrate's egress reads the new policy for new connections within its policy
cache (`--egress-policy-cache-ttl`, 10 s by default).

A keyed host's rule fills the secret's own header and the common key headers (`Authorization`,
`x-api-key`, `x-goog-api-key`, `api-key`), whichever the request carries; the keys provider
names the header to the Runtime, which makes the value for it and records a
[`credential.used`](../run/events.md#egress-payloads) event. A host several variables name fills
each one's own header too (at most 16 headers), and the Runtime takes the variable whose own
header the request carried, then one whose common key header it is: every stand-in is the same,
so the header is what tells two variables on one host apart.

## Wakes and suspends

A sandbox that is idle for its idle time (the Tenant's `limits.idle`, or the agent version's
`runtime.lifecycle.idle`; see [Sandbox settings](../run/limits.md#sandbox-settings)) suspends:
the actor's memory snapshot is in durable storage before the suspend returns. The next turn
resumes it where it stopped. A short idle time such as `60s` suits Agent Substrate, whose actors
wake in about a second.

- **One resume per wake.** A resume is one call to Substrate that may take up to 5 minutes, the
  Runtime's ready deadline, so a sandbox's first start on a node that lacks its image can pull
  the image. It is tried again only while Substrate is busy, and stops as soon as a later request
  replaces it.
- **A wake during a suspend** waits for the suspend to finish.
- **The engine rejoins at once.** After a restore, a sandbox's engine notices the jump in the
  clock, drops the connection attempt the snapshot caught in flight, and dials again without a
  pause (`harness_clock_jumped` in its log).
- **No DNS lookup of the edge.** At a fresh start, the sandboxes service pins the edge's name in
  the actor's `/etc/hosts` when the image lets the engine's user write it. Substrate keeps that
  entry across restores, so a wake makes no lookup. On an image where the file is not writable,
  the actor resolves the edge through the cluster's DNS.

Each suspend is a `sandbox.suspended` event (`reason` `idle`, `stop`, or `drain`), and each
resume a `sandbox.resumed` event, on the sandbox's stream. The sandboxes service logs each
resume as `substrate resumed`, with its time in `ms`:

```sh
npx nylorun local logs sandboxes
```

## Crashes

An actor that crashes loses what was written in the sandbox since its last suspend.

- A running sandbox whose actor crashed is `failed` at once, with a `sandbox.failed` event on
  the sandbox's stream. A crash that an idle suspend finds is recorded the same way.
- The event's reason gives Substrate's crash message and says what was lost:
  `Crashed: <message>. What the Agent wrote since its last suspend is lost; its next turn starts it from that suspend.`
- The next turn reverts the actor to its last suspend, once, and resumes it. A wake that finds
  the actor crashed, or that crashes it, does the same.

```sh
npx nylorun sessions sandbox events <session> --types sandbox.failed
```

From code, `client.sandboxes.events(sessionId, { types: ["sandbox.failed"] })`. See
[Sandboxes](../run/sandboxes.md#events).

## Next step

- [Kubernetes](kubernetes.md): Sandboxes on a cluster, the Helm chart, and harness placement.
- [Sandboxes](../run/sandboxes.md): Where sessions run, and their events.
