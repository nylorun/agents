-- A workspace's own computer settings (image, network, setup, variables): each one given replaces
-- the agent version's for every session in the workspace. Null keeps every setting on the version.
ALTER TABLE "nylorun"."workspaces" ADD COLUMN "computer" json;