-- 002: rules decide, the LLM only narrates.
--  * narrative columns for the optional LLM explanation (separate from the rules' justification)
--  * ROP / MSE become nullable: NULL means "not measurable in this window", never a made-up number
--  * MSE ratio replaces the old bit-wear percentage; old columns are kept for existing rows only
--  * per-rig SOP profile stored whole as JSONB
--  * schema_migrations is created by the migrator itself

ALTER TABLE ai_decisions
    ADD COLUMN IF NOT EXISTS window_start TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS well_control_status VARCHAR(50),
    ADD COLUMN IF NOT EXISTS mse_ratio NUMERIC,
    ADD COLUMN IF NOT EXISTS narrative TEXT,
    ADD COLUMN IF NOT EXISTS narration_status VARCHAR(40),
    ADD COLUMN IF NOT EXISTS narration_model VARCHAR(80),
    ADD COLUMN IF NOT EXISTS narration_latency_ms INT;

ALTER TABLE ai_decisions ALTER COLUMN rop_fphr DROP DEFAULT;
ALTER TABLE ai_decisions ALTER COLUMN mse_psi DROP DEFAULT;
ALTER TABLE ai_decisions ALTER COLUMN bit_wear_pct DROP DEFAULT;
ALTER TABLE ai_decisions ALTER COLUMN confidence_score DROP DEFAULT;

COMMENT ON COLUMN ai_decisions.confidence_score IS 'Deprecated: model-invented value from the old pipeline. Not written since migration 002.';
COMMENT ON COLUMN ai_decisions.bit_wear_pct IS 'Deprecated: replaced by mse_ratio in migration 002.';
COMMENT ON COLUMN ai_decisions.timestamp IS 'End of the telemetry window the decision describes.';

ALTER TABLE rig_sops ADD COLUMN IF NOT EXISTS profile JSONB;

CREATE INDEX IF NOT EXISTS idx_ai_decisions_id ON ai_decisions (id);
