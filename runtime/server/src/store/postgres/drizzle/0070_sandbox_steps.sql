-- A session's own setup steps (SessionSetupStep[], Host feature session-setup-steps): given when it
-- opens or added while it runs, each run once on each disk of its sandbox. Null: none.
ALTER TABLE "nylorun"."workspaces" ADD COLUMN "steps" json;