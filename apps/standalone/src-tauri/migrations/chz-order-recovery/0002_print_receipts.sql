CREATE TABLE chz_print_receipts (
    host_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    epoch TEXT NOT NULL,
    receipt TEXT NOT NULL,
    PRIMARY KEY (host_id, device_id, order_id, job_id, epoch)
) WITHOUT ROWID;
