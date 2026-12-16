//! Organization SSCC digits, counters and block sizes: `GET /v1/office/sscc` (every role);
//! `PUT …/extensions`, `PUT …/counters/{prefix}/{extension}` and `PUT …/block-sizes`
//! (administrators). Counters only move forward (spec §4.3). Issuing a block
//! to a station (`routes/sscc_blocks.rs`) moves its counter past the block
//! in the same transaction, with a new revision, so every issued serial lies
//! below its counter and `sscc_below_floor` keeps it from being issued
//! again, and a counter form opened before an issue meets `stale_revision`.

use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use markiro_proto::{
    codes, BlockSizesUpdate, SsccCounter, SsccCounterUpdate, SsccExtensions, SsccExtensionsUpdate,
    SsccState,
};
use serde_json::json;
use sqlx::SqliteConnection;

use crate::audit::{self, actions, Entry, Outcome};
use crate::auth::OfficeContext;
use crate::db::{begin_write, commit_with_revision, next_revision};
use crate::error::{ApiError, ApiJson, ApiPath};
use crate::server::AppState;
use crate::validate;

/// A counter row that is not the demo prefix's while the demo product exists; `?` the prefix.
const NOT_DEMO: &str = "NOT (issuer_prefix = ? AND EXISTS (SELECT 1 FROM products WHERE demo = 1))";

fn counter(
    issuer_prefix: String,
    extension: i64,
    next_serial: i64,
    rev: i64,
) -> Result<SsccCounter, ApiError> {
    let max_serial = validate::serial_capacity(&issuer_prefix) - 1;
    Ok(SsccCounter {
        counterparty_kind: None,
        counterparty_locked: false,
        issuer_prefix,
        extension: u8::try_from(extension).map_err(ApiError::internal)?,
        next_serial: u64::try_from(next_serial).map_err(ApiError::internal)?,
        max_serial,
        rev,
    })
}

/// One consistent snapshot: callers use their existing read or write transaction
/// for counters, organization settings, shift lock and block sizes.
async fn read_state(conn: &mut SqliteConnection) -> Result<SsccState, ApiError> {
    // The demo prefix's counters (spec 2026-10-21, decision О4) are no organization's: the
    // office neither lists nor moves them while the demo data is there.
    #[derive(sqlx::FromRow)]
    struct CounterRow {
        issuer_prefix: String,
        extension: i64,
        next_serial: i64,
        rev: i64,
        pallet: Option<bool>,
        locked: Option<bool>,
    }
    let rows: Vec<CounterRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT issuer_prefix, extension, next_serial, rev, r.pallet, r.locked \
         FROM sscc_counters LEFT JOIN counterparty_sscc_ranges r USING(issuer_prefix,extension) \
         WHERE {NOT_DEMO} ORDER BY issuer_prefix, extension"
    )))
    .bind(crate::demo::DEMO_PREFIX)
    .fetch_all(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    let (box_block_size, pallet_block_size, block_sizes_rev): (i64, i64, i64) =
        sqlx::query_as("SELECT box_block_size, pallet_block_size, rev FROM site WHERE id = 1")
            .fetch_one(&mut *conn)
            .await
            .map_err(ApiError::internal)?;
    // Same defensive pattern as `read_org` (routes/org.rs): office routes
    // only ever run after the wizard has created `org_profile`, but a
    // missing row becomes `not_found`, not a 500, if that invariant is ever
    // violated.
    let profile: Option<(String, u8, u8, i64)> = sqlx::query_as(
        "SELECT gln, box_extension, pallet_extension, rev FROM org_profile WHERE id = 1",
    )
    .fetch_optional(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    let (gln, box_digit, pallet, rev) =
        profile.ok_or_else(|| ApiError::not_found("the host is not initialized"))?;
    // The setter reads this state after acquiring the same write lock as shift creation.
    let locked: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM shifts s JOIN products p ON p.id = s.product_id \
         WHERE s.status IN ('planned', 'active') AND p.demo = 0)",
    )
    .fetch_one(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    Ok(SsccState {
        extensions_locked: Some(locked),
        extensions: Some(SsccExtensions { box_digit, pallet }),
        extensions_rev: Some(rev),
        counters: rows
            .into_iter()
            .map(|row| {
                use markiro_proto::SsccCounterKind;
                let mut value =
                    counter(row.issuer_prefix, row.extension, row.next_serial, row.rev)?;
                value.counterparty_kind = row.pallet.map(|pallet| {
                    if pallet {
                        SsccCounterKind::Pallet
                    } else {
                        SsccCounterKind::Box
                    }
                });
                value.counterparty_locked = row.locked.unwrap_or(false);
                Ok(value)
            })
            .collect::<Result<_, _>>()?,
        box_block_size: u32::try_from(box_block_size).map_err(ApiError::internal)?,
        pallet_block_size: u32::try_from(pallet_block_size).map_err(ApiError::internal)?,
        current_issuer_prefix: validate::issuer_prefix(&gln).to_owned(),
        block_sizes_rev,
    })
}

