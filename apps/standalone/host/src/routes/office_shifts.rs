//! Shifts in the office (stage 2a spec §4.2, §4.7): `GET /v1/office/shifts`
//! and `GET …/{id}` (every role); `POST`, `PUT …/{id}` (with
//! `expectedRev`), `DELETE …/{id}` and `POST …/{id}/close` (administrators
//! and technologists, `planShifts`), and `PUT …/{id}/close-reason` (the same
//! roles). A shift is no feed record: every change still takes a host
//! revision, so open streams wake and stations read their shifts again
//! (`GET /v1/device/shifts`). Every answer carries the shift's
//! totals, which its facts give (plan 2a2): they are read, never stored.
//! Since plan 2b every answer of an opened shift also lists its participants and each
//! device's part of the totals, and names a reason its devices did not give
//! (`closeReasonMissing`).

use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use markiro_proto::{
    shift_close_reasons, OfficeShift, ShiftClose, ShiftCloseReasonSet, ShiftCreate, ShiftMode,
    ShiftStatus, ShiftTotals, ShiftUpdate, UnitLabelTotals, ValidationPrint,
};
use serde::Deserialize;
use serde_json::json;
use sqlx::SqliteConnection;

use crate::audit::{self, actions, Entry, Outcome};
use crate::auth::OfficeContext;
use crate::db::{begin_write, commit_with_revision, next_revision};
use crate::error::{ApiError, ApiJson, ApiPath, ApiQuery};
use crate::routes::devices::require_active_line;
use crate::server::AppState;
use crate::shift_participants;
use crate::shift_totals;
use crate::shifts::{self, NewShift};
use crate::validate;

/// The columns of an office shift, its totals (plan 2a2, pallets plan ПЛ-Х)
/// included: each a subquery over the shift's facts, served by the indexes
/// of `0010` and `0012`. A validation shift (plan РЕЖ, Р11) accepts its
/// units without boxes: they are the codes it owns, each without a box
/// (`code_owners_shift_unboxed` of `0020`); it has no boxes and no pallets.
const SELECT: &str =
    "SELECT id, number_month_key, number_seq, number_origin AS created_from, status, mode, \
     sscc_pool, pallets_enabled, product_id, line_id, counterparty_id, production_date, lot_number, \
     COALESCE(planned_date, production_date) AS planned_date, planned_qty, \
     box_capacity, box_template_id, pallet_box_capacity, pallet_template_id, \
     pallet_sheet_template_id, validation_print_mode, validation_print_verification, \
     validation_print_template_id, owner_device_id, \
     opened_at, closed_at, close_reason_code, \
     close_reason_text, late_data_at, close_reason_missing, created_at, rev, \
     CASE WHEN snapshot IS NULL THEN (SELECT p.set_items FROM products p WHERE p.id = shifts.product_id) \
          ELSE json_extract(snapshot, '$.product.setItems') END AS set_items, \
     CASE mode WHEN 'validation' \
      THEN (SELECT COUNT(*) FROM code_owners o WHERE o.shift_id = shifts.id \
            AND o.box_id IS NULL) + \
           (SELECT COUNT(*) FROM set_assemblies a WHERE a.shift_id = shifts.id AND a.outcome = 'accepted') \
      ELSE (SELECT COUNT(*) FROM box_items i JOIN boxes b ON b.id = i.box_id \
            WHERE b.shift_id = shifts.id AND i.removed_at IS NULL AND i.displaced_at IS NULL) \
      END AS accepted_units, \
     (SELECT COUNT(*) FROM box_items i JOIN boxes b ON b.id = i.box_id \
      WHERE b.shift_id = shifts.id AND b.closed_at IS NOT NULL AND b.disassembled_at IS NULL \
      AND i.removed_at IS NULL AND i.displaced_at IS NULL) AS units_in_closed_boxes, \
     (SELECT COUNT(*) FROM boxes b WHERE b.shift_id = shifts.id \
      AND b.closed_at IS NOT NULL AND b.disassembled_at IS NULL) AS closed_boxes, \
     (SELECT COUNT(*) FROM boxes b WHERE b.shift_id = shifts.id AND b.closed_at IS NULL \
      AND EXISTS (SELECT 1 FROM box_items i WHERE i.box_id = b.id \
                  AND i.removed_at IS NULL AND i.displaced_at IS NULL)) AS open_boxes, \
     (SELECT MAX(r.received_at) FROM fact_receipts r WHERE r.shift_id = shifts.id) \
      AS last_fact_at, \
     (SELECT json_group_array(p.device_id ORDER BY p.first_entered_at, p.device_id) \
      FROM shift_participants p WHERE p.shift_id = shifts.id) AS device_ids, \
     (SELECT COUNT(*) FROM pallets p WHERE p.shift_id = shifts.id \
      AND p.closed_at IS NOT NULL AND p.disassembled_at IS NULL) AS closed_pallets, \
     (SELECT COUNT(*) FROM pallets p WHERE p.shift_id = shifts.id AND p.closed_at IS NULL \
      AND EXISTS (SELECT 1 FROM boxes b WHERE b.pallet_id = p.id \
                  AND b.disassembled_at IS NULL)) AS open_pallets, \
     (SELECT COUNT(DISTINCT e.job_id || ':' || e.attempt_no) FROM unit_label_events e \
      WHERE e.shift_id = shifts.id AND e.event = 'sent') AS labels_sent, \
     (SELECT COUNT(DISTINCT e.job_id || ':' || e.attempt_no) FROM unit_label_events e \
      WHERE e.shift_id = shifts.id AND e.event = 'verified') AS labels_verified, \
     (SELECT COUNT(DISTINCT e.job_id) FROM unit_label_events e \
      WHERE e.shift_id = shifts.id AND e.event = 'verification_skipped') AS labels_skipped, \
     (SELECT COUNT(DISTINCT e.job_id || ':' || e.attempt_no) FROM unit_label_events e \
      WHERE e.shift_id = shifts.id AND e.event = 'prepared' AND e.attempt_no > 1) \
      AS labels_reprinted, \
     (SELECT COUNT(*) FROM unit_label_events e WHERE e.shift_id = shifts.id \
      AND NOT (e.event IN ('verified', 'verification_skipped') \
               OR (e.event = 'sent' AND shifts.validation_print_verification = 'none')) \
      AND NOT EXISTS (SELECT 1 FROM unit_label_events later \
                      WHERE later.shift_id = e.shift_id AND later.job_id = e.job_id \
                      AND (later.attempt_no, \
                           CASE later.event WHEN 'prepared' THEN 0 WHEN 'sending' THEN 1 \
                            WHEN 'verification_rejected' THEN 3 WHEN 'verified' THEN 4 \
                            WHEN 'verification_skipped' THEN 4 ELSE 2 END, \
                           later.at, later.record_id, later.device_id) \
                          > (e.attempt_no, \
                           CASE e.event WHEN 'prepared' THEN 0 WHEN 'sending' THEN 1 \
                            WHEN 'verification_rejected' THEN 3 WHEN 'verified' THEN 4 \
                            WHEN 'verification_skipped' THEN 4 ELSE 2 END, \
                           e.at, e.record_id, e.device_id))) \
      AS labels_unresolved \
     FROM shifts";

