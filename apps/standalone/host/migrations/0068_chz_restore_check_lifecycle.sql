-- Restored planned shifts still carry their hold when the office deletes them.
-- The hold is specific to this shift ID and has no independent lifecycle.
CREATE TABLE chz_restore_checks_rebuilt (
    shift_id TEXT NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    level TEXT NOT NULL CHECK (level IN ('boxes', 'pallets')),
    PRIMARY KEY (shift_id, environment, level)
);

INSERT INTO chz_restore_checks_rebuilt (rowid, shift_id, environment, level)
    SELECT rowid, shift_id, environment, level FROM chz_restore_checks;
DROP TABLE chz_restore_checks;
ALTER TABLE chz_restore_checks_rebuilt RENAME TO chz_restore_checks;