pub async fn get_sscc(
    State(state): State<AppState>,
    _context: OfficeContext,
) -> Result<Json<SsccState>, ApiError> {
    // A plain deferred transaction (`BEGIN`, not `BEGIN IMMEDIATE`) gives the
    // three reads inside `read_state` one consistent WAL snapshot. Without
    // it, each read runs as its own implicit transaction on the pooled
    // connection, so a write landing between them — a GLN change, say —
    // could report a `currentIssuerPrefix` whose counters are missing from
    // the counter list. Nothing here writes, so the transaction is rolled
    // back rather than committed.
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    let snapshot = read_state(&mut tx).await;
    tx.rollback().await.map_err(ApiError::internal)?;
    snapshot.map(Json)
}

pub(crate) async fn require_unlocked_counter(
    conn: &mut SqliteConnection,
    prefix: &str,
    extension: u8,
) -> Result<(), ApiError> {
    let locked: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM counterparty_sscc_ranges \
         WHERE issuer_prefix=? AND extension=? AND locked=1)",
    )
    .bind(prefix)
    .bind(extension)
    .fetch_one(conn)
    .await
    .map_err(ApiError::internal)?;
    if locked {
        return Err(ApiError::conflict(
            "sscc_extensions_in_use",
            "a customer shift is planned or active",
        ));
    }
    Ok(())
}

pub async fn put_counter(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath((prefix, extension)): ApiPath<(String, u8)>,
    ApiJson(update): ApiJson<SsccCounterUpdate>,
) -> Result<Json<SsccCounter>, ApiError> {
    context.require_admin()?;
    let at = state.timestamp();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let row: Option<(i64, i64)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT next_serial, rev FROM sscc_counters WHERE issuer_prefix = ? AND extension = ? \
         AND {NOT_DEMO}"
    )))
    .bind(&prefix)
    .bind(i64::from(extension))
    .bind(crate::demo::DEMO_PREFIX)
    .fetch_optional(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    let (current, rev) = row.ok_or_else(|| ApiError::not_found("no such SSCC counter"))?;
    if rev != update.expected_rev {
        return Err(ApiError::stale_revision(rev));
    }
    let current = u64::try_from(current).map_err(ApiError::internal)?;
    if update.next_serial == current {
        // Nothing actually changed: report the counter as-is without bumping
        // the revision, writing a row nobody changed, or auditing a no-op.
        return counter(
            prefix,
            i64::from(extension),
            i64::try_from(current).map_err(ApiError::internal)?,
            rev,
        )
        .map(Json);
    }
    require_unlocked_counter(&mut tx, &prefix, extension).await?;
    if update.next_serial < current {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            codes::SSCC_BELOW_FLOOR,
            "an SSCC counter only moves forward",
        )
        .with_details(json!({ "minSerial": current })));
    }
    validate::sscc_serial("nextSerial", extension, &prefix, update.next_serial)?;
    let new_rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    sqlx::query(
        "UPDATE sscc_counters SET next_serial = ?, rev = ? WHERE issuer_prefix = ? AND extension = ?",
    )
    .bind(i64::try_from(update.next_serial).map_err(ApiError::internal)?)
    .bind(new_rev)
    .bind(&prefix)
    .bind(i64::from(extension))
    .execute(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    let target = format!("{prefix}/{extension}");
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: context.actor(),
            action: actions::SSCC_COUNTER_UPDATE,
            target_type: Some("sscc_counter"),
            target_id: Some(&target),
            outcome: Outcome::Ok,
            details: json!({
                "changed": ["nextSerial"],
                "nextSerial": { "from": current, "to": update.next_serial },
            }),
        },
    )
    .await
    .map_err(ApiError::internal)?;
    commit_with_revision(tx, &state.revisions, new_rev)
        .await
        .map_err(ApiError::internal)?;
    counter(
        prefix,
        i64::from(extension),
        i64::try_from(update.next_serial).map_err(ApiError::internal)?,
        new_rev,
    )
    .map(Json)
}

