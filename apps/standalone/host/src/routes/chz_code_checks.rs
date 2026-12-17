use std::collections::{BTreeMap, HashSet};

use axum::{
    extract::{Query, State},
    Json,
};
use markiro_proto::{
    chz_aggregation::{valid_inn, Environment},
    chz_code_checks::{
        Claim, ClaimRequest, Code, Observation, Problem, ProblemsPage, Reason, Summary, Update,
        BATCH_SIZE,
    },
};
use serde::Deserialize;
use sqlx::{SqliteConnection, SqlitePool};
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};
use uuid::Uuid;

use crate::{
    audit::{self, actions, Entry, Outcome},
    auth::OfficeContext,
    clock::format_timestamp,
    db::begin_write,
    error::{ApiError, ApiJson, ApiPath},
    server::AppState,
};

const LEASE_MINUTES: i64 = 10;
const PAGE_SIZE: u32 = 50;
const UNKNOWN: &str = "'no_answer','unknown_status','missing_expiration'";
const CODES_SQL: &str = "SELECT o.code_hash, s.gtin14, s.serial FROM code_owners o
                         JOIN scans s ON s.id = o.scan_id
                         WHERE o.shift_id = ? AND o.code_hash > ? ORDER BY o.code_hash LIMIT ?";

#[derive(Deserialize)]
pub struct ShiftIds {
    ids: String,
}

#[derive(Deserialize)]
pub struct Page {
    #[serde(default = "first_page")]
    page: u32,
}

fn first_page() -> u32 {
    1
}

pub async fn summary(
    State(state): State<AppState>,
    _context: OfficeContext,
    ApiPath((shift, environment)): ApiPath<(Uuid, Environment)>,
) -> Result<Json<Summary>, ApiError> {
    let ids = [shift];
    let mut result = summaries_for(
        &state.pool,
        environment,
        &ids,
        &expiry_key(state.now()),
        &state.timestamp(),
    )
    .await?;
    Ok(Json(result.remove(&shift).unwrap_or_else(unchecked)))
}

pub async fn summaries(
    State(state): State<AppState>,
    _context: OfficeContext,
    ApiPath(environment): ApiPath<Environment>,
    Query(query): Query<ShiftIds>,
) -> Result<Json<BTreeMap<Uuid, Summary>>, ApiError> {
    let ids = query
        .ids
        .split(',')
        .map(Uuid::parse_str)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| ApiError::validation("ids", "expected shift UUIDs"))?;
    if ids.len() > 200 {
        return Err(ApiError::validation("ids", "at most 200 shifts"));
    }
    Ok(Json(
        summaries_for(
            &state.pool,
            environment,
            &ids,
            &expiry_key(state.now()),
            &state.timestamp(),
        )
        .await?,
    ))
}

fn unchecked() -> Summary {
    Summary {
        state: "unchecked".into(),
        ..Summary::default()
    }
}

#[derive(sqlx::FromRow)]
struct Totals {
    shift_id: String,
    generation: i64,
    checked_generation: Option<i64>,
    state: Option<String>,
    total: Option<u32>,
    problems: u32,
    unverified: u32,
    finished_at: Option<String>,
    failure: Option<String>,
    lease_until: Option<String>,
}

// Validity can change between checks. Use fixed-width UTC timestamps for
// exact chronological SQLite comparisons, independently of the lease clock.
fn expiry_key(at: OffsetDateTime) -> String {
    format!(
        "{}.{:09}Z",
        format_timestamp(at).trim_end_matches('Z'),
        at.nanosecond()
    )
}

