CREATE TABLE chz_remote_documents (
    id TEXT PRIMARY KEY NOT NULL,
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    participant_inn TEXT NOT NULL,
    product_group TEXT NOT NULL,
    external_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    errors_json TEXT NOT NULL,
    UNIQUE (environment, participant_inn, product_group, external_id)
);
