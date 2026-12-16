-- Expand UNIT order profiles. Keep snapshot data, rowids and every child
-- (including issued codes and first-print receipts). As in 0075, restore
-- rows into the table under its original name before the transaction commits.
PRAGMA defer_foreign_keys = ON;
CREATE TEMP TABLE saved_chz_orders AS SELECT rowid AS old_rowid, * FROM chz_orders;
DROP TABLE chz_orders;
CREATE TABLE chz_orders (
    id TEXT PRIMARY KEY NOT NULL,
    product_id TEXT NOT NULL,
    product_name TEXT NOT NULL,
    gtin TEXT NOT NULL,
    product_group TEXT NOT NULL,
    participant_inn TEXT NOT NULL,
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    oms_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 150000),
    template_id INTEGER NOT NULL,
    release_method TEXT NOT NULL CHECK (release_method IN ('PRODUCTION', 'IMPORT')),
    payment_type INTEGER CHECK (payment_type IN (1, 2)),
    serial_numbers TEXT NOT NULL CHECK (json_valid(serial_numbers) AND json_type(serial_numbers) = 'array'),
    status TEXT NOT NULL CHECK (status IN ('reserved', 'sending', 'unknown', 'submitted', 'rejected', 'complete', 'cancelled')),
    order_id TEXT,
    received_count INTEGER NOT NULL DEFAULT 0 CHECK (received_count BETWEEN 0 AND quantity),
    attempt_id TEXT UNIQUE,
    receive_attempt_id TEXT,
    receive_quantity INTEGER CHECK (receive_quantity BETWEEN 0 AND 1000),
    buffer_status TEXT CHECK (buffer_status IN ('PENDING','ACTIVE','EXHAUSTED','REJECTED','CLOSED')),
    available_count INTEGER CHECK (available_count BETWEEN 0 AND quantity),
    expires_at TEXT,
    report_due_at TEXT,
    rejection_reason TEXT,
    known_restore_epoch TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (id, environment),
    CHECK (
        (product_group = 'lp' AND template_id IN (10) AND payment_type IS NULL)
        OR (product_group = 'shoes' AND template_id IN (1) AND payment_type IS NULL)
        OR (product_group = 'perfumery' AND template_id IN (9) AND payment_type IS NULL)
        OR (product_group = 'tires' AND template_id IN (7) AND payment_type IS NULL)
        OR (product_group = 'electronics' AND template_id IN (8) AND payment_type IS NULL)
        OR (product_group = 'milk' AND template_id IN (20) AND payment_type IS NOT NULL)
        OR (product_group = 'bicycle' AND template_id IN (11) AND payment_type IS NOT NULL)
        OR (product_group = 'wheelchairs' AND template_id IN (12) AND payment_type IS NOT NULL)
        OR (product_group = 'water' AND template_id IN (16) AND payment_type IS NOT NULL)
        OR (product_group = 'beer' AND template_id IN (18) AND payment_type IS NOT NULL)
        OR (product_group = 'bio' AND template_id IN (23, 30) AND payment_type IS NOT NULL)
        OR (product_group = 'antiseptic' AND template_id IN (25, 31) AND payment_type IS NOT NULL)
        OR (product_group = 'petfood' AND template_id IN (26, 41) AND payment_type IS NOT NULL)
        OR (product_group = 'seafood' AND template_id IN (27, 38) AND payment_type IS NOT NULL)
        OR (product_group = 'nabeer' AND template_id IN (28) AND payment_type IS NOT NULL)
        OR (product_group = 'softdrinks' AND template_id IN (29) AND payment_type IS NOT NULL)
        OR (product_group = 'meat' AND template_id IN (32, 74) AND payment_type IS NOT NULL)
        OR (product_group = 'vetpharma' AND template_id IN (50) AND payment_type IS NOT NULL)
        OR (product_group = 'toys' AND template_id IN (34, 59) AND payment_type IS NOT NULL)
        OR (product_group = 'radio' AND template_id IN (36, 37) AND payment_type IS NOT NULL)
        OR (product_group = 'titan' AND template_id IN (39) AND payment_type IS NULL)
        OR (product_group = 'conserve' AND template_id IN (48, 49) AND payment_type IS NOT NULL)
        OR (product_group = 'vegetableoil' AND template_id IN (40, 51) AND payment_type IS NOT NULL)
        OR (product_group = 'opticfiber' AND template_id IN (44, 45) AND payment_type IS NULL)
        OR (product_group = 'chemistry' AND template_id IN (46, 47) AND payment_type IS NOT NULL)
        OR (product_group = 'books' AND template_id IN (52) AND payment_type IS NULL)
        OR (product_group = 'grocery' AND template_id IN (42, 43) AND payment_type IS NOT NULL)
        OR (product_group = 'construction' AND template_id IN (53, 54) AND payment_type IS NOT NULL)
        OR (product_group = 'fire' AND template_id IN (55, 56) AND payment_type IS NULL)
        OR (product_group = 'heater' AND template_id IN (57, 58) AND payment_type IS NULL)
        OR (product_group = 'cableraw' AND template_id IN (62, 63) AND payment_type IS NULL)
        OR (product_group = 'autofluids' AND template_id IN (60, 61) AND payment_type IS NOT NULL)
        OR (product_group = 'polymer' AND template_id IN (64, 65) AND payment_type IS NULL)
        OR (product_group = 'sweets' AND template_id IN (66, 67) AND payment_type IS NOT NULL)
        OR (product_group = 'carparts' AND template_id IN (68, 69) AND payment_type IS NULL)
        OR (product_group = 'furslp' AND template_id IN (85) AND payment_type IS NOT NULL)
        OR (product_group = 'nicotindev' AND template_id IN (70, 71) AND payment_type IS NOT NULL)
        OR (product_group = 'gadgets' AND template_id IN (72, 73) AND payment_type IS NOT NULL)
        OR (product_group = 'frozen' AND template_id IN (83, 84) AND payment_type IS NULL)
        OR (product_group = 'fertilizers' AND template_id IN (81, 82) AND payment_type IS NOT NULL)
        OR (product_group = 'homeware' AND template_id IN (77, 78) AND payment_type IS NULL)
        OR (product_group = 'vetbio' AND template_id IN (75, 76) AND payment_type IS NULL)
        OR (product_group = 'industrial' AND template_id IN (80) AND payment_type IS NULL)
        OR (product_group = 'pyrotechnics' AND template_id IN (86, 87) AND payment_type IS NULL)
    ),
    CHECK ((status IN ('reserved', 'cancelled')) = (attempt_id IS NULL)),
    CHECK ((status IN ('submitted', 'complete')) = (order_id IS NOT NULL)),
    CHECK ((status = 'complete') = (received_count = quantity)),
    CHECK ((receive_attempt_id IS NULL) = (receive_quantity IS NULL)),
    CHECK (receive_attempt_id IS NULL OR order_id IS NOT NULL)
);
INSERT INTO chz_orders(rowid, id, product_id, product_name, gtin, product_group, participant_inn, environment, oms_id, quantity, template_id, release_method, payment_type, serial_numbers, status, order_id, received_count, attempt_id, receive_attempt_id, receive_quantity, buffer_status, available_count, expires_at, report_due_at, rejection_reason, known_restore_epoch, created_at, updated_at)
    SELECT * FROM saved_chz_orders;
DROP TABLE saved_chz_orders;

CREATE UNIQUE INDEX chz_orders_external_id ON chz_orders (environment, oms_id, order_id);
CREATE UNIQUE INDEX chz_orders_unresolved_send ON chz_orders (environment, oms_id, participant_inn, gtin)
    WHERE status IN ('reserved','sending','unknown');
CREATE INDEX chz_orders_recent ON chz_orders (created_at DESC, id DESC);
