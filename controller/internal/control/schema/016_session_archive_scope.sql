-- Older cluster archives used the combined workspace and native format.
ALTER TABLE aib_cp_session_archives ADD COLUMN native_only boolean NOT NULL DEFAULT false;

-- Ciphertext includes a 12-byte nonce and a 16-byte authentication tag.
ALTER TABLE aib_cp_session_archives
    DROP CONSTRAINT IF EXISTS aib_cp_session_archives_ciphertext_check,
    ADD CONSTRAINT aib_cp_session_archives_ciphertext_check CHECK (
        octet_length(ciphertext) BETWEEN 30 AND
            (CASE WHEN native_only THEN 64 ELSE 32 END * 1024 * 1024 + 28)
    );
