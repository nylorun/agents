-- Protocol 16–18 Agents are gone: a workspace names no agent manifest, never moves to another
-- version and is never forked, so the columns that held its manifest, its move and its start
-- check go. The version its sandbox runs stays in "sandbox_agent" (0056). The memory and
-- trigger tables stay as they are.
DROP INDEX "nylorun"."workspaces_manifest";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" DROP COLUMN "manifest_name";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" DROP COLUMN "manifest_version";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" DROP COLUMN "manifest_ref";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" DROP COLUMN "manifest_hash";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" DROP COLUMN "forked_from";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" DROP COLUMN "target_version";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" DROP COLUMN "failed_version";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" DROP COLUMN "start_check";