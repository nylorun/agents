---
"@nylorun/core": patch
"@nylorun/runtime": patch
---

A connected model provider's key can be tested on request, whether or not it is the model in force: `POST /v1/tenant/providers/{provider}/test` makes one short call to its model with the stored credential, once and without retries, where the credential is read (the gateway's keys service), and answers `ok`, or `code` (`auth` for a rejected key) and `message` (`HostModelTest` in `@nylorun/core/contracts`). Saving a key never waits on it. `DELETE /v1/tenant/providers/{provider}` removes a provider and its key; when it was the model in force, the Tenant falls back to another connected provider, or has none.
