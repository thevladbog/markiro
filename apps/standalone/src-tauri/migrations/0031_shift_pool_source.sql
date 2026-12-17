-- The list is available offline before a planned shift has a frozen snapshot.
ALTER TABLE floor_shifts ADD COLUMN pool_source TEXT CHECK(pool_source IN ('general','shift'));
