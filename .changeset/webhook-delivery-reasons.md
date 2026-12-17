---
"@nylorun/runtime": minor
---

Requests to developer URLs (agent webhooks, A2A push, remote MCP servers, fetched files) use the
`compatible` TLS profile (Host tuning `tls.outboundProfile`): the `cnsa` groups first, then X25519
and P-256, so receivers such as AWS load balancers are reached. `cnsa` keeps the strict profile.
A webhook delivery's log now says why an attempt failed (`errorCode`, a one-line `lastError`),
keeps the start of the receiver's answer (`answer`), and shows `lastAttemptAt` and
`nextAttemptAt`; `GET /v1/agents/{name}/webhooks/deliveries/{deliveryId}` adds the body sent. A
large answer to a delivered event no longer fails it. Session Store migration
`0069_webhook_delivery_reasons`.
