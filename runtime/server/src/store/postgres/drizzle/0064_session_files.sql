ALTER TABLE "nylorun"."artifact_versions" ADD COLUMN "path" text;--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_versions" ADD COLUMN "turn_id" text COLLATE "C";--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_versions" ADD COLUMN "call_id" text COLLATE "C";--> statement-breakpoint
ALTER TABLE "nylorun"."artifacts" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "nylorun"."artifacts" ADD COLUMN "role" text;--> statement-breakpoint
CREATE INDEX "artifacts_session_updated" ON "nylorun"."artifacts" USING btree ("session_id","updated_at","id");--> statement-breakpoint
-- Protocol 22: a tool result too large to show is the model's record, never a file the user
-- sees. Results the engine stored before it marked them (`<tool>-result[-n].<ext>`, written by
-- the engine) become records too.
UPDATE "nylorun"."artifacts" a SET "audience" = 'model'
WHERE a."audience" IS NULL AND a."kind" = 'file' AND a."environment_id" IS NULL
  AND a."name" ~ '-result(-[0-9]+)?\.[A-Za-z0-9]+$'
  AND EXISTS (
    SELECT 1 FROM "nylorun"."artifact_versions" v
    WHERE v."tenant_id" = a."tenant_id" AND v."artifact_id" = a."id" AND v."version" = 1 AND v."source" = 'engine'
  );
--> statement-breakpoint
-- Each file's role, from how its first version came: an upload is an input, a record is the
-- model's, anything else a session wrote is an output. A sandbox's disk versions have none.
UPDATE "nylorun"."artifacts" a SET "role" = CASE
  WHEN a."audience" = 'model' THEN 'record'
  WHEN (SELECT v."source" FROM "nylorun"."artifact_versions" v
        WHERE v."tenant_id" = a."tenant_id" AND v."artifact_id" = a."id" AND v."version" = 1) = 'upload' THEN 'input'
  ELSE 'output'
END
WHERE a."environment_id" IS NULL AND a."role" IS NULL;
