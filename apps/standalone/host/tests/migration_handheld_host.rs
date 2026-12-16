//! Migrations 0035-0038 of plan ТСД-Х on a database that has the earlier ones (spec 6.4): a host
//! with live shifts, boxes and pallets upgrades without losing a row and gets the new tables.

use std::collections::BTreeSet;
use std::path::Path;

use markiro_host::db::{options, MIGRATOR};
use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};

/// The migrations up to and including `last`.
fn through(last: i64) -> Migrator {
    Migrator {
        migrations: MIGRATOR
            .iter()
            .filter(|migration| migration.version <= last)
            .cloned()
            .collect::<Vec<_>>()
            .into(),
        ..Migrator::DEFAULT
    }
}

async fn pool(path: &Path) -> SqlitePool {
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options(path).create_if_missing(true))
        .await
        .unwrap()
}

async fn tables(pool: &SqlitePool) -> BTreeSet<String> {
    sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'table'")
        .fetch_all(pool)
        .await
        .unwrap()
        .into_iter()
        .collect()
}

#[tokio::test]
async fn the_warehouse_tables_arrive_beside_a_live_database_and_enforce_their_rules() {
    let dir = tempfile::tempdir().unwrap();
    let pool = pool(&dir.path().join("host.db")).await;
    through(34).run(&pool).await.unwrap();
    assert!(!tables(&pool).await.contains("warehouse_pallets"));
    MIGRATOR.run(&pool).await.unwrap();
    let tables = tables(&pool).await;
    for table in [
        "warehouse_pallets",
        "warehouse_pallet_boxes",
        "device_event_receipts",
    ] {
        assert!(tables.contains(table), "{table}");
    }
    // The versions are unique and the new ones are the next free numbers.
    let versions: Vec<i64> = MIGRATOR.iter().map(|migration| migration.version).collect();
    assert_eq!(
        versions.len(),
        versions.iter().collect::<BTreeSet<_>>().len()
    );
    for version in [35, 36] {
        assert!(versions.contains(&version), "{version}");
    }
    // A closed pallet holds its SSCC, block, serial and count together, and matches its block.
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&pool)
        .await
        .unwrap();
    let refused = |sql: &str| {
        let sql = sql.to_owned();
        let pool = pool.clone();
        async move {
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .execute(&pool)
                .await
                .is_err()
        }
    };
    sqlx::query("INSERT INTO sscc_blocks (id,issuer_prefix,extension,device_id,request_id,from_serial,to_serial,issued_at) VALUES ('b','460068200',3,'d','req',1,20,'t')")
        .execute(&pool).await.unwrap();
    let head =
        "INSERT INTO warehouse_pallets (id, device_id, product_id, gtin14, opened_at, received_at";
    assert!(
        refused(&format!(
            "{head}, closed_at) VALUES ('p1','d','pr','04600682000013','t','t','t')"
        ))
        .await
    );
    assert!(
        refused(&format!(
            "{head}, closed_at, sscc, block_id, serial, box_count_reported) \
             VALUES ('p2','d','pr','04600682000013','t','t','t','046006820000015000','b',1,1)"
        ))
        .await,
        "a pallet SSCC must start with the digit of its block"
    );
    assert!(
        !refused(&format!(
            "{head}, closed_at, sscc, block_id, serial, box_count_reported) \
             VALUES ('p2','d','pr','04600682000013','t','t','t','346006820000000014','b',1,1)"
        ))
        .await,
        "an SSCC with its assigned extension is accepted"
    );
    assert!(
        !refused(&format!(
            "{head}) VALUES ('p3','d','pr','04600682000013','t','t')"
        ))
        .await
    );
    // A box stands on one live pallet only; a removed row frees it.
    let add = "INSERT INTO warehouse_pallet_boxes (pallet_id, box_sscc, added_at, record_id, device_id, removed_at) VALUES";
    assert!(
        !refused(&format!(
            "{add} ('p3','046006820000015000','t','r1','d',NULL)"
        ))
        .await
    );
    assert!(
        refused(&format!(
            "{add} ('p3','046006820000015000','t','r2','d',NULL)"
        ))
        .await
    );
    assert!(
        !refused(&format!(
            "{add} ('p3','046006820000015000','t','r3','d','t2')"
        ))
        .await
    );
}

