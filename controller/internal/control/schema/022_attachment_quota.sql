ALTER TABLE aib_cp_system_settings
    ADD COLUMN IF NOT EXISTS attachment_quota JSONB;
