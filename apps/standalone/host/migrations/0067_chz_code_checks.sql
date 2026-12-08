CREATE TABLE chz_code_check_sources (
    shift_id TEXT PRIMARY KEY NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    generation INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE chz_code_checks (
    shift_id TEXT NOT NULL REFERENCES chz_code_check_sources(shift_id) ON DELETE CASCADE,
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    generation INTEGER NOT NULL,
    attempt_id TEXT NOT NULL UNIQUE,
    claimed_by TEXT NOT NULL,
    claimed_device TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('running', 'done', 'failed')),
    lease_until TEXT NOT NULL,
    finished_at TEXT,
    failure TEXT,
    total INTEGER NOT NULL,
    PRIMARY KEY (shift_id, environment)
);

CREATE TABLE chz_code_check_results (
    attempt_id TEXT NOT NULL REFERENCES chz_code_checks(attempt_id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    status TEXT,
    expires_at TEXT,
    reason TEXT,
    PRIMARY KEY (attempt_id, code_hash)
);

CREATE INDEX chz_code_owners_by_shift ON code_owners (shift_id, code_hash);

CREATE TRIGGER chz_queue_closed_shift AFTER UPDATE OF status ON shifts
WHEN NEW.status = 'closed' AND OLD.status <> 'closed'
  AND EXISTS (SELECT 1 FROM products WHERE id=NEW.product_id AND demo=0)
BEGIN
    INSERT INTO chz_code_check_sources (shift_id) VALUES (NEW.id)
    ON CONFLICT (shift_id) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER chz_shift_code_added AFTER INSERT ON code_owners
BEGIN
    UPDATE chz_code_check_sources SET generation = generation + 1 WHERE shift_id = NEW.shift_id;
END;

CREATE TRIGGER chz_shift_code_removed AFTER DELETE ON code_owners
BEGIN
    UPDATE chz_code_check_sources SET generation = generation + 1 WHERE shift_id = OLD.shift_id;
END;

CREATE TRIGGER chz_shift_code_changed AFTER UPDATE OF scan_id, shift_id ON code_owners
WHEN NEW.scan_id <> OLD.scan_id OR NEW.shift_id <> OLD.shift_id
BEGIN
    UPDATE chz_code_check_sources SET generation = generation + 1
    WHERE shift_id IN (OLD.shift_id, NEW.shift_id);
END;
