-- What each model call's input was made of, estimated by the gate (`PromptParts`): instructions,
-- tools, messages, tool outputs, files, a compaction summary and other context, in tokens. Null on
-- the rows written before, which the reads answer as `promptParts: null`.
ALTER TABLE "nylorun"."model_usage" ADD COLUMN "prompt_parts" json;
