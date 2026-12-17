//! The warehouse pallet events of a floor device outside a shift.
//! One record, one receipt, as `facts::receive` does it: a record whose id has a kept receipt
//! answers that receipt when its digest is the same and `payload_mismatch` (kept nowhere) when it
//! is not; a record that cannot be read or breaks a rule is a `rejected` receipt and writes
//! nothing but the receipt; a database error is no receipt, it fails the batch and the device
//! sends it again.

use axum::http::StatusCode;
use markiro_proto::{
    exception_reasons, receipt_codes, DeviceKind, FactOutcome, FactReceipt, PalletBoxAddedData,
    PalletBoxRemovedData, PalletEventKind, PalletEventRecord, WarehousePalletClosedData,
    WarehousePalletDisassembledData, WarehousePalletLabelData, WarehousePalletOpenedData,
};
use serde_json::{json, Value};
use sqlx::SqliteConnection;

use crate::db::next_revision;
use crate::error::ApiError;
use crate::facts::{blocks, registry_touch, rules, Applied, Failure, Reject};
use crate::license::seats::{require_feature, Feature};
use crate::pallet_close_issues;
use crate::server::AppState;
use crate::validate;

/// The largest record (spec 6.4.1).
pub const MAX_RECORD_BYTES: usize = 16 * 1024;

struct Context<'a> {
    device_id: &'a str,
    device_kind: DeviceKind,
    record_id: &'a str,
    operator_id: Option<&'a str>,
    received_at: &'a str,
}

fn object(details: Option<Value>) -> Option<serde_json::Map<String, Value>> {
    match details {
        Some(Value::Object(map)) => Some(map),
        _ => None,
    }
}

fn rejected(id: Option<String>, reject: Reject) -> FactReceipt {
    FactReceipt {
        id,
        outcome: FactOutcome::Rejected,
        code: Some(reject.code.to_owned()),
        details: object(reject.details),
    }
}

/// Receive one record of a batch inside the batch's write transaction; `revision` is taken on the
/// first record that changes what the office shows (a pallet's close).
pub async fn receive(
    app: &AppState,
    conn: &mut SqliteConnection,
    device_id: &str,
    device_kind: DeviceKind,
    value: &Value,
    received_at: &str,
    revision: &mut Option<i64>,
) -> Result<FactReceipt, ApiError> {
    let id = value
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| validate::client_uuid("id", id).is_ok())
        .map(str::to_owned);
    // A record without a valid id has no receipt to keep and must not write anything either: its
    // raw id would end up in `warehouse_pallet_boxes.record_id`.
    let Some(id) = id else {
        tracing::warn!(device = %device_id, "a pallet event was rejected: its id is not a UUID");
        return Ok(rejected(None, Reject::new(receipt_codes::INVALID_RECORD)));
    };
    let id = Some(id);
    let digest = rules::record_digest(value);
    if let Some(id) = &id {
        if let Some((stored_digest, receipt)) = stored(conn, device_id, id).await? {
            if stored_digest == digest {
                return Ok(receipt);
            }
            tracing::warn!(device = %device_id, record = %id, "a pallet event was rejected: payload_mismatch");
            return Ok(rejected(
                Some(id.clone()),
                Reject::new(receipt_codes::PAYLOAD_MISMATCH),
            ));
        }
    }
    let (kind, answer) = apply(
        app,
        conn,
        device_id,
        device_kind,
        value,
        received_at,
        revision,
    )
    .await?;
    let receipt = match answer {
        Ok(applied) => FactReceipt {
            id: id.clone(),
            outcome: applied.outcome,
            code: None,
            details: object(applied.details),
        },
        Err(reject) => {
            tracing::warn!(device = %device_id, record = ?id, code = reject.code, "a pallet event was rejected");
            rejected(id.clone(), reject)
        }
    };
    if let Some(id) = &id {
        sqlx::query(
            "INSERT INTO device_event_receipts (device_id, record_id, kind, digest, outcome, code, \
             details, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(device_id)
        .bind(id)
        .bind(kind.map(PalletEventKind::as_str))
        .bind(&digest)
        .bind(receipt.outcome.as_str())
        .bind(&receipt.code)
        .bind(receipt.details.as_ref().map(|d| Value::Object(d.clone()).to_string()))
        .bind(received_at)
        .execute(&mut *conn)
        .await
        .map_err(ApiError::internal)?;
    }
    Ok(receipt)
}