#[derive(sqlx::FromRow)]
struct ShiftRow {
    set_items: Option<String>,
    id: String,
    number_month_key: String,
    number_seq: i64,
    created_from: String,
    status: String,
    mode: String,
    sscc_pool: Option<String>,
    pallets_enabled: bool,
    product_id: String,
    line_id: String,
    counterparty_id: Option<String>,
    production_date: String,
    lot_number: Option<String>,
    planned_date: String,
    planned_qty: Option<u32>,
    box_capacity: u32,
    box_template_id: String,
    pallet_box_capacity: Option<u32>,
    pallet_template_id: Option<String>,
    pallet_sheet_template_id: Option<String>,
    validation_print_mode: String,
    validation_print_verification: Option<String>,
    validation_print_template_id: Option<String>,
    owner_device_id: Option<String>,
    opened_at: Option<String>,
    closed_at: Option<String>,
    close_reason_code: Option<String>,
    close_reason_text: Option<String>,
    late_data_at: Option<String>,
    close_reason_missing: bool,
    created_at: String,
    rev: i64,
    accepted_units: i64,
    units_in_closed_boxes: i64,
    closed_boxes: i64,
    open_boxes: i64,
    last_fact_at: Option<String>,
    /// A JSON array of ids.
    device_ids: String,
    closed_pallets: i64,
    open_pallets: i64,
    labels_sent: i64,
    labels_verified: i64,
    labels_skipped: i64,
    labels_reprinted: i64,
    labels_unresolved: i64,
}

fn record(row: ShiftRow) -> Result<OfficeShift, ApiError> {
    let created_from = row.created_from.parse().map_err(ApiError::internal)?;
    let count = |value: i64| u64::try_from(value).map_err(ApiError::internal);
    // Only a shift that prints has label totals (plan РЕЖ, part B).
    let unit_labels = if row.validation_print_mode == "duplicate_dm" {
        Some(UnitLabelTotals {
            sent: count(row.labels_sent)?,
            verified: count(row.labels_verified)?,
            skipped: count(row.labels_skipped)?,
            unresolved: count(row.labels_unresolved)?,
            reprints: count(row.labels_reprinted)?,
        })
    } else {
        None
    };
    Ok(OfficeShift {
        set_items: super::products::parse_set_items(row.set_items.as_deref())?,
        number: shifts::format_number(&row.number_month_key, row.number_seq, created_from),
        id: row.id,
        status: row.status.parse().map_err(ApiError::internal)?,
        mode: row.mode.parse().map_err(ApiError::internal)?,
        sscc_pool: super::pools::decode(row.sscc_pool.as_deref())?,
        pallets_enabled: row.pallets_enabled,
        created_from: created_from.device_category(),
        product_id: row.product_id,
        line_id: row.line_id,
        counterparty_id: row.counterparty_id,
        production_date: row.production_date,
        lot_number: row.lot_number,
        planned_date: row.planned_date,
        planned_qty: row.planned_qty,
        box_capacity: row.box_capacity,
        box_template_id: row.box_template_id,
        pallet_box_capacity: row.pallet_box_capacity,
        pallet_template_id: row.pallet_template_id,
        pallet_sheet_template_id: row.pallet_sheet_template_id,
        // Left out when it is `none` (plan РЕЖ, part B).
        validation_print: shifts::stored_print(
            &row.validation_print_mode,
            row.validation_print_verification.as_deref(),
            row.validation_print_template_id.as_deref(),
        )?,
        owner_device_id: row.owner_device_id,
        opened_at: row.opened_at,
        closed_at: row.closed_at,
        close_reason_code: row.close_reason_code,
        close_reason_text: row.close_reason_text,
        late_data_at: row.late_data_at,
        created_at: row.created_at,
        rev: row.rev,
        totals: ShiftTotals {
            accepted_units: u64::try_from(row.accepted_units).map_err(ApiError::internal)?,
            units_in_closed_boxes: u64::try_from(row.units_in_closed_boxes)
                .map_err(ApiError::internal)?,
            closed_boxes: u32::try_from(row.closed_boxes).map_err(ApiError::internal)?,
            open_boxes: u32::try_from(row.open_boxes).map_err(ApiError::internal)?,
            last_fact_at: row.last_fact_at,
            device_ids: serde_json::from_str(&row.device_ids).map_err(ApiError::internal)?,
            closed_pallets: u32::try_from(row.closed_pallets).map_err(ApiError::internal)?,
            open_pallets: u32::try_from(row.open_pallets).map_err(ApiError::internal)?,
            unit_labels,
        },
        participants: Vec::new(),
        by_device: Vec::new(),
        close_reason_missing: row.close_reason_missing,
    })
}

