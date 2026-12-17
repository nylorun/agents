-- The subagent that made each model call, by its path (`<agent>/<subagent>`): `manifest_name` stays
-- the session's agent, which budgets and usage by agent count. Null for the session's own agent,
-- and on the rows written before, which the reads answer as `agent: null`.
ALTER TABLE "nylorun"."model_usage" ADD COLUMN "agent_path" text;
