---
"@nylorun/core": minor
"@nylorun/runtime": minor
---

A shell credential follows the client's header. When a sandbox command sends a secret's stand-in `nylorun_managed` in another header than the one the secret names, such as Google's `x-goog-api-key`, Anthropic's `x-api-key` or Azure's `api-key`, the egress sets that header instead, with the bare value (`Bearer {value}` in `Authorization`). egress-gate finds the stand-in in any header; on Agent Substrate each keyed host's rule fills the secret's own header and `Authorization`, `x-api-key`, `x-goog-api-key` and `api-key`, and the keys provider names the header to the decide route (`ate-secret://…/<host>/<header>`, body `header`). The credential provider's `session/credential` variable target gains an optional `header`, for which the provider makes the value. `keyHeadersFor`, `injectValueFor` and `KEY_HEADERS` are in `@nylorun/core/contracts`.

New session event `credential.used` (`runtime`, egress-gate): on Agent Substrate, where the Runtime can't see the request, a released value is recorded with the variable, host, header and source, once per turn, variable, host and header. `egress.request`'s `credential` gains `header`.
