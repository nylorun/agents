-- Custom SQL (drizzle-kit does not model row-level security): every row of a Tenant table is
-- reachable only by a statement whose transaction names its Tenant (`nylorun.tenant_id`,
-- set by `scopeTo` in `db.ts`); `*` names every Tenant, for the Host's own reads across them
-- (listing the Tenants, finding a key's) and for migrations. A row is never `*`'s own: the check
-- constraints refuse that id, so an insert under `*` must name its Tenant. FORCE applies the
-- policies to the tables' owner too.
-- A superuser bypasses row-level security whatever FORCE says: a Runtime connected as one runs
-- its Tenant statements as the role `nylorun_tenant`, which this migration makes.
--
-- The one Tenant a database held before is the Host's own.
UPDATE "nylorun"."tenant" SET "primary" = true WHERE (SELECT count(*) FROM "nylorun"."tenant") = 1;
--> statement-breakpoint
ALTER TABLE "nylorun"."tenant" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."tenant" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."tenant"
  USING ("id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_push_configs" ADD CONSTRAINT "a2a_push_configs_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_push_configs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_push_configs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."a2a_push_configs"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_pushes" ADD CONSTRAINT "a2a_pushes_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_pushes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_pushes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."a2a_pushes"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."agent_events" ADD CONSTRAINT "agent_events_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."agent_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."agent_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun_streams"."agent_events"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."agent_manifests" ADD CONSTRAINT "agent_manifests_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."agent_manifests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."agent_manifests" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."agent_manifests"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."agent_triggers" ADD CONSTRAINT "agent_triggers_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."agent_triggers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."agent_triggers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."agent_triggers"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."agents" ADD CONSTRAINT "agents_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."agents" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."agents" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."agents"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_content" ADD CONSTRAINT "artifact_content_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_content" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_content" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."artifact_content"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_versions" ADD CONSTRAINT "artifact_versions_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_versions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."artifact_versions"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."artifacts" ADD CONSTRAINT "artifacts_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."artifacts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."artifacts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."artifacts"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."commands" ADD CONSTRAINT "commands_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."commands" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."commands" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."commands"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."control_signals" ADD CONSTRAINT "control_signals_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."control_signals" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."control_signals" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."control_signals"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."definition_file_uses" ADD CONSTRAINT "definition_file_uses_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."definition_file_uses" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."definition_file_uses" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."definition_file_uses"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."definition_files" ADD CONSTRAINT "definition_files_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."definition_files" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."definition_files" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."definition_files"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."effects" ADD CONSTRAINT "effects_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."effects" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."effects" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."effects"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."links" ADD CONSTRAINT "links_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."links"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."memories" ADD CONSTRAINT "memories_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."memories" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."memories" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."memories"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."memory_versions" ADD CONSTRAINT "memory_versions_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."memory_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."memory_versions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."memory_versions"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."model_budgets" ADD CONSTRAINT "model_budgets_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."model_budgets" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."model_budgets" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."model_budgets"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."model_usage" ADD CONSTRAINT "model_usage_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."model_usage" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."model_usage" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."model_usage"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."principals" ADD CONSTRAINT "principals_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."principals" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."principals" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."principals"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."sandbox_signals" ADD CONSTRAINT "sandbox_signals_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."sandbox_signals" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."sandbox_signals" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."sandbox_signals"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."sandboxes" ADD CONSTRAINT "sandboxes_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."sandboxes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."sandboxes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."sandboxes"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_events" ADD CONSTRAINT "session_events_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun_streams"."session_events"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_log_heads" ADD CONSTRAINT "session_log_heads_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_log_heads" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_log_heads" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun_streams"."session_log_heads"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."session_queue" ADD CONSTRAINT "session_queue_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."session_queue" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."session_queue" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."session_queue"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."sessions" ADD CONSTRAINT "sessions_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."sessions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."sessions"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."signing_keys" ADD CONSTRAINT "signing_keys_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."signing_keys" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."signing_keys" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."signing_keys"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."tenant_events" ADD CONSTRAINT "tenant_events_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."tenant_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun_streams"."tenant_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun_streams"."tenant_events"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."tenant_settings" ADD CONSTRAINT "tenant_settings_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."tenant_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."tenant_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."tenant_settings"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."tool_crossings" ADD CONSTRAINT "tool_crossings_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."tool_crossings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."tool_crossings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."tool_crossings"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."trigger_runs" ADD CONSTRAINT "trigger_runs_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."trigger_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."trigger_runs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."trigger_runs"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."turns" ADD CONSTRAINT "turns_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."turns" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."turns" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."turns"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."vault_audit" ADD CONSTRAINT "vault_audit_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."vault_audit" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."vault_audit" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."vault_audit"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."vault_credentials" ADD CONSTRAINT "vault_credentials_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."vault_credentials" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."vault_credentials" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."vault_credentials"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."vault_idempotency" ADD CONSTRAINT "vault_idempotency_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."vault_idempotency" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."vault_idempotency" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."vault_idempotency"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."vaults" ADD CONSTRAINT "vaults_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."vaults" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."vaults" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."vaults"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
ALTER TABLE "nylorun"."wakes" ADD CONSTRAINT "wakes_tenant_id_check" CHECK ("tenant_id" NOT IN ('', '*'));
--> statement-breakpoint
ALTER TABLE "nylorun"."wakes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nylorun"."wakes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_rows" ON "nylorun"."wakes"
  USING ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*')
  WITH CHECK ("tenant_id" = current_setting('nylorun.tenant_id', true) OR current_setting('nylorun.tenant_id', true) = '*');
--> statement-breakpoint
-- The role a superuser's Tenant statements run as. Made only by a role that bypasses row-level
-- security, the only kind that needs it; it can log in as nothing.
DO $$
BEGIN
  IF (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    -- Roles are the cluster's, not the database's: another database's migration may make it
    -- between the check and the CREATE, which the migration lock (per database) does not order.
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nylorun_tenant') THEN
      BEGIN
        CREATE ROLE nylorun_tenant NOLOGIN NOSUPERUSER NOBYPASSRLS;
      EXCEPTION WHEN duplicate_object OR unique_violation THEN
        NULL;
      END;
    END IF;
    GRANT USAGE ON SCHEMA "nylorun", "nylorun_streams" TO nylorun_tenant;
    GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA "nylorun", "nylorun_streams" TO nylorun_tenant;
    GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA "nylorun", "nylorun_streams" TO nylorun_tenant;
    ALTER DEFAULT PRIVILEGES IN SCHEMA "nylorun", "nylorun_streams"
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLES TO nylorun_tenant;
    ALTER DEFAULT PRIVILEGES IN SCHEMA "nylorun", "nylorun_streams"
      GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO nylorun_tenant;
  END IF;
END
$$;
--> statement-breakpoint
-- Migration 0052 scoped the transaction to the one Tenant; later migrations run across all.
SELECT set_config('nylorun.tenant_id', '*', true);