#[tokio::test]
async fn a_closed_box_of_a_live_database_gets_its_change_time_and_an_open_one_gets_none() {
    let dir = tempfile::tempdir().unwrap();
    let pool = pool(&dir.path().join("host.db")).await;
    through(36).run(&pool).await.unwrap();
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&pool)
        .await
        .unwrap();
    for sql in [
        "INSERT INTO boxes (id, shift_id, device_id, opened_at, received_at) \
         VALUES ('open', 's', 'd', '2026-10-08T06:00:00.000Z', '2026-10-08T06:00:00Z')",
        "INSERT INTO boxes (id, shift_id, device_id, opened_at, closed_at, sscc, block_id, serial, \
         item_count_reported, membership_digest, digest_matches, received_at) \
         VALUES ('closed', 's', 'd', '2026-10-08T06:00:00.000Z', '2026-10-08T06:10:00.000Z', \
         '046006820000015000', 'b', 1500, 1, 'x', 1, '2026-10-08T06:11:00Z')",
        "INSERT INTO boxes (id, shift_id, device_id, opened_at, closed_at, sscc, block_id, serial, \
         item_count_reported, membership_digest, digest_matches, disassembled_at, received_at) \
         VALUES ('apart', 's', 'd', '2026-10-08T06:00:00.000Z', '2026-10-08T06:10:00.000Z', \
         '046006820000015010', 'b', 1501, 1, 'x', 1, '2026-10-09T08:00:00.000Z', '2026-10-08T06:11:00Z')",
    ] {
        sqlx::query(sql).execute(&pool).await.unwrap();
    }
    MIGRATOR.run(&pool).await.unwrap();
    let rows: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT id, changed_at FROM boxes ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    // The host's own time of receipt for a closed box; a taken-apart box keeps the later of the two.
    assert_eq!(
        rows,
        vec![
            (
                "apart".to_owned(),
                Some("2026-10-09T08:00:00.000Z".to_owned())
            ),
            ("closed".to_owned(), Some("2026-10-08T06:11:00Z".to_owned())),
            ("open".to_owned(), None),
        ]
    );
}