/// A shift's participants and each device's part (plan 2b), in every answer of a shift that
/// opened; a planned shift has none.
async fn with_participants(
    conn: &mut SqliteConnection,
    mut shift: OfficeShift,
) -> Result<OfficeShift, ApiError> {
    if shift.status != ShiftStatus::Planned {
        shift.participants = shift_participants::list(&mut *conn, &shift.id).await?;
        shift.by_device = shift_totals::by_device(&mut *conn, &shift.id).await?;
    }
    Ok(shift)
}

async fn read(conn: &mut SqliteConnection, id: &str) -> Result<Option<OfficeShift>, ApiError> {
    let row: Option<ShiftRow> =
        sqlx::query_as(sqlx::AssertSqlSafe(format!("{SELECT} WHERE id = ?")))
            .bind(id)
            .fetch_optional(&mut *conn)
            .await
            .map_err(ApiError::internal)?;
    match row {
        Some(row) => Ok(Some(with_participants(conn, record(row)?).await?)),
        None => Ok(None),
    }
}

/// How far back the list without a period reaches for closed shifts, by
/// their production date on the host's clock (UTC).
const RECENT_DAYS: i64 = 31;

/// `GET /v1/office/shifts?from=&to=&plannedFrom=&plannedTo=`: a period of
/// production dates and a period of shift dates (beta 3), both ends included;
/// any end may be left out, and the two periods narrow each other.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShiftListQuery {
    from: Option<String>,
    to: Option<String>,
    planned_from: Option<String>,
    planned_to: Option<String>,
}

/// How many shifts owing a reason (`close_reason_missing`) the list adds
/// beyond its period, newest production date first. The set empties as the
/// office gives the reasons; past the cap the oldest wait for the newer ones
/// (or a period that holds them).
pub const REASON_MISSING_CAP: i64 = 100;

/// `GET /v1/office/shifts`: without a period every planned and active shift
/// and the closed ones produced in the last 31 days; with one, every shift
/// produced in it. Whatever the period, also every shift closed without the
/// reason its devices owed (`closeReasonMissing`, plan 2b, spec §12.9), up to
/// `REASON_MISSING_CAP` of them, so the office's request for it never drops
/// out of a window: the host filters by period only (status, line and search
/// are the office's own filters over these rows). Each shift once, newest
/// production date first.
pub async fn list_shifts(
    State(state): State<AppState>,
    _context: OfficeContext,
    ApiQuery(query): ApiQuery<ShiftListQuery>,
) -> Result<Json<Vec<OfficeShift>>, ApiError> {
    let order = "ORDER BY production_date DESC, created_at DESC, number_month_key DESC, \
                 number_seq DESC, id";
    let period = |from: &Option<String>, to: &Option<String>, names: (&str, &str)| {
        let from = from
            .as_deref()
            .map(|from| validate::civil_date(names.0, from))
            .transpose()?;
        let to = to
            .as_deref()
            .map(|to| validate::civil_date(names.1, to))
            .transpose()?;
        if let (Some(from), Some(to)) = (from, to) {
            if from > to {
                return Err(ApiError::validation(
                    names.1,
                    "the period ends before it starts",
                ));
            }
        }
        Ok::<_, ApiError>((from, to))
    };
    let produced = period(&query.from, &query.to, ("from", "to"))?;
    let planned = period(
        &query.planned_from,
        &query.planned_to,
        ("plannedFrom", "plannedTo"),
    )?;
    let end = |bound: Option<time::Date>, open: &str| {
        bound.map_or_else(|| open.to_owned(), shifts::civil_text)
    };
    // The shifts owing a reason, beside the period: the cap's newest by the
    // list's own order. A row both in the period and owing a reason is one row.
    let reason_missing = format!(
        "id IN (SELECT id FROM shifts WHERE close_reason_missing = 1 {order} \
         LIMIT {REASON_MISSING_CAP})"
    );
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    let rows: Vec<ShiftRow> = if produced == (None, None) && planned == (None, None) {
        let cutoff = state.now().date() - time::Duration::days(RECENT_DAYS);
        sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "{SELECT} WHERE status <> 'closed' OR production_date >= ? \
             OR {reason_missing} {order}"
        )))
        .bind(shifts::civil_text(cutoff))
        .fetch_all(&mut *tx)
        .await
    } else {
        // Every row has a shift date (`0028` filled the old ones and a
        // trigger fills a new one), so the plain column serves the index
        // `shifts_planned_date` (beside the key, for the shifts owing a reason).
        sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "{SELECT} WHERE (production_date >= ? AND production_date <= ? \
             AND planned_date >= ? AND planned_date <= ?) OR {reason_missing} {order}"
        )))
        .bind(end(produced.0, "0001-01-01"))
        .bind(end(produced.1, "9999-12-31"))
        .bind(end(planned.0, "0001-01-01"))
        .bind(end(planned.1, "9999-12-31"))
        .fetch_all(&mut *tx)
        .await
    }
    .map_err(ApiError::internal)?;
    let mut shifts = Vec::with_capacity(rows.len());
    for row in rows {
        shifts.push(with_participants(&mut tx, record(row)?).await?);
    }
    tx.rollback().await.map_err(ApiError::internal)?;
    Ok(Json(shifts))
}

pub async fn get_shift(
    State(state): State<AppState>,
    _context: OfficeContext,
    ApiPath(id): ApiPath<String>,
) -> Result<Json<OfficeShift>, ApiError> {
    let mut conn = state.pool.acquire().await.map_err(ApiError::internal)?;
    read(&mut conn, &id)
        .await?
        .map(Json)
        .ok_or_else(|| ApiError::not_found("no such shift"))
}

