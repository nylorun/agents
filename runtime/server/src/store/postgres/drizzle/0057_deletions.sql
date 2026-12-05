-- The deletion outbox (`Tx.queueDeletions`): Object store keys and session streams a committed
-- transaction deleted, deleted after it commits and tried again until they are gone. Its rows
-- are a Tenant's, under row-level security as `0054_tenant_isolation.sql` sets it.
CREATE TABLE "nylorun"."deletions" (
	"kind" text NOT NULL,
	"key" text COLLATE "C" NOT NULL,
	"after_lsn" text,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL,
	CONSTRAINT "deletions_pkey" PRIMARY KEY("kind","key","tenant_id"),
	CONSTRAINT "deletions_kind_check" CHECK ("nylorun"."deletions"."kind" IN ('blob', 'stream'))
);
--> statement-breakpoint
CREATE INDEX "deletions_due" ON "nylorun"."deletions" USING btree ("due_at");--> statement-breakpoint
ALTER TABLE "nylorun"."deletions" ADD CONSTRAINT "deletions_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."deletions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."deletions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."deletions"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
