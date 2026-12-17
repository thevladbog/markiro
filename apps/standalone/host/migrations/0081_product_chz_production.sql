-- New office defaults have no effect on existing records or station snapshots.
ALTER TABLE products ADD COLUMN chz_production TEXT
    CHECK (chz_production IS NULL OR json_valid(chz_production));
