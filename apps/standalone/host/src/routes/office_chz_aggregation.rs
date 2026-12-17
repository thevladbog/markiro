use std::collections::HashSet;

use axum::{
    extract::{Query, State},
    Json,
};
use markiro_proto::chz_aggregation::{
    supported_product_group, valid_document_id, Aggregation, Environment, Event, Level, Preview,
    Report, ShiftAggregation,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::SqliteConnection;
use uuid::Uuid;

use crate::audit::{self, actions, Entry, Outcome};
use crate::auth::OfficeContext;
use crate::clock::format_timestamp;
use crate::db::begin_write;
use crate::error::{ApiError, ApiJson, ApiPath};
use crate::server::AppState;

// A recovered True API document can be up to 30 MB. Allow the LAN JSON envelope.
pub const MAX_BODY_BYTES: usize = 32 * 1024 * 1024;

type Key = (Uuid, Environment, Level);
type Change = (Option<Uuid>, &'static str, Outcome, Value);

#[derive(Deserialize)]
pub struct Options {
    #[serde(default)]
    preview: bool,
}

pub async fn get(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(key): ApiPath<Key>,
    Query(options): Query<Options>,
) -> Result<Json<ShiftAggregation>, ApiError> {
    context.require_admin()?;
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    let mut view = read_shift(&mut tx, key).await?;
    if options.preview {
        view.preview = Some(prepare(&mut tx, key, &view.product_group, true).await?);
    }
    Ok(Json(view))
}

async fn read_shift(conn: &mut SqliteConnection, key: Key) -> Result<ShiftAggregation, ApiError> {
    let (shift, environment, level) = key;
    let shift = shift.to_string();
    #[derive(sqlx::FromRow)]
    struct ShiftRow {
        status: String,
        mode: String,
        pallets_enabled: bool,
        inn: Option<String>,
        product_group: Option<String>,
        is_set_assembly: bool,
        late_data_at: Option<String>,
    }
    let row = sqlx::query_as::<_, ShiftRow>(
        "SELECT s.status, s.mode, s.pallets_enabled, org.inn, g.alias AS product_group, s.late_data_at, \
         CASE WHEN s.snapshot IS NULL THEN p.set_items IS NOT NULL \
         ELSE json_extract(s.snapshot, '$.product.setItems') IS NOT NULL END AS is_set_assembly \
         FROM shifts s \
         JOIN products p ON p.id = s.product_id \
         LEFT JOIN chz_product_groups g ON g.code = \
         COALESCE(json_extract(s.snapshot, '$.product.chzProductGroupCode'), p.chz_group_code) \
         LEFT JOIN org_profile org ON org.id = 1 WHERE s.id = ?",
    )
    .bind(&shift)
    .fetch_optional(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    let shift_row = row.ok_or_else(|| ApiError::not_found("no such shift"))?;
    if crate::demo::is_demo_shift(conn, &shift).await? {
        return Err(crate::demo::demo_shift());
    }
    if shift_row.status != "closed"
        || shift_row.mode != "aggregation"
        || shift_row.is_set_assembly
        || (matches!(level, Level::Pallets) && !shift_row.pallets_enabled)
    {
        return Err(ApiError::validation(
            "shift",
            "report requires a closed aggregation shift",
        ));
    }
    let report = latest(conn, &shift, environment, level).await?;
    let participant_inn = shift_row.inn.unwrap_or_default().trim().to_owned();
    let product_group = shift_row.product_group.unwrap_or_default();
    let restore_check_required = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM chz_restore_checks WHERE shift_id = ? AND environment = ? AND level = ?)",
    )
    .bind(&shift)
    .bind(environment.as_str())
    .bind(level.as_str())
    .fetch_one(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    let boxes_processed = if matches!(level, Level::Pallets) {
        match box_coverage(conn, key, &participant_inn, &product_group).await? {
            Some(covered) => match super::office_exports::read(conn, &shift, |_| async {}).await? {
                Some(rows) => super::office_chz_document::build(&rows, level)
                    .is_ok_and(|document| pallet_members_covered(&document, &covered)),
                None => false,
            },
            None => false,
        }
    } else {
        report
            .as_ref()
            .is_some_and(|report| report.status.as_deref() == Some("CHECKED_OK"))
    };

    Ok(ShiftAggregation {
        participant_inn,
        product_group,
        report,
        boxes_processed,
        late_data_at: shift_row.late_data_at,
        restore_check_required,
        preview: None,
    })
}

async fn box_coverage(
    conn: &mut SqliteConnection,
    (shift, environment, _): Key,
    participant: &str,
    group: &str,
) -> Result<Option<HashSet<String>>, ApiError> {
    let coverage: Option<String> = sqlx::query_scalar(
        "SELECT box_ssccs FROM chz_aggregation_reports
         WHERE shift_id = ? AND environment = ? AND level = 'boxes' AND status = 'CHECKED_OK'
         AND participant_inn = ? AND product_group = ? AND box_ssccs IS NOT NULL",
    )
    .bind(shift.to_string())
    .bind(environment.as_str())
    .bind(participant)
    .bind(group)
    .fetch_optional(conn)
    .await
    .map_err(ApiError::internal)?;
    coverage
        .map(|json| serde_json::from_str(&json).map_err(ApiError::internal))
        .transpose()
}

fn pallet_members_covered(document: &Aggregation, covered: &HashSet<String>) -> bool {
    document
        .aggregation_units
        .iter()
        .flat_map(|unit| &unit.sntins)
        .all(|sscc| covered.contains(sscc))
}

async fn prepare(
    conn: &mut SqliteConnection,
    key: Key,
    group: &str,
    require_coverage: bool,
) -> Result<Preview, ApiError> {
    if !supported_product_group(group) {
        return Err(ApiError::conflict(
            "unsupported_chz_group",
            "product group is missing or unsupported",
        ));
    }
    let rows = super::office_exports::read(conn, &key.0.to_string(), |_| async {})
        .await?
        .ok_or_else(|| ApiError::not_found("no such shift"))?;
    let document = super::office_chz_document::build(&rows, key.2)?;
    if require_coverage && matches!(key.2, Level::Pallets) {
        let covered = box_coverage(conn, key, &document.participant_id, group).await?;
        if !covered.is_some_and(|covered| pallet_members_covered(&document, &covered)) {
            return Err(ApiError::conflict(
                "chz_aggregation_boxes",
                "pallet members must be covered by the processed box report",
            ));
        }
    }
    let digest = document.digest().map_err(ApiError::internal)?;
    Ok(Preview { document, digest })
}

fn box_serials(level: Level, document: &Aggregation) -> Result<Option<String>, ApiError> {
    if matches!(level, Level::Pallets) {
        return Ok(None);
    }
    let serials: Vec<_> = document
        .aggregation_units
        .iter()
        .map(|unit| &unit.unit_serial_number)
        .collect();
    Ok(Some(
        serde_json::to_string(&serials).map_err(ApiError::internal)?,
    ))
}

#[derive(sqlx::FromRow)]
struct ReportRow {
    attempt_id: String,
    state: String,
    document_id: Option<String>,
    status: Option<String>,
    updated_at: String,
    aggregate_count: u32,
    participant_inn: String,
    product_group: String,
    digest: String,
    post_started: bool,
    missing_box_ssccs: bool,
}

async fn latest(
    conn: &mut SqliteConnection,
    shift: &str,
    environment: Environment,
    level: Level,
) -> Result<Option<Report>, ApiError> {
    let row = sqlx::query_as::<_, ReportRow>(
        "SELECT attempt_id, state, document_id, status, updated_at, aggregate_count, \
         participant_inn, product_group, digest, post_started, \
         box_ssccs IS NULL AND level = 'boxes' AS missing_box_ssccs FROM chz_aggregation_reports \
         WHERE shift_id = ? AND environment = ? AND level = ? \
         ORDER BY state <> 'rejected' DESC, updated_at DESC, rowid DESC LIMIT 1",
    )
    .bind(shift)
    .bind(environment.as_str())
    .bind(level.as_str())
    .fetch_optional(conn)
    .await
    .map_err(ApiError::internal)?;
    row.map(|row| {
        Ok(Report {
            attempt_id: Uuid::parse_str(&row.attempt_id).map_err(ApiError::internal)?,
            can_release: row.state == "sending" && !row.post_started,
            released: row.state == "rejected" && !row.post_started,
            needs_document_body: row.missing_box_ssccs,
            state: row.state,
            document_id: row.document_id,
            status: row.status,
            updated_at: row.updated_at,
            aggregate_count: row.aggregate_count,
            participant_inn: row.participant_inn,
            product_group: row.product_group,
            digest: row.digest,
        })
    })
    .transpose()
}

fn conflict(code: &str) -> ApiError {
    ApiError::conflict(code, "the current report state does not allow this action")
}

fn attempt(current: &ShiftAggregation, id: Uuid) -> Result<&Report, ApiError> {
    current
        .report
        .as_ref()
        .filter(|report| report.attempt_id == id)
        .ok_or_else(|| conflict("chz_aggregation"))
}

fn validate_result(document_id: &str, status: Option<&str>) -> Result<(), ApiError> {
    if !valid_document_id(document_id)
        || status.is_some_and(|value| {
            value.is_empty()
                || value.len() > 64
                || !value.bytes().all(|c| c.is_ascii_uppercase() || c == b'_')
        })
    {
        return Err(ApiError::validation(
            "document",
            "invalid document id or status",
        ));
    }
    Ok(())
}

async fn finish_restore_check(conn: &mut SqliteConnection, key: Key) -> Result<(), ApiError> {
    sqlx::query(
        "DELETE FROM chz_restore_checks WHERE shift_id = ? AND environment = ? AND level = ?",
    )
    .bind(key.0.to_string())
    .bind(key.1.as_str())
    .bind(key.2.as_str())
    .execute(conn)
    .await
    .map_err(ApiError::internal)?;
    Ok(())
}

async fn allow_post(conn: &mut SqliteConnection, view: &ShiftAggregation) -> Result<(), ApiError> {
    let held: bool =
        sqlx::query_scalar("SELECT facts_held_since IS NOT NULL FROM site WHERE id = 1")
            .fetch_one(conn)
            .await
            .map_err(ApiError::internal)?;
    if held || view.restore_check_required {
        return Err(conflict("chz_restore_check"));
    }
    Ok(())
}

async fn insert_report(
    conn: &mut SqliteConnection,
    key: Key,
    id: Uuid,
    current: &ShiftAggregation,
    preview: &Preview,
    at: &str,
    post_started: bool,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO chz_aggregation_reports
         (attempt_id, shift_id, environment, level, participant_inn, product_group, digest,
          aggregate_count, state, updated_at, post_started, box_ssccs)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?, ?)",
    )
    .bind(id.to_string())
    .bind(key.0.to_string())
    .bind(key.1.as_str())
    .bind(key.2.as_str())
    .bind(&current.participant_inn)
    .bind(&current.product_group)
    .bind(&preview.digest)
    .bind(i64::try_from(preview.document.aggregation_units.len()).map_err(ApiError::internal)?)
    .bind(at)
    .bind(post_started)
    .bind(box_serials(key.2, &preview.document)?)
    .execute(conn)
    .await
    .map_err(|e| {
        ApiError::conflict_on_unique_violation(e, "chz_aggregation", "an attempt already exists")
    })?;
    Ok(())
}

