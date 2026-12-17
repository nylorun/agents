# Agent webhooks

Get a signed `POST` when a session of an agent starts a turn, waits for a person, or ends one,
instead of polling.

```bash
curl -X POST "$RUNTIME/v1/agents/support/webhooks" \
  -H "Authorization: Bearer $KEY" -H "Nylorun-Protocol: 22" -H "Content-Type: application/json" \
  -d '{"url": "https://example.com/hooks/nylorun", "events": ["turn.completed", "turn.paused"]}'
```

The answer holds the webhook's `secret` (`whsec_…`), once: keep it to verify deliveries. Leave
`events` out for every event.

## Events

| Event | When |
| --- | --- |
| `turn.started` | A turn of a session of the agent started |
| `turn.paused` | The turn waits for a person: an approval or an answer (`data.interactions`) |
| `turn.completed` | The turn ended with an answer (`data.output`) |
| `turn.failed` | The turn failed (`data.error`) |
| `turn.cancelled` | The turn was cancelled |
| `webhook.test` | Sent by `POST …/webhooks/{webhookId}/test` |

Every session of the agent is covered, however it was started (HTTP, A2A, MCP or a trigger). A
`turn.completed` delivery carries the turn's output, unless it is over 16 KB (Host tuning
`webhooks.outputBytes`): then `output` is null, `outputOmitted` is true, and you read it from the
session.

```json
{
  "type": "turn.completed",
  "timestamp": "2026-12-15T10:00:00.000Z",
  "data": { "sessionId": "…", "agentId": "support", "turnId": "…", "seq": 42, "metadata": {}, "output": "…" }
}
```

## Verify a delivery

Deliveries follow [Standard Webhooks](https://www.standardwebhooks.com): headers `webhook-id`,
`webhook-timestamp` and `webhook-signature` (`v1,` and the base64 HMAC-SHA256 of
`id.timestamp.body` with the secret's key). Any Standard Webhooks library verifies them. A
delivery can come more than once; `webhook-id` stays the same across retries, so use it to skip
repeats. Answer `2xx` quickly.

## Retries and the delivery log

A delivery that fails (no answer within 10 seconds, or an answer other than `2xx`) is retried with
backoff from 5 seconds to 10 minutes, for up to 24 hours, then given up. Delivered and given-up
deliveries stay in the log for 7 days:

```bash
curl "$RUNTIME/v1/agents/support/webhooks/deliveries?limit=20" -H "Authorization: Bearer $KEY" -H "Nylorun-Protocol: 22"
```

Each delivery shows its `status` (`pending`, `delivered` or `failed`), `attempts`,
`lastAttemptAt`, `nextAttemptAt` (while pending) and, for a failed attempt, `lastStatus`, a
one-line `lastError`, an `errorCode`, and `answer`: the first 1 KiB of the receiver's answer.
`GET …/webhooks/deliveries/{deliveryId}` adds the exact `body` sent. The timings are Host tuning
(`webhooks.*`, see [Host tuning](../self-hosting/docker-compose.md#host-tuning)).

| `errorCode` | Means | Fix |
| --- | --- | --- |
| `http_status` | The receiver answered other than `2xx` (`lastStatus`, `answer`) | Answer `2xx` once the signature verifies |
| `timeout` | No answer within 10 seconds | Answer first, then do the work |
| `tls_handshake` | The receiver accepts none of the TLS the Runtime offers ([Algorithms and TLS](../self-hosting/cryptography.md#requests-to-developer-urls)) | Offer TLS 1.2 or later with ECDHE and an AEAD suite |
| `certificate` | The receiver's certificate isn't trusted, or names another host | Serve a certificate from a public CA, with its chain, for the URL's host |
| `dns` | The host doesn't resolve | Check the URL |
| `connect` | The connection was refused or cut off | Check that the receiver listens on the URL's port |
| `redirect` | The receiver answered a redirect, which isn't followed | Use the final URL |
| `refused` | The Runtime's address policy refuses the URL; it isn't retried | See [allowed hosts](../a2a/push.md#allowed-hosts) |

## Endpoints

| Endpoint | Does |
| --- | --- |
| `GET /v1/agents/{name}/webhooks` | Lists the agent's webhooks (up to 10) |
| `POST /v1/agents/{name}/webhooks` | Adds one (`url`, `events`); answers its secret once |
| `DELETE /v1/agents/{name}/webhooks/{webhookId}` | Removes one |
| `POST /v1/agents/{name}/webhooks/{webhookId}/test` | Sends a `webhook.test` delivery |
| `GET /v1/agents/{name}/webhooks/deliveries` | The delivery log, newest first (`webhook`, `limit`) |
| `GET /v1/agents/{name}/webhooks/deliveries/{deliveryId}` | One delivery, with the `body` sent |

Reading needs `agents:read`; changing needs `agents:publish`. A URL must be `http` or `https`
without credentials; a private, loopback or link-local address is refused (`webhook_url_refused`)
unless the operator's `NYLORUN_A2A_PUSH_ALLOW_HOSTS` lists it, as for
[A2A push](../a2a/push.md#allowed-hosts). The secrets are sealed by the keys service.
