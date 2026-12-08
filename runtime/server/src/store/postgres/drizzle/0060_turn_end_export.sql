-- The turn-end export (`GET /v1/tenant/turn-ends`): each session event's writing transaction,
-- `txid`, orders turn ends safely, as `model_usage.txid` orders the model call export. The column
-- is added with no default and the default set after it, so existing rows are not rewritten: they
-- keep a null `txid`, which the export never reads.
ALTER TABLE "nylorun_streams"."session_events" ADD COLUMN "txid" "xid8";--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_events" ALTER COLUMN "txid" SET DEFAULT pg_current_xact_id();--> statement-breakpoint
-- Why the Host refused the Tenant new turns (`PUT /v1/tenants/{id}`); null while it may start them.
ALTER TABLE "nylorun"."tenant" ADD COLUMN "turns_refused" text;--> statement-breakpoint
CREATE INDEX "session_events_turn_ends" ON "nylorun_streams"."session_events" USING btree ("txid","tenant_id","session_id","seq") WHERE "nylorun_streams"."session_events"."txid" IS NOT NULL AND "nylorun_streams"."session_events"."type" IN ('turn.completed', 'turn.failed', 'turn.cancelled');
