CREATE TABLE chz_direct_attempts (
    id TEXT PRIMARY KEY NOT NULL,
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    source_kind TEXT NOT NULL CHECK (source_kind IN ('shift', 'box', 'pallet')),
    source_id TEXT NOT NULL,
    shift_id TEXT NOT NULL REFERENCES shifts(id),
    document_kind TEXT NOT NULL,
    participant_inn TEXT NOT NULL,
    product_group TEXT NOT NULL,
    oms_id TEXT,
    status TEXT NOT NULL,
    external_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    count INTEGER NOT NULL CHECK (count > 0),
    errors_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX chz_direct_attempts_source ON chz_direct_attempts
    (environment, source_kind, source_id, participant_inn, created_at);
