use axum::{extract::State, Json};
use markiro_proto::chz_aggregation::Environment;
use serde::{Deserialize, Serialize};
use sqlx::{QueryBuilder, Sqlite};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use uuid::Uuid;

use crate::{
    audit::actions,
    auth::OfficeContext,
    clock::format_timestamp,
    error::{ApiError, ApiPath, ApiQuery},
    server::AppState,
};

// Both document sources keep their own lifecycle. The union projects their
// current state for the registry without copying or replacing historical rows.
const DOCUMENTS: &str = r#"
WITH documents AS (
    SELECT r.attempt_id AS id, 'aggregation' AS type, r.environment,
           CASE
               WHEN r.state = 'unknown' OR (r.state IN ('sending', 'submitted') AND EXISTS (
                   SELECT 1 FROM chz_restore_checks AS held
                   WHERE held.shift_id = r.shift_id AND held.environment = r.environment
                     AND held.level = r.level
               )) THEN 'reconcile'
               WHEN r.state = 'rejected' AND r.post_started = 0 THEN 'cancelled'
               WHEN r.state = 'rejected' OR r.status IN ('CHECKED_NOT_OK', 'PARSE_ERROR', 'PROCESSING_ERROR')
                   THEN 'rejected'
               WHEN r.status = 'CHECKED_OK' THEN 'registered'
               ELSE 'pending'
           END AS state,
           COALESCE((
               SELECT MIN(a.at) FROM audit_log AS a
               WHERE a.action = 'chz.aggregation' AND a.target_id = r.shift_id
                 AND json_extract(a.details, '$.attemptId') = r.attempt_id
           ), r.updated_at) AS created_at,
           r.updated_at, r.document_id AS external_id,
           COALESCE(json_extract(s.snapshot, '$.product.name'), p.name) AS product_name,
           COALESCE(json_extract(s.snapshot, '$.product.gtin14'), p.gtin14) AS gtin,
           s.id AS shift_id,
           s.number_month_key || '-' || printf('%03d', s.number_seq) ||
               CASE s.number_origin WHEN 'station' THEN '/S' WHEN 'handheld' THEN '/M' ELSE '' END AS shift_number,
           r.level,
           NULL AS expires_at, NULL AS expiry_kind, NULL AS buffer_status,
           NULL AS received_count, NULL AS quantity
    FROM chz_aggregation_reports AS r
    JOIN shifts AS s ON s.id = r.shift_id
    JOIN products AS p ON p.id = s.product_id
    UNION ALL
    SELECT o.id, 'order', o.environment,
           CASE
               WHEN o.status = 'cancelled' THEN 'cancelled'
               WHEN o.status IN ('sending', 'unknown') OR o.receive_attempt_id IS NOT NULL OR (
                   COALESCE(site.restore_epoch, site.chz_order_restore_epoch) IS NOT NULL
                   AND o.known_restore_epoch IS NOT COALESCE(site.restore_epoch, site.chz_order_restore_epoch)
                   AND (o.status = 'reserved' OR (o.order_id IS NOT NULL AND o.received_count < o.quantity))
               ) THEN 'reconcile'
               WHEN o.status = 'rejected' OR o.buffer_status = 'REJECTED' THEN 'rejected'
               WHEN o.status = 'complete' THEN 'registered'
               WHEN o.received_count > 0 OR o.buffer_status = 'ACTIVE' THEN 'ready'
               ELSE 'pending'
           END,
           o.created_at, o.updated_at, o.order_id, o.product_name, o.gtin, NULL, NULL, NULL,
           CASE
               WHEN o.status IN ('rejected', 'cancelled') OR o.buffer_status = 'REJECTED' THEN NULL
               WHEN o.received_count >= o.quantity THEN o.report_due_at
               WHEN o.report_due_at IS NULL THEN o.expires_at
               WHEN o.expires_at IS NULL THEN o.report_due_at
               WHEN julianday(o.report_due_at) <= julianday(o.expires_at) THEN o.report_due_at
               ELSE o.expires_at
           END,
           CASE
               WHEN o.status IN ('rejected', 'cancelled') OR o.buffer_status = 'REJECTED' THEN NULL
               WHEN o.report_due_at IS NOT NULL AND (
                   o.received_count >= o.quantity OR o.expires_at IS NULL OR julianday(o.report_due_at) <= julianday(o.expires_at)
               ) THEN 'application'
               WHEN o.received_count < o.quantity AND o.expires_at IS NOT NULL THEN 'receive'
               WHEN o.received_count >= o.quantity AND o.payment_type = 1
                   AND o.product_group IN ('milk','chemistry') THEN 'none'
               ELSE 'unknown'
           END,
           o.buffer_status, o.received_count, o.quantity
    FROM chz_orders AS o CROSS JOIN site WHERE site.id = 1
)"#;

