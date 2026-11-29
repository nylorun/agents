ALTER TABLE "nylorun"."tenant" DROP CONSTRAINT "tenant_singleton_key";--> statement-breakpoint
ALTER TABLE "nylorun"."vault_audit" DROP CONSTRAINT "vault_audit_id_key";--> statement-breakpoint
ALTER TABLE "nylorun"."tenant" DROP CONSTRAINT "tenant_singleton_check";--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_content" DROP CONSTRAINT "artifact_content_version_fkey";--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_versions" DROP CONSTRAINT "artifact_versions_artifact_id_fkey";--> statement-breakpoint
ALTER TABLE "nylorun"."vault_credentials" DROP CONSTRAINT "vault_credentials_vault_id_fkey";--> statement-breakpoint
ALTER TABLE "nylorun"."vaults" DROP CONSTRAINT "vaults_environment_id_fkey";--> statement-breakpoint
DROP INDEX "nylorun"."agent_triggers_endpoint";--> statement-breakpoint
DROP INDEX "nylorun"."artifact_versions_write_key";--> statement-breakpoint
DROP INDEX "nylorun"."artifacts_environment_disk";--> statement-breakpoint
DROP INDEX "nylorun"."session_queue_order";--> statement-breakpoint
DROP INDEX "nylorun"."signing_keys_one_standby";--> statement-breakpoint
DROP INDEX "nylorun"."signing_keys_one_current";--> statement-breakpoint
DROP INDEX "nylorun"."signing_keys_one_previous";--> statement-breakpoint
DROP INDEX "nylorun"."trigger_runs_key";--> statement-breakpoint
DROP INDEX "nylorun"."vault_credentials_name";--> statement-breakpoint
DROP INDEX "nylorun"."vaults_environment";--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_push_configs" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_pushes" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun_streams"."agent_events" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."agent_manifests" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."agent_triggers" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."agents" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_content" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_versions" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."artifacts" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."commands" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."control_signals" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."definition_file_uses" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."definition_files" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."effects" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."links" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."memories" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."memory_versions" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."model_budgets" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."model_usage" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."principals" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."sandbox_signals" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."sandboxes" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_events" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_log_heads" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."session_queue" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."sessions" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."signing_keys" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun_streams"."tenant_events" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."tenant_settings" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."tool_crossings" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."trigger_runs" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."turns" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."vault_audit" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."vault_credentials" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."vault_idempotency" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."vaults" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."wakes" ADD COLUMN "tenant_id" text COLLATE "C" DEFAULT current_setting('nylorun.tenant_id') NOT NULL;--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_pushes" DROP CONSTRAINT "a2a_pushes_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."agents" DROP CONSTRAINT "agents_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."artifacts" DROP CONSTRAINT "artifacts_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."commands" DROP CONSTRAINT "commands_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."definition_files" DROP CONSTRAINT "definition_files_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."effects" DROP CONSTRAINT "effects_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."links" DROP CONSTRAINT "links_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."memory_versions" DROP CONSTRAINT "memory_versions_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."model_usage" DROP CONSTRAINT "model_usage_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."principals" DROP CONSTRAINT "principals_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."sandbox_signals" DROP CONSTRAINT "sandbox_signals_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."sandboxes" DROP CONSTRAINT "sandboxes_pkey";--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_log_heads" DROP CONSTRAINT "session_log_heads_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."session_queue" DROP CONSTRAINT "session_queue_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."sessions" DROP CONSTRAINT "sessions_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."signing_keys" DROP CONSTRAINT "signing_keys_pkey";--> statement-breakpoint
ALTER TABLE "nylorun_streams"."tenant_events" DROP CONSTRAINT "tenant_events_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."tenant_settings" DROP CONSTRAINT "tenant_settings_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."tool_crossings" DROP CONSTRAINT "tool_crossings_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."trigger_runs" DROP CONSTRAINT "trigger_runs_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."vault_credentials" DROP CONSTRAINT "vault_credentials_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."vault_idempotency" DROP CONSTRAINT "vault_idempotency_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."vaults" DROP CONSTRAINT "vaults_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."wakes" DROP CONSTRAINT "wakes_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_pushes" ADD CONSTRAINT "a2a_pushes_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."agents" ADD CONSTRAINT "agents_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."artifacts" ADD CONSTRAINT "artifacts_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."commands" ADD CONSTRAINT "commands_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."definition_files" ADD CONSTRAINT "definition_files_pkey" PRIMARY KEY("sha256","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."effects" ADD CONSTRAINT "effects_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."links" ADD CONSTRAINT "links_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."memory_versions" ADD CONSTRAINT "memory_versions_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."model_usage" ADD CONSTRAINT "model_usage_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."principals" ADD CONSTRAINT "principals_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."sandbox_signals" ADD CONSTRAINT "sandbox_signals_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."sandboxes" ADD CONSTRAINT "sandboxes_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_log_heads" ADD CONSTRAINT "session_log_heads_pkey" PRIMARY KEY("session_id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."session_queue" ADD CONSTRAINT "session_queue_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."sessions" ADD CONSTRAINT "sessions_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."signing_keys" ADD CONSTRAINT "signing_keys_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun_streams"."tenant_events" ADD CONSTRAINT "tenant_events_pkey" PRIMARY KEY("seq","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."tenant_settings" ADD CONSTRAINT "tenant_settings_pkey" PRIMARY KEY("key","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."tool_crossings" ADD CONSTRAINT "tool_crossings_pkey" PRIMARY KEY("key","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."trigger_runs" ADD CONSTRAINT "trigger_runs_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."vault_credentials" ADD CONSTRAINT "vault_credentials_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."vault_idempotency" ADD CONSTRAINT "vault_idempotency_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."vaults" ADD CONSTRAINT "vaults_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."wakes" ADD CONSTRAINT "wakes_pkey" PRIMARY KEY("id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."tenant" ADD COLUMN "primary" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_one_primary" ON "nylorun"."tenant" USING btree ("primary") WHERE "primary";--> statement-breakpoint
CREATE UNIQUE INDEX "vault_audit_id_key" ON "nylorun"."vault_audit" USING btree ("id","tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_triggers_endpoint" ON "nylorun"."agent_triggers" USING btree ("endpoint_id","tenant_id") WHERE endpoint_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "artifact_versions_write_key" ON "nylorun"."artifact_versions" USING btree ("write_key","tenant_id") WHERE write_key IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "artifacts_environment_disk" ON "nylorun"."artifacts" USING btree ("environment_id","tenant_id") WHERE environment_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "session_queue_order" ON "nylorun"."session_queue" USING btree ("session_id","seq","tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "signing_keys_one_standby" ON "nylorun"."signing_keys" USING btree ("state","tenant_id") WHERE state = 'standby';--> statement-breakpoint
CREATE UNIQUE INDEX "signing_keys_one_current" ON "nylorun"."signing_keys" USING btree ("state","tenant_id") WHERE state = 'current';--> statement-breakpoint
CREATE UNIQUE INDEX "signing_keys_one_previous" ON "nylorun"."signing_keys" USING btree ("state","tenant_id") WHERE state = 'previous';--> statement-breakpoint
CREATE UNIQUE INDEX "trigger_runs_key" ON "nylorun"."trigger_runs" USING btree ("agent_id","run_key","tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vault_credentials_name" ON "nylorun"."vault_credentials" USING btree ("vault_id","name","tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vaults_environment" ON "nylorun"."vaults" USING btree ("environment_id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."tenant" DROP COLUMN "singleton";--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_push_configs" DROP CONSTRAINT "a2a_push_configs_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."a2a_push_configs" ADD CONSTRAINT "a2a_push_configs_pkey" PRIMARY KEY("session_id","task_id","config_id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun_streams"."agent_events" DROP CONSTRAINT "agent_events_pkey";--> statement-breakpoint
ALTER TABLE "nylorun_streams"."agent_events" ADD CONSTRAINT "agent_events_pkey" PRIMARY KEY("agent_id","seq","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."agent_manifests" DROP CONSTRAINT "agent_manifests_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."agent_manifests" ADD CONSTRAINT "agent_manifests_pkey" PRIMARY KEY("name","version","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."agent_triggers" DROP CONSTRAINT "agent_triggers_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."agent_triggers" ADD CONSTRAINT "agent_triggers_pkey" PRIMARY KEY("agent_id","trigger_id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_content" DROP CONSTRAINT "artifact_content_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_content" ADD CONSTRAINT "artifact_content_pkey" PRIMARY KEY("artifact_id","version","sha256","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_versions" DROP CONSTRAINT "artifact_versions_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_versions" ADD CONSTRAINT "artifact_versions_pkey" PRIMARY KEY("artifact_id","version","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."definition_file_uses" DROP CONSTRAINT "definition_file_uses_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."definition_file_uses" ADD CONSTRAINT "definition_file_uses_pkey" PRIMARY KEY("agent_id","manifest_hash","sha256","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."memories" DROP CONSTRAINT "memories_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."memories" ADD CONSTRAINT "memories_pkey" PRIMARY KEY("agent_id","path","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."model_budgets" DROP CONSTRAINT "model_budgets_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."model_budgets" ADD CONSTRAINT "model_budgets_pkey" PRIMARY KEY("scope","scope_id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_events" DROP CONSTRAINT "session_events_pkey";--> statement-breakpoint
ALTER TABLE "nylorun_streams"."session_events" ADD CONSTRAINT "session_events_pkey" PRIMARY KEY("session_id","seq","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."turns" DROP CONSTRAINT "turns_pkey";--> statement-breakpoint
ALTER TABLE "nylorun"."turns" ADD CONSTRAINT "turns_pkey" PRIMARY KEY("session_id","turn_id","tenant_id");--> statement-breakpoint
ALTER TABLE "nylorun"."tenant" ADD CONSTRAINT "tenant_id_check" CHECK ("nylorun"."tenant"."id" NOT IN ('', '*'));--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_content" ADD CONSTRAINT "artifact_content_version_fkey" FOREIGN KEY ("artifact_id","version","tenant_id") REFERENCES "nylorun"."artifact_versions"("artifact_id","version","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nylorun"."artifact_versions" ADD CONSTRAINT "artifact_versions_artifact_id_fkey" FOREIGN KEY ("artifact_id","tenant_id") REFERENCES "nylorun"."artifacts"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nylorun"."vault_credentials" ADD CONSTRAINT "vault_credentials_vault_id_fkey" FOREIGN KEY ("vault_id","tenant_id") REFERENCES "nylorun"."vaults"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nylorun"."vaults" ADD CONSTRAINT "vaults_environment_id_fkey" FOREIGN KEY ("environment_id","tenant_id") REFERENCES "nylorun"."agents"("id","tenant_id") ON DELETE cascade ON UPDATE no action;
