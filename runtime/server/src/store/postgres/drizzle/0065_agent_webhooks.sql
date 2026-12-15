-- Agent webhooks (`agent_webhooks`) and their outbox, which is also their delivery log
-- (`webhook_deliveries`, outbox kind `webhook`). Both are a Tenant's rows, under row-level
-- security as `0054_tenant_isolation.sql` sets it.
CREATE TABLE "nylorun"."agent_webhooks" (
	"id" text COLLATE "C" NOT NULL,
	"agent_id" text COLLATE "C" NOT NULL,
	"url" text NOT NULL,
	"events" json NOT NULL,
	"secret" json NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL,
	CONSTRAINT "agent_webhooks_pkey" PRIMARY KEY("id","tenant_id")
);
--> statement-breakpoint
CREATE TABLE "nylorun"."webhook_deliveries" (
	"id" text COLLATE "C" NOT NULL,
	"webhook_id" text COLLATE "C" NOT NULL,
	"agent_id" text COLLATE "C" NOT NULL,
	"session_id" text COLLATE "C",
	"event" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"parked_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"last_status" integer,
	"last_error" text,
	"tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL,
	CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY("id","tenant_id")
);
--> statement-breakpoint
CREATE INDEX "agent_webhooks_agent" ON "nylorun"."agent_webhooks" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_created_at" ON "nylorun"."webhook_deliveries" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_agent" ON "nylorun"."webhook_deliveries" USING btree ("agent_id","created_at");
--> statement-breakpoint
ALTER TABLE "nylorun"."agent_webhooks" ADD CONSTRAINT "agent_webhooks_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."agent_webhooks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."agent_webhooks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."agent_webhooks"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."webhook_deliveries" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."webhook_deliveries" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."webhook_deliveries"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
