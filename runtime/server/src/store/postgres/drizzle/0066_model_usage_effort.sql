-- The reasoning effort each model call was sent at (Host feature `model-effort`): low to max. Null
-- for a model that does not reason, and on the rows written before, which the reads answer as
-- `effort: null`.
ALTER TABLE "nylorun"."model_usage" ADD COLUMN "effort" text;
