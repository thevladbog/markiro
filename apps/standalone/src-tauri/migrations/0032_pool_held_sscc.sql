-- Every scan checks past claims across all pairings and shifts. Unclaimed
-- stock and pending requests do not participate in this lookup.
CREATE INDEX floor_pool_held_sscc ON floor_pool_labels (sscc)
  WHERE state IN ('active', 'used');