/// The rules of a shift's mode (plan РЕЖ, Р1): aggregation, with or without
/// pallets (plan ПЛ-Х), or validation, which puts codes in no box and so in
/// no pallet: a validation shift with pallets is `validation_failed` on
/// `palletsEnabled`. Without pallets a shift has neither pallet field nor an
/// A4 sheet (`shifts::pallet_request`, `shifts::pallets`), so a validation
/// shift never takes the default sheet either. Its box template and box
/// capacity stay (Р4): the shift's columns need them, and a validation shift
/// prints no box label.
pub fn check_mode_rules(mode: ShiftMode, pallets_enabled: bool) -> Result<(), ApiError> {
    if mode == ShiftMode::Validation && pallets_enabled {
        return Err(ApiError::validation(
            "palletsEnabled",
            "a validation shift has no pallets",
        ));
    }
    Ok(())
}

/// A shift's print policy as an answer leaves it out: `none` for `None`.
fn policy_of(policy: Option<&ValidationPrint>) -> ValidationPrint {
    policy.cloned().unwrap_or(ValidationPrint::None {})
}

/// `POST /v1/office/shifts`: a planned shift of an active product on an
/// active line, with a box template that fits the product, and with pallets
/// a pallet template that fits it too (`shifts::pallet_request`). A
/// validation shift may print a duplicate (`validationPrint`, plan РЕЖ part
/// B): `validation_failed` on `validationPrint` for another mode (after the
/// mode's own rules), on `validationPrint.templateId` unless the template
/// fits the product (`shifts::check_duplicate_template`, after the box
/// template). Left out or `null`, the policy is `none`.
pub async fn create_shift(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiJson(create): ApiJson<ShiftCreate>,
) -> Result<Json<OfficeShift>, ApiError> {
    context.require_shift_planning()?;
    check_mode_rules(create.mode, create.pallets_enabled)?;
    let validation_print = policy_of(create.validation_print.as_ref());
    shifts::check_print_mode(create.mode, &validation_print)?;
    let pallet_request = shifts::pallet_request(
        create.pallets_enabled,
        create.pallet_box_capacity,
        create.pallet_template_id.as_deref(),
    )?;
    let production_date = validate::civil_date("productionDate", &create.production_date)?;
    let lot_number = shifts::lot_number(create.lot_number.as_deref())?;
    // Left out, the shift's date is the production date.
    let planned_date = create
        .planned_date
        .as_deref()
        .map(|date| validate::civil_date("plannedDate", date))
        .transpose()?
        .unwrap_or(production_date);
    validate::count("plannedQty", create.planned_qty, validate::MAX_PLANNED_QTY)?;
    validate::count(
        "boxCapacity",
        create.box_capacity,
        validate::MAX_BOX_CAPACITY,
    )?;
    let at = state.timestamp();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_shift_planning_in(&mut tx).await?;
    crate::cloud_history::require_ready(&mut tx).await?;
    // Pallets are a feature of the license (plan ЛЦ-2 Д8): a new plan with
    // them asks.
    if create.pallets_enabled {
        crate::license::seats::require_feature(
            &state,
            &mut tx,
            crate::license::seats::Feature::Pallets,
        )
        .await?;
    }
    let product = shifts::shift_product(&mut tx, &create.product_id).await?;
    require_active_line(&mut tx, &create.line_id).await?;
    if let Some(counterparty_id) = &create.counterparty_id {
        shifts::check_counterparty(&mut tx, counterparty_id).await?;
    }
    let box_template_id = if product.is_set {
        shifts::check_set_rules(create.mode, &validation_print, lot_number.as_deref())?;
        shifts::SET_BOX_TEMPLATE_ID
    } else {
        shifts::check_box_template(&mut tx, &create.box_template_id, product.group).await?;
        &create.box_template_id
    };
    if let ValidationPrint::DuplicateDm { template_id, .. } = &validation_print {
        shifts::check_duplicate_template(&mut tx, template_id, product.group).await?;
    }
    let pallets = shifts::pallets(
        &mut tx,
        pallet_request,
        &create.product_id,
        &product,
        create.pallet_sheet_template_id.as_deref(),
        lot_number.is_some(),
    )
    .await?;
    if lot_number.is_some() {
        shifts::require_lot_templates(
            &mut tx,
            create.mode,
            &create.box_template_id,
            pallets.as_ref().map(|pallets| pallets.template_id.as_str()),
            pallets
                .as_ref()
                .and_then(|pallets| pallets.sheet_id.as_deref()),
            &validation_print,
        )
        .await?;
    }
    let rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    let id = shifts::insert(
        &mut tx,
        &NewShift {
            lot_number: lot_number.as_deref(),
            origin: markiro_proto::ShiftOrigin::Office,
            mode: create.mode,
            created_by: &context.user.id,
            request_id: None,
            product_id: &create.product_id,
            line_id: &create.line_id,
            counterparty_id: create.counterparty_id.as_deref(),
            production_date,
            planned_date,
            planned_qty: create.planned_qty,
            box_capacity: create.box_capacity.unwrap_or(product.box_capacity),
            box_template_id,
            pallets,
            validation_print: &validation_print,
        },
        &at,
        rev,
    )
    .await?;
    super::pools::configure(&mut tx, &id, create.sscc_pool.as_ref()).await?;
    let created = read(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::internal("shift vanished"))?;
    let mut details = json!({
        "number": created.number,
        "productId": created.product_id,
        "lineId": created.line_id,
        "productionDate": created.production_date,
    });
    if let Some(policy) = &created.sscc_pool {
        details["ssccPool"] = json!(policy);
    }
    if let Some(lot_number) = &created.lot_number {
        details["lotNumber"] = json!(lot_number);
    }
    // Named only when it is not the production date, so the rows of shifts
    // that have one date keep their shape (beta 3).
    if created.planned_date != created.production_date {
        details["plannedDate"] = json!(created.planned_date);
    }
    // Named only by a shift that has a sheet, so the rows of shifts without
    // one keep their shape.
    if let Some(sheet_id) = &created.pallet_sheet_template_id {
        details["palletSheetTemplateId"] = json!(sheet_id);
    }
    // Named only by a validation shift (plan РЕЖ), for the same reason: a row
    // without a mode is an aggregation shift's.
    if created.mode != ShiftMode::Aggregation {
        details["mode"] = json!(created.mode);
    }
    // And the policy only by a shift that prints a duplicate.
    if let Some(policy) = &created.validation_print {
        details["validationPrint"] = json!(policy);
    }
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: context.actor(),
            action: actions::SHIFT_CREATE,
            target_type: Some("shift"),
            target_id: Some(&id),
            outcome: Outcome::Ok,
            details,
        },
    )
    .await
    .map_err(ApiError::internal)?;
    commit_with_revision(tx, &state.revisions, rev)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(created))
}

