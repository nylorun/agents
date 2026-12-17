# Algorithms and TLS

Which algorithms the Runtime signs and certifies with, the TLS its processes speak, and what an
upgrade from a release before them changes. Each choice follows the NSA's CNSA suites where
clients and servers allow it today.

| What | Algorithm | Made by |
| --- | --- | --- |
| The Tenant's signing keys: capability links, run, host and egress tokens, the JWKS | ES384 (ECDSA P-384, SHA-384) | The keys service, per Tenant |
| Computer tickets, which core signs and the sandboxes service and each computer check | RS384 (RSA-4096, PKCS #1 v1.5, SHA-384) | The Helm chart's Secret, `ticketKey` |
| The egress CA and the leaves egress-gate presents for a bound host | ECDSA P-384, ecdsa-with-SHA384 | The keys service, per Tenant |
| The local sandboxes' edge CA and certificate (`nylorun local sandbox enable`) | ECDSA P-384, ecdsa-with-SHA384 | The sandboxes service |
| TLS of every Runtime process | The `cnsa` profile (below) | Host tuning `tls.profile` |
| TLS of requests to developer URLs: webhooks, A2A push, remote MCP servers, fetched files | The `compatible` profile (below) | Host tuning `tls.outboundProfile` |

## Signing keys

New signing keys are ES384, and `GET /v1/access/jwks` lists each key with its own `alg` and
`crv`. A verifier of the Runtime's tokens takes the algorithm from the key, so it must accept
ES384 (and ES256, for keys made before).

A Tenant whose keys are ES256 moves to ES384 when it opens, or at its next signing if that
fails: its ES256 standby key, which never signed, is revoked; a rotation makes a new ES384 key
current; and the ES256 key stays `previous`, verifying the tokens it signed until the next
rotation revokes it. If a `previous` key may still verify live tokens (it was retired less than
`keys.tokenTtlMaxSeconds` plus `tenant.signingKeyRotationGraceMs` ago), the move waits for it,
as a rotation does. It records `signing_key.rotated` with `source: "runtime"`.

## Computer tickets

The algorithm follows the ticket key in the Secret: an RSA key (at least 3072 bits) signs RS384,
an Ed25519 key EdDSA. The chart makes an RSA-4096 key for a new release. A release that made an
Ed25519 key before keeps it, and its tickets stay EdDSA: the chart never replaces a key it kept.

## The egress CA

The egress CA and every leaf egress-gate makes are P-384, signed with ecdsa-with-SHA384. A
Tenant's P-256 CA, made by a release before, is replaced with a P-384 one the first time the
keys service loads it. A pod's engine trusts the new CA from its next join or host-token renewal
(`keys.hostTokenTtlSeconds`, 15 minutes), which carry the CA: until then a credential request
from that pod fails its TLS check. A command that read the trust bundle before keeps the old CA
until it starts again.

egress-gate terminates the hop to the sandbox with TLS 1.3 only.

## The TLS profile

Every Runtime process (the runtime, gateway and harness containers, a pod's engine and
`nylorun-operate`) sets Node's TLS defaults when it starts, so every client and server without
TLS settings of its own takes them: model providers, Postgres, the object store, OTLP, and the
ports the Runtime serves itself. Requests to URLs a developer chose take their own profile
([below](#requests-to-developer-urls)).

| Setting | `cnsa` (the default) |
| --- | --- |
| Key exchange, in order | `SecP384r1MLKEM1024` (P-384 with ML-KEM-1024), `X25519MLKEM768`, `P-384` |
| Versions | TLS 1.2 and 1.3 |
| TLS 1.3 suite | `TLS_AES_256_GCM_SHA384` |
| TLS 1.2 suites | `ECDHE-ECDSA-AES256-GCM-SHA384`, `ECDHE-RSA-AES256-GCM-SHA384` |

A server with a post-quantum group gets a hybrid key exchange; one without gets P-384. A server
that offers neither P-384 nor a post-quantum group, or only AES-128 suites, can't be reached:
the connection fails its handshake. Postgres is the likely one. Before Postgres 18 its server
offers only `ssl_ecdh_curve` (`prime256v1` by default), and from 18 `ssl_groups`
(`X25519:prime256v1`). Add `secp384r1` (or `X25519MLKEM768` on a Postgres built with OpenSSL
3.5) to that setting, or keep Node's defaults.

To keep Node's own defaults, set the Host tuning's `tls.profile` to `default` on every container,
in [`NYLORUN_TUNING`](./docker-compose.md#host-tuning) (`extraEnv` in the
[Helm chart](../../charts/nylorun-runtime/README.md)). Core hands it to each pod's engine:

```sh
NYLORUN_TUNING='{"tls":{"profile":"default"}}' nylorun start
```

## Requests to developer URLs

Agent webhooks, A2A push, remote MCP servers and files fetched from a URL go to hosts a developer
chose, and many of those offer only X25519 or P-256 key exchange (AWS load balancers do, for
example). These requests take the Host tuning's `tls.outboundProfile`, whatever `tls.profile` is:

| Setting | `compatible` (the default) |
| --- | --- |
| Key exchange, in order | `SecP384r1MLKEM1024`, `X25519MLKEM768`, `P-384`, then `X25519`, `P-256` |
| Versions | TLS 1.2 and 1.3 |
| TLS 1.3 suites | `TLS_AES_256_GCM_SHA384`, `TLS_CHACHA20_POLY1305_SHA256`, `TLS_AES_128_GCM_SHA256` |
| TLS 1.2 suites | ECDHE with AES-GCM or ChaCha20-Poly1305 only |

A host that offers a post-quantum group or P-384 still gets it. `cnsa` holds these requests to
the `cnsa` profile too: a webhook receiver without its groups then fails every attempt with
`errorCode: "tls_handshake"`.

```sh
NYLORUN_TUNING='{"tls":{"outboundProfile":"cnsa"}}' nylorun start
```

The sandboxes service (Go) prefers the same groups and the same TLS 1.2 suites on its own
endpoints and clients. Go chooses among TLS 1.3 suites itself, and picks `X25519MLKEM768` when
both ends offer it. Its settings have no switch.

The images run Node 24.22.3, whose OpenSSL has these groups.
