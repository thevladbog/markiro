-- Existing attempts might already have contacted True API.
ALTER TABLE chz_aggregation_reports
    ADD COLUMN post_started INTEGER NOT NULL DEFAULT 1 CHECK (post_started IN (0, 1));
-- SSCCs of the boxes in the exact report that was signed or recovered by ID.
ALTER TABLE chz_aggregation_reports
    ADD COLUMN box_ssccs TEXT CHECK (box_ssccs IS NULL OR json_valid(box_ssccs));

-- A restored shift can have an external report newer than the backup.
-- Each level and environment is checked independently of station fact replay.
CREATE TABLE chz_restore_checks (
    shift_id TEXT NOT NULL REFERENCES shifts(id),
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    level TEXT NOT NULL CHECK (level IN ('boxes', 'pallets')),
    PRIMARY KEY (shift_id, environment, level)
);

-- Backfill at startup, after all migrations (including a late 0011) ran.
ALTER TABLE site ADD COLUMN chz_restore_backfill_pending INTEGER NOT NULL DEFAULT 1
    CHECK (chz_restore_backfill_pending IN (0, 1));