/// `PUT /v1/office/shifts/{id}`: a planned shift changes every field it
/// sends (its product never changes); an active one only its plan, which
/// neither its label nor its snapshot shows; a closed one nothing. A line, a
/// template or a counterparty that changes is checked as at planning; one that
/// stays is kept even if it was archived, disabled or narrowed since (the
/// station's open then refuses the template: `template_not_fit`). Pallets
/// turned on need a pallet template and take the product's capacity unless
/// the edit names one; turned off, the shift keeps neither. The A4 sheet
/// `null` goes back to the default for the shift's product as it is at this
/// edit (plan А4; the product's, its category's or the organization's sheet,
/// `default_sheet_for_product`): a later change of a default does not reach
/// the shift.
///
/// The mode (plan РЕЖ, Р1) changes only while the shift is planned, and a
/// validation shift has no pallets (`check_mode_rules`: `validation_failed`
/// on `palletsEnabled`, before either pallet field is checked). An active
/// shift that sends another mode, or pallets its mode cannot have, is
/// `conflict` on `shift_status` like any other fixed field. The pallet
/// fields' own shape (`shifts::pallet_request`, e.g. pallets turned on with
/// no template: `palletTemplateId`) is checked before the status, for any
/// shift, as it was before the mode existed.
///
/// The print policy (part B) is a fixed field too: left out (or `null`) it is
/// kept, so a printing shift turned to aggregation must send
/// `validationPrint: { "mode": "none" }` in the same edit, else
/// `validation_failed` on `validationPrint` (`shifts::check_print_mode`, after
/// the mode's rules, only for a planned shift); a changed template is checked
/// as at planning (`validationPrint.templateId`), a kept one is not. The mode
/// and the three policy columns are written in one `UPDATE`, which the
/// triggers of `0021` check together.
pub async fn update_shift(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<String>,
    ApiJson(update): ApiJson<ShiftUpdate>,
) -> Result<Json<OfficeShift>, ApiError> {
    context.require_shift_planning()?;
    validate::count(
        "palletBoxCapacity",
        update.pallet_box_capacity,
        validate::MAX_PALLET_BOX_CAPACITY,
    )?;
    let production_date = update
        .production_date
        .as_deref()
        .map(|date| validate::civil_date("productionDate", date))
        .transpose()?;
    let planned_date = update
        .planned_date
        .as_deref()
        .map(|date| validate::civil_date("plannedDate", date))
        .transpose()?;
    if let Some(planned_qty) = update.planned_qty {
        validate::count("plannedQty", planned_qty, validate::MAX_PLANNED_QTY)?;
    }
    validate::count(
        "boxCapacity",
        update.box_capacity,
        validate::MAX_BOX_CAPACITY,
    )?;
    let at = state.timestamp();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_shift_planning_in(&mut tx).await?;
    let current = read(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("no such shift"))?;
    if current.rev != update.expected_rev {
        return Err(ApiError::stale_revision(current.rev));
    }
    let lot_number = match &update.lot_number {
        Some(lot_number) => shifts::lot_number(lot_number.as_deref())?,
        None => current.lot_number.clone(),
    };
    let line_id = update
        .line_id
        .clone()
        .unwrap_or_else(|| current.line_id.clone());
    let production_date =
        production_date.map_or_else(|| current.production_date.clone(), shifts::civil_text);
    let planned_date =
        planned_date.map_or_else(|| current.planned_date.clone(), shifts::civil_text);
    let box_template_id = update
        .box_template_id
        .clone()
        .unwrap_or_else(|| current.box_template_id.clone());
    let box_capacity = update.box_capacity.unwrap_or(current.box_capacity);
    let planned_qty = update.planned_qty.unwrap_or(current.planned_qty);
    let counterparty_id = update
        .counterparty_id
        .clone()
        .unwrap_or_else(|| current.counterparty_id.clone());
    // Pallets that stay on keep what the edit does not send; turned off, the
    // edit sends neither field.
    let pallets_enabled = update.pallets_enabled.unwrap_or(current.pallets_enabled);
    // The mode the shift would have and its pallets, checked together before
    // either pallet field is, so the refusal names the flag (plan РЕЖ). Only
    // a planned shift changes them: an active or closed one that sends a
    // change is refused on its status below, not on the rules of a mode it
    // cannot take (and one that sends none already keeps them).
    let mode = update.mode.unwrap_or(current.mode);
    let current_print = policy_of(current.validation_print.as_ref());
    let validation_print = update
        .validation_print
        .clone()
        .unwrap_or_else(|| current_print.clone());
    if current.status == ShiftStatus::Planned {
        check_mode_rules(mode, pallets_enabled)?;
        shifts::check_print_mode(mode, &validation_print)?;
        if current.set_items.is_some() {
            shifts::check_set_rules(mode, &validation_print, lot_number.as_deref())?;
            if box_template_id != shifts::SET_BOX_TEMPLATE_ID {
                return Err(ApiError::validation(
                    "boxTemplateId",
                    "set assembly does not use a box template",
                ));
            }
        }
    }
    let pallet_request = if pallets_enabled {
        shifts::pallet_request(
            true,
            update.pallet_box_capacity.or(current.pallet_box_capacity),
            update
                .pallet_template_id
                .as_deref()
                .or(current.pallet_template_id.as_deref()),
        )?
    } else {
        shifts::pallet_request(
            false,
            update.pallet_box_capacity,
            update.pallet_template_id.as_deref(),
        )?
    };
    let (mut pallet_box_capacity, pallet_template_id) = match pallet_request {
        shifts::PalletRequest::Off => (None, None),
        shifts::PalletRequest::On {
            box_capacity,
            template_id,
        } => (box_capacity, Some(template_id.to_owned())),
    };
    // The A4 sheet (plan А4): the request's when it names one; `null` is
    // the default for the product as it is now, in this transaction (none
    // without one; the opening then freezes whatever the shift holds); left
    // out, kept while pallets stay on and the main one when they just turned
    // on. Without pallets there is none: a named sheet is refused, `null`
    // asks for nothing and passes.
    let pallet_sheet_template_id = if pallets_enabled {
        match &update.pallet_sheet_template_id {
            Some(Some(id)) => Some(id.clone()),
            None if current.pallets_enabled => current.pallet_sheet_template_id.clone(),
            Some(None) | None => {
                let default = crate::routes::pallet_sheets::default_sheet_for_product(
                    &mut tx,
                    &current.product_id,
                )
                .await?;
                if lot_number.is_some() {
                    shifts::default_lot_sheet(&mut tx, default).await?
                } else {
                    default
                }
            }
        }
    } else {
        if let Some(Some(_)) = update.pallet_sheet_template_id {
            return Err(ApiError::validation(
                "palletSheetTemplateId",
                "only a shift with pallets has an A4 sheet",
            ));
        }
        None
    };
    let policy = update.sscc_pool.as_ref().unwrap_or(&current.sscc_pool);
    let pool_changed = policy != &current.sscc_pool;
    if pool_changed
        || counterparty_id != current.counterparty_id
        || pallets_enabled != current.pallets_enabled
        || line_id != current.line_id
    {
        super::pools::ensure_editable(&mut tx, &id).await?;
    }
    let label_changed = production_date != current.production_date
        || box_template_id != current.box_template_id
        || box_capacity != current.box_capacity
        || pallet_box_capacity != current.pallet_box_capacity
        || pallet_template_id != current.pallet_template_id
        || lot_number != current.lot_number;
    if current.status == ShiftStatus::Planned && label_changed {
        super::pools::ensure_label_editable(&mut tx, &id).await?;
    }
    let fixed_changed = pool_changed
        || label_changed
        || mode != current.mode
        || line_id != current.line_id
        || planned_date != current.planned_date
        || counterparty_id != current.counterparty_id
        || pallets_enabled != current.pallets_enabled
        || pallet_sheet_template_id != current.pallet_sheet_template_id
        || validation_print != current_print;
    match current.status {
        ShiftStatus::Planned => {
            // Pallets turned on in a plan ask the license (plan ЛЦ-2 Д8); a
            // plan that has them keeps them, whatever else its edit changes.
            if pallets_enabled && !current.pallets_enabled {
                crate::license::seats::require_feature(
                    &state,
                    &mut tx,
                    crate::license::seats::Feature::Pallets,
                )
                .await?;
            }
            // A changed pallet template is checked; pallets just turned on
            // (the only way to have a template and no capacity yet) take the
            // product's capacity.
            if let Some(template_id) = &pallet_template_id {
                if pallet_template_id != current.pallet_template_id {
                    let product = shifts::shift_product(&mut tx, &current.product_id).await?;
                    shifts::check_pallet_template(&mut tx, template_id, product.group).await?;
                    pallet_box_capacity.get_or_insert(product.pallet_box_capacity);
                }
            }
            // A named sheet that changes is checked; the default (`null`) is
            // enabled by construction (`default_sheet_for_product`).
            if let Some(Some(sheet_id)) = &update.pallet_sheet_template_id {
                if current.pallet_sheet_template_id.as_ref() != Some(sheet_id) {
                    crate::routes::pallet_sheets::check_sheet(
                        &mut tx,
                        "palletSheetTemplateId",
                        sheet_id,
                    )
                    .await?;
                }
            }
            if line_id != current.line_id {
                require_active_line(&mut tx, &line_id).await?;
            }
            if box_template_id != current.box_template_id {
                let product = shifts::shift_product(&mut tx, &current.product_id).await?;
                shifts::check_box_template(&mut tx, &box_template_id, product.group).await?;
            }
            // A duplicate template that changes is checked, after the box
            // template as at planning; a kept one stays.
            if let ValidationPrint::DuplicateDm { template_id, .. } = &validation_print {
                let kept = matches!(
                    &current_print,
                    ValidationPrint::DuplicateDm { template_id: current, .. } if current == template_id
                );
                if !kept {
                    let product = shifts::shift_product(&mut tx, &current.product_id).await?;
                    shifts::check_duplicate_template(&mut tx, template_id, product.group).await?;
                }
            }
            if let Some(counterparty_id) = &counterparty_id {
                if current.counterparty_id.as_ref() != Some(counterparty_id) {
                    shifts::check_counterparty(&mut tx, counterparty_id).await?;
                }
            }
            if lot_number.is_some() {
                shifts::require_lot_templates(
                    &mut tx,
                    mode,
                    &box_template_id,
                    pallet_template_id.as_deref(),
                    pallet_sheet_template_id.as_deref(),
                    &validation_print,
                )
                .await?;
            }
        }
        ShiftStatus::Active if !fixed_changed => {}
        status => return Err(shifts::status_conflict(status)),
    }
    let Some(details) = audit::update_details(&[
        ("ssccPool", json!(current.sscc_pool), json!(policy)),
        ("lineId", json!(current.line_id), json!(line_id)),
        (
            "productionDate",
            json!(current.production_date),
            json!(production_date),
        ),
        (
            "plannedDate",
            json!(current.planned_date),
            json!(planned_date),
        ),
        (
            "boxTemplateId",
            json!(current.box_template_id),
            json!(box_template_id),
        ),
        (
            "boxCapacity",
            json!(current.box_capacity),
            json!(box_capacity),
        ),
        ("plannedQty", json!(current.planned_qty), json!(planned_qty)),
        (
            "counterpartyId",
            json!(current.counterparty_id),
            json!(counterparty_id),
        ),
        ("mode", json!(current.mode), json!(mode)),
        ("lotNumber", json!(current.lot_number), json!(lot_number)),
        (
            "palletsEnabled",
            json!(current.pallets_enabled),
            json!(pallets_enabled),
        ),
        (
            "palletBoxCapacity",
            json!(current.pallet_box_capacity),
            json!(pallet_box_capacity),
        ),
        (
            "palletTemplateId",
            json!(current.pallet_template_id),
            json!(pallet_template_id),
        ),
        (
            "palletSheetTemplateId",
            json!(current.pallet_sheet_template_id),
            json!(pallet_sheet_template_id),
        ),
        (
            "validationPrint",
            json!(current_print),
            json!(validation_print),
        ),
    ]) else {
        // Nothing actually changed: report the shift as-is without bumping
        // the revision, writing a row nobody changed, or auditing a no-op.
        return Ok(Json(current));
    };
    let rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    let (print_mode, print_verification, print_template_id) =
        shifts::print_columns(&validation_print);
    sqlx::query(
        "UPDATE shifts SET line_id = ?, production_date = ?, planned_date = ?, box_template_id = ?, \
         box_capacity = ?, planned_qty = ?, counterparty_id = ?, mode = ?, pallets_enabled = ?, \
         pallet_box_capacity = ?, pallet_template_id = ?, pallet_sheet_template_id = ?, \
         validation_print_mode = ?, validation_print_verification = ?, \
         validation_print_template_id = ?, lot_number = ?, rev = ? WHERE id = ?",
    )
    .bind(&line_id)
    .bind(&production_date)
    .bind(&planned_date)
    .bind(&box_template_id)
    .bind(box_capacity)
    .bind(planned_qty)
    .bind(&counterparty_id)
    .bind(mode.as_str())
    .bind(pallets_enabled)
    .bind(pallet_box_capacity)
    .bind(&pallet_template_id)
    .bind(&pallet_sheet_template_id)
    .bind(print_mode)
    .bind(print_verification)
    .bind(print_template_id)
    .bind(&lot_number)
    .bind(rev)
    .bind(&id)
    .execute(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: context.actor(),
            action: actions::SHIFT_UPDATE,
            target_type: Some("shift"),
            target_id: Some(&id),
            outcome: Outcome::Ok,
            details,
        },
    )
    .await
    .map_err(ApiError::internal)?;
    if fixed_changed {
        super::pools::configure(&mut tx, &id, policy.as_ref()).await?;
    }
    let updated = read(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::internal("shift vanished"))?;
    commit_with_revision(tx, &state.revisions, rev)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(updated))
}

