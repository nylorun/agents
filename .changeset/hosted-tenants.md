---
"@nylorun/runtime": minor
"@nylorun/core": minor
---

A Runtime can host Tenants. With `NYLORUN_TENANT_CREATION=on` (chart `tenant.creation`), the
Tenant's management key creates, lists, reads and deletes other Tenants in the same database
(`/v1/tenants`); each is given its own management and application keys, shown once. A request
reaches a hosted Tenant by naming it (`Nylorun-Tenant`) with one of its own keys. Hosted Tenants
are opened at start and on first use; each has its own directory (`tenants/<id>/`) and Object
store prefix, and trusts no identity-file issuer. Our harness connects to each hosted Tenant too
(the Harness API's new `tenants` request), a pod's engine names its Tenant when it joins
(`HostJoinRequest.tenantId`, `NYLORUN_TENANT_ID`), and the gateway serves each Tenant's model and
tool calls from its own vault.
