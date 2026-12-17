-- The value actually sent can differ from the frozen shift date. No guessing for legacy documents.
ALTER TABLE chz_direct_attempts ADD COLUMN reported_production_date TEXT;
