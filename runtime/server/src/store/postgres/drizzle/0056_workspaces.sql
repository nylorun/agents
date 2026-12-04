-- Workspaces: an Agent's row is a workspace, where sessions run. `agents` is renamed
-- `workspaces` and its lifecycle stream `agent_events` `workspace_events`; constraints and
-- indexes are renamed, not rebuilt, so the vaults' foreign key and the row-level security
-- policies (`0054_tenant_isolation.sql`) follow the tables. Neither stream is in the relay's
-- publication (`0002_stream_relay.sql`), which keeps `session_events` alone.
-- An Agent's labels are the workspace's `metadata`. Every existing row is an Agent made from a
-- manifest: it keeps it (`keep`), and its sandbox runs that manifest version (`sandbox_agent`).
-- A workspace made with no manifest has null `manifest_*` columns.
-- A session names its workspace (`workspaceId`, its Agent's id until now), and an artifact may
-- name one (`workspace_id`).
ALTER TABLE "nylorun_streams"."agent_events" RENAME TO "workspace_events";--> statement-breakpoint
ALTER TABLE "nylorun_streams"."workspace_events" RENAME COLUMN "agent_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "nylorun_streams"."workspace_events" RENAME CONSTRAINT "agent_events_pkey" TO "workspace_events_pkey";--> statement-breakpoint
ALTER TABLE "nylorun_streams"."workspace_events" RENAME CONSTRAINT "agent_events_tenant_id_check" TO "workspace_events_tenant_id_check";--> statement-breakpoint
ALTER INDEX "nylorun_streams"."agent_events_export" RENAME TO "workspace_events_export";--> statement-breakpoint
ALTER TABLE "nylorun"."agents" RENAME TO "workspaces";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" RENAME COLUMN "labels" TO "metadata";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" RENAME CONSTRAINT "agents_pkey" TO "workspaces_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" RENAME CONSTRAINT "agents_tenant_id_check" TO "workspaces_tenant_id_check";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" DROP CONSTRAINT "agents_kind_check";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" ADD CONSTRAINT "workspaces_kind_check" CHECK ("nylorun"."workspaces"."kind" IN ('virtual', 'pod', 'none'));--> statement-breakpoint
ALTER INDEX "nylorun"."agents_manifest" RENAME TO "workspaces_manifest";--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" ALTER COLUMN "manifest_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" ALTER COLUMN "manifest_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" ALTER COLUMN "manifest_ref" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" ALTER COLUMN "manifest_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" ADD COLUMN "keep" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."workspaces" ADD COLUMN "sandbox_agent" json;--> statement-breakpoint
UPDATE "nylorun"."workspaces"
SET "sandbox_agent" = json_build_object('name', "manifest_name", 'version', "manifest_version", 'hash', "manifest_hash")
WHERE "manifest_name" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."artifacts" ADD COLUMN "workspace_id" text COLLATE "C";--> statement-breakpoint
CREATE INDEX "artifacts_workspace" ON "nylorun"."artifacts" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
-- The body's text is kept as written (`json`, not `jsonb`): the key goes first.
UPDATE "nylorun"."sessions"
SET "body" = ('{"workspaceId":' || to_json(nylorun.doc("body") ->> 'environmentId')::text || ',' || substr(ltrim("body"::text), 2))::json
WHERE nylorun.doc("body") ->> 'environmentId' IS NOT NULL AND nylorun.doc("body") ->> 'workspaceId' IS NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."sessions" ADD COLUMN "workspace_id" text GENERATED ALWAYS AS (nylorun.doc(body)->>'workspaceId') STORED;--> statement-breakpoint
CREATE INDEX "sessions_workspace" ON "nylorun"."sessions" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "sessions_metadata" ON "nylorun"."sessions" USING gin ((nylorun.doc(body) -> 'metadata') jsonb_path_ops);
