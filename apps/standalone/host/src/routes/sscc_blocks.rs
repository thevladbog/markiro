//! SSCC blocks (stage 2a spec §4.3): `POST /v1/device/sscc/blocks`, for
//! stations and handhelds. A device asks for a block of boxes or of
//! pallets when it has none for its shift's prefix
//! or its newest is half used; the host gives the next `site.box_block_size`
//! or `site.pallet_block_size` serials of the counter of that prefix and
//! extension (fewer at the end of the prefix's serials, then
//! `sscc_exhausted`) and moves the counter past them with a new revision in
//! the same transaction. A repeated `requestId` of the same station answers
//! the same block, even after others were issued; with another issuer prefix
//! or extension in the body it is `validation_failed` on `requestId`, since
//! the station would file the old block's serials under a prefix or for
//! labels they were not reserved for.
//! Revoking blocks and a screen of them per device are plan 2b's.

use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use markiro_proto::{codes, DeviceKind, SsccBlock, SsccBlockRequest};
use serde_json::json;
use sqlx::SqliteConnection;

use crate::audit::{self, actions, Actor, Entry, Outcome};
use crate::auth::AuthDevice;
use crate::db::{begin_write, commit_with_revision, next_revision};
use crate::error::{ApiError, ApiJson};
use crate::server::AppState;
use crate::validate;

async fn read(
    conn: &mut SqliteConnection,
    device_id: &str,
    request_id: &str,
) -> Result<Option<SsccBlock>, ApiError> {
    let row: Option<(String, String, i64, i64, i64)> = sqlx::query_as(
        "SELECT id, issuer_prefix, extension, from_serial, to_serial FROM sscc_blocks \
         WHERE device_id = ? AND request_id = ? AND NOT EXISTS(SELECT 1 FROM sscc_pool_items WHERE block_id=sscc_blocks.id)",
    )
    .bind(device_id)
    .bind(request_id)
    .fetch_optional(conn)
    .await
    .map_err(ApiError::internal)?;
    row.map(|(id, issuer_prefix, extension, from_serial, to_serial)| {
        Ok(SsccBlock {
            id,
            issuer_prefix,
            extension: u8::try_from(extension).map_err(ApiError::internal)?,
            from_serial: u64::try_from(from_serial).map_err(ApiError::internal)?,
            to_serial: u64::try_from(to_serial).map_err(ApiError::internal)?,
        })
    })
    .transpose()
}

/// Only fresh, dedicated customer reservations need evidence of work. Replays
/// and ranges shared with the site retain their existing device-wide semantics.
async fn require_customer_work(
    app: &AppState,
    conn: &mut SqliteConnection,
    device_id: &str,
    request: &SsccBlockRequest,
    pallet: bool,
) -> Result<(), ApiError> {
    let working: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM org_profile WHERE id=1 AND substr(gln,1,9)=?1 \
            AND ?2 IN (box_extension,pallet_extension) \
         UNION ALL SELECT 1 FROM shift_participants sp \
            JOIN shifts s ON s.id=sp.shift_id JOIN products p ON p.id=s.product_id \
            JOIN counterparty_sscc c ON c.counterparty_id=s.counterparty_id \
            WHERE sp.device_id=?3 AND sp.state='active' AND s.status='active' AND p.demo=0 \
            AND c.issuer_prefix=?1 AND (c.box_extension=?2 OR (c.pallet_extension=?2 AND s.pallets_enabled=1)))",
    )
    .bind(&request.issuer_prefix)
    .bind(request.extension)
    .bind(device_id)
    .fetch_one(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    if working {
        return Ok(());
    }
    if pallet {
        // A first scan can precede upload of the warehouse events. The site
        // may open pallets for available boxes, or finish its own open pallet.
        let license = app
            .license
            .snapshot(app, conn)
            .await
            .map_err(ApiError::internal)?;
        let can_open =
            crate::license::seats::Feature::Pallets.enabled(&license.evaluation.features);
        let eligible: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM counterparty_sscc c \
             JOIN shifts s ON s.counterparty_id=c.counterparty_id JOIN boxes b ON b.shift_id=s.id \
             LEFT JOIN pallets p ON p.id=b.pallet_id \
             LEFT JOIN warehouse_pallet_boxes wb ON wb.box_sscc=b.sscc AND wb.removed_at IS NULL \
             LEFT JOIN warehouse_pallets wp ON wp.id=wb.pallet_id \
             WHERE c.issuer_prefix=?1 AND c.pallet_extension=?2 AND b.sscc IS NOT NULL \
               AND b.closed_at IS NOT NULL AND b.disassembled_at IS NULL \
               AND (p.id IS NULL OR p.disassembled_at IS NOT NULL) \
               AND ((?4 AND wp.id IS NULL) OR (wp.device_id=?3 AND wp.closed_at IS NULL AND wp.assembly_cancelled_at IS NULL)))",
        )
        .bind(&request.issuer_prefix)
        .bind(request.extension)
        .bind(device_id)
        .bind(can_open)
        .fetch_one(&mut *conn)
        .await
        .map_err(ApiError::internal)?;
        if eligible {
            return Ok(());
        }
    }
    Err(ApiError::forbidden(
        "no eligible work for this customer SSCC range",
    ))
}

