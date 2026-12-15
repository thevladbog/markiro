-- Lookup a scanned pallet on a registry miss without scanning every box.
CREATE INDEX registry_by_pallet_sscc ON pallet_registry_boxes
  (host_id, device_id, json_extract(payload, '$.palletSscc'))
  WHERE json_extract(payload, '$.palletSscc') IS NOT NULL;
