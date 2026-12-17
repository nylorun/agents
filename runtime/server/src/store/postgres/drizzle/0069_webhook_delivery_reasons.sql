-- Why a webhook delivery attempt failed, by kind (last_error_code), the start of the receiver's
-- answer (last_answer, at most 1 KiB) and when the last attempt was (last_attempt_at), for the
-- delivery log. Rows written before have all three null.
ALTER TABLE "nylorun"."webhook_deliveries" ADD COLUMN "last_error_code" text;--> statement-breakpoint
ALTER TABLE "nylorun"."webhook_deliveries" ADD COLUMN "last_answer" text;--> statement-breakpoint
ALTER TABLE "nylorun"."webhook_deliveries" ADD COLUMN "last_attempt_at" timestamp with time zone;