#[tokio::test]
async fn a_pairing_code_may_name_a_device() {
    let dir = tempfile::tempdir().unwrap();
    let pool = pool(&dir.path().join("host.db")).await;
    through(37).run(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO office_users (id, login, name, role, password_phc, active, created_at, rev) \
         VALUES ('u', 'admin', 'A', 'admin', 'x', 1, 't', 1)",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO pairing_codes (id, code_hash, created_by, created_at, expires_at) \
         VALUES ('c', 'h', 'u', 't', 't2')",
    )
    .execute(&pool)
    .await
    .unwrap();
    MIGRATOR.run(&pool).await.unwrap();
    let device: Option<String> =
        sqlx::query_scalar("SELECT device_id FROM pairing_codes WHERE id = 'c'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(device, None, "an existing code names no device");
    // A code can name only a device that exists.
    let named = sqlx::query(
        "INSERT INTO pairing_codes (id, code_hash, created_by, created_at, expires_at, device_id) \
         VALUES ('d', 'h2', 'u', 't', 't2', 'nobody')",
    )
    .execute(&pool)
    .await;
    assert!(named.is_err(), "device_id references devices");
}

#[tokio::test]
async fn migration_0077_keeps_previously_issued_orders_and_print_receipts() {
    let dir = tempfile::tempdir().unwrap();
    let pool = pool(&dir.path().join("host.db")).await;
    through(76).run(&pool).await.unwrap();
    for sql in [
        "INSERT INTO chz_orders(rowid,id,product_id,product_name,gtin,product_group,participant_inn,environment,oms_id,quantity,template_id,release_method,payment_type,serial_numbers,status,order_id,received_count,attempt_id,created_at,updated_at)
         VALUES (42,'o','p','Молоко','04600682000013','milk','7707083893','sandbox','suz',1,20,'PRODUCTION',1,'[]','complete','issued',1,'sent','t','t')",
        "INSERT INTO chz_order_receive_attempts VALUES ('o','a','confirmed','t')",
        "INSERT INTO chz_order_blocks VALUES ('o','block','a',1,1,NULL)",
        "INSERT INTO chz_order_codes VALUES ('o',1,'block','sandbox','original','cis')",
        "INSERT INTO chz_order_print_jobs VALUES ('j','o','epoch','d',1,1,'code_v1','q','confirmed',1,'t','t','u')",
        "INSERT INTO chz_order_printed_codes VALUES ('j','o',1,'t','u',1)",
        "INSERT INTO chz_order_aborted_sends VALUES ('o','aborted')",
    ] {
        sqlx::query(sql).execute(&pool).await.unwrap();
    }
    MIGRATOR.run(&pool).await.unwrap();
    let saved: (i64, i64, String, String, i64) = sqlx::query_as(
        "SELECT o.rowid,o.payment_type,c.raw,p.confirmed_at,p.is_first FROM chz_orders o
         JOIN chz_order_codes c ON c.order_local_id=o.id
         JOIN chz_order_printed_codes p ON p.order_local_id=o.id AND p.n=c.n
         JOIN chz_order_aborted_sends a ON a.order_local_id=o.id WHERE o.order_id='issued'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(saved, (42, 1, "original".into(), "t".into(), 1));
    assert!(sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(&pool)
        .await
        .unwrap()
        .is_empty());
    sqlx::query("UPDATE chz_orders SET product_group='beer', template_id=18")
        .execute(&pool)
        .await
        .unwrap();
    assert!(sqlx::query("UPDATE chz_orders SET template_id=20")
        .execute(&pool)
        .await
        .is_err());
}

#[tokio::test]
async fn migration_0075_keeps_previous_labels_and_their_issued_ranges() {
    let dir = tempfile::tempdir().unwrap();
    let pool = pool(&dir.path().join("host.db")).await;
    through(74).run(&pool).await.unwrap();
    // An old label with an arbitrary suffix was legal in the 0074 schema. Even
    // such a row must survive the upgrade without rewriting a printed value.
    for sql in [
        "INSERT INTO org_profile (id,name,gln,gs1_prefixes,time_zone,rev) VALUES (1,'Org','4600682000000','[]','Europe/Moscow',1)",
        "INSERT INTO devices (id,kind,name,key_hash,app_version,protocol,paired_at) VALUES ('d','station','line',printf('%064x',7),'1.0',3,'t')",
        "INSERT INTO products (id,gtin14,name,rev) VALUES ('pr','04600682000013','Product',1)",
        "INSERT INTO sscc_counters (issuer_prefix,extension,next_serial,rev) VALUES ('460068200',1,41,3)",
        "INSERT INTO sscc_blocks (id,issuer_prefix,extension,device_id,request_id,from_serial,to_serial,consumed_through,issued_at) VALUES ('b','460068200',1,'d','request',0,40,12,'t')",
        "INSERT INTO warehouse_pallets (id,device_id,product_id,gtin14,opened_at,closed_at,sscc,block_id,serial,box_count_reported,received_at) VALUES ('wp','d','pr','04600682000013','t','t','1460068200000000p1','b',1,1,'t')",
    ] {
        sqlx::query(sql).execute(&pool).await.unwrap();
    }
    MIGRATOR.run(&pool).await.unwrap();
    let settings: (i64, i64) =
        sqlx::query_as("SELECT box_extension,pallet_extension FROM org_profile")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(settings, (0, 1));
    let row: (String, i64, i64, i64) = sqlx::query_as(
        "SELECT w.sscc,b.consumed_through,c.next_serial,c.pallet_used \
         FROM warehouse_pallets w JOIN sscc_blocks b ON w.block_id=b.id \
         JOIN sscc_counters c USING(issuer_prefix,extension) WHERE w.id='wp'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(row, ("1460068200000000p1".to_owned(), 12, 41, 1));
    assert!(sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(&pool)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn migration_0078_keeps_legacy_prefixes_and_reserved_numbers_without_opt_in() {
    let dir = tempfile::tempdir().unwrap();
    let pool = pool(&dir.path().join("host.db")).await;
    through(77).run(&pool).await.unwrap();
    let prefixes = r#"["4601234","4609876"]"#;
    sqlx::query("INSERT INTO counterparties(id,name,gln,gs1_prefixes,rev) VALUES('c','Берег','4601234000017',?,1)")
        .bind(prefixes).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO sscc_counters(issuer_prefix,extension,next_serial,rev) VALUES('4601234',2,260,5),('4601234',3,80,5)")
        .execute(&pool).await.unwrap();
    MIGRATOR.run(&pool).await.unwrap();
    let legacy:(String,Option<String>)=sqlx::query_as(
        "SELECT c.gs1_prefixes,s.issuer_prefix FROM counterparties c LEFT JOIN counterparty_sscc s ON s.counterparty_id=c.id WHERE c.id='c'"
    ).fetch_one(&pool).await.unwrap();
    assert_eq!(legacy, (prefixes.to_owned(), None));
    assert!(
        sqlx::query("INSERT INTO counterparty_sscc VALUES ('c','4601234',2,2)")
            .execute(&pool)
            .await
            .is_err()
    );
    assert!(
        sqlx::query("INSERT INTO counterparty_sscc VALUES ('c','4601234',2,4)")
            .execute(&pool)
            .await
            .is_err()
    );
    sqlx::query("INSERT INTO counterparty_sscc VALUES ('c','4601234',2,3)")
        .execute(&pool)
        .await
        .unwrap();
    let starts: Vec<i64> = sqlx::query_scalar(
        "SELECT next_serial FROM sscc_counters WHERE issuer_prefix='4601234' ORDER BY extension",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(starts, vec![260, 80]);
}