async fn summaries_for(
    pool: &SqlitePool,
    env: Environment,
    ids: &[Uuid],
    expiry_now: &str,
    lease_now: &str,
) -> Result<BTreeMap<Uuid, Summary>, ApiError> {
    let ids_json = serde_json::to_string(ids).map_err(ApiError::internal)?;
    let sql = format!(
        "SELECT s.shift_id, s.generation, c.generation AS checked_generation,
         c.state, c.total, c.finished_at, c.failure, c.lease_until,
         (SELECT count(*) FROM chz_code_check_results r WHERE r.attempt_id = c.attempt_id
             AND (r.reason NOT IN ({UNKNOWN}) OR r.expires_at <= ?1)) AS problems,
         (SELECT count(*) FROM chz_code_check_results r WHERE r.attempt_id = c.attempt_id
             AND r.reason IN ({UNKNOWN}) AND (r.expires_at IS NULL OR r.expires_at > ?1)) AS unverified
         FROM chz_code_check_sources s
         LEFT JOIN chz_code_checks c ON c.shift_id=s.shift_id AND c.environment=?2
         WHERE s.shift_id IN (SELECT value FROM json_each(?3))"
    );
    let rows = sqlx::query_as::<_, Totals>(sqlx::AssertSqlSafe(sql))
        .bind(expiry_now)
        .bind(env.as_str())
        .bind(ids_json)
        .fetch_all(pool)
        .await
        .map_err(ApiError::internal)?;
    let mut result: BTreeMap<_, _> = ids.iter().map(|&id| (id, unchecked())).collect();
    for row in rows {
        let id = Uuid::parse_str(&row.shift_id).map_err(ApiError::internal)?;
        let current = row.checked_generation == Some(row.generation);
        let state = match (current, row.state.as_deref()) {
            (true, Some("done")) if row.problems > 0 => "problems",
            (true, Some("done")) if row.total == Some(0) => "empty",
            (true, Some("done")) if row.unverified > 0 => "incomplete",
            (true, Some("done")) => "passed",
            (true, Some("failed")) => "failed",
            (true, Some("running"))
                if row
                    .lease_until
                    .as_deref()
                    .is_some_and(|until| until > lease_now) =>
            {
                "running"
            }
            _ => "queued",
        };
        let complete = matches!(state, "problems" | "passed" | "incomplete" | "empty");
        result.insert(
            id,
            Summary {
                state: state.into(),
                total: if current { row.total.unwrap_or(0) } else { 0 },
                problems: if complete { row.problems } else { 0 },
                unverified: if complete { row.unverified } else { 0 },
                finished_at: if complete { row.finished_at } else { None },
                failure: if current { row.failure } else { None },
            },
        );
    }
    Ok(result)
}

pub async fn problems(
    State(state): State<AppState>,
    _context: OfficeContext,
    ApiPath((shift, env)): ApiPath<(Uuid, Environment)>,
    Query(query): Query<Page>,
) -> Result<Json<ProblemsPage>, ApiError> {
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    let now = expiry_key(state.now());
    let scope = format!(
        " FROM chz_code_checks c
         JOIN chz_code_check_sources src ON src.shift_id=c.shift_id AND src.generation=c.generation
         JOIN chz_code_check_results r ON r.attempt_id=c.attempt_id
         JOIN code_owners o ON o.code_hash=r.code_hash AND o.shift_id=c.shift_id
         JOIN scans s ON s.id=o.scan_id
         WHERE c.shift_id=?1 AND c.environment=?2 AND c.state='done'
         AND (r.reason NOT IN ({UNKNOWN}) OR r.expires_at <= ?3)"
    );
    let shift = shift.to_string();
    let total: u32 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*){scope}")))
        .bind(&shift)
        .bind(env.as_str())
        .bind(&now)
        .fetch_one(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    let rows: Vec<(
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
    )> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT r.code_hash, '01' || s.gtin14 || '21' || s.serial, r.status, r.expires_at, r.reason
         {scope} ORDER BY r.code_hash LIMIT ?4 OFFSET ?5"
    )))
    .bind(&shift)
    .bind(env.as_str())
    .bind(&now)
    .bind(PAGE_SIZE)
    .bind(i64::from(query.page.saturating_sub(1)) * i64::from(PAGE_SIZE))
    .fetch_all(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    Ok(Json(ProblemsPage {
        total,
        rows: rows
            .into_iter()
            .map(|(hash, cis, status, expires_at, reason)| {
                let reason = match (
                    reason.as_deref(),
                    expires_at.as_ref().is_some_and(|end| end <= &now),
                ) {
                    (Some("circulation"), true) => "expired_and_circulation".into(),
                    (Some("no_answer" | "unknown_status" | "missing_expiration") | None, true) => {
                        "expired".into()
                    }
                    _ => reason.unwrap_or_else(|| "no_answer".into()),
                };
                Problem {
                    hash,
                    cis,
                    status,
                    expires_at,
                    reason,
                }
            })
            .collect(),
    }))
}

