//! A roll's printed number survives a rollback. A reservation, unlike a
//! number, can only come from the same site's live history and the same roll.
use super::{open_read_only, raise_to, table_names, Visit, SHIFT_NUMBER_MARGIN};
use sqlx::{ConnectOptions, Connection, SqliteConnection};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

pub(super) async fn numbers(
    conn: &mut SqliteConnection,
    tables: &BTreeSet<String>,
) -> Result<BTreeMap<String, i64>, sqlx::Error> {
    let mut result = BTreeMap::new();
    if tables.contains("sscc_pool_number_floors") {
        result = sqlx::query_as("SELECT issue_year,last_seq FROM sscc_pool_number_floors")
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
    }
    if tables.contains("sscc_pools") {
        // 0079 predates numbering. 0080 assigns consecutive numbers by year.
        let numbered: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('sscc_pools') WHERE name='pool_seq')",
        )
        .fetch_one(&mut *conn)
        .await?;
        let source = if numbered {
            "SELECT substr(created_at,1,4), max(pool_seq) FROM sscc_pools GROUP BY 1"
        } else {
            "SELECT substr(created_at,1,4), count(*) FROM sscc_pools GROUP BY 1"
        };
        for (year, n) in sqlx::query_as(source).fetch_all(&mut *conn).await? {
            raise_to(&mut result, year, n);
        }
    }
    Ok(result)
}

