-- An office may prove it did not send an OMS request even if it lost the
-- LAN grant reply. Keep the abandoned attempt ID, including when a delayed
-- grant reaches the host after the abort.
CREATE TABLE chz_order_aborted_sends (
    order_local_id TEXT NOT NULL REFERENCES chz_orders (id),
    attempt_id TEXT NOT NULL,
    PRIMARY KEY (order_local_id, attempt_id)
);