#[derive(sqlx::FromRow)]
struct Candidate {
    shift_id: String,
    generation: i64,
    product_group: String,
    participant_inn: String,
}

pub async fn claim(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiJson(input): ApiJson<ClaimRequest>,
) -> Result<Json<Option<Claim>>, ApiError> {
    context.require_admin()?;
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    crate::license::gate::require_chz(&state, &mut tx).await?;
    let selected = input.shift_id.map(|id| id.to_string());
    if let Some(id) = &selected {
        let eligible: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM shifts s JOIN products p ON p.id=s.product_id
             WHERE s.id=? AND s.status='closed' AND p.demo=0)",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
        if !eligible {
            return Err(ApiError::conflict(
                "chz_check_shift",
                "a closed production shift is required",
            ));
        }
        sqlx::query(
            "INSERT INTO chz_code_check_sources (shift_id) VALUES (?) ON CONFLICT DO NOTHING",
        )
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    }
    let now = state.now();
    let candidate = sqlx::query_as::<_, Candidate>(
        "SELECT src.shift_id, src.generation, g.alias AS product_group, trim(org.inn) AS participant_inn
         FROM chz_code_check_sources src
         JOIN shifts s ON s.id=src.shift_id
         JOIN products p ON p.id=s.product_id AND p.demo=0
         JOIN chz_product_groups g ON g.code=COALESCE(json_extract(s.snapshot, '$.product.chzProductGroupCode'), p.chz_group_code)
         JOIN org_profile org ON org.id=1
         LEFT JOIN chz_code_checks c ON c.shift_id=s.id AND c.environment=?1
         WHERE s.status='closed' AND org.inn IS NOT NULL AND length(trim(org.inn)) IN (10,12)
         AND (?2 IS NULL OR s.id=?2)
         AND (c.generation IS NULL OR c.generation<>src.generation
              OR (c.state='running' AND c.lease_until<=?3)
              OR (c.state='failed' AND (c.lease_until<=?3 OR ?2 IS NOT NULL))
              OR (c.state='done' AND ?2 IS NOT NULL))
         ORDER BY CASE WHEN c.generation IS NULL OR c.generation<>src.generation THEN 0 ELSE 1 END,
                  s.closed_at, s.id LIMIT 1",
    ).bind(input.environment.as_str()).bind(&selected).bind(format_timestamp(now))
    .fetch_optional(&mut *tx).await.map_err(ApiError::internal)?;
    let Some(c) = candidate else {
        tx.commit().await.map_err(ApiError::internal)?;
        return Ok(Json(None));
    };
    if !valid_inn(&c.participant_inn) {
        return Err(ApiError::validation("inn", "invalid organization INN"));
    }
    let total: u32 = sqlx::query_scalar("SELECT COUNT(*) FROM code_owners WHERE shift_id=?")
        .bind(&c.shift_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    sqlx::query("DELETE FROM chz_code_checks WHERE shift_id=? AND environment=?")
        .bind(&c.shift_id)
        .bind(input.environment.as_str())
        .execute(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    let attempt_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO chz_code_checks (shift_id,environment,generation,attempt_id,claimed_by,claimed_device,state,lease_until,total)
         VALUES (?,?,?,?,?,?,'running',?,?)",
    ).bind(&c.shift_id).bind(input.environment.as_str()).bind(c.generation)
    .bind(attempt_id.to_string()).bind(&context.user.id).bind(&context.device_id)
    .bind(format_timestamp(now + Duration::minutes(LEASE_MINUTES))).bind(total)
    .execute(&mut *tx).await.map_err(ApiError::internal)?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(Some(Claim {
        attempt_id,
        shift_id: Uuid::parse_str(&c.shift_id).map_err(ApiError::internal)?,
        product_group: c.product_group,
        participant_inn: c.participant_inn,
        total,
    })))
}

#[derive(Deserialize)]
pub struct CodeCursor {
    after: Option<String>,
}

