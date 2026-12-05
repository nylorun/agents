-- Custom SQL: a database held one Tenant, the one row of `nylorun.tenant`. The next migration
-- gives every row a `tenant_id`, filled by its default from `nylorun.tenant_id`: setting it here,
-- for the rest of the migrating transaction, gives the rows already there that Tenant's id. A
-- database without a Tenant yet has no rows to fill; the empty id is never written.
SELECT set_config('nylorun.tenant_id', coalesce((SELECT "id" FROM "nylorun"."tenant" LIMIT 1), ''), true);
