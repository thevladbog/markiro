-- Preserve rowids, dependent foreign keys and every device cursor. As in 0057
-- on the host, repopulate each original table AFTER recreating it.
PRAGMA defer_foreign_keys = ON;
ALTER TABLE org_profile ADD COLUMN box_extension INTEGER NOT NULL DEFAULT 0 CHECK (box_extension BETWEEN 0 AND 9);
ALTER TABLE org_profile ADD COLUMN pallet_extension INTEGER NOT NULL DEFAULT 1
  CHECK (pallet_extension BETWEEN 0 AND 9 AND pallet_extension <> box_extension);

CREATE TEMP TABLE saved_sscc_counters AS SELECT rowid AS old_rowid, * FROM sscc_counters;
DROP TABLE sscc_counters;
CREATE TABLE sscc_counters (
  issuer_prefix TEXT NOT NULL
    CHECK (length(issuer_prefix) BETWEEN 4 AND 12 AND issuer_prefix NOT GLOB '*[^0-9]*'),
  extension INTEGER NOT NULL CHECK (extension BETWEEN 0 AND 9),
  next_serial INTEGER NOT NULL CHECK (next_serial >= 0),
  rev INTEGER NOT NULL,
  PRIMARY KEY (issuer_prefix, extension)
);
INSERT INTO sscc_counters(rowid, issuer_prefix, extension, next_serial, rev)
  SELECT * FROM saved_sscc_counters;
DROP TABLE saved_sscc_counters;

CREATE TEMP TABLE saved_sscc_blocks AS SELECT rowid AS old_rowid, * FROM sscc_blocks;
DROP TABLE sscc_blocks;
CREATE TABLE sscc_blocks (
  id TEXT PRIMARY KEY,
  issuer_prefix TEXT NOT NULL,
  extension INTEGER NOT NULL CHECK (extension BETWEEN 0 AND 9),
  device_id TEXT NOT NULL REFERENCES devices (id),
  request_id TEXT NOT NULL,
  from_serial INTEGER NOT NULL CHECK (from_serial >= 0),
  to_serial INTEGER NOT NULL,
  consumed_through INTEGER,
  issued_at TEXT NOT NULL,
  revoked_at TEXT,
  UNIQUE (device_id, request_id),
  CHECK (to_serial >= from_serial),
  FOREIGN KEY (issuer_prefix, extension) REFERENCES sscc_counters (issuer_prefix, extension)
);
INSERT INTO sscc_blocks(rowid, id, issuer_prefix, extension, device_id, request_id, from_serial, to_serial, consumed_through, issued_at, revoked_at)
  SELECT * FROM saved_sscc_blocks;
DROP TABLE saved_sscc_blocks;
CREATE INDEX sscc_blocks_prefix_device ON sscc_blocks (issuer_prefix, extension, device_id);

-- Keep the previous length and first-character check for stored labels. The
-- fact handlers validate all 18 digits on input. A migration must also copy
-- historical rows whose suffix was not constrained by the old table.
CREATE TEMP TABLE saved_pallets AS SELECT rowid AS old_rowid, * FROM pallets;
DROP TABLE pallets;
CREATE TABLE pallets (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL REFERENCES shifts (id),
  device_id TEXT NOT NULL REFERENCES devices (id),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  sscc TEXT,
  block_id TEXT REFERENCES sscc_blocks (id),
  serial INTEGER,
  box_count_reported INTEGER CHECK (box_count_reported IS NULL OR box_count_reported > 0),
  operator_id TEXT,
  print_verified_at TEXT,
  print_skipped_at TEXT,
  disassembled_at TEXT,
  received_at TEXT NOT NULL,
  CHECK ((closed_at IS NULL) = (sscc IS NULL)),
  CHECK ((closed_at IS NULL) = (block_id IS NULL)),
  CHECK ((closed_at IS NULL) = (serial IS NULL)),
  CHECK ((closed_at IS NULL) = (box_count_reported IS NULL)),
  CHECK (disassembled_at IS NULL OR closed_at IS NOT NULL),
  CHECK (sscc IS NULL OR (length(sscc) = 18 AND sscc GLOB '[0-9]*'))
);
INSERT INTO pallets(rowid, id, shift_id, device_id, opened_at, closed_at, sscc, block_id, serial, box_count_reported, operator_id, print_verified_at, print_skipped_at, disassembled_at, received_at)
  SELECT * FROM saved_pallets;
DROP TABLE saved_pallets;
CREATE UNIQUE INDEX pallets_sscc ON pallets (sscc) WHERE sscc IS NOT NULL;
CREATE UNIQUE INDEX pallets_block_serial ON pallets (block_id, serial)
  WHERE block_id IS NOT NULL AND serial IS NOT NULL;
CREATE INDEX pallets_shift ON pallets (shift_id);
CREATE INDEX pallets_list_order ON pallets (ifnull(closed_at, '~'), id);