async fn active_attempt(
    tx: &mut SqliteConnection,
    context: &OfficeContext,
    attempt: &str,
    now: &str,
) -> Result<(String, i64, String), ApiError> {
    sqlx::query_as(
        "SELECT c.shift_id,c.total,c.environment FROM chz_code_checks c
         JOIN chz_code_check_sources s ON s.shift_id=c.shift_id AND s.generation=c.generation
         WHERE attempt_id=? AND state='running' AND lease_until>?
           AND claimed_by=? AND claimed_device=?",
    )
    .bind(attempt)
    .bind(now)
    .bind(&context.user.id)
    .bind(&context.device_id)
    .fetch_optional(tx)
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::conflict("chz_check_changed", "code check no longer current"))
}

pub async fn codes(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(attempt): ApiPath<Uuid>,
    Query(query): Query<CodeCursor>,
) -> Result<Json<Vec<Code>>, ApiError> {
    context.require_admin()?;
    let after = query.after.as_deref().unwrap_or_default();
    if query.after.is_some() && !valid_hash(after) {
        return Err(ApiError::validation("after", "invalid code hash"));
    }
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let (shift, _, _) =
        active_attempt(&mut tx, &context, &attempt.to_string(), &state.timestamp()).await?;
    let batch = sqlx::query_as::<_, (String, String, String)>(CODES_SQL)
        .bind(shift)
        .bind(after)
        .bind(BATCH_SIZE as u32)
        .fetch_all(&mut *tx)
        .await
        .map_err(ApiError::internal)?
        .into_iter()
        .map(|(hash, gtin, serial)| Code {
            hash,
            cis: format!("01{gtin}21{serial}"),
        })
        .collect();
    Ok(Json(batch))
}

fn expiration(value: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(value, &Rfc3339).ok()
}

fn classify(row: &Observation, now: OffsetDateTime) -> (Option<Reason>, Option<String>) {
    if row.not_found {
        return (Some(Reason::NotFound), None);
    }
    let date = row.expires_at.as_deref().and_then(expiration);
    let expired = date.is_some_and(|date| date <= now);
    let reason = match row.status.as_deref() {
        Some(
            "INTRODUCED" | "RETIRED" | "WITHDRAWN" | "WRITTEN_OFF" | "DISAGGREGATION"
            | "DISAGGREGATED",
        ) => Some(if expired {
            Reason::ExpiredAndCirculation
        } else {
            Reason::Circulation
        }),
        _ if expired => Some(Reason::Expired),
        Some("EMITTED" | "APPLIED" | "APPLIED_NOT_PAID") if date.is_some() => None,
        Some("EMITTED" | "APPLIED" | "APPLIED_NOT_PAID") => Some(Reason::MissingExpiration),
        Some(_) => Some(Reason::UnknownStatus),
        None => Some(Reason::NoAnswer),
    };
    (reason, date.map(expiry_key))
}

