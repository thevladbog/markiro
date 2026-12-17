//! The SSCC blocks a closed box's or pallet's serial comes from (stage 2a
//! spec §4.3, plan ПЛ-Х): the serial lies in a live block of the record's
//! extension from the snapshot and of the shift's issuer prefix, issued
//! to this device; a close raises the block's `consumed_through` to the
//! highest serial closed, in whatever order the closes arrive.

use sqlx::SqliteConnection;

use super::Context;
use crate::error::ApiError;

/// Whether `serial` lies in the block `block_id` that the host issued to
/// this device, of `extension` and the shift's issuer prefix, and did not
/// revoke.
pub async fn issued(
    conn: &mut SqliteConnection,
    context: &Context<'_>,
    block_id: &str,
    extension: u8,
    serial: i64,
    sscc: &str,
    kind: &str,
) -> Result<bool, ApiError> {
    // A one-label reservation cannot escape to another shift, to automatic
    // packing or to the other packaging level (including old offline blocks).
    let allowed: bool = sqlx::query_scalar(
        "SELECT CASE WHEN s.sscc_pool IS NULL THEN i.sscc IS NULL
          ELSE coalesce(i.claim_shift=s.id AND i.sscc=?3 AND i.kind=?4,0) END
        FROM shifts s LEFT JOIN sscc_pool_items i ON i.block_id=?1 WHERE s.id=?2",
    )
    .bind(block_id)
    .bind(&context.shift.id)
    .bind(sscc)
    .bind(kind)
    .fetch_one(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    if !allowed {
        return Ok(false);
    }
    issued_to(
        conn,
        context.device_id,
        &context.shift.issuer_prefix,
        block_id,
        extension,
        serial,
    )
    .await
}

/// [`issued`] for a record outside a shift: the device and the issuer prefix are named, not read
/// from the shift's context (a warehouse pallet has no shift).
pub async fn issued_to(
    conn: &mut SqliteConnection,
    device_id: &str,
    issuer_prefix: &str,
    block_id: &str,
    extension: u8,
    serial: i64,
) -> Result<bool, ApiError> {
    let found: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM sscc_blocks WHERE id = ? AND device_id = ? AND issuer_prefix = ? \
         AND extension = ? AND from_serial <= ? AND to_serial >= ? AND revoked_at IS NULL \
         AND NOT EXISTS (SELECT 1 FROM warehouse_pallet_close_issues issue WHERE issue.retired = 1 \
             AND issue.block_id = sscc_blocks.id AND issue.serial = ?)",
    )
    .bind(block_id)
    .bind(device_id)
    .bind(issuer_prefix)
    .bind(i64::from(extension))
    .bind(serial)
    .bind(serial)
    .bind(serial)
    .fetch_optional(conn)
    .await
    .map_err(ApiError::internal)?;
    Ok(found.is_some())
}

/// Raise the block's `consumed_through` to `serial`, never lower it
/// (SQLite's `max(NULL, x)` is NULL, hence the `coalesce`).
pub async fn consume(
    conn: &mut SqliteConnection,
    block_id: &str,
    serial: i64,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE sscc_blocks SET consumed_through = max(coalesce(consumed_through, ?1), ?1) \
         WHERE id = ?2",
    )
    .bind(serial)
    .bind(block_id)
    .execute(conn)
    .await
    .map_err(ApiError::internal)?;
    Ok(())
}

/// Digits can change roles. Enforce one assignment even across packing tables
/// and for historical events whose check digit was not validated.
pub async fn taken(
    conn: &mut SqliteConnection,
    sscc: &str,
    block: &str,
    serial: i64,
) -> Result<bool, ApiError> {
    let held: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM boxes WHERE sscc=?1 OR (block_id=?2 AND serial=?3)
         UNION ALL SELECT 1 FROM pallets WHERE sscc=?1 OR (block_id=?2 AND serial=?3)
         UNION ALL SELECT 1 FROM warehouse_pallets WHERE sscc=?1 OR (block_id=?2 AND serial=?3) LIMIT 1"
    )
    .bind(sscc)
    .bind(block)
    .bind(serial)
    .fetch_optional(conn)
    .await
    .map_err(ApiError::internal)?;
    Ok(held.is_some())
}
