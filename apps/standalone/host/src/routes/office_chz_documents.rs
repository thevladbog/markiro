use axum::{extract::State, Json};
use markiro_proto::chz_aggregation::{valid_document_id, Environment};
use markiro_proto::chz_remote_documents::ImportRemoteDocuments;
use serde::{Deserialize, Serialize};
use sqlx::{QueryBuilder, Sqlite};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use uuid::Uuid;

use crate::{
    audit::{self, actions, Entry, Outcome},
    auth::OfficeContext,
    clock::format_timestamp,
    db::begin_write,
    error::{ApiError, ApiJson, ApiPath, ApiQuery},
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
               WHEN synced.status IN ('CHECKED_NOT_OK','PARSE_ERROR','PROCESSING_ERROR','REJECTED')
                   THEN 'rejected'
               WHEN synced.status IN ('CHECKED_OK','ACCEPTED','SUCCESS') THEN 'registered'
               ELSE 'pending'
           END AS state,
           COALESCE((
               SELECT MIN(a.at) FROM audit_log AS a
               WHERE a.action = 'chz.aggregation' AND a.target_id = r.shift_id
                 AND json_extract(a.details, '$.attemptId') = r.attempt_id
           ), r.updated_at) AS created_at,
           MAX(r.updated_at, COALESCE(synced.received_at, r.updated_at)) AS updated_at,
           r.document_id AS external_id,
           COALESCE(json_extract(s.snapshot, '$.product.name'), p.name) AS product_name,
           COALESCE(json_extract(s.snapshot, '$.product.gtin14'), p.gtin14) AS gtin,
           s.id AS shift_id,
           s.number_month_key || '-' || printf('%03d', s.number_seq) ||
               CASE s.number_origin WHEN 'station' THEN '/S' WHEN 'handheld' THEN '/M' ELSE '' END AS shift_number,
           r.level,
           NULL AS expires_at, NULL AS expiry_kind, NULL AS buffer_status,
           NULL AS received_count, NULL AS quantity, NULL AS remote_kind, NULL AS direct
    FROM chz_aggregation_reports AS r
    JOIN shifts AS s ON s.id = r.shift_id
    JOIN products AS p ON p.id = s.product_id
    LEFT JOIN chz_remote_documents synced ON synced.environment=r.environment
      AND synced.external_id=r.document_id AND synced.kind='AGGREGATION_DOCUMENT'
      AND synced.participant_inn=r.participant_inn AND synced.product_group=r.product_group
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
                   AND o.product_group IN ('milk','chemistry','beer','nabeer','antiseptic','bio','wheelchairs',
                                           'water','petfood','conserve','vegetableoil','vetpharma','seafood','softdrinks') THEN 'none'
               ELSE 'unknown'
           END,
           o.buffer_status, o.received_count, o.quantity, NULL, NULL
    FROM chz_orders AS o CROSS JOIN site WHERE site.id = 1
    UNION ALL
    SELECT d.id,
           CASE WHEN d.kind IN ('AGGREGATION_DOCUMENT', 'REAGGREGATION_DOCUMENT', 'DISAGGREGATION_DOCUMENT')
                THEN 'aggregation'
                WHEN d.kind LIKE 'LP_INTRODUCE_GOODS%' OR d.kind IN ('UTILISATION','UTILISATION_REPORT')
                THEN 'production' ELSE 'other' END,
           d.environment,
           CASE WHEN d.status IN ('CHECKED_OK', 'ACCEPTED','SUCCESS') THEN 'registered'
                WHEN d.status IN ('CHECKED_NOT_OK','PARSE_ERROR','PROCESSING_ERROR','REJECTED')
                THEN 'rejected'
                WHEN d.status = 'CANCELLED' THEN 'cancelled'
                ELSE 'pending' END,
           d.created_at, d.received_at, d.external_id,
           NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, d.kind, NULL
      FROM chz_remote_documents d JOIN org_profile org ON org.id = 1 AND org.inn = d.participant_inn
     WHERE NOT EXISTS (
         SELECT 1 FROM chz_aggregation_reports r
          WHERE r.environment = d.environment AND r.document_id = d.external_id
            AND r.participant_inn=d.participant_inn AND r.product_group=d.product_group
            AND d.kind='AGGREGATION_DOCUMENT'
     ) AND NOT EXISTS (
         SELECT 1 FROM chz_direct_attempts direct
          WHERE direct.environment=d.environment AND direct.external_id=d.external_id
            AND direct.participant_inn=d.participant_inn AND direct.product_group=d.product_group
            AND direct.document_kind=d.kind
     )
    UNION ALL
    SELECT d.id,
           CASE WHEN d.document_kind IN ('UTILISATION','LP_INTRODUCE_GOODS') THEN 'production'
                ELSE 'aggregation' END,
           d.environment,
           CASE WHEN d.status IN ('CHECKED_OK','ACCEPTED','SUCCESS') THEN 'registered'
                WHEN d.status IN ('cancelled','CANCELLED') THEN 'cancelled'
                WHEN d.status IN ('rejected','REJECTED','CHECKED_NOT_OK','PARSE_ERROR','PROCESSING_ERROR','FAILED')
                THEN 'rejected'
                WHEN d.status IN ('sending','unknown','PARTIALLY') THEN 'reconcile'
                ELSE 'pending' END,
           d.created_at, d.updated_at, d.external_id,
           COALESCE(json_extract(s.snapshot, '$.product.name'), p.name),
           COALESCE(json_extract(s.snapshot, '$.product.gtin14'), p.gtin14),
           s.id, s.number_month_key || '-' || printf('%03d', s.number_seq) ||
               CASE s.number_origin WHEN 'station' THEN '/S' WHEN 'handheld' THEN '/M' ELSE '' END,
           NULL, NULL, NULL, NULL, NULL, d.count, d.document_kind, 1
      FROM chz_direct_attempts d JOIN shifts s ON s.id=d.shift_id
      JOIN products p ON p.id=s.product_id JOIN org_profile org ON org.id=1 AND org.inn=d.participant_inn
)"#;

