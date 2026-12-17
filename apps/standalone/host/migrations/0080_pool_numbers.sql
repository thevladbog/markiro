-- One sequence per issue year (UTC), shared by general and shift pools.
-- The insertion order breaks ties between rolls created in the same second.
ALTER TABLE sscc_pools ADD COLUMN pool_seq INTEGER NOT NULL DEFAULT 1 CHECK(pool_seq > 0);
WITH numbered AS MATERIALIZED (
  SELECT id, row_number() OVER (
    PARTITION BY substr(created_at,1,4) ORDER BY created_at, rowid
  ) AS seq FROM sscc_pools
)
UPDATE sscc_pools SET pool_seq=(SELECT seq FROM numbered WHERE numbered.id=sscc_pools.id);
CREATE UNIQUE INDEX sscc_pool_year_seq ON sscc_pools(substr(created_at,1,4),pool_seq);
-- Three digits are a minimum: do not wrap or block production after 999.
ALTER TABLE sscc_pools ADD COLUMN number TEXT GENERATED ALWAYS AS
  ('P' || substr(created_at,3,2) || printf('%03d',pool_seq)) VIRTUAL;
