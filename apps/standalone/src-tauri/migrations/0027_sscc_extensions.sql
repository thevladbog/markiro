-- Preserve rowids, dependent foreign keys and every device cursor. As in 0057
-- on the host, repopulate each original table AFTER recreating it.
PRAGMA defer_foreign_keys = ON;
ALTER TABLE ref_org ADD COLUMN pallet_extension INTEGER NOT NULL DEFAULT 1 CHECK (pallet_extension BETWEEN 0 AND 9);

CREATE TEMP TABLE saved_floor_sscc_blocks AS SELECT rowid AS old_rowid, * FROM floor_sscc_blocks;
DROP TABLE floor_sscc_blocks;
CREATE TABLE floor_sscc_blocks (
  block_id TEXT NOT NULL PRIMARY KEY,
  host_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  issuer_prefix TEXT NOT NULL,
  extension INTEGER NOT NULL CHECK (extension BETWEEN 0 AND 9),
  from_serial INTEGER NOT NULL CHECK (from_serial >= 0),
  to_serial INTEGER NOT NULL,
  next_serial INTEGER NOT NULL,
  received_at TEXT NOT NULL,
  CHECK (to_serial >= from_serial),
  CHECK (next_serial BETWEEN from_serial AND to_serial + 1)
);
INSERT INTO floor_sscc_blocks(rowid, block_id, host_id, device_id, issuer_prefix, extension, from_serial, to_serial, next_serial, received_at)
  SELECT * FROM saved_floor_sscc_blocks;
DROP TABLE saved_floor_sscc_blocks;
CREATE INDEX floor_sscc_blocks_prefix
  ON floor_sscc_blocks (host_id, device_id, issuer_prefix, extension);

CREATE TEMP TABLE saved_floor_block_requests AS SELECT rowid AS old_rowid, * FROM floor_block_requests;
DROP TABLE floor_block_requests;
CREATE TABLE floor_block_requests (
  request_id TEXT NOT NULL PRIMARY KEY,
  host_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  issuer_prefix TEXT NOT NULL,
  extension INTEGER NOT NULL CHECK (extension BETWEEN 0 AND 9),
  requested_at TEXT NOT NULL
);
INSERT INTO floor_block_requests(rowid, request_id, host_id, device_id, issuer_prefix, extension, requested_at)
  SELECT * FROM saved_floor_block_requests;
DROP TABLE saved_floor_block_requests;

CREATE TEMP TABLE saved_floor_pallets AS SELECT rowid AS old_rowid, * FROM floor_pallets;
DROP TABLE floor_pallets;
CREATE TABLE floor_pallets (
  id TEXT NOT NULL PRIMARY KEY,
  host_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  sscc TEXT CHECK (sscc IS NULL OR (length(sscc) = 18 AND sscc NOT GLOB '*[^0-9]*')),
  block_id TEXT,
  serial INTEGER,
  closed_by TEXT,
  disassembled_at TEXT,
  CHECK (CASE WHEN closed_at IS NULL
    THEN sscc IS NULL AND block_id IS NULL AND serial IS NULL AND disassembled_at IS NULL
    ELSE sscc IS NOT NULL AND block_id IS NOT NULL AND serial IS NOT NULL END)
);
INSERT INTO floor_pallets(rowid, id, host_id, device_id, shift_id, opened_at, closed_at, sscc, block_id, serial, closed_by, disassembled_at)
  SELECT * FROM saved_floor_pallets;
DROP TABLE saved_floor_pallets;
CREATE UNIQUE INDEX floor_pallets_sscc ON floor_pallets (sscc) WHERE sscc IS NOT NULL;
CREATE UNIQUE INDEX floor_pallets_open
  ON floor_pallets (host_id, device_id, shift_id) WHERE closed_at IS NULL;
CREATE INDEX floor_pallets_shift ON floor_pallets (host_id, device_id, shift_id);
CREATE TRIGGER floor_pallet_sscc_not_in_assembly
BEFORE UPDATE OF sscc ON floor_pallets
WHEN NEW.sscc IS NOT NULL AND EXISTS (SELECT 1 FROM pallet_assembly_pallets WHERE sscc = NEW.sscc)
BEGIN
  SELECT RAISE(ABORT, 'pallet SSCC already held by warehouse assembly');
END;

CREATE TRIGGER floor_pallets_digit_insert BEFORE INSERT ON floor_pallets
WHEN NEW.sscc IS NOT NULL AND EXISTS (
  SELECT 1 FROM floor_sscc_blocks WHERE block_id=NEW.block_id
  AND CAST(extension AS TEXT) <> substr(NEW.sscc,1,1)
)
BEGIN
  SELECT RAISE(ABORT, 'CHECK constraint failed: pallet SSCC digit differs from its block');
END;

CREATE TRIGGER floor_pallets_digit_update BEFORE UPDATE OF block_id,sscc ON floor_pallets
WHEN NEW.sscc IS NOT NULL AND EXISTS (
  SELECT 1 FROM floor_sscc_blocks WHERE block_id=NEW.block_id
  AND CAST(extension AS TEXT) <> substr(NEW.sscc,1,1)
)
BEGIN
  SELECT RAISE(ABORT, 'CHECK constraint failed: pallet SSCC digit differs from its block');
END;