pub async fn update(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(attempt): ApiPath<Uuid>,
    ApiJson(event): ApiJson<Update>,
) -> Result<axum::http::StatusCode, ApiError> {
    context.require_admin()?;
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let now = state.now();
    let at = format_timestamp(now);
    let attempt = attempt.to_string();
    let (shift, total, environment) = active_attempt(&mut tx, &context, &attempt, &at).await?;
    let completion = match event {
        Update::Batch { rows } => {
            if rows.is_empty() || rows.len() > BATCH_SIZE {
                return Err(ApiError::validation(
                    "rows",
                    "one to 1000 observations required",
                ));
            }
            write_batch(&mut tx, &attempt, &shift, rows, now).await?;
            sqlx::query("UPDATE chz_code_checks SET lease_until=? WHERE attempt_id=?")
                .bind(format_timestamp(now + Duration::minutes(LEASE_MINUTES)))
                .bind(&attempt)
                .execute(&mut *tx)
                .await
                .map_err(ApiError::internal)?;
            None
        }
        Update::Finish {} => {
            let count: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM chz_code_check_results WHERE attempt_id=?",
            )
            .bind(&attempt)
            .fetch_one(&mut *tx)
            .await
            .map_err(ApiError::internal)?;
            if total != count {
                return Err(ApiError::conflict(
                    "chz_check_incomplete",
                    "missing observations",
                ));
            }
            sqlx::query("UPDATE chz_code_checks SET state='done',finished_at=? WHERE attempt_id=?")
                .bind(&at)
                .bind(&attempt)
                .execute(&mut *tx)
                .await
                .map_err(ApiError::internal)?;
            Some((Outcome::Ok, None))
        }
        Update::Fail { reason } => {
            if reason.is_empty()
                || reason.len() > 48
                || !reason.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
            {
                return Err(ApiError::validation("reason", "invalid diagnostic code"));
            }
            sqlx::query("UPDATE chz_code_checks SET state='failed',finished_at=?,failure=?,lease_until=? WHERE attempt_id=?")
                .bind(&at).bind(&reason).bind(format_timestamp(now + Duration::minutes(5))).bind(&attempt)
                .execute(&mut *tx).await.map_err(ApiError::internal)?;
            Some((Outcome::Failed, Some(reason)))
        }
    };
    if let Some((outcome, reason)) = completion {
        audit::record(
            &mut tx,
            &at,
            Entry {
                actor: context.actor(),
                action: actions::CHZ_CODE_CHECK,
                target_type: Some("shift"),
                target_id: Some(&shift),
                outcome,
                details: serde_json::json!({
                    "attemptId": attempt, "environment": environment, "total": total, "reason": reason,
                }),
            },
        )
        .await
        .map_err(ApiError::internal)?;
    }
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

async fn write_batch(
    conn: &mut SqliteConnection,
    attempt: &str,
    shift: &str,
    rows: Vec<Observation>,
    now: OffsetDateTime,
) -> Result<(), ApiError> {
    let mut seen = HashSet::new();
    for row in rows {
        if !valid_hash(&row.hash) || !seen.insert(row.hash.clone()) {
            return Err(ApiError::validation(
                "rows.hash",
                "unique code hash required",
            ));
        }
        let status = row.status.as_deref().filter(|status| {
            status.len() <= 40 && status.bytes().all(|b| b.is_ascii_uppercase() || b == b'_')
        });
        let (reason, expires) = classify(&row, now);
        let changed = sqlx::query(
            "INSERT INTO chz_code_check_results (attempt_id,code_hash,status,expires_at,reason)
             SELECT ?,code_hash,?,?,? FROM code_owners WHERE code_hash=? AND shift_id=?
             ON CONFLICT(attempt_id,code_hash) DO UPDATE SET
                 status=excluded.status, expires_at=excluded.expires_at, reason=excluded.reason",
        )
        .bind(attempt)
        .bind(status)
        .bind(expires)
        .bind(reason.map(Reason::as_str))
        .bind(row.hash)
        .bind(shift)
        .execute(&mut *conn)
        .await
        .map_err(ApiError::internal)?;
        if changed.rows_affected() != 1 {
            return Err(ApiError::conflict(
                "chz_check_changed",
                "code is outside the shift",
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguishes_expiry_circulation_and_incomplete_api_answers() {
        let now = expiration("2026-12-08T12:00:00Z").unwrap();
        let classify_row = |status: Option<&str>, expires: Option<&str>| {
            classify(
                &Observation {
                    hash: String::new(),
                    status: status.map(str::to_owned),
                    expires_at: expires.map(str::to_owned),
                    not_found: false,
                },
                now,
            )
            .0
        };
        assert_eq!(
            classify_row(Some("EMITTED"), Some("2026-12-08T15:00:00.001+03:00")),
            None
        );
        assert_eq!(
            classify_row(Some("APPLIED"), Some("2026-12-08T15:00:00.000+03:00")),
            Some(Reason::Expired)
        );
        assert_eq!(
            classify_row(Some("INTRODUCED"), Some("2026-12-08T15:00:00.000+03:00")),
            Some(Reason::ExpiredAndCirculation)
        );
        assert_eq!(
            classify_row(Some("WRITTEN_OFF"), None),
            Some(Reason::Circulation)
        );
        assert_eq!(
            classify_row(Some("APPLIED"), None),
            Some(Reason::MissingExpiration)
        );
        assert_eq!(classify_row(None, None), Some(Reason::NoAnswer));
    }
}
