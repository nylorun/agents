---
"@nylorun/runtime": minor
"@nylorun/core": minor
"nylorun": minor
---

A Host can fetch a session's own credentials from its outside credential provider. With
`NYLORUN_CREDENTIAL_PROVIDER_SESSIONS=on` beside the provider's URL and token (Host feature
`session-credentials`; `nylorun start` passes it to the gateway and runtime containers), the
Runtime asks `POST <url>/v1/session/variables` and `POST <url>/v1/session/credential` per
session: an MCP server no secret of the workspace matches gets the provider's headers, the
session's shell variables are set to `nylorun_managed` and released by egress-gate only to the
hosts the provider names, and `PUT /v1/tenant/model` accepts `auth: { type: "provider" }`, whose
key is asked for per call. The workspace's own secrets still win. Answers are cached in memory
for at most `credentialProvider.sessionCacheMs` (30 s) or until their `expiresAt`, concurrent
asks share one request, and a failure refuses the request with `credential_unavailable`. A `401`
or `403` on a credential from the provider asks again and retries once, for MCP servers and
model calls.

Each model call, and each request that carries a credential, is a new `egress.request` session
event with its host, method, status, duration, the credential's source and name, and the TLS
version, key exchange group and cipher; a credentialed request whose key exchange is not
post-quantum logs `egress.classical_key_exchange` once per host and group.

The Helm chart takes `extraCaCerts`: PEM certificates the runtime and gateway trust beside the
public roots (`NODE_EXTRA_CA_CERTS`), such as a private CA that signs the credential provider's
certificate.
