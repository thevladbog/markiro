-- Separate from automatically consumed ranges. A claim survives process and
-- scanner restarts. A close consumes it in the same transaction as the outbox.
CREATE TABLE floor_pool_labels (
 host_id TEXT NOT NULL, device_id TEXT NOT NULL, shift_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('box','pallet')), sscc TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('assigned','pending','active','used')),
 block_id TEXT UNIQUE, request_id TEXT, payload TEXT,
 PRIMARY KEY(host_id,device_id,shift_id,kind,sscc)
);
CREATE UNIQUE INDEX floor_pool_active ON floor_pool_labels(host_id,device_id,shift_id,kind)
 WHERE state='active';
CREATE TABLE floor_pool_early (
 host_id TEXT NOT NULL, device_id TEXT NOT NULL, shift_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('box','pallet')),
 quantity INTEGER NOT NULL CHECK(quantity>0),
 PRIMARY KEY(host_id,device_id,shift_id,kind)
);
CREATE TABLE floor_warehouse_roll (
 host_id TEXT NOT NULL, device_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('auto','first','last')),
 PRIMARY KEY(host_id,device_id)
);