CREATE TEMP TABLE saved_warehouse_pallets AS SELECT rowid AS old_rowid, * FROM warehouse_pallets;
DROP TABLE warehouse_pallets;
CREATE TABLE warehouse_pallets (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices (id),
  product_id TEXT NOT NULL REFERENCES products (id),
  gtin14 TEXT NOT NULL CHECK (length(gtin14) = 14 AND gtin14 NOT GLOB '*[^0-9]*'),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  sscc TEXT,
  block_id TEXT REFERENCES sscc_blocks (id),
  serial INTEGER,
  box_count_reported INTEGER CHECK (box_count_reported IS NULL OR box_count_reported > 0),
  operator_id TEXT,
  disassembled_at TEXT,
  received_at TEXT NOT NULL,
  disassembly_reason_code TEXT,
  disassembly_reason_text TEXT
    CHECK (disassembly_reason_text IS NULL OR disassembly_reason_code = 'other'),
  disassembly_operator_id TEXT,
  source TEXT NOT NULL DEFAULT 'device' CHECK (source IN ('device', 'cabinet')),
  created_by_user_id TEXT REFERENCES office_users(id),
  creation_request_id TEXT,
  creation_hash TEXT,
  assembly_cancelled_at TEXT,
  lot_number TEXT,
  CHECK ((closed_at IS NULL) = (sscc IS NULL)),
  CHECK ((closed_at IS NULL) = (block_id IS NULL)),
  CHECK ((closed_at IS NULL) = (serial IS NULL)),
  CHECK ((closed_at IS NULL) = (box_count_reported IS NULL)),
  CHECK (disassembled_at IS NULL OR closed_at IS NOT NULL),
  CHECK (sscc IS NULL OR (length(sscc) = 18 AND sscc GLOB '[0-9]*'))
);
INSERT INTO warehouse_pallets(rowid, id, device_id, product_id, gtin14, opened_at, closed_at, sscc, block_id, serial, box_count_reported, operator_id, disassembled_at, received_at, disassembly_reason_code, disassembly_reason_text, disassembly_operator_id, source, created_by_user_id, creation_request_id, creation_hash, assembly_cancelled_at, lot_number)
  SELECT * FROM saved_warehouse_pallets;
DROP TABLE saved_warehouse_pallets;
CREATE UNIQUE INDEX warehouse_pallets_sscc ON warehouse_pallets (sscc) WHERE sscc IS NOT NULL;
CREATE UNIQUE INDEX warehouse_pallets_block_serial ON warehouse_pallets (block_id, serial)
  WHERE block_id IS NOT NULL AND serial IS NOT NULL;
CREATE INDEX warehouse_pallets_device_open ON warehouse_pallets (device_id) WHERE closed_at IS NULL;
CREATE UNIQUE INDEX warehouse_pallets_creation_request ON warehouse_pallets(creation_request_id)
  WHERE creation_request_id IS NOT NULL;
CREATE TRIGGER warehouse_pallets_office_insert BEFORE INSERT ON warehouse_pallets
WHEN (NEW.source='cabinet' AND (NEW.created_by_user_id IS NULL OR NEW.creation_request_id IS NULL
  OR NEW.creation_hash IS NULL OR length(NEW.creation_hash) <> 64 OR NEW.closed_at IS NULL))
  OR (NEW.source='device' AND (NEW.created_by_user_id IS NOT NULL OR NEW.creation_request_id IS NOT NULL OR NEW.creation_hash IS NOT NULL))
BEGIN SELECT RAISE(ABORT, 'warehouse pallet provenance'); END;
CREATE TRIGGER warehouse_pallets_office_update
BEFORE UPDATE OF source,created_by_user_id,creation_request_id,creation_hash,closed_at ON warehouse_pallets
WHEN (NEW.source='cabinet' AND (NEW.created_by_user_id IS NULL OR NEW.creation_request_id IS NULL
  OR NEW.creation_hash IS NULL OR length(NEW.creation_hash) <> 64 OR NEW.closed_at IS NULL))
  OR (NEW.source='device' AND (NEW.created_by_user_id IS NOT NULL OR NEW.creation_request_id IS NOT NULL OR NEW.creation_hash IS NOT NULL))
BEGIN SELECT RAISE(ABORT, 'warehouse pallet provenance'); END;

-- A disconnected warehouse may submit a pallet from an earlier assignment.
-- Keep eligibility with the serial namespace, including the original digit.
ALTER TABLE sscc_counters ADD COLUMN pallet_used INTEGER NOT NULL DEFAULT 0 CHECK (pallet_used IN (0,1));
UPDATE sscc_counters SET pallet_used = 1 WHERE extension = 1;

CREATE TRIGGER pallets_digit_insert BEFORE INSERT ON pallets
WHEN NEW.sscc IS NOT NULL AND EXISTS (
  SELECT 1 FROM sscc_blocks WHERE id=NEW.block_id
  AND CAST(extension AS TEXT) <> substr(NEW.sscc,1,1)
)
BEGIN
  SELECT RAISE(ABORT, 'CHECK constraint failed: pallet SSCC digit differs from its block');
END;

CREATE TRIGGER pallets_digit_update BEFORE UPDATE OF block_id,sscc ON pallets
WHEN NEW.sscc IS NOT NULL AND EXISTS (
  SELECT 1 FROM sscc_blocks WHERE id=NEW.block_id
  AND CAST(extension AS TEXT) <> substr(NEW.sscc,1,1)
)
BEGIN
  SELECT RAISE(ABORT, 'CHECK constraint failed: pallet SSCC digit differs from its block');
END;

CREATE TRIGGER warehouse_pallets_digit_insert BEFORE INSERT ON warehouse_pallets
WHEN NEW.sscc IS NOT NULL AND EXISTS (
  SELECT 1 FROM sscc_blocks WHERE id=NEW.block_id
  AND CAST(extension AS TEXT) <> substr(NEW.sscc,1,1)
)
BEGIN
  SELECT RAISE(ABORT, 'CHECK constraint failed: pallet SSCC digit differs from its block');
END;

CREATE TRIGGER warehouse_pallets_digit_update BEFORE UPDATE OF block_id,sscc ON warehouse_pallets
WHEN NEW.sscc IS NOT NULL AND EXISTS (
  SELECT 1 FROM sscc_blocks WHERE id=NEW.block_id
  AND CAST(extension AS TEXT) <> substr(NEW.sscc,1,1)
)
BEGIN
  SELECT RAISE(ABORT, 'CHECK constraint failed: pallet SSCC digit differs from its block');
END;
