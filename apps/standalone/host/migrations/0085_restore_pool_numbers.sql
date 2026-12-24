-- Reserve the last known paper-roll number even when restoring a database
-- that predates its issue. Do not invent pool or SSCC rows for missing rolls.
CREATE TABLE sscc_pool_number_floors (
    issue_year TEXT NOT NULL PRIMARY KEY CHECK(length(issue_year) = 4),
    last_seq INTEGER NOT NULL CHECK(last_seq >= 0),
    history_incomplete INTEGER NOT NULL DEFAULT 0 CHECK(history_incomplete IN (0,1))
);

-- The site can also replace its business dataset. Its paper numbers stay spent.
INSERT INTO sscc_pool_number_floors(issue_year,last_seq)
SELECT substr(created_at,1,4),max(pool_seq) FROM sscc_pools GROUP BY 1;

CREATE TRIGGER sscc_pool_issued AFTER INSERT ON sscc_pools
BEGIN
    INSERT INTO sscc_pool_number_floors(issue_year,last_seq)
    VALUES(substr(NEW.created_at,1,4),NEW.pool_seq)
    ON CONFLICT(issue_year) DO UPDATE SET last_seq=max(last_seq,excluded.last_seq);
END;
