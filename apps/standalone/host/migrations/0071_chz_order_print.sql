CREATE TABLE chz_order_print_jobs (
    id TEXT PRIMARY KEY NOT NULL,
    order_local_id TEXT NOT NULL REFERENCES chz_orders(id),
    epoch TEXT NOT NULL,
    device_id TEXT NOT NULL,
    first INTEGER NOT NULL CHECK (first > 0),
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 500),
    template TEXT NOT NULL CHECK (template IN ('product_v1','code_v1','square20_v1','round20_v1')),
    queue TEXT,
    state TEXT NOT NULL CHECK (state IN ('preparing','queued','unknown','failed','saved','confirmed')),
    spooler_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    actor TEXT NOT NULL,
    UNIQUE (id, order_local_id)
);
CREATE INDEX chz_order_print_jobs_by_order ON chz_order_print_jobs(order_local_id, created_at DESC, id);

CREATE TABLE chz_order_printed_codes (
    job_id TEXT NOT NULL,
    order_local_id TEXT NOT NULL,
    n INTEGER NOT NULL,
    confirmed_at TEXT NOT NULL,
    actor TEXT NOT NULL,
    is_first INTEGER NOT NULL CHECK (is_first IN (0,1)),
    PRIMARY KEY (job_id,n),
    FOREIGN KEY (job_id,order_local_id) REFERENCES chz_order_print_jobs(id,order_local_id),
    FOREIGN KEY (order_local_id,n) REFERENCES chz_order_codes(order_local_id,n)
);
CREATE UNIQUE INDEX chz_order_first_print ON chz_order_printed_codes(order_local_id,n) WHERE is_first=1;
CREATE INDEX chz_order_printed_by_code ON chz_order_printed_codes(order_local_id,n);