pub async fn put_block_sizes(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiJson(update): ApiJson<BlockSizesUpdate>,
) -> Result<Json<SsccState>, ApiError> {
    context.require_admin()?;
    if !(1..=100_000).contains(&update.box_block_size) {
        return Err(ApiError::validation(
            "boxBlockSize",
            "1-100000 serials per block",
        ));
    }
    if !(1..=10_000).contains(&update.pallet_block_size) {
        return Err(ApiError::validation(
            "palletBlockSize",
            "1-10000 serials per block",
        ));
    }
    let at = state.timestamp();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let (current_box, current_pallet, rev): (i64, i64, i64) =
        sqlx::query_as("SELECT box_block_size, pallet_block_size, rev FROM site WHERE id = 1")
            .fetch_one(&mut *tx)
            .await
            .map_err(ApiError::internal)?;
    if rev != update.expected_rev {
        return Err(ApiError::stale_revision(rev));
    }
    if i64::from(update.box_block_size) == current_box
        && i64::from(update.pallet_block_size) == current_pallet
    {
        // Nothing actually changed: report state as-is without bumping the
        // revision, writing a row nobody changed, or auditing a no-op. Read
        // through the still-open transaction, then let it roll back on drop:
        // taking a second pooled connection here (pool size 4) could wait
        // behind another writer's busy_timeout instead of returning at once.
        let unchanged = read_state(&mut tx).await?;
        return Ok(Json(unchanged));
    }
    let new_rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    sqlx::query("UPDATE site SET box_block_size = ?, pallet_block_size = ?, rev = ? WHERE id = 1")
        .bind(i64::from(update.box_block_size))
        .bind(i64::from(update.pallet_block_size))
        .bind(new_rev)
        .execute(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: context.actor(),
            action: actions::SSCC_BLOCK_SIZES_UPDATE,
            target_type: Some("site"),
            target_id: Some("1"),
            outcome: Outcome::Ok,
            details: audit::update_details(&[
                (
                    "boxBlockSize",
                    json!(current_box),
                    json!(update.box_block_size),
                ),
                (
                    "palletBlockSize",
                    json!(current_pallet),
                    json!(update.pallet_block_size),
                ),
            ])
            .unwrap_or_else(|| json!({ "changed": [] })),
        },
    )
    .await
    .map_err(ApiError::internal)?;
    // Read the just-written state through the same transaction, before the
    // commit below releases the write lock: reading afterward on a fresh
    // pooled connection could race a later writer and return state this
    // request never wrote.
    let updated = read_state(&mut tx).await?;
    commit_with_revision(tx, &state.revisions, new_rev)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(updated))
}

pub(crate) async fn digits(conn: &mut SqliteConnection) -> Result<SsccExtensions, ApiError> {
    let (box_digit, pallet) =
        sqlx::query_as("SELECT box_extension,pallet_extension FROM org_profile WHERE id=1")
            .fetch_one(conn)
            .await
            .map_err(ApiError::internal)?;
    Ok(SsccExtensions { box_digit, pallet })
}

/// A device requests by prefix and digit only. The same key cannot mean
/// different block sizes at once. Nested prefixes can encode identical SSCCs.
pub(crate) async fn check_assignment(
    conn: &mut SqliteConnection,
    prefix: &str,
    pair: SsccExtensions,
    customer: Option<&str>,
) -> Result<(), ApiError> {
    let conflict: bool = sqlx::query_scalar(
        "SELECT EXISTS(
        SELECT 1 FROM counterparty_sscc WHERE counterparty_id IS NOT ?4 AND issuer_prefix=?1
            AND (box_extension=?3 OR pallet_extension=?2)
        UNION ALL SELECT 1 FROM org_profile WHERE ?4 IS NOT NULL AND substr(gln,1,9)=?1
            AND (box_extension=?3 OR pallet_extension=?2)
        UNION ALL SELECT 1 FROM sscc_counters WHERE issuer_prefix<>?1 AND extension IN (?2,?3)
            AND (instr(issuer_prefix,?1)=1 OR instr(?1,issuer_prefix)=1))",
    )
    .bind(prefix)
    .bind(pair.box_digit)
    .bind(pair.pallet)
    .bind(customer)
    .fetch_one(conn)
    .await
    .map_err(ApiError::internal)?;
    if conflict {
        return Err(ApiError::conflict(
            "sscc_range_overlap",
            "ambiguous SSCC prefix or digit role",
        ));
    }
    Ok(())
}

