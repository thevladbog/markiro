-- If the current database could not be read on restore, a station may be
-- the only witness to blocks issued after the copy under a different digit.
ALTER TABLE sscc_counters ADD COLUMN history_incomplete INTEGER NOT NULL DEFAULT 0
  CHECK (history_incomplete IN (0, 1));
-- Only re-registered ranges whose role was lost can be used for a warehouse
-- pallet without making future blocks of this digit pallet ranges.
ALTER TABLE sscc_blocks ADD COLUMN recovered_role_unknown INTEGER NOT NULL DEFAULT 0
  CHECK (recovered_role_unknown IN (0, 1));