async fn stored(
    conn: &mut SqliteConnection,
    device_id: &str,
    id: &str,
) -> Result<Option<(String, FactReceipt)>, ApiError> {
    let row: Option<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT digest, outcome, code, details FROM device_event_receipts \
         WHERE device_id = ? AND record_id = ?",
    )
    .bind(device_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    row.map(|(digest, outcome, code, details)| {
        Ok((
            digest,
            FactReceipt {
                id: Some(id.to_owned()),
                outcome: outcome.parse().map_err(ApiError::internal)?,
                code,
                details: details
                    .map(|details| serde_json::from_str(&details))
                    .transpose()
                    .map_err(ApiError::internal)?,
            },
        ))
    })
    .transpose()
}

type Answer = Result<Applied, Reject>;

async fn apply(
    app: &AppState,
    conn: &mut SqliteConnection,
    device_id: &str,
    device_kind: DeviceKind,
    value: &Value,
    received_at: &str,
    revision: &mut Option<i64>,
) -> Result<(Option<PalletEventKind>, Answer), ApiError> {
    if value.to_string().len() > MAX_RECORD_BYTES {
        return Ok((None, Err(Reject::field("record"))));
    }
    let Ok(record) = serde_json::from_value::<PalletEventRecord>(value.clone()) else {
        return Ok((None, Err(Reject::new(receipt_codes::INVALID_RECORD))));
    };
    let kind = Some(record.kind);
    if let Some(operator) = &record.operator_id {
        if validate::client_uuid("operatorId", operator).is_err() {
            return Ok((kind, Err(Reject::field("operatorId"))));
        }
    }
    if device_kind == DeviceKind::Station {
        // The station checks the local roster when it writes the event. At delivery the
        // actor is historical evidence, as for production facts. A restored host can
        // be older than that operator's record.
        if record.operator_id.is_none() {
            return Ok((kind, Err(Reject::field("operatorId"))));
        }
        if record.kind == PalletEventKind::WarehousePalletDisassembled {
            return Ok((kind, Err(Reject::field("kind"))));
        }
    }
    let context = Context {
        device_id,
        device_kind,
        record_id: &record.id,
        operator_id: record.operator_id.as_deref(),
        received_at,
    };
    let answer = match record.kind {
        PalletEventKind::WarehousePalletOpened => opened(app, conn, &context, &record.data).await,
        PalletEventKind::PalletBoxAdded => box_added(conn, &context, &record.data).await,
        PalletEventKind::PalletBoxRemoved => box_removed(conn, &context, &record.data).await,
        PalletEventKind::WarehousePalletClosed => {
            close_event(conn, &context, &record.data, revision).await
        }
        PalletEventKind::WarehousePalletLabel => label(conn, &context, &record.data).await,
        PalletEventKind::WarehousePalletDisassembled => {
            disassembled(conn, &context, &record.data, revision).await
        }
    };
    match answer {
        Ok(applied) => Ok((kind, Ok(applied))),
        Err(Failure::Reject(reject)) => Ok((kind, Err(reject))),
        Err(Failure::Internal(error)) => Err(error),
    }
}

fn uuid_field(field: &str, id: &str) -> Result<(), Reject> {
    validate::client_uuid(field, id).map_err(|_| Reject::field(field))
}

fn instant_field(field: &str, at: &str) -> Result<(), Reject> {
    rules::device_instant(at)
        .map(|_| ())
        .ok_or_else(|| Reject::field(field))
}

