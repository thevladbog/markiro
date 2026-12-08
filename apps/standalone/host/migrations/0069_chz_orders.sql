-- Catalog replacement clears site.restore_epoch for the production facts
-- workflow. It cannot certify the state of external orders preserved in SQLite.
ALTER TABLE site ADD COLUMN chz_order_restore_epoch TEXT;

-- Product and participant fields are snapshots. A replacement of the business
-- dataset must keep externally issued orders and paid codes even if the
-- original catalog row is removed.
CREATE TABLE chz_orders (
    id TEXT PRIMARY KEY NOT NULL,
    product_id TEXT NOT NULL,
    product_name TEXT NOT NULL,
    gtin TEXT NOT NULL,
    product_group TEXT NOT NULL CHECK (product_group IN ('milk', 'chemistry')),
    participant_inn TEXT NOT NULL,
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    oms_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 150000),
    template_id INTEGER NOT NULL CHECK (template_id IN (20, 46, 47)),
    release_method TEXT NOT NULL CHECK (release_method IN ('PRODUCTION', 'IMPORT')),
    payment_type INTEGER NOT NULL CHECK (payment_type IN (1, 2)),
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
    CHECK ((status IN ('reserved', 'cancelled')) = (attempt_id IS NULL)),
    CHECK ((status IN ('submitted', 'complete')) = (order_id IS NOT NULL)),
    CHECK ((status = 'complete') = (received_count = quantity)),
    CHECK ((receive_attempt_id IS NULL) = (receive_quantity IS NULL)),
    CHECK (receive_attempt_id IS NULL OR order_id IS NOT NULL)
);
CREATE UNIQUE INDEX chz_orders_external_id ON chz_orders (environment, oms_id, order_id);
CREATE UNIQUE INDEX chz_orders_unresolved_send ON chz_orders (environment, oms_id, participant_inn, gtin)
    WHERE status IN ('reserved','sending','unknown');
CREATE INDEX chz_orders_recent ON chz_orders (created_at DESC, id DESC);

-- Retain all request IDs, including definitively refused requests, so a replay
-- of an already granted request cannot authorize another remote read.
CREATE TABLE chz_order_receive_attempts (
    order_local_id TEXT NOT NULL REFERENCES chz_orders (id),
    attempt_id TEXT NOT NULL,
    phase TEXT NOT NULL CHECK (phase IN ('active', 'released', 'stored', 'confirmed')),
    started_at TEXT,
    PRIMARY KEY (order_local_id, attempt_id)
);

CREATE TABLE chz_order_blocks (
    order_local_id TEXT NOT NULL,
    block_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    first_n INTEGER NOT NULL CHECK (first_n > 0),
    count INTEGER NOT NULL CHECK (count BETWEEN 1 AND 1000),
    report_due_at TEXT,
    PRIMARY KEY (order_local_id, block_id),
    UNIQUE (order_local_id, first_n),
    FOREIGN KEY (order_local_id, attempt_id) REFERENCES chz_order_receive_attempts (order_local_id, attempt_id)
);

CREATE TABLE chz_order_codes (
    order_local_id TEXT NOT NULL,
    n INTEGER NOT NULL CHECK (n > 0),
    block_id TEXT NOT NULL,
    environment TEXT NOT NULL,
    raw TEXT NOT NULL,
    cis TEXT NOT NULL,
    PRIMARY KEY (order_local_id, n),
    UNIQUE (environment, cis),
    FOREIGN KEY (order_local_id, block_id) REFERENCES chz_order_blocks (order_local_id, block_id),
    FOREIGN KEY (order_local_id, environment) REFERENCES chz_orders (id, environment)
);
