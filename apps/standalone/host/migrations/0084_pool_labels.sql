-- A dedicated roll may physically leave the printer before anyone marks it
-- printed. Keep its original model off the high-traffic pool summary.
CREATE TABLE sscc_pool_labels (
  pool_id TEXT PRIMARY KEY NOT NULL REFERENCES sscc_pools(id),
  production_date TEXT NOT NULL,
  box_capacity INTEGER NOT NULL CHECK (box_capacity > 0),
  pallet_box_capacity INTEGER CHECK (pallet_box_capacity > 0),
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot) AND json_type(snapshot) = 'object')
);

-- Only a shift already open at issue had immutable product and layout data.
-- Audit ids order transactions even if the host clock repeats or rolls back.
-- Never infer a planned roll's contents from a later opening or today's catalog.
INSERT INTO sscc_pool_labels(pool_id, production_date, box_capacity, pallet_box_capacity, snapshot)
SELECT p.id, s.production_date, s.box_capacity, s.pallet_box_capacity, s.snapshot
FROM sscc_pools p JOIN shifts s ON s.id = p.shift_id
WHERE s.snapshot IS NOT NULL AND EXISTS (
  SELECT 1 FROM audit_log issued JOIN audit_log opened ON opened.id < issued.id
  WHERE issued.target_id = p.id AND issued.target_type = 'sscc_pool'
    AND issued.action = 'sscc.pool.issue' AND issued.result = 'ok'
    AND opened.target_id = s.id AND opened.target_type = 'shift'
    AND opened.action = 'shift.open' AND opened.result = 'ok'
);

-- Held labels can be checked back in. Revoked but consumed labels remain
-- evidence of actual packages. Only permanently unusable stock is excluded.
CREATE VIEW sscc_usable_shift_pools AS
SELECT p.id, p.shift_id FROM sscc_pools p
WHERE p.shift_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM sscc_pool_items i LEFT JOIN sscc_blocks b ON b.id = i.block_id
  WHERE i.pool_id = p.id AND i.spoiled_at IS NULL
    AND (b.revoked_at IS NULL OR b.consumed_through IS NOT NULL)
);