/// A pallet of this device: `(closed_at, product_id)`; `pallet_unknown` when no pallet of this
/// device has the id (another device's pallet is as unknown as none).
async fn own_pallet(
    conn: &mut SqliteConnection,
    context: &Context<'_>,
    id: &str,
) -> Result<(Option<String>, String), Failure> {
    let row: Option<(Option<String>, String)> = sqlx::query_as(
        "SELECT closed_at, product_id FROM warehouse_pallets \
         WHERE id = ? AND device_id = ? AND source = 'device' AND assembly_cancelled_at IS NULL",
    )
    .bind(id)
    .bind(context.device_id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    row.ok_or_else(|| Reject::new(receipt_codes::PALLET_UNKNOWN).into())
}

async fn opened(
    app: &AppState,
    conn: &mut SqliteConnection,
    context: &Context<'_>,
    data: &Value,
) -> Result<Applied, Failure> {
    let data: WarehousePalletOpenedData =
        serde_json::from_value(data.clone()).map_err(|_| Reject::field("data"))?;
    uuid_field("data.palletId", &data.pallet_id)?;
    uuid_field("data.productId", &data.product_id)?;
    instant_field("data.openedAt", &data.opened_at)?;
    if crate::cloud_history::reserved_identity(&mut *conn, &data.pallet_id).await? {
        return Err(Reject::field("data.palletId").into());
    }
    if context.device_kind == DeviceKind::Station {
        if let Some(id) =
            pallet_close_issues::cancelled(conn, context.device_id, &data.pallet_id).await?
        {
            return Err(pallet_close_issues::with_issue(
                Reject::new(receipt_codes::PALLET_STATE),
                &id,
            )
            .into());
        }
    }
    let existing: Option<(String, String, String, Option<String>)> =
        sqlx::query_as("SELECT device_id, product_id, source, assembly_cancelled_at FROM warehouse_pallets WHERE id = ?")
            .bind(&data.pallet_id)
            .fetch_optional(&mut *conn)
            .await
            .map_err(ApiError::internal)?;
    match existing {
        // Another device's pallet has this id: an id made up twice is the device's fault.
        Some((device, _, source, _)) if device != context.device_id || source != "device" => {
            return Err(Reject::field("data.palletId").into())
        }
        Some((_, product, _, _)) if product != data.product_id => {
            return Err(Reject::field("data.productId").into())
        }
        Some((_, _, _, Some(_))) => return Err(Reject::new(receipt_codes::PALLET_STATE).into()),
        // Sent again under another record id: nothing to write.
        Some(_) => return Ok(Applied::accepted()),
        None => {}
    }
    if context.device_kind == DeviceKind::Station {
        if let Some(issue) = pallet_close_issues::active(conn, context.device_id).await? {
            if issue.pallet_id != data.pallet_id {
                return Err(previous_pallet_needs_review());
            }
            return Err(pallet_close_issues::with_issue(
                Reject::new(receipt_codes::PALLET_STATE),
                &issue.id,
            )
            .into());
        }
    }
    // Under the batch writer lock, before any insert or abandoned-draft cleanup.
    // An ApiError fails/rolls back the batch without a permanent rejected receipt,
    // so the queued open can retry after activation. Existing acceptances above
    // (including the stored receipt in receive) retain their idempotent reply.
    crate::cloud_history::require_ready(conn).await?;
    // An archived product is still a product: the operator opened this pallet offline before the
    // office archived it, and queued work is never refused for what happened later. Only a
    // product the host has never known is the device's fault.
    let gtin14: Option<String> = sqlx::query_scalar("SELECT gtin14 FROM products WHERE id = ?")
        .bind(&data.product_id)
        .fetch_optional(&mut *conn)
        .await
        .map_err(ApiError::internal)?;
    let Some(gtin14) = gtin14 else {
        return Err(Reject::field("data.productId").into());
    };
    // The one move the license closes here: a NEW pallet. Boxes added to an open one never ask.
    match require_feature(app, conn, Feature::Pallets).await {
        Ok(()) => {}
        Err(error) if error.status() == StatusCode::CONFLICT => {
            return Err(Reject::new(receipt_codes::FEATURE_DISABLED).into())
        }
        Err(error) => return Err(error.into()),
    }
    // A device works one open pallet. An empty one it left (a draft the operator threw away
    // after the host heard `opened`) goes; one with boxes on it is a state the device must fix.
    let open: Option<String> = sqlx::query_scalar(
        "SELECT id FROM warehouse_pallets WHERE device_id = ? AND closed_at IS NULL AND assembly_cancelled_at IS NULL",
    )
    .bind(context.device_id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    if let Some(open) = open {
        // Counted as the close counts: a box the production side took apart is not on the pallet.
        let live: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM warehouse_pallet_boxes wb JOIN boxes b ON b.sscc = wb.box_sscc \
             WHERE wb.pallet_id = ? AND wb.removed_at IS NULL AND b.disassembled_at IS NULL",
        )
        .bind(&open)
        .fetch_one(&mut *conn)
        .await
        .map_err(ApiError::internal)?;
        if live > 0 {
            return Err(Reject::new(receipt_codes::PALLET_STATE).into());
        }
        sqlx::query("DELETE FROM warehouse_pallet_boxes WHERE pallet_id = ?")
            .bind(&open)
            .execute(&mut *conn)
            .await
            .map_err(ApiError::internal)?;
        sqlx::query("DELETE FROM warehouse_pallets WHERE id = ?")
            .bind(&open)
            .execute(&mut *conn)
            .await
            .map_err(ApiError::internal)?;
    }
    sqlx::query(
        "INSERT INTO warehouse_pallets (id, device_id, product_id, gtin14, opened_at, operator_id, \
         received_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&data.pallet_id)
    .bind(context.device_id)
    .bind(&data.product_id)
    .bind(gtin14)
    .bind(&data.opened_at)
    .bind(context.operator_id)
    .bind(context.received_at)
    .execute(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    Ok(Applied::accepted())
}

/// A host restored before an office decision can still hold a preceding pallet.
/// Roll back this batch so later records can be retried after the office resolves it.
fn previous_pallet_needs_review() -> Failure {
    ApiError::conflict(
        "previous_pallet_needs_review",
        "a preceding station pallet is awaiting office review",
    )
    .into()
}

fn on_pallet(sscc: Option<String>, pallet_id: &str) -> Failure {
    Reject {
        code: receipt_codes::BOX_ON_PALLET,
        details: Some(json!({ "palletSscc": sscc, "palletId": pallet_id })),
    }
    .into()
}

async fn box_added(
    conn: &mut SqliteConnection,
    context: &Context<'_>,
    data: &Value,
) -> Result<Applied, Failure> {
    let data: PalletBoxAddedData =
        serde_json::from_value(data.clone()).map_err(|_| Reject::field("data"))?;
    uuid_field("data.palletId", &data.pallet_id)?;
    instant_field("data.addedAt", &data.added_at)?;
    if data.box_sscc.len() != 18 || !data.box_sscc.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(Reject::field("data.boxSscc").into());
    }
    let (closed_at, pallet_product) = own_pallet(conn, context, &data.pallet_id).await?;
    if closed_at.is_some() {
        return Err(Reject::new(receipt_codes::PALLET_NOT_OPEN).into());
    }
    type BoxRow = (
        Option<String>,
        Option<String>,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let found: Option<BoxRow> = sqlx::query_as(
        "SELECT b.closed_at, b.disassembled_at, sh.product_id, p.id, p.sscc, p.disassembled_at \
         FROM boxes b JOIN shifts sh ON sh.id = b.shift_id LEFT JOIN pallets p ON p.id = b.pallet_id \
         WHERE b.sscc = ?",
    )
    .bind(&data.box_sscc)
    .fetch_optional(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    let Some((
        box_closed_at,
        disassembled_at,
        product,
        production_pallet,
        production_sscc,
        production_off,
    )) = found
    else {
        return Err(Reject::new(receipt_codes::BOX_NOT_FOUND).into());
    };
    if box_closed_at.is_none() || disassembled_at.is_some() {
        return Err(Reject::new(receipt_codes::BOX_NOT_CLOSED).into());
    }
    if product != pallet_product {
        return Err(Reject::new(receipt_codes::PRODUCT_MISMATCH).into());
    }
    // On a production pallet that stands (a taken-apart pallet frees its boxes).
    if let (Some(pallet), None) = (production_pallet, production_off) {
        return Err(on_pallet(production_sscc, &pallet));
    }
    let live: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT wp.id, wp.sscc FROM warehouse_pallet_boxes wb \
         JOIN warehouse_pallets wp ON wp.id = wb.pallet_id \
         WHERE wb.box_sscc = ? AND wb.removed_at IS NULL",
    )
    .bind(&data.box_sscc)
    .fetch_optional(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    match live {
        // Scanned twice onto the same pallet (under another record id): nothing to write.
        Some((pallet, _)) if pallet == data.pallet_id => return Ok(Applied::accepted()),
        Some((pallet, sscc)) => return Err(on_pallet(sscc, &pallet)),
        None => {}
    }
    sqlx::query(
        "INSERT INTO warehouse_pallet_boxes (pallet_id, box_sscc, added_at, operator_id, record_id, \
         device_id) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&data.pallet_id)
    .bind(&data.box_sscc)
    .bind(&data.added_at)
    .bind(context.operator_id)
    .bind(context.record_id)
    .bind(context.device_id)
    .execute(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    registry_touch::box_by_sscc(&mut *conn, &data.box_sscc, context.received_at).await?;
    Ok(Applied::accepted())
}

async fn box_removed(
    conn: &mut SqliteConnection,
    context: &Context<'_>,
    data: &Value,
) -> Result<Applied, Failure> {
    let data: PalletBoxRemovedData =
        serde_json::from_value(data.clone()).map_err(|_| Reject::field("data"))?;
    uuid_field("data.palletId", &data.pallet_id)?;
    instant_field("data.removedAt", &data.removed_at)?;
    let (closed_at, _) = own_pallet(conn, context, &data.pallet_id).await?;
    if closed_at.is_some() {
        return Err(Reject::new(receipt_codes::PALLET_NOT_OPEN).into());
    }
    // A box that is not on the pallet is already where the handheld wants it: accepted.
    sqlx::query(
        "UPDATE warehouse_pallet_boxes SET removed_at = ? \
         WHERE pallet_id = ? AND box_sscc = ? AND removed_at IS NULL",
    )
    .bind(&data.removed_at)
    .bind(&data.pallet_id)
    .bind(&data.box_sscc)
    .execute(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    registry_touch::box_by_sscc(&mut *conn, &data.box_sscc, context.received_at).await?;
    Ok(Applied::accepted())
}

async fn close_event(
    conn: &mut SqliteConnection,
    context: &Context<'_>,
    data: &Value,
    revision: &mut Option<i64>,
) -> Result<Applied, Failure> {
    let data: WarehousePalletClosedData =
        serde_json::from_value(data.clone()).map_err(|_| Reject::field("data"))?;
    uuid_field("data.palletId", &data.pallet_id)?;
    uuid_field("data.blockId", &data.block_id)?;
    instant_field("data.openedAt", &data.opened_at)?;
    instant_field("data.closedAt", &data.closed_at)?;
    if data.sscc.len() != 18 || !data.sscc.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(Reject::field("data.sscc").into());
    }
    if data.box_count == 0 {
        return Err(Reject::field("data.boxCount").into());
    }
    i64::try_from(data.serial).map_err(|_| Reject::field("data.serial"))?;
    if context.device_kind != DeviceKind::Station {
        return closed(conn, context, &data, revision).await;
    }
    if let Some(id) =
        pallet_close_issues::cancelled(conn, context.device_id, &data.pallet_id).await?
    {
        return Err(
            pallet_close_issues::with_issue(Reject::new(receipt_codes::PALLET_STATE), &id).into(),
        );
    }
    let issue = pallet_close_issues::active(conn, context.device_id).await?;
    let result = match issue.as_ref() {
        Some(issue) if issue.pallet_id != data.pallet_id => {
            return Err(previous_pallet_needs_review());
        }
        Some(issue) => match issue.admit_reclose(conn, &data).await? {
            Some(reject) if reject.code == receipt_codes::PALLET_STATE => return Err(reject.into()),
            Some(reject) => Err(reject.into()),
            None => closed(conn, context, &data, revision).await,
        },
        None => closed(conn, context, &data, revision).await,
    };
    match result {
        Ok(applied) => {
            if let Some(issue) = issue.as_ref() {
                pallet_close_issues::mark_reclosed(conn, issue).await?;
                mark_revision(conn, revision).await?;
            }
            Ok(applied)
        }
        Err(Failure::Reject(reject)) => {
            let reject = pallet_close_issues::record_rejection(
                conn,
                context.device_id,
                &data,
                reject,
                issue.as_ref(),
                context.received_at,
            )
            .await?;
            mark_revision(conn, revision).await?;
            Err(reject.into())
        }
        Err(Failure::Internal(error)) => Err(error.into()),
    }
}

async fn mark_revision(
    conn: &mut SqliteConnection,
    revision: &mut Option<i64>,
) -> Result<(), ApiError> {
    if revision.is_none() {
        *revision = Some(next_revision(conn).await.map_err(ApiError::internal)?);
    }
    Ok(())
}

/// Number of live boxes and their common lot, when every box has the same nonempty lot.
pub(crate) async fn pallet_contents(
    conn: &mut SqliteConnection,
    pallet_id: &str,
) -> Result<(i64, Option<String>), ApiError> {
    sqlx::query_as(
        "SELECT COUNT(*), CASE WHEN COUNT(*) = COUNT(s.lot_number) \
         AND COUNT(DISTINCT s.lot_number) = 1 THEN MIN(s.lot_number) END \
         FROM warehouse_pallet_boxes wb JOIN boxes b ON b.sscc = wb.box_sscc \
         JOIN shifts s ON s.id = b.shift_id \
         WHERE wb.pallet_id = ? AND wb.removed_at IS NULL AND b.disassembled_at IS NULL",
    )
    .bind(pallet_id)
    .fetch_one(conn)
    .await
    .map_err(ApiError::internal)
}

fn accepted_close(lot_number: Option<String>, reported: bool) -> Applied {
    Applied {
        details: (reported || lot_number.is_some()).then(|| json!({ "lotNumber": lot_number })),
        ..Applied::accepted()
    }
}

async fn closed(
    conn: &mut SqliteConnection,
    context: &Context<'_>,
    data: &WarehousePalletClosedData,
    revision: &mut Option<i64>,
) -> Result<Applied, Failure> {
    let (closed_at, _) = own_pallet(conn, context, &data.pallet_id).await?;
    if closed_at.is_some() {
        let (stored, lot_number): (Option<String>, Option<String>) =
            sqlx::query_as("SELECT sscc, lot_number FROM warehouse_pallets WHERE id = ?")
                .bind(&data.pallet_id)
                .fetch_one(&mut *conn)
                .await
                .map_err(ApiError::internal)?;
        // The same close sent again under another id changes nothing.
        return if stored.as_deref() == Some(data.sscc.as_str()) {
            Ok(accepted_close(lot_number, data.lot_number.is_some()))
        } else {
            Err(Reject::new(receipt_codes::PALLET_ALREADY_CLOSED).into())
        };
    }
    // Every box must have the issuer printed on the label. For a customer
    // without their own numbering, use the site's numbering (NULL).
    let wrong_owner: bool = sqlx::query_scalar(
        "SELECT EXISTS(
          SELECT 1 FROM sscc_pool_items i JOIN sscc_pools p ON i.pool_id=p.id
          JOIN warehouse_pallet_boxes w ON w.pallet_id=?2
          JOIN boxes b ON b.sscc=w.box_sscc JOIN shifts s ON s.id=b.shift_id
          LEFT JOIN counterparty_sscc c ON c.counterparty_id=s.counterparty_id
          WHERE i.block_id=?1 AND w.removed_at IS NULL AND b.disassembled_at IS NULL
          AND p.counterparty_id IS NOT c.counterparty_id)",
    )
    .bind(&data.block_id)
    .bind(&data.pallet_id)
    .fetch_one(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    if wrong_owner {
        return Err(Reject::new(receipt_codes::SSCC_NOT_ISSUED).into());
    }
    let serial = validate_close_serial(
        conn,
        context.device_id,
        &data.block_id,
        &data.sscc,
        data.serial,
    )
    .await?;
    // A box the production side took apart after the scan stays live in the table but is not on
    // the pallet any more (the registry told the handheld to drop it).
    let (counted, common_lot) = pallet_contents(conn, &data.pallet_id).await?;
    if counted != i64::from(data.box_count) {
        return Err(Reject {
            code: receipt_codes::PALLET_COUNT_MISMATCH,
            details: Some(json!({ "counted": counted })),
        }
        .into());
    }
    let lot_number = match (&data.lot_number, context.device_kind) {
        (Some(Some(reported)), _) if Some(reported) != common_lot.as_ref() => {
            return Err(Reject {
                code: receipt_codes::PALLET_STATE,
                details: Some(json!({
                    "reason": "pallet_lot_mismatch",
                    "lotNumber": common_lot,
                })),
            }
            .into());
        }
        (Some(reported), _) => reported.clone(),
        // A pre-lot station could have printed a blank lot before syncing.
        (None, DeviceKind::Station) => None,
        (None, _) => common_lot,
    };
    sqlx::query(
        "UPDATE warehouse_pallets SET opened_at = ?, closed_at = ?, sscc = ?, block_id = ?, \
         serial = ?, box_count_reported = ?, operator_id = ?, lot_number = ? WHERE id = ?",
    )
    .bind(&data.opened_at)
    .bind(&data.closed_at)
    .bind(&data.sscc)
    .bind(&data.block_id)
    .bind(serial)
    .bind(data.box_count)
    .bind(context.operator_id)
    .bind(&lot_number)
    .bind(&data.pallet_id)
    .execute(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    registry_touch::warehouse_pallet_boxes(&mut *conn, &data.pallet_id, context.received_at)
        .await?;
    blocks::consume(&mut *conn, &data.block_id, serial).await?;
    // A pallet's close is an event for the office, as a shift's close is.
    mark_revision(conn, revision).await?;
    Ok(accepted_close(lot_number, data.lot_number.is_some()))
}

/// An unused serial of the original device block, even if the site's GLN later changed.
pub(crate) async fn validate_close_serial(
    conn: &mut SqliteConnection,
    device_id: &str,
    block_id: &str,
    sscc: &str,
    serial: u64,
) -> Result<i64, Failure> {
    let db_serial = i64::try_from(serial).map_err(|_| Reject::field("data.serial"))?;
    // A disconnected device can close from a pallet range after a change of digits.
    let issued: Option<(String, u8)> = sqlx::query_as(
        "SELECT b.issuer_prefix, b.extension FROM sscc_blocks b \
         JOIN sscc_counters c USING (issuer_prefix, extension) \
         WHERE b.id = ? AND b.device_id = ? AND NOT EXISTS (SELECT 1 FROM sscc_pool_items i WHERE i.block_id=b.id AND (i.sscc<>? OR i.kind<>\'pallet\' OR i.claim_shift IS NOT NULL)) AND (c.pallet_used = 1 OR b.recovered_role_unknown = 1)",
    )
    .bind(block_id)
    .bind(device_id).bind(sscc)
    .fetch_optional(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    let Some((prefix, extension)) = issued else {
        return Err(Reject::new(receipt_codes::SSCC_NOT_ISSUED).into());
    };
    if !rules::names_serial(sscc, extension, &prefix, serial)
        || !blocks::issued_to(conn, device_id, &prefix, block_id, extension, db_serial).await?
    {
        return Err(Reject::new(receipt_codes::SSCC_NOT_ISSUED).into());
    }
    if blocks::taken(conn, sscc, block_id, db_serial).await?
        || crate::cloud_history::reserved_sscc(conn, sscc).await?
    {
        return Err(Reject::new(receipt_codes::SSCC_TAKEN).into());
    }
    Ok(db_serial)
}

async fn label(
    conn: &mut SqliteConnection,
    context: &Context<'_>,
    data: &Value,
) -> Result<Applied, Failure> {
    let data: WarehousePalletLabelData =
        serde_json::from_value(data.clone()).map_err(|_| Reject::field("data"))?;
    uuid_field("data.palletId", &data.pallet_id)?;
    instant_field("data.at", &data.at)?;
    let (closed_at, _) = own_pallet(conn, context, &data.pallet_id).await?;
    // The label of a pallet that was never closed is a state the device must fix.
    if closed_at.is_none() {
        return Err(Reject::new(receipt_codes::PALLET_STATE).into());
    }
    Ok(Applied::accepted())
}

/// A closed pallet of this device taken apart: the pallet keeps its SSCC (no other pallet takes
/// it) and the moment, reason and operator; every box on it leaves it at that moment, so it can
/// go onto another pallet. An open pallet is `pallet_state` (its boxes come off one by one). A
/// pallet already taken apart answers `accepted` and changes nothing: the device took it apart
/// once, whatever id a resend carries.
async fn disassembled(
    conn: &mut SqliteConnection,
    context: &Context<'_>,
    data: &Value,
    revision: &mut Option<i64>,
) -> Result<Applied, Failure> {
    let data: WarehousePalletDisassembledData =
        serde_json::from_value(data.clone()).map_err(|_| Reject::field("data"))?;
    uuid_field("data.palletId", &data.pallet_id)?;
    if !exception_reasons::DISASSEMBLE.contains(&data.reason_code.as_str()) {
        return Err(Reject::field("data.reasonCode").into());
    }
    let reason_text = match (data.reason_code.as_str(), &data.reason_text) {
        (_, None) => None,
        (exception_reasons::OTHER, Some(text)) => Some(
            validate::exception_reason_text("data.reasonText", text)
                .map_err(|_| Reject::field("data.reasonText"))?,
        ),
        _ => return Err(Reject::field("data.reasonText").into()),
    };
    instant_field("data.disassembledAt", &data.disassembled_at)?;
    let (closed_at, _) = own_pallet(conn, context, &data.pallet_id).await?;
    if closed_at.is_none() {
        return Err(Reject::new(receipt_codes::PALLET_STATE).into());
    }
    let done = sqlx::query(
        "UPDATE warehouse_pallets SET disassembled_at = ?, disassembly_reason_code = ?, \
         disassembly_reason_text = ?, disassembly_operator_id = ? \
         WHERE id = ? AND disassembled_at IS NULL",
    )
    .bind(&data.disassembled_at)
    .bind(&data.reason_code)
    .bind(&reason_text)
    .bind(context.operator_id)
    .bind(&data.pallet_id)
    .execute(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    if done.rows_affected() == 0 {
        return Ok(Applied::accepted());
    }
    // The registry hears of every box still on it before they leave (the touch reads live stays).
    registry_touch::warehouse_pallet_boxes(&mut *conn, &data.pallet_id, context.received_at)
        .await?;
    sqlx::query(
        "UPDATE warehouse_pallet_boxes SET removed_at = ? WHERE pallet_id = ? AND removed_at IS NULL",
    )
    .bind(&data.disassembled_at)
    .bind(&data.pallet_id)
    .execute(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    // The office's list of warehouse pallets changed, as at a close.
    if revision.is_none() {
        *revision = Some(
            next_revision(&mut *conn)
                .await
                .map_err(ApiError::internal)?,
        );
    }
    Ok(Applied::accepted())
}
