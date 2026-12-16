-- Refresh boxes previously cached without the optional counterparty issuer.
-- Keep the offline copy usable until the next successful connection.
UPDATE pallet_registry_state SET until_at = '';
