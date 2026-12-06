---
"@nylorun/runtime": minor
---

**ES384 and RS384 signatures, a P-384 egress CA and a post-quantum TLS profile.**

- The Tenant's signing keys (capability links, run, host and egress tokens, the JWKS) are ES384 (P-384). A Tenant whose keys are ES256 moves when it opens, or at its next signing: its unused ES256 standby is revoked, a new ES384 key becomes current, and the ES256 key verifies what it signed as `previous` until the next rotation. A `previous` key that may still verify live tokens holds the move, as a rotation would. The move records `signing_key.rotated` from `runtime`. Each token is verified with its own key's algorithm. Migration `0059` allows `ES384` and `ES256` in `signing_keys.alg`.
- Computer tickets follow the key's type: an RSA key (at least 3072 bits) signs RS384, and an Ed25519 key signs EdDSA. The Helm chart makes an RSA-4096 key for a new release. A release that kept an Ed25519 key keeps it, and its tickets stay EdDSA. The sandboxes service and the computer agent check RS384 too.
- The egress CA and its leaves are ECDSA P-384 with ecdsa-with-SHA384. A stored P-256 CA is replaced on its first load, and pods trust the new one from their next join or host-token renewal. egress-gate terminates TLS 1.3 only.
- The TLS profile is the Host tuning's `tls.profile`, default `cnsa`. Every process applies it at start: the runtime, gateway and harness containers, a pod's engine and `nylorun-operate`. It sets key exchange to `SecP384r1MLKEM1024`, `X25519MLKEM768` and P-384, TLS 1.2 at least, and the suites to `TLS_AES_256_GCM_SHA384` and the ECDHE AES-256-GCM-SHA384 TLS 1.2 suites. `default` keeps Node's defaults for a server that offers none of those. A pod's engine gets the `tls` group with `harness` and `engine`.
- The sandboxes service is on the same groups and TLS 1.2 suites, and the local sandboxes' edge CA is P-384.
- The runtime image runs Node 24.22.3.