pub(super) async fn reserve_numbers(
    tx: &mut SqliteConnection,
    copy: &super::Floors,
    known: &super::Floors,
    years_since_copy: std::ops::RangeInclusive<i32>,
    history_known: bool,
) -> Result<(), sqlx::Error> {
    let mut years = copy.pool_numbers.clone();
    for (year, &n) in &known.pool_numbers {
        raise_to(&mut years, year.clone(), n);
    }
    // The shift keys are MONYY. Rolls use the four-digit UTC issue year.
    // The margin reduces the risk of a repeated paper number, but cannot
    // prove uniqueness. Keep UUID export directories across later restores.
    let mut uncertain = copy.uncertain_roll_years.clone();
    uncertain.extend(known.uncertain_roll_years.iter().cloned());
    if !history_known {
        for year in years_since_copy {
            let key = format!("{year:04}");
            uncertain.insert(key.clone());
            let value = years.entry(key).or_default();
            *value = value.saturating_add(SHIFT_NUMBER_MARGIN);
        }
    }
    for (year, n) in years {
        sqlx::query("INSERT INTO sscc_pool_number_floors(issue_year,last_seq,history_incomplete) VALUES(?,?,?)
         ON CONFLICT(issue_year) DO UPDATE SET last_seq=max(last_seq,excluded.last_seq),
         history_incomplete=max(history_incomplete,excluded.history_incomplete)")
        .bind(&year).bind(n).bind(uncertain.contains(&year)).execute(&mut *tx).await?;
    }
    Ok(())
}

pub(super) async fn restore_bindings(
    tx: &mut SqliteConnection,
    path: &Path,
) -> Result<(), sqlx::Error> {
    // Visit also removes any transient sidecars the reader had to create.
    let visit = Visit::begin(path);
    let result = async {
        let mut source = open_read_only(path, false).connect().await?;
        let result = carry(&mut source, tx).await;
        source.close().await?;
        result
    }
    .await;
    visit.end();
    result
}

async fn carry(
    source: &mut SqliteConnection,
    tx: &mut SqliteConnection,
) -> Result<(), sqlx::Error> {
    if !table_names(source).await?.contains("sscc_pool_items") {
        return Ok(());
    }
    let epoch = "SELECT dataset_epoch FROM site WHERE id=1";
    if sqlx::query_scalar::<_, Option<String>>(epoch)
        .fetch_one(&mut *source)
        .await?
        != sqlx::query_scalar::<_, Option<String>>(epoch)
            .fetch_one(&mut *tx)
            .await?
    {
        return Ok(());
    }

    // Work in bounded pages even after years of use. Keep the staging
    // transaction independent of the read-only, potentially WAL-backed source.
    sqlx::query(
        "CREATE TEMP TABLE restore_grants(
        sscc TEXT PRIMARY KEY, block_id TEXT UNIQUE, prefix TEXT, extension INTEGER, serial INTEGER,
        device_id TEXT, request_id TEXT, issued_at TEXT, shift_id TEXT, assigned INTEGER NOT NULL,
        UNIQUE(prefix,extension,serial))",
    )
    .execute(&mut *tx)
    .await?;
    let mut after = 0_i64;
    loop {
        let (last, batch): (Option<i64>, String) = sqlx::query_as(
            "SELECT max(r),json_group_array(json_object(
              'sscc',sscc,'pool',pool_id,'kind',kind,'shift',claim_shift,'serial',serial,
              'prefix',issuer_prefix,'extension',extension,'block',block_id,
              'device',device_id,'request',request_id,'issued',issued_at,'revoked',revoked_at,
              'available',assigned AND consumed_through IS NULL AND revoked_at IS NULL))
             FROM (SELECT i.rowid AS r,i.*,b.device_id,b.request_id,b.issued_at,b.revoked_at,b.consumed_through
              FROM sscc_pool_items i JOIN sscc_blocks b ON b.id=i.block_id
              JOIN devices d ON d.id=b.device_id
              WHERE i.rowid>? AND i.held_at IS NULL AND i.spoiled_at IS NULL
               AND b.issuer_prefix=i.issuer_prefix AND b.extension=i.extension
               AND b.from_serial=i.serial AND b.to_serial=i.serial
               AND d.revoked_at IS NULL
              ORDER BY i.rowid LIMIT 512)",
        )
        .bind(after)
        .fetch_one(&mut *source)
        .await?;
        let Some(last) = last else { break };
        after = last;
        // A grant can predate the backup and be revoked later. Apply that
        // change only to the same block, device and label in the copy.
        sqlx::query(
            "UPDATE sscc_blocks AS b SET revoked_at=j.value->>'revoked'
             FROM json_each(?) j JOIN sscc_pool_items i ON i.sscc=j.value->>'sscc'
             WHERE (j.value->>'revoked') IS NOT NULL AND b.revoked_at IS NULL
              AND b.id=j.value->>'block' AND i.block_id=b.id AND b.device_id=j.value->>'device'
              AND i.pool_id=j.value->>'pool' AND i.claim_shift IS (j.value->>'shift')",
        )
        .bind(&batch)
        .execute(&mut *tx)
        .await?;
        // The copy can still mark a label as unused that its station
        // consumed after the copy. Remove only that exact allocation from
        // available stock, without inventing a consumption or receipt.
        sqlx::query(
            "UPDATE sscc_pool_items AS i SET assigned=0
             FROM json_each(?) j JOIN sscc_blocks b ON b.id=j.value->>'block'
             WHERE (j.value->>'available')=0 AND i.assigned=1 AND i.block_id=b.id
              AND i.sscc=j.value->>'sscc' AND b.device_id=j.value->>'device'
              AND i.pool_id=j.value->>'pool' AND i.claim_shift IS (j.value->>'shift')",
        )
        .bind(&batch)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO restore_grants
            SELECT i.sscc,j.value->>'block',i.issuer_prefix,i.extension,i.serial,
              d.id,j.value->>'request',j.value->>'issued',j.value->>'shift',j.value->>'available'
            FROM json_each(?) j
            JOIN sscc_pool_items i ON i.sscc=j.value->>'sscc'
            JOIN sscc_pools p ON i.pool_id=p.id
            JOIN devices d ON d.id=j.value->>'device'
            LEFT JOIN shifts s ON s.id=j.value->>'shift'
            LEFT JOIN counterparty_sscc owner ON owner.counterparty_id=s.counterparty_id
            WHERE (j.value->>'revoked') IS NULL AND i.pool_id=j.value->>'pool' AND i.kind=j.value->>'kind'
              AND i.serial=j.value->>'serial' AND i.extension=j.value->>'extension'
              AND i.issuer_prefix=j.value->>'prefix' AND i.block_id IS NULL
              AND i.held_at IS NULL AND i.spoiled_at IS NULL
              AND d.revoked_at IS NULL AND d.kind IN ('station','handheld')
              AND (((j.value->>'shift') IS NULL AND p.shift_id IS NULL AND i.kind='pallet')
                OR (s.sscc_pool IS NOT NULL AND owner.counterparty_id IS p.counterparty_id
                  AND (i.kind='box' OR s.pallets_enabled)
                  AND ((p.shift_id IS NULL AND s.sscc_pool->>'source'='general')
                    OR (p.shift_id=s.id AND s.sscc_pool->>'source'='shift'))))
              AND NOT EXISTS(SELECT 1 FROM sscc_blocks b WHERE b.id=j.value->>'block'
               OR (b.device_id=d.id AND b.request_id=j.value->>'request'))",
        )
        .bind(batch)
        .execute(&mut *tx)
        .await?;
    }
    // A conflicting range of any device, even a revoked one, wins. Such
    // labels stay under the ordinary restore hold for a person to check.
    sqlx::query(
        "DELETE FROM restore_grants WHERE sscc IN (
      SELECT g.sscc FROM sscc_blocks b CROSS JOIN restore_grants g
      WHERE g.prefix=b.issuer_prefix AND g.extension=b.extension
        AND g.serial BETWEEN b.from_serial AND b.to_serial)",
    )
    .execute(&mut *tx)
    .await?;
    // Only the original device retains unspent offline allocations.
    // Only its actual closing fact can consume the reservation.
    sqlx::query("INSERT INTO sscc_blocks(id,issuer_prefix,extension,device_id,request_id,from_serial,to_serial,issued_at)
      SELECT block_id,prefix,extension,device_id,request_id,serial,serial,issued_at FROM restore_grants")
      .execute(&mut *tx).await?;
    sqlx::query(
        "UPDATE sscc_pool_items AS i SET block_id=g.block_id,claim_shift=g.shift_id,assigned=g.assigned
      FROM restore_grants AS g WHERE i.sscc=g.sscc",
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query("DROP TABLE temp.restore_grants")
        .execute(tx)
        .await?;
    Ok(())
}
