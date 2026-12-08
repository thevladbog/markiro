-- Keep journal rows written before this database acquired a migration history.
CREATE TABLE IF NOT EXISTS chz_recovery (
    order_id TEXT PRIMARY KEY NOT NULL,
    state TEXT NOT NULL
);
