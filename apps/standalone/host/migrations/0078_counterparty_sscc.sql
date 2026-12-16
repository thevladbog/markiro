-- No row means the organisation issues SSCCs, including for all pre-upgrade shifts.
-- Serial reservations remain global for each (prefix, extension), never per customer.
CREATE TABLE counterparty_sscc (
    counterparty_id TEXT PRIMARY KEY NOT NULL REFERENCES counterparties(id),
    issuer_prefix TEXT NOT NULL CHECK (length(issuer_prefix) BETWEEN 4 AND 12
        AND issuer_prefix NOT GLOB '*[^0-9]*'),
    box_extension INTEGER NOT NULL CHECK (box_extension BETWEEN 0 AND 9),
    pallet_extension INTEGER NOT NULL CHECK (pallet_extension BETWEEN 0 AND 9
        AND pallet_extension <> box_extension),
    FOREIGN KEY (issuer_prefix, box_extension) REFERENCES sscc_counters(issuer_prefix, extension),
    FOREIGN KEY (issuer_prefix, pallet_extension) REFERENCES sscc_counters(issuer_prefix, extension)
);
CREATE INDEX counterparty_sscc_prefix ON counterparty_sscc(issuer_prefix);
CREATE INDEX shifts_counterparty_status ON shifts(counterparty_id, status);

-- A shared range stays protected while any assigned customer has a working shift.
CREATE VIEW counterparty_sscc_ranges AS
WITH assignments AS (
    SELECT issuer_prefix, box_extension AS extension, 0 AS pallet, counterparty_id FROM counterparty_sscc
    UNION ALL
    SELECT issuer_prefix, pallet_extension, 1, counterparty_id FROM counterparty_sscc
)
SELECT issuer_prefix, extension, pallet, MAX(EXISTS(
    SELECT 1 FROM shifts s JOIN products p ON p.id=s.product_id
    WHERE s.counterparty_id=a.counterparty_id AND s.status IN ('planned','active') AND p.demo=0
)) AS locked
FROM assignments a GROUP BY issuer_prefix, extension, pallet;
