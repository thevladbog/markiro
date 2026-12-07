CREATE TABLE chz_aggregation_reports (
    attempt_id TEXT PRIMARY KEY NOT NULL,
    shift_id TEXT NOT NULL REFERENCES shifts(id),
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    level TEXT NOT NULL CHECK (level IN ('boxes', 'pallets')),
    participant_inn TEXT NOT NULL,
    product_group TEXT NOT NULL,
    digest TEXT NOT NULL,
    aggregate_count INTEGER NOT NULL CHECK (aggregate_count > 0),
    state TEXT NOT NULL CHECK (state IN ('sending', 'submitted', 'rejected', 'unknown')),
    document_id TEXT,
    status TEXT,
    updated_at TEXT NOT NULL,
    CHECK ((state = 'submitted') = (document_id IS NOT NULL))
);

CREATE UNIQUE INDEX chz_aggregation_one_submission
    ON chz_aggregation_reports (shift_id, environment, level)
    WHERE state <> 'rejected';

CREATE INDEX chz_aggregation_reports_lookup
    ON chz_aggregation_reports (shift_id, environment, level, updated_at DESC);

CREATE UNIQUE INDEX chz_aggregation_document
    ON chz_aggregation_reports (environment, document_id)
    WHERE document_id IS NOT NULL;
