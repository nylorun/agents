-- Protocol 21: a session owns its sandbox. `session_id` names the session that owns the row;
-- a sandbox made before it is owned by the first session that ran in it.
ALTER TABLE "nylorun"."workspaces" ADD COLUMN "session_id" text COLLATE "C";--> statement-breakpoint
UPDATE "nylorun"."workspaces" w SET "session_id" = (
  SELECT s."id" FROM "nylorun"."sessions" s
  WHERE s."tenant_id" = w."tenant_id" AND s."workspace_id" = w."id"
  ORDER BY s."created_at" ASC NULLS LAST, s."id" ASC
  LIMIT 1
) WHERE w."session_id" IS NULL;
--> statement-breakpoint
-- Protocol 21: a turn names its session's agent, not the sandbox the session ran in.
UPDATE "nylorun"."turns" t SET "agent_id" = s."manifest_name"
FROM "nylorun"."sessions" s
WHERE s."tenant_id" = t."tenant_id" AND s."id" = t."session_id" AND s."manifest_name" IS NOT NULL;