const PAGE_SIZE: u32 = 50;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Order,
    Aggregation,
    Production,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Order => "order",
            Self::Aggregation => "aggregation",
            Self::Production => "production",
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum DocumentState {
    Pending,
    Ready,
    Registered,
    Rejected,
    Reconcile,
    Cancelled,
}

impl DocumentState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Ready => "ready",
            Self::Registered => "registered",
            Self::Rejected => "rejected",
            Self::Reconcile => "reconcile",
            Self::Cancelled => "cancelled",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Filters {
    #[serde(rename = "type")]
    kind: Option<Kind>,
    environment: Option<Environment>,
    state: Option<DocumentState>,
    query: Option<String>,
    from: Option<String>,
    to: Option<String>,
    page: Option<u32>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct DocumentRow {
    id: String,
    #[serde(rename = "type")]
    r#type: String,
    environment: String,
    state: String,
    created_at: String,
    updated_at: String,
    external_id: Option<String>,
    product_name: Option<String>,
    gtin: Option<String>,
    shift_id: Option<String>,
    shift_number: Option<String>,
    level: Option<String>,
    expires_at: Option<String>,
    expiry_kind: Option<String>,
    buffer_status: Option<String>,
    received_count: Option<u32>,
    quantity: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentsPage {
    rows: Vec<DocumentRow>,
    total: u32,
    page: u32,
    page_count: u32,
}

fn validated_time(value: Option<&str>, field: &str) -> Result<Option<OffsetDateTime>, ApiError> {
    value
        .map(|instant| {
            OffsetDateTime::parse(instant, &Rfc3339)
                .ok()
                .filter(|time| time.nanosecond() == 0)
                .ok_or_else(|| {
                    ApiError::validation(field, "expected RFC 3339 timestamp in whole seconds")
                })
        })
        .transpose()
}

fn filtered(
    selection: &'static str,
    filters: &Filters,
    search: Option<&str>,
    from: Option<OffsetDateTime>,
    to: Option<OffsetDateTime>,
) -> QueryBuilder<'static, Sqlite> {
    let mut query = QueryBuilder::new(DOCUMENTS);
    query.push(selection).push(" FROM documents WHERE 1");
    if let Some(kind) = filters.kind {
        query.push(" AND type = ").push_bind(kind.as_str());
    }
    if let Some(environment) = filters.environment {
        query
            .push(" AND environment = ")
            .push_bind(environment.as_str());
    }
    if let Some(state) = filters.state {
        query.push(" AND state = ").push_bind(state.as_str());
    }
    if let Some(from) = from {
        query
            .push(" AND updated_at >= ")
            .push_bind(format_timestamp(from));
    }
    if let Some(to) = to {
        query
            .push(" AND updated_at < ")
            .push_bind(format_timestamp(to));
    }
    if let Some(search) = search {
        query.push(" AND (");
        let mut columns = query.separated(" OR ");
        for field in ["id", "external_id", "gtin", "shift_id", "shift_number"] {
            columns
                .push("instr(lower(")
                .push_unseparated(field)
                .push_unseparated("), ")
                .push_bind_unseparated(search.to_ascii_lowercase())
                .push_unseparated(") > 0");
        }
        query.push(")");
    }
    query
}

pub async fn list(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiQuery(filters): ApiQuery<Filters>,
) -> Result<Json<DocumentsPage>, ApiError> {
    context.require_admin()?;
    let from = validated_time(filters.from.as_deref(), "from")?;
    let to = validated_time(filters.to.as_deref(), "to")?;
    if matches!((from, to), (Some(from), Some(to)) if from >= to) {
        return Err(ApiError::validation("to", "period ends before it starts"));
    }
    let search = filters
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if search.is_some_and(|s| s.len() > 150) {
        return Err(ApiError::validation("query", "search is too long"));
    }
    let search = search.map(|s| {
        s.strip_prefix("ЗК-")
            .or_else(|| s.strip_prefix("зк-"))
            .or_else(|| s.strip_prefix("АГ-"))
            .or_else(|| s.strip_prefix("аг-"))
            .unwrap_or(s)
    });
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    let total: u32 = filtered(" SELECT COUNT(*)", &filters, search, from, to)
        .build_query_scalar::<i64>()
        .fetch_one(&mut *tx)
        .await
        .map_err(ApiError::internal)?
        .try_into()
        .map_err(ApiError::internal)?;
    let page_count = total.div_ceil(PAGE_SIZE).max(1);
    let page = filters.page.unwrap_or(1).clamp(1, page_count);
    let rows = filtered(" SELECT *", &filters, search, from, to)
        .push(" ORDER BY updated_at DESC, type, id LIMIT ")
        .push_bind(PAGE_SIZE)
        .push(" OFFSET ")
        .push_bind((page - 1) * PAGE_SIZE)
        .build_query_as()
        .fetch_all(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(DocumentsPage {
        rows,
        total,
        page,
        page_count,
    }))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct History {
    at: String,
    event: String,
    actor: Option<String>,
    remote_status: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct AggregationMetadata {
    participant_inn: String,
    product_group: String,
    digest: String,
    aggregate_count: u32,
    remote_status: Option<String>,
    state: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregationRecord {
    document: DocumentRow,
    #[serde(flatten)]
    metadata: AggregationMetadata,
    history: Vec<History>,
}

pub async fn aggregation(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<AggregationRecord>, ApiError> {
    context.require_admin()?;
    let id = id.to_string();
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    let document: DocumentRow = sqlx::query_as(&format!(
        "{DOCUMENTS} SELECT * FROM documents WHERE type = 'aggregation' AND id = ?"
    ))
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::not_found("no such aggregation document"))?;
    let metadata = sqlx::query_as(
        "SELECT participant_inn, product_group, digest, aggregate_count,          status AS remote_status, state FROM chz_aggregation_reports WHERE attempt_id = ?",
    )
    .bind(&id)
    .fetch_one(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    let history = sqlx::query_as(
        r#"SELECT a.at,
                  CASE WHEN json_extract(a.details, '$.state') = 'submitted'
                            AND json_type(a.details, '$.result.status') = 'text'
                       THEN 'status_changed'
                       ELSE json_extract(a.details, '$.state')
                  END AS event,
                  u.name AS actor, json_extract(a.details, '$.result.status') AS remote_status
           FROM audit_log AS a
           LEFT JOIN office_users AS u ON a.actor_kind = 'office_user' AND u.id = a.actor_id
           WHERE a.action = ? AND a.target_id = ?
             AND json_extract(a.details, '$.attemptId') = ?
             AND json_type(a.details, '$.state') = 'text'
           ORDER BY a.id"#,
    )
    .bind(actions::CHZ_AGGREGATION)
    .bind(&document.shift_id)
    .bind(&id)
    .fetch_all(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    Ok(Json(AggregationRecord {
        document,
        metadata,
        history,
    }))
}

pub async fn order_history(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<Vec<History>>, ApiError> {
    context.require_admin()?;
    let id = id.to_string();
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM chz_orders WHERE id = ?)")
        .bind(&id)
        .fetch_one(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    if !exists {
        return Err(ApiError::not_found("no such code order"));
    }
    let history = sqlx::query_as(
        "SELECT a.at, json_extract(a.details, '$.event') AS event, u.name AS actor, NULL AS remote_status \
         FROM audit_log AS a LEFT JOIN office_users AS u \
           ON a.actor_kind = 'office_user' AND u.id = a.actor_id \
         WHERE a.action = ? AND a.target_type = 'chz_order' AND a.target_id = ? \
           AND json_type(a.details, '$.event') = 'text' ORDER BY a.id",
    )
    .bind(actions::CHZ_ORDER)
    .bind(&id)
    .fetch_all(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    Ok(Json(history))
}