/// `DELETE /v1/office/shifts/{id}` → 204: only a planned shift, which no
/// station has entered (entering opens it). It takes a revision with no row
/// left to stamp, so stations drop it from their lists; its number is not
/// drawn again. A delete repeated after a lost answer is `not_found`.
pub async fn delete_shift(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<String>,
) -> Result<StatusCode, ApiError> {
    context.require_shift_planning()?;
    let at = state.timestamp();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_shift_planning_in(&mut tx).await?;
    let current = read(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("no such shift"))?;
    if current.status != ShiftStatus::Planned {
        return Err(shifts::status_conflict(current.status));
    }
    let rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    super::pools::ensure_editable(&mut tx, &id).await?;
    sqlx::query("DELETE FROM shifts WHERE id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: context.actor(),
            action: actions::SHIFT_DELETE,
            target_type: Some("shift"),
            target_id: Some(&id),
            outcome: Outcome::Ok,
            details: json!({ "number": current.number }),
        },
    )
    .await
    .map_err(ApiError::internal)?;
    commit_with_revision(tx, &state.revisions, rev)
        .await
        .map_err(ApiError::internal)?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /v1/office/shifts/{id}/close`: the office closes an active shift whole (plan 2b, spec
/// §4.2 «Принудительное закрытие») with its reason in words, over `expectedRev`; a planned or a
/// closed one is `shift_status`. Every part still active or left closes as the office's, and
/// `shift.force_closed` names them (`notClosed`, first entry first): what the office's warning
/// «Не закрыли: …» showed, exact because every change of a part stamps the shift's `rev`. Facts a
/// device sends for the shift afterwards are taken and marked late (plan 2a2); nothing reopens it.
pub async fn close_shift(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<String>,
    ApiJson(close): ApiJson<ShiftClose>,
) -> Result<Json<OfficeShift>, ApiError> {
    context.require_shift_planning()?;
    let reason = validate::close_reason("reason", &close.reason)?;
    let at = state.timestamp();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_shift_planning_in(&mut tx).await?;
    let current = read(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("no such shift"))?;
    if current.rev != close.expected_rev {
        return Err(ApiError::stale_revision(current.rev));
    }
    if current.status != ShiftStatus::Active {
        return Err(shifts::status_conflict(current.status));
    }
    let rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    let not_closed = shift_participants::close_open_by_office(&mut tx, &id, &at).await?;
    sqlx::query(
        "UPDATE shifts SET status = 'closed', closed_at = ?, closed_by_kind = 'office_user', \
         closed_by = ?, close_reason_text = ?, rev = ? WHERE id = ?",
    )
    .bind(&at)
    .bind(&context.user.id)
    .bind(&reason)
    .bind(rev)
    .bind(&id)
    .execute(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    let not_closed: Vec<serde_json::Value> = not_closed
        .iter()
        .map(|(device_id, state)| json!({ "deviceId": device_id, "state": state.as_str() }))
        .collect();
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: context.actor(),
            action: actions::SHIFT_FORCE_CLOSED,
            target_type: Some("shift"),
            target_id: Some(&id),
            outcome: Outcome::Ok,
            details: json!({ "reason": reason, "notClosed": not_closed }),
        },
    )
    .await
    .map_err(ApiError::internal)?;
    let closed = read(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::internal("shift vanished"))?;
    commit_with_revision(tx, &state.revisions, rev)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(closed))
}

/// `PUT /v1/office/shifts/{id}/close-reason` (plan 2b, spec §12.9): the office gives one of the six
/// reason codes to a shift its last device closed without the reason the shift-wide total needed
/// (`closeReasonMissing`), over `expectedRev`; administrators and technologists (`planShifts`).
/// The refusals in order: a code that is none of the six (`validation_failed` on `reasonCode`, even
/// for an unknown id), the lookup (404), a stale revision, a shift that lacks no reason (`conflict`
/// on `close_reason_not_missing`). It writes `shift.close_reason` `{ reasonCode }`.
pub async fn set_close_reason(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<String>,
    ApiJson(set): ApiJson<ShiftCloseReasonSet>,
) -> Result<Json<OfficeShift>, ApiError> {
    context.require_shift_planning()?;
    if !shift_close_reasons::ALL.contains(&set.reason_code.as_str()) {
        return Err(ApiError::validation(
            "reasonCode",
            "one of the six close reason codes",
        ));
    }
    let at = state.timestamp();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_shift_planning_in(&mut tx).await?;
    let current = read(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("no such shift"))?;
    if current.rev != set.expected_rev {
        return Err(ApiError::stale_revision(current.rev));
    }
    if !current.close_reason_missing {
        return Err(ApiError::conflict(
            "close_reason_not_missing",
            "the shift lacks no close reason",
        ));
    }
    let rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    sqlx::query(
        "UPDATE shifts SET close_reason_code = ?, close_reason_missing = 0, rev = ? WHERE id = ?",
    )
    .bind(&set.reason_code)
    .bind(rev)
    .bind(&id)
    .execute(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: context.actor(),
            action: actions::SHIFT_CLOSE_REASON,
            target_type: Some("shift"),
            target_id: Some(&id),
            outcome: Outcome::Ok,
            details: json!({ "reasonCode": set.reason_code }),
        },
    )
    .await
    .map_err(ApiError::internal)?;
    let updated = read(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::internal("shift vanished"))?;
    commit_with_revision(tx, &state.revisions, rev)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(updated))
}

#[cfg(test)]
mod tests {
    use sqlx::Row;

    use super::SELECT;

    /// The plan SQLite makes of the office's shift query, one line a step.
    async fn plan(filter: &str) -> Vec<String> {
        let dir = tempfile::tempdir().unwrap();
        let pool = crate::db::open(&dir.path().join("plan.db")).await.unwrap();
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "EXPLAIN QUERY PLAN {SELECT} {filter}"
        )))
        .bind("00000000-0000-4000-8000-000000000000")
        .fetch_all(&pool)
        .await
        .unwrap()
        .iter()
        .map(|row| row.get::<String, _>("detail"))
        .collect()
    }

    /// The pallet totals read through the indexes of `0012`, for one shift
    /// and for the list alike (it runs them once per shift listed): the
    /// pallets of the shift through `pallets_shift`, the boxes of a pallet
    /// through the partial `boxes_pallet`, and no scan of either table.
    #[tokio::test]
    async fn the_pallet_totals_run_on_the_indexes_of_0012() {
        for filter in [
            "WHERE id = ?",
            "WHERE status <> 'closed' OR production_date >= ?",
        ] {
            let plan = plan(filter).await;
            let count = |detail: &str| plan.iter().filter(|line| line.as_str() == detail).count();
            assert_eq!(
                count("SEARCH p USING INDEX pallets_shift (shift_id=?)"),
                2,
                "{filter}: {plan:#?}"
            );
            assert_eq!(
                count("SEARCH b EXISTS USING INDEX boxes_pallet (pallet_id=?)"),
                1,
                "{filter}: {plan:#?}"
            );
            // Only the outer read of the shifts may scan: the subqueries
            // run once per shift listed.
            let scans: Vec<&String> = plan
                .iter()
                .filter(|line| line.starts_with("SCAN") && !line.starts_with("SCAN shifts"))
                .collect();
            assert!(scans.is_empty(), "{filter}: {scans:?}");
        }
    }

    /// A validation shift's units (plan РЕЖ, Р11) are the codes it owns
    /// without a box, read through the partial `code_owners_shift_unboxed`
    /// of `0020`, for one shift and for the list alike.
    #[tokio::test]
    async fn the_units_of_a_validation_shift_run_on_the_index_of_0020() {
        for filter in [
            "WHERE id = ?",
            "WHERE status <> 'closed' OR production_date >= ?",
        ] {
            let plan = plan(filter).await;
            let found = plan
                .iter()
                .filter(|line| line.contains("code_owners"))
                .collect::<Vec<_>>();
            assert_eq!(
                found,
                ["SEARCH o USING INDEX code_owners_shift_unboxed (shift_id=?)"],
                "{filter}: {plan:#?}"
            );
        }
    }

    /// A printing shift's label totals (plan РЕЖ, part B) read its events
    /// through `unit_label_events_shift` of `0021`, each of the six reads
    /// (the last event of a job included), for one shift and for the list
    /// alike, and never scan the table.
    #[tokio::test]
    async fn the_label_totals_run_on_the_index_of_0021() {
        for filter in [
            "WHERE id = ?",
            "WHERE status <> 'closed' OR production_date >= ?",
        ] {
            let plan = plan(filter).await;
            let found: Vec<&String> = plan
                .iter()
                .filter(|line| {
                    line.contains("unit_label_events")
                        || line.contains(" e ")
                        || line.contains(" later ")
                })
                .collect();
            assert_eq!(found.len(), 6, "{filter}: {plan:#?}");
            for line in &found {
                assert!(
                    line.starts_with("SEARCH")
                        && line.contains("USING INDEX unit_label_events_shift"),
                    "{filter}: {line}"
                );
            }
        }
    }
}