const PAGE_SIZE: u32 = 50;
pub(crate) const PROCESSED_DOCUMENT_STATUSES: &[&str] = &[
    "CHECKED_OK",
    "ACCEPTED",
    "SUCCESS",
    "PARTIALLY",
    "CANCELLED",
];
pub(crate) const TERMINAL_DOCUMENT_STATUSES: &[&str] = &[
    "CHECKED_OK",
    "ACCEPTED",
    "SUCCESS",
    "CHECKED_NOT_OK",
    "PARSE_ERROR",
    "PROCESSING_ERROR",
    "REJECTED",
    "FAILED",
    "PARTIALLY",
    "CANCELLED",
];

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Order,
    Aggregation,
    Production,
    Other,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Order => "order",
            Self::Aggregation => "aggregation",
            Self::Production => "production",
            Self::Other => "other",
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
    #[serde(skip_serializing_if = "Option::is_none")]
    remote_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    direct: Option<bool>,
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
        for field in [
            "id",
            "external_id",
            "gtin",
            "shift_id",
            "shift_number",
            "remote_kind",
        ] {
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
    errors: Vec<String>,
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
        "{DOCUMENTS} SELECT * FROM documents WHERE type = 'aggregation' AND remote_kind IS NULL AND id = ?"
    ))
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::not_found("no such aggregation document"))?;
    let (
        participant_inn,
        product_group,
        digest,
        aggregate_count,
        remote_status,
        local_state,
        errors_json,
    ) = sqlx::query_as::<_, (String, String, String, u32, Option<String>, String, String)>(
        "SELECT r.participant_inn, r.product_group, r.digest, r.aggregate_count,
            CASE WHEN r.status IN ('CHECKED_OK','CHECKED_NOT_OK','PARSE_ERROR','PROCESSING_ERROR')
                THEN r.status ELSE COALESCE(d.status, r.status) END,
            r.state, COALESCE(d.errors_json, '[]')
         FROM chz_aggregation_reports r LEFT JOIN chz_remote_documents d
           ON d.environment=r.environment AND d.participant_inn=r.participant_inn
          AND d.product_group=r.product_group AND d.external_id=r.document_id
          AND d.kind='AGGREGATION_DOCUMENT' WHERE r.attempt_id = ?",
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
        metadata: AggregationMetadata {
            participant_inn,
            product_group,
            digest,
            aggregate_count,
            remote_status,
            state: local_state,
        },
        history,
        errors: serde_json::from_str(&errors_json).map_err(ApiError::internal)?,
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

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDetails {
    external_id: String,
    environment: String,
    product_group: String,
    kind: String,
    status: String,
    created_at: String,
    received_at: String,
    #[serde(skip_serializing)]
    errors_json: String,
    #[sqlx(skip)]
    errors: Vec<String>,
}

pub async fn remote_details(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<RemoteDetails>, ApiError> {
    context.require_admin()?;
    let mut doc: RemoteDetails = sqlx::query_as(
        "SELECT d.* FROM chz_remote_documents d JOIN org_profile org
             ON org.id=1 AND org.inn=d.participant_inn WHERE d.id=?",
    )
    .bind(id.to_string())
    .fetch_optional(&state.pool)
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::not_found("document not found"))?;
    doc.errors = serde_json::from_str(&doc.errors_json).map_err(ApiError::internal)?;
    Ok(Json(doc))
}

pub async fn import_remote(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiJson(batch): ApiJson<ImportRemoteDocuments>,
) -> Result<Json<u64>, ApiError> {
    context.require_admin()?;
    if batch.documents.len() > 50 {
        return Err(ApiError::validation(
            "documents",
            "expected up to 50 documents",
        ));
    }
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let inn: Option<String> = sqlx::query_scalar("SELECT inn FROM org_profile WHERE id=1")
        .fetch_one(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    if inn.as_deref() != Some(&batch.participant_inn) {
        return Err(ApiError::validation(
            "participantInn",
            "organization changed",
        ));
    }
    let group: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM chz_product_groups WHERE alias=?)")
            .bind(&batch.product_group)
            .fetch_one(&mut *tx)
            .await
            .map_err(ApiError::internal)?;
    if !group {
        return Err(ApiError::validation(
            "productGroup",
            "unknown product group",
        ));
    }
    let terminal = serde_json::to_string(TERMINAL_DOCUMENT_STATUSES).map_err(ApiError::internal)?;
    let processed =
        serde_json::to_string(PROCESSED_DOCUMENT_STATUSES).map_err(ApiError::internal)?;
    let mut changed = 0;
    let mut projected = 0;
    for document in batch.documents {
        let wire_id = |value: &str| valid_document_id(value) && value.len() <= 80;
        let number_valid = !document.number.is_empty()
            && document.number.len() <= 250
            && document
                .number
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'));
        if !batch.direction.matches(&document, &batch.participant_inn)
            || !number_valid
            || !wire_id(&document.kind)
            || !wire_id(&document.status)
        {
            return Err(ApiError::validation(
                "documents",
                "invalid document identity",
            ));
        }
        let parse = |value: &str| {
            OffsetDateTime::parse(value, &Rfc3339)
                .map(format_timestamp)
                .map_err(|_| ApiError::validation("documents", "invalid document timestamp"))
        };
        let created = parse(&document.doc_date)?;
        let received = parse(
            document
                .received_at
                .as_deref()
                .unwrap_or(&document.doc_date),
        )?;
        let mut errors = document.errors.unwrap_or_default();
        if errors.is_empty() {
            errors.extend(document.download_desc);
        }
        let errors = errors
            .into_iter()
            .take(20)
            .map(|s| s.chars().take(1000).collect::<String>())
            .filter(|s| !s.trim().is_empty())
            .collect::<Vec<_>>();
        let errors = serde_json::to_string(&errors).map_err(ApiError::internal)?;
        let imported = sqlx::query(
            "INSERT INTO chz_remote_documents (id,environment,participant_inn,product_group,external_id,
                  kind,status,created_at,received_at,errors_json) VALUES (?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(environment,participant_inn,product_group,external_id) DO UPDATE SET
                 status=excluded.status, received_at=excluded.received_at, errors_json=excluded.errors_json
             WHERE kind=excluded.kind AND received_at <= excluded.received_at
               AND (status != 'CANCELLED' OR excluded.status = 'CANCELLED')
               AND (status NOT IN (SELECT value FROM json_each(?))
                    OR excluded.status IN (SELECT value FROM json_each(?)))
               AND (status != excluded.status OR received_at != excluded.received_at
                    OR errors_json != excluded.errors_json)",
        ).bind(Uuid::new_v4().to_string())
            .bind(batch.environment.as_str()).bind(&batch.participant_inn)
            .bind(&batch.product_group).bind(&document.number).bind(&document.kind)
            .bind(&document.status).bind(created).bind(received).bind(errors)
            .bind(&terminal).bind(&terminal)
            .execute(&mut *tx).await.map_err(ApiError::internal)?.rows_affected();
        // Copy the retained version, including when a local ID has just been attached
        // and a repeated import of an already stored snapshot returns zero changes.
        let applied = sqlx::query(
            "UPDATE chz_direct_attempts AS local
             SET status=remote.status, errors_json=remote.errors_json,
                 updated_at=MAX(local.updated_at,remote.received_at)
             FROM chz_remote_documents AS remote
             WHERE local.environment=remote.environment AND local.participant_inn=remote.participant_inn
               AND local.product_group=remote.product_group AND local.external_id=remote.external_id
               AND local.document_kind=remote.kind AND local.oms_id IS NULL
               AND remote.environment=? AND remote.participant_inn=? AND remote.product_group=?
               AND remote.external_id=? AND remote.kind=?
               AND (local.status != 'CANCELLED' OR remote.status = 'CANCELLED')
               AND (local.status NOT IN (SELECT value FROM json_each(?))
                    OR remote.status IN (SELECT value FROM json_each(?)))
               AND (local.status NOT IN (SELECT value FROM json_each(?))
                    OR local.updated_at <= remote.received_at)
               AND (local.status NOT IN (SELECT value FROM json_each(?))
                    OR remote.status IN (SELECT value FROM json_each(?)))
               AND (local.status!=remote.status OR local.errors_json!=remote.errors_json)",
        ).bind(batch.environment.as_str()).bind(&batch.participant_inn)
            .bind(&batch.product_group).bind(&document.number).bind(&document.kind)
            .bind(&processed).bind(&processed)
            .bind(&terminal).bind(&terminal).bind(&terminal)
            .execute(&mut *tx).await.map_err(ApiError::internal)?.rows_affected();
        changed += imported.max(applied);
        projected += applied;
    }
    if changed > 0 {
        audit::record(
            &mut tx,
            &format_timestamp(state.clock.now()),
            Entry {
                actor: context.actor(),
                action: actions::CHZ_DOCUMENT_SYNC,
                target_type: Some("chz_documents"),
                target_id: None,
                outcome: Outcome::Ok,
                details: serde_json::json!({
                    "environment": batch.environment.as_str(),
                    "productGroup": batch.product_group,
                    "changed": changed,
                    "localUpdates": projected
                }),
            },
        )
        .await
        .map_err(ApiError::internal)?;
    }
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(changed))
}
