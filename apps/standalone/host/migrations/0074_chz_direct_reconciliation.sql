ALTER TABLE chz_direct_attempts ADD COLUMN source_digest TEXT;
ALTER TABLE chz_direct_attempts ADD COLUMN payload_digest TEXT;
ALTER TABLE chz_direct_attempts ADD COLUMN source_epoch TEXT;
ALTER TABLE chz_direct_attempts ADD COLUMN post_started INTEGER NOT NULL DEFAULT 1;

CREATE TABLE chz_direct_restore_reviews (
    source_kind TEXT NOT NULL,
    source_id TEXT NOT NULL,
    environment TEXT NOT NULL,
    participant_inn TEXT NOT NULL,
    source_epoch TEXT NOT NULL,
    source_digest TEXT NOT NULL,
    PRIMARY KEY (source_kind, source_id, environment, participant_inn)
);

CREATE TABLE chz_direct_restored_shifts (
    shift_id TEXT PRIMARY KEY REFERENCES shifts(id) ON DELETE CASCADE
);

-- The backup migration can arrive out of order. An active restore is
-- reconciled by the host after all migrations have provisioned its columns.
INSERT INTO chz_direct_restored_shifts (shift_id)
SELECT shifts.id FROM shifts CROSS JOIN site WHERE site.id=1
  AND site.chz_order_restore_epoch IS NOT NULL;
