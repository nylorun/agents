---
"@nylorun/runtime": patch
---

Hosted Tenants work through the gateway container. A hosted Tenant's run token is checked against that Tenant's own signing keys, so its sessions no longer fail at the model gate with `run_token_invalid`. The keys service signs, and writes to the vault, for the Tenant the runtime names (`Nylorun-Tenant`). Before this, a hosted Tenant's model provider was written to the Runtime's own Tenant's vault: after upgrading, set each hosted Tenant's model provider again (`PUT /v1/tenant/model`).
