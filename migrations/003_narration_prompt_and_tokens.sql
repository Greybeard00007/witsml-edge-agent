-- 003: which prompt wrote each narrative, and what it cost.
--  * narration_prompt_version: short hash of the system prompt and the facts template
--  * token counts as reported by the model server; NULL when the call never returned

ALTER TABLE ai_decisions
    ADD COLUMN IF NOT EXISTS narration_prompt_version VARCHAR(40),
    ADD COLUMN IF NOT EXISTS narration_prompt_tokens INT,
    ADD COLUMN IF NOT EXISTS narration_completion_tokens INT;
