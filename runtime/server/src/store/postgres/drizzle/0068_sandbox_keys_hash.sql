-- sha256 of the keyed hosts a pod sandbox's last apply sent (Agent Substrate's egress): a running sandbox
-- whose keyed hosts differ gets them in place. Null on rows written before: the next turn applies
-- them once.
ALTER TABLE "nylorun"."workspaces" ADD COLUMN "keys_hash" text;