-- An issued label consumes its serial immediately, independently of packing.
ALTER TABLE shifts ADD COLUMN sscc_pool TEXT CHECK (sscc_pool IS NULL OR json_valid(sscc_pool));
CREATE TABLE sscc_pools (
 id TEXT PRIMARY KEY NOT NULL,
 request_id TEXT NOT NULL UNIQUE,
 payload TEXT NOT NULL,
 created_at TEXT NOT NULL,
 counterparty_id TEXT REFERENCES counterparties(id),
 shift_id TEXT REFERENCES shifts(id),
 issuer_prefix TEXT NOT NULL,
 box_extension INTEGER NOT NULL,
 pallet_extension INTEGER NOT NULL,
 boxes INTEGER NOT NULL, pallets INTEGER NOT NULL, copies INTEGER NOT NULL,
 printed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sscc_pools_shift ON sscc_pools(shift_id);
CREATE TABLE sscc_pool_items (
 sscc TEXT PRIMARY KEY NOT NULL CHECK (length(sscc)=18),
 pool_id TEXT NOT NULL REFERENCES sscc_pools(id),
 position INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('box','pallet')),
 serial INTEGER NOT NULL, extension INTEGER NOT NULL, issuer_prefix TEXT NOT NULL,
 held_at TEXT, spoiled_at TEXT, block_id TEXT UNIQUE REFERENCES sscc_blocks(id),
 claim_shift TEXT REFERENCES shifts(id), assigned INTEGER NOT NULL DEFAULT 0,
 UNIQUE(pool_id,position), UNIQUE(issuer_prefix,extension,serial)
);
CREATE INDEX sscc_stock_remaining ON sscc_pool_items(pool_id,kind) WHERE block_id IS NULL AND held_at IS NULL AND spoiled_at IS NULL;
CREATE INDEX sscc_stock_shift ON sscc_pool_items(claim_shift);

CREATE VIEW sscc_pool_summary AS
SELECT p.*,
 (SELECT count(*) FROM sscc_pool_items i LEFT JOIN sscc_blocks b ON b.id=i.block_id WHERE i.pool_id=p.id AND kind='box'
   AND (i.spoiled_at IS NOT NULL OR i.held_at IS NOT NULL OR (b.revoked_at IS NOT NULL AND b.consumed_through IS NULL))) AS unavailable_boxes,
 (SELECT count(*) FROM sscc_pool_items i WHERE i.pool_id=p.id AND kind='box' AND block_id IS NULL AND held_at IS NULL AND spoiled_at IS NULL) AS free_boxes,
 (SELECT count(*) FROM sscc_pool_items i WHERE i.pool_id=p.id AND kind='pallet' AND block_id IS NULL AND held_at IS NULL AND spoiled_at IS NULL) AS free_pallets,
 (SELECT count(*) FROM sscc_pool_items i JOIN sscc_blocks b ON b.id=i.block_id WHERE i.pool_id=p.id AND b.consumed_through IS NOT NULL) AS used
FROM sscc_pools p;
