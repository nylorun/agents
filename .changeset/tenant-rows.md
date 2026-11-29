---
"@nylorun/runtime": minor
---

The Session Store keeps each row's Tenant. Every table but `tenant` and `relay_slots` gains
`tenant_id`, last in its primary key and unique indexes, and forced row-level security that answers
only the Tenant a transaction names (`nylorun.tenant_id`). An existing database's rows take its one
Tenant's id, and that Tenant becomes the Host's own. A Runtime connected as a superuser runs its
statements as the role `nylorun_tenant`, which the migration makes. Hosted Tenants can now be
created, listed, opened and deleted in the same database (`store/postgres/tenant.ts`).