pub async fn issue_block(
    State(state): State<AppState>,
    device: AuthDevice,
    ApiJson(request): ApiJson<SsccBlockRequest>,
) -> Result<Json<SsccBlock>, ApiError> {
    if !matches!(device.kind, DeviceKind::Station | DeviceKind::Handheld) {
        return Err(ApiError::forbidden(
            "only a station or a handheld gets SSCC blocks",
        ));
    }
    validate::client_uuid("requestId", &request.request_id)?;
    let at = state.timestamp();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    device
        .require_kinds_in(
            &mut tx,
            &[DeviceKind::Station, DeviceKind::Handheld],
            "only a station or a handheld gets SSCC blocks",
        )
        .await?;
    if let Some(block) = read(&mut tx, &device.id, &request.request_id).await? {
        // A request id names one block of one prefix and extension (the
        // station keeps what it asked for beside the id and repeats the same
        // body). The same id for another prefix or extension is a station's
        // mistake, and answering the old block would hand it serials it
        // files under the wrong prefix, or prints on pallets that were
        // reserved for boxes.
        if block.issuer_prefix != request.issuer_prefix || block.extension != request.extension {
            return Err(ApiError::validation(
                "requestId",
                "this request id was used for another prefix or extension",
            ));
        }
        // Nothing to write: the transaction rolls back when dropped.
        return Ok(Json(block));
    }
    let used: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sscc_blocks WHERE device_id=? AND request_id=?)",
    )
    .bind(&device.id)
    .bind(&request.request_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    if used {
        return Err(ApiError::validation(
            "requestId",
            "request id already used for a label",
        ));
    }
    crate::cloud_history::require_ready(&mut tx).await?;
    // A prefix can be shared, but a given digit always has an unambiguous role.
    // Replays above still return the originally issued range after reassignment.
    let pair = if request.issuer_prefix == crate::demo::DEMO_PREFIX
        && crate::demo::present(&mut tx).await?
    {
        markiro_proto::SsccExtensions::default()
    } else {
        let custom: Option<(u8, u8)> = sqlx::query_as(
            "SELECT box_extension, pallet_extension FROM counterparty_sscc \
             WHERE issuer_prefix=?1 AND ?2 IN (box_extension,pallet_extension) LIMIT 1",
        )
        .bind(&request.issuer_prefix)
        .bind(request.extension)
        .fetch_optional(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
        if let Some((box_digit, pallet)) = custom {
            require_customer_work(
                &state,
                &mut tx,
                &device.id,
                &request,
                request.extension == pallet,
            )
            .await?;
            markiro_proto::SsccExtensions { box_digit, pallet }
        } else {
            let other: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM counterparty_sscc WHERE issuer_prefix=?1 \
                 AND issuer_prefix<>(SELECT substr(gln,1,9) FROM org_profile WHERE id=1))",
            )
            .bind(&request.issuer_prefix)
            .fetch_one(&mut *tx)
            .await
            .map_err(ApiError::internal)?;
            if other {
                return Err(ApiError::validation(
                    "extension",
                    "unassigned SSCC extension",
                ));
            }
            super::sscc::digits(&mut tx).await?
        }
    };
    let size_column = if request.extension == pair.box_digit {
        "box_block_size"
    } else if request.extension == pair.pallet {
        "pallet_block_size"
    } else {
        return Err(ApiError::validation(
            "extension",
            "unassigned SSCC extension",
        ));
    };
    // A restore margin cannot cover arbitrarily many rolls issued after the copy.
    // Wait for the administrator to reconcile uncertain ranges. A replay above
    // issues nothing, and counters with complete history remain available.
    let counter: Option<(i64, Option<String>)> = sqlx::query_as(
        "SELECT next_serial, CASE WHEN history_incomplete=1 THEN facts_held_since END
         FROM sscc_counters CROSS JOIN site WHERE site.id=1 AND issuer_prefix=? AND extension=?",
    )
    .bind(&request.issuer_prefix)
    .bind(i64::from(request.extension))
    .fetch_optional(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    let (next, held) =
        counter.ok_or_else(|| ApiError::validation("issuerPrefix", "no such SSCC counter"))?;
    if let Some(since) = held {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            codes::RESTORE_PENDING,
            "the office must reconcile missing SSCC ranges before issuing new blocks",
        )
        .with_details(json!({"since": since})));
    }
    let next = u64::try_from(next).map_err(ApiError::internal)?;
    let size: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT {size_column} FROM site WHERE id = 1"
    )))
    .fetch_one(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    let size = u64::try_from(size).map_err(ApiError::internal)?;
    let capacity = validate::serial_capacity(&request.issuer_prefix);
    if next >= capacity {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            codes::SSCC_EXHAUSTED,
            "no serial of this prefix is left",
        )
        .with_details(json!({
            "issuerPrefix": request.issuer_prefix,
            "extension": request.extension,
        })));
    }
    let to = (next + size - 1).min(capacity - 1);
    let rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    sqlx::query(
        "UPDATE sscc_counters SET next_serial = ?, rev = ? WHERE issuer_prefix = ? AND extension = ?",
    )
    .bind(i64::try_from(to + 1).map_err(ApiError::internal)?)
    .bind(rev)
    .bind(&request.issuer_prefix)
    .bind(i64::from(request.extension))
    .execute(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO sscc_blocks (id, issuer_prefix, extension, device_id, request_id, \
         from_serial, to_serial, issued_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&request.issuer_prefix)
    .bind(i64::from(request.extension))
    .bind(&device.id)
    .bind(&request.request_id)
    .bind(i64::try_from(next).map_err(ApiError::internal)?)
    .bind(i64::try_from(to).map_err(ApiError::internal)?)
    .bind(&at)
    .execute(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: Actor::Device(&device.id),
            action: actions::SSCC_BLOCK_ISSUE,
            target_type: Some("sscc_block"),
            target_id: Some(&id),
            outcome: Outcome::Ok,
            details: json!({
                "issuerPrefix": request.issuer_prefix,
                "extension": request.extension,
                "fromSerial": next,
                "toSerial": to,
            }),
        },
    )
    .await
    .map_err(ApiError::internal)?;
    commit_with_revision(tx, &state.revisions, rev)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(SsccBlock {
        id,
        issuer_prefix: request.issuer_prefix,
        extension: request.extension,
        from_serial: next,
        to_serial: to,
    }))
}