pub(crate) async fn customer_issuer(
    conn: &mut SqliteConnection,
    id: Option<&str>,
) -> Result<Option<(String, SsccExtensions)>, ApiError> {
    let Some(id) = id else { return Ok(None) };
    let row: Option<(String, u8, u8)> = sqlx::query_as(
        "SELECT issuer_prefix, box_extension, pallet_extension \
         FROM counterparty_sscc WHERE counterparty_id=?",
    )
    .bind(id)
    .fetch_optional(conn)
    .await
    .map_err(ApiError::internal)?;
    Ok(row.map(|(prefix, box_digit, pallet)| (prefix, SsccExtensions { box_digit, pallet })))
}

/// Preserve floors when a digit returns, changes role or already occurs in imported history.
pub(crate) async fn ensure_counters(
    conn: &mut SqliteConnection,
    prefix: &str,
    pair: SsccExtensions,
    rev: i64,
) -> Result<(), ApiError> {
    check_assignment(conn, prefix, pair, None).await?;
    for (digit, is_pallet) in [(pair.box_digit, false), (pair.pallet, true)] {
        ensure_counter(conn, prefix, digit, is_pallet, rev).await?;
    }
    Ok(())
}

/// Keep the recovery margin even when a digit did not exist in the backup.
/// An existing counter never restarts, including after a change of role.
pub(crate) async fn ensure_counter(
    conn: &mut SqliteConnection,
    prefix: &str,
    digit: u8,
    is_pallet: bool,
    rev: i64,
) -> Result<(), ApiError> {
    let incomplete: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sscc_counters WHERE issuer_prefix=? AND history_incomplete=1)",
    )
    .bind(prefix)
    .fetch_one(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    let start = if incomplete {
        crate::restore::unread_sscc_floor(0).min(validate::serial_capacity(prefix) as i64)
    } else {
        i64::from(!is_pallet)
    };
    let changed = sqlx::query(
            "INSERT INTO sscc_counters(issuer_prefix,extension,next_serial,rev,pallet_used,history_incomplete)
            VALUES (?1,?2,?3,?4,?5,?6) ON CONFLICT(issuer_prefix,extension) DO UPDATE
            SET pallet_used=1 WHERE excluded.pallet_used=1 AND pallet_used=0",
        )
        .bind(prefix)
        .bind(digit)
        .bind(start)
        .bind(rev)
        .bind(is_pallet)
        .bind(incomplete)
        .execute(&mut *conn)
        .await
        .map_err(ApiError::internal)?;
    // Existing counters already advanced during history import. Avoid scanning
    // all imported labels on unrelated organization edits.
    if changed.rows_affected() != 0 {
        super::cloud_history::advance_sscc_counter(conn, rev, prefix, i64::from(digit)).await?;
    }
    Ok(())
}

pub async fn put_extensions(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiJson(update): ApiJson<SsccExtensionsUpdate>,
) -> Result<Json<SsccState>, ApiError> {
    context.require_admin()?;
    let pair = SsccExtensions {
        box_digit: update.box_digit,
        pallet: update.pallet,
    };
    if pair.box_digit > 9 || pair.pallet > 9 || pair.box_digit == pair.pallet {
        return Err(ApiError::validation(
            "extensions",
            "choose two distinct digits from 0 to 9",
        ));
    }
    let at = state.timestamp();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let before = read_state(&mut tx).await?;
    if before.extensions_locked == Some(true) {
        return Err(ApiError::conflict(
            "sscc_extensions_in_use",
            "SSCC extensions cannot change while a work shift is planned or active",
        ));
    }
    if before.extensions_rev != Some(update.expected_rev) {
        return Err(ApiError::stale_revision(
            before.extensions_rev.unwrap_or_default(),
        ));
    }
    let previous = before.extensions.unwrap_or_default();
    let Some(mut details) = audit::update_details(&[
        ("box", json!(previous.box_digit), json!(pair.box_digit)),
        ("pallet", json!(previous.pallet), json!(pair.pallet)),
    ]) else {
        return Ok(Json(before));
    };
    details["issuerPrefix"] = json!(before.current_issuer_prefix);
    let rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    ensure_counters(&mut tx, &before.current_issuer_prefix, pair, rev).await?;
    sqlx::query("UPDATE org_profile SET box_extension=?, pallet_extension=?, rev=? WHERE id=1")
        .bind(pair.box_digit)
        .bind(pair.pallet)
        .bind(rev)
        .execute(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: context.actor(),
            action: actions::SSCC_EXTENSIONS_UPDATE,
            target_type: Some("org_profile"),
            target_id: Some("1"),
            outcome: Outcome::Ok,
            details,
        },
    )
    .await
    .map_err(ApiError::internal)?;
    let saved = read_state(&mut tx).await?;
    commit_with_revision(tx, &state.revisions, rev)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(saved))
}
