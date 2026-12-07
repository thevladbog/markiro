use axum::{extract::State, Json};
use markiro_proto::chz_aggregation::{
    valid_document_id, valid_inn, Environment, Event, Level, Report, ShiftAggregation,
};
use serde_json::json;
use sqlx::SqliteConnection;
use uuid::Uuid;

use crate::audit::{self, actions, Entry, Outcome};
use crate::auth::OfficeContext;
use crate::clock::format_timestamp;
use crate::db::begin_write;
use crate::error::{ApiError, ApiJson, ApiPath};
use crate::server::AppState;

type Key = (Uuid, Environment, Level);

pub async fn get(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(key): ApiPath<Key>,
) -> Result<Json<ShiftAggregation>, ApiError> {
    context.require_admin()?;
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    Ok(Json(read_shift(&mut tx, key).await?))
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
    let participant_inn = shift_row.inn.unwrap_or_default();
    let product_group = shift_row.product_group.unwrap_or_default();
    let boxes_processed = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM chz_aggregation_reports \
         WHERE shift_id = ? AND environment = ? AND level = 'boxes' AND status = 'CHECKED_OK' \
         AND participant_inn = ? AND product_group = ?)",
    )
    .bind(&shift)
    .bind(environment.as_str())
    .bind(&participant_inn)
    .bind(&product_group)
    .fetch_one(conn)
    .await
    .map_err(ApiError::internal)?;

    Ok(ShiftAggregation {
        participant_inn,
        product_group,
        report,
        boxes_processed,
        late_data_at: shift_row.late_data_at,
    })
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
}

async fn latest(
    conn: &mut SqliteConnection,
    shift: &str,
    environment: Environment,
    level: Level,
) -> Result<Option<Report>, ApiError> {
    let row = sqlx::query_as::<_, ReportRow>(
        "SELECT attempt_id, state, document_id, status, updated_at, aggregate_count, \
         participant_inn, product_group, digest FROM chz_aggregation_reports \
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

pub async fn record(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(key): ApiPath<Key>,
    ApiJson(event): ApiJson<Event>,
) -> Result<Json<ShiftAggregation>, ApiError> {
    context.require_admin()?;
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;

    let (shift, environment, level) = key;
    let shift_id = shift.to_string();
    let current = read_shift(&mut tx, key).await?;
    let now = format_timestamp(state.clock.now());
    let (attempt, action, result, detail) = match event {
        Event::Claim {
            attempt_id,
            participant_inn,
            product_group,
            digest,
            aggregate_count,
            expected_late_data_at,
        } => {
            if current.late_data_at != expected_late_data_at {
                return Err(ApiError::validation(
                    "expectedLateDataAt",
                    "late shift facts arrived",
                ));
            }
            if current
                .report
                .is_some_and(|report| report.state != "rejected")
            {
                return Err(ApiError::conflict(
                    "chz_aggregation",
                    "an attempt already exists",
                ));
            }
            if !valid_inn(&participant_inn) || participant_inn != current.participant_inn {
                return Err(ApiError::validation(
                    "participantInn",
                    "organization INN changed or missing",
                ));
            }
            if product_group.is_empty() || product_group != current.product_group {
                return Err(ApiError::validation(
                    "productGroup",
                    "product group changed or missing",
                ));
            }
            if matches!(level, Level::Pallets) && !current.boxes_processed {
                return Err(ApiError::conflict(
                    "chz_aggregation_boxes",
                    "box report must be processed first",
                ));
            }
            if digest.len() != 64
                || !digest
                    .bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
                || aggregate_count == 0
            {
                return Err(ApiError::validation(
                    "aggregation",
                    "invalid digest or aggregate count",
                ));
            }
            // A restored copy can predate an already submitted document.
            let held: bool =
                sqlx::query_scalar("SELECT facts_held_since IS NOT NULL FROM site WHERE id = 1")
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(ApiError::internal)?;
            if held {
                return Err(ApiError::conflict(
                    "chz_aggregation",
                    "review the restored host before submitting",
                ));
            }
            sqlx::query(
                "INSERT INTO chz_aggregation_reports (attempt_id, shift_id, environment, level, \
                 participant_inn, product_group, digest, aggregate_count, state, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?)",
            )
            .bind(attempt_id.to_string())
            .bind(&shift_id)
            .bind(environment.as_str())
            .bind(level.as_str())
            .bind(participant_inn)
            .bind(product_group)
            .bind(digest)
            .bind(aggregate_count)
            .bind(&now)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                ApiError::conflict_on_unique_violation(
                    e,
                    "chz_aggregation",
                    "an attempt already exists",
                )
            })?;
            (
                attempt_id,
                "sending",
                Outcome::Ok,
                json!({ "aggregateCount": aggregate_count }),
            )
        }
        other => {
            let (attempt_id, new_state, document_id, status, result, detail) = match other {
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
            let report = current
                .report
                .filter(|r| r.attempt_id == attempt_id)
                .ok_or_else(|| ApiError::conflict("chz_aggregation", "attempt has changed"))?;
            if document_id
                .as_deref()
                .is_some_and(|id| !valid_document_id(id))
                || status.as_ref().is_some_and(|v| {
                    v.is_empty()
                        || v.len() > 64
                        || !v.bytes().all(|c| c.is_ascii_uppercase() || c == b'_')
                })
            {
                return Err(ApiError::validation(
                    "document",
                    "invalid document id or status",
                ));
            }
            if report.state == new_state
                && report.document_id == document_id
                && report.status == status
            {
                return Ok(Json(read_shift(&mut tx, key).await?));
            }
            let allowed = match (report.state.as_str(), new_state) {
                ("sending", _) | ("unknown", "submitted") => true,
                ("submitted", "submitted") => {
                    status.is_some()
                        && report.document_id == document_id
                        && !matches!(
                            report.status.as_deref(),
                            Some("CHECKED_OK" | "CHECKED_NOT_OK" | "PARSE_ERROR")
                        )
                }
                _ => false,
            };
            if !allowed {
                return Err(ApiError::conflict(
                    "chz_aggregation",
                    "invalid report transition",
                ));
            }
            sqlx::query(
                "UPDATE chz_aggregation_reports SET state = ?, document_id = ?, status = ?, updated_at = ? \
                 WHERE attempt_id = ?",
            )
            .bind(new_state)
            .bind(&document_id)
            .bind(&status)
            .bind(&now)
            .bind(attempt_id.to_string())
            .execute(&mut *tx).await
            .map_err(|e| ApiError::conflict_on_unique_violation(e, "chz_aggregation_document", "document is already linked"))?;
            let mut detail = detail;
            detail["documentId"] = json!(document_id);
            detail["status"] = json!(status);
            (attempt_id, new_state, result, detail)
        }
    };
    audit::record(
        &mut tx,
        &now,
        Entry {
            actor: context.actor(),
            action: actions::CHZ_AGGREGATION,
            target_type: Some("shift"),
            target_id: Some(&shift_id),
            outcome: result,
            details: json!({
                "attemptId": attempt, "environment": environment, "level": level,
                "state": action, "result": detail,
            }),
        },
    )
    .await
    .map_err(ApiError::internal)?;
    let view = read_shift(&mut tx, key).await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(view))
}
