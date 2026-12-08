---
"@nylorun/runtime": patch
---

On Agent Substrate, the keys provider's decide route finds a hosted Tenant's sandbox. The gateway read every sandbox, and released its keys, from the Host's own Tenant, so in an installation whose sandboxes belong to hosted Tenants every keyed request was refused (`not_this_sandbox`) and the host answered `egress denied`. The egress gates now read each sandbox, its record and its keys from the Tenant that holds it (`sandboxVaults`, remembered per sandbox).