pub async fn record(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(key): ApiPath<Key>,
    ApiJson(event): ApiJson<Event>,
) -> Result<Json<ShiftAggregation>, ApiError> {
    context.require_admin()?;
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    if matches!(
        event,
        Event::Reserve { .. }
            | Event::Claim { .. }
            | Event::BeginPost { .. }
            | Event::VerifyDocument { .. }
            | Event::Status { .. }
    ) {
        crate::license::gate::require_chz(&state, &mut tx).await?;
    }

    let current = read_shift(&mut tx, key).await?;
    let at = format_timestamp(state.clock.now());
    let change: Change = match event {
        Event::Reserve {
            attempt_id,
            ref participant_inn,
            ref product_group,
            ref digest,
        }
        | Event::Claim {
            attempt_id,
            ref participant_inn,
            ref product_group,
            ref digest,
            ..
        } => {
            allow_post(&mut tx, &current).await?;
            if current
                .report
                .as_ref()
                .is_some_and(|report| report.state != "rejected")
            {
                return Err(conflict("chz_aggregation"));
            }
            let preview = prepare(&mut tx, key, &current.product_group, true).await?;
            if &preview.digest != digest
                || &current.product_group != product_group
                || &current.participant_inn != participant_inn
            {
                return Err(conflict("chz_stale_source"));
            }
            // The previous office build treats a successful claim as the
            // permission to POST. Persist that permission in this transaction.
            let state = if let Event::Claim {
                aggregate_count,
                ref expected_late_data_at,
                ..
            } = event
            {
                if u32::try_from(preview.document.aggregation_units.len()).ok()
                    != Some(aggregate_count)
                    || &current.late_data_at != expected_late_data_at
                {
                    return Err(conflict("chz_stale_source"));
                }
                "sending"
            } else {
                "reserved"
            };
            insert_report(
                &mut tx,
                key,
                attempt_id,
                &current,
                &preview,
                &at,
                state == "sending",
            )
            .await?;
            (
                Some(attempt_id),
                state,
                Outcome::Ok,
                json!({
                    "aggregateCount": preview.document.aggregation_units.len()
                }),
            )
        }
        Event::BeginPost { attempt_id } => {
            allow_post(&mut tx, &current).await?;
            let report = attempt(&current, attempt_id)?;
            // Replaying BeginPost must never grant a second permission to POST.
            if !report.can_release {
                return Err(conflict("chz_aggregation"));
            }
            let preview = prepare(&mut tx, key, &current.product_group, true).await?;
            if preview.digest != report.digest || current.product_group != report.product_group {
                return Err(conflict("chz_stale_source"));
            }
            sqlx::query("UPDATE chz_aggregation_reports SET post_started = 1, updated_at = ? WHERE attempt_id = ?")
                .bind(&at).bind(attempt_id.to_string()).execute(&mut *tx).await.map_err(ApiError::internal)?;
            (Some(attempt_id), "sending", Outcome::Ok, json!({}))
        }
        Event::Release { attempt_id } => {
            let report = attempt(&current, attempt_id)?;
            if report.released {
                return Ok(Json(current));
            }
            if !report.can_release || current.restore_check_required {
                return Err(conflict("chz_aggregation"));
            }
            sqlx::query("UPDATE chz_aggregation_reports SET state = 'rejected', updated_at = ? WHERE attempt_id = ?")
                .bind(&at).bind(attempt_id.to_string()).execute(&mut *tx).await.map_err(ApiError::internal)?;
            (Some(attempt_id), "released", Outcome::Ok, json!({}))
        }
        Event::ConfirmNoDocument { attempt_id } => {
            if !current.restore_check_required {
                return Err(conflict("chz_restore_check"));
            }
            match (attempt_id, current.report.as_ref()) {
                (Some(id), Some(report))
                    if report.attempt_id == id
                        && matches!(report.state.as_str(), "sending" | "unknown")
                        && report.document_id.is_none() =>
                {
                    sqlx::query(
                        "UPDATE chz_aggregation_reports SET state = 'rejected', updated_at = ? WHERE attempt_id = ?",
                    )
                    .bind(&at)
                    .bind(id.to_string())
                    .execute(&mut *tx)
                    .await
                    .map_err(ApiError::internal)?;
                }
                (None, None) => {}
                (None, Some(report)) if report.state == "rejected" => {}
                _ => return Err(conflict("chz_restore_check")),
            }
            finish_restore_check(&mut tx, key).await?;
            (
                attempt_id,
                "restore_no_document_confirmed",
                Outcome::Ok,
                json!({}),
            )
        }
        Event::VerifyDocument {
            attempt_id,
            document_id,
            status,
            product_group,
            document,
        } => {
            validate_result(&document_id, Some(&status))?;
            let digest = document.digest().map_err(ApiError::internal)?;
            let id = if let Some(id) = attempt_id {
                let report = attempt(&current, id)?;
                if (report.can_release && !current.restore_check_required)
                    || report.state == "rejected"
                    || report.digest != digest
                    || report.participant_inn != document.participant_id
                    || report.product_group != product_group
                    || report
                        .document_id
                        .as_ref()
                        .is_some_and(|stored| *stored != document_id)
                    || (terminal(report.status.as_deref())
                        && report.status.as_deref() != Some(&status))
                {
                    return Err(conflict("chz_document_mismatch"));
                }
                if report.state == "submitted"
                    && report.document_id.as_deref() == Some(&document_id)
                    && report.status.as_deref() == Some(&status)
                    && !report.needs_document_body
                    && !current.restore_check_required
                {
                    return Ok(Json(current));
                }
                id
            } else {
                if !current.restore_check_required
                    || current
                        .report
                        .as_ref()
                        .is_some_and(|r| r.state != "rejected")
                {
                    return Err(conflict("chz_restore_check"));
                }
                let preview = prepare(&mut tx, key, &current.product_group, false).await?;
                if preview.digest != digest || current.product_group != product_group {
                    return Err(conflict("chz_document_mismatch"));
                }
                let id = Uuid::new_v4();
                insert_report(&mut tx, key, id, &current, &preview, &at, true).await?;
                id
            };
            sqlx::query(
                "UPDATE chz_aggregation_reports SET state = 'submitted', document_id = ?, status = ?,
                 box_ssccs = ?, post_started = 1, updated_at = ? WHERE attempt_id = ?",
            )
            .bind(&document_id).bind(&status).bind(box_serials(key.2, &document)?).bind(&at)
            .bind(id.to_string()).execute(&mut *tx).await
            .map_err(|e| ApiError::conflict_on_unique_violation(e, "chz_aggregation_document", "document is already linked"))?;
            finish_restore_check(&mut tx, key).await?;
            (
                Some(id),
                "document_verified",
                Outcome::Ok,
                json!({ "documentId": document_id, "status": status }),
            )
        }
        other => {
            let (id, new_state, document_id, status, result, detail) = match other {
                Event::Sent {
                    attempt_id,
                    document_id,
                } => (
                    attempt_id,
                    "submitted",
                    Some(document_id),
                    None,
                    Outcome::Ok,
                    json!({}),
                ),
                Event::Rejected {
                    attempt_id,
                    http_status,
                } if matches!(http_status, 400 | 401 | 403 | 413 | 422 | 429) => (
                    attempt_id,
                    "rejected",
                    None,
                    None,
                    Outcome::Failed,
                    json!({ "httpStatus": http_status }),
                ),
                Event::Unknown { attempt_id } => (
                    attempt_id,
                    "unknown",
                    None,
                    None,
                    Outcome::Failed,
                    json!({}),
                ),
                Event::Status {
                    attempt_id,
                    document_id,
                    status,
                } => (
                    attempt_id,
                    "submitted",
                    Some(document_id),
                    Some(status),
                    Outcome::Ok,
                    json!({}),
                ),
                _ => return Err(ApiError::validation("event", "invalid report outcome")),
            };
            if let Some(document_id) = &document_id {
                validate_result(document_id, status.as_deref())?;
            }
            let report = attempt(&current, id)?;
            if report.can_release {
                return Err(conflict("chz_aggregation"));
            }
            if status.is_some()
                && (report.document_id != document_id
                    || report.needs_document_body
                    || current.restore_check_required)
            {
                return Err(ApiError::conflict(
                    "chz_document_verification_required",
                    "upgrade the office application to verify the report body",
                ));
            }
            if report.state == new_state
                && report.document_id == document_id
                && report.status == status
            {
                return Ok(Json(current));
            }
            let allowed = match (report.state.as_str(), new_state) {
                ("sending", _) | ("unknown", "submitted") => true,
                ("submitted", "submitted") => {
                    status.is_some()
                        && report.document_id == document_id
                        && !terminal(report.status.as_deref())
                }
                _ => false,
            };
            if !allowed {
                return Err(conflict("chz_aggregation"));
            }
            sqlx::query(
                "UPDATE chz_aggregation_reports SET state = ?, document_id = ?, status = ?, updated_at = ?
                 WHERE attempt_id = ?",
            )
            .bind(new_state).bind(&document_id).bind(&status).bind(&at).bind(id.to_string())
            .execute(&mut *tx).await
            .map_err(|e| ApiError::conflict_on_unique_violation(e, "chz_aggregation_document", "document is already linked"))?;
            let mut detail = detail;
            detail["documentId"] = json!(document_id);
            detail["status"] = json!(status);
            (Some(id), new_state, result, detail)
        }
    };
    let (id, action, result, detail) = change;
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: context.actor(),
            action: actions::CHZ_AGGREGATION,
            target_type: Some("shift"),
            target_id: Some(&key.0.to_string()),
            outcome: result,
            details: json!({ "attemptId": id, "environment": key.1, "level": key.2, "state": action, "result": detail }),
        },
    ).await.map_err(ApiError::internal)?;
    let view = read_shift(&mut tx, key).await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(view))
}

fn terminal(status: Option<&str>) -> bool {
    matches!(
        status,
        Some("CHECKED_OK" | "CHECKED_NOT_OK" | "PARSE_ERROR")
    )
}
