use axum::{extract::State, Json};
use markiro_proto::{
    chz_aggregation::{valid_document_id, valid_inn, Environment},
    chz_direct::{
        production_flow, valid_digest, Attempt, Code, Kind, Preview, ProductionDocument, Reserve,
        RestoreReview, Source, SourceKind, Update,
    },
    office_pallet_create::normalize_sscc,
};
use serde_json::json;
use sqlx::SqliteConnection;
use uuid::Uuid;

use crate::{
    audit::{self, actions, Entry, Outcome},
    auth::OfficeContext,
    clock::format_timestamp,
    db::begin_write,
    error::{ApiError, ApiJson, ApiPath, ApiQuery},
    server::AppState,
};

const MAX_CODES: usize = 10_000;

fn invalid(rule: &'static str) -> ApiError {
    ApiError::validation("document", rule)
}

async fn read_source(
    db: &mut SqliteConnection,
    kind: SourceKind,
    id: Uuid,
) -> Result<Source, ApiError> {
    let source_id = id.to_string();
    let (shift, sscc, disassembled) = match kind {
        SourceKind::Shift => (source_id.clone(), None, false),
        SourceKind::Box | SourceKind::Pallet => {
            let query = if kind == SourceKind::Box {
                "SELECT shift_id, sscc, disassembled_at IS NOT NULL FROM boxes WHERE id=? AND closed_at IS NOT NULL"
            } else {
                "SELECT shift_id, sscc, disassembled_at IS NOT NULL FROM pallets WHERE id=? AND closed_at IS NOT NULL"
            };
            let (shift, code, disassembled): (String, Option<String>, bool) = sqlx::query_as(query)
                .bind(&source_id)
                .fetch_optional(&mut *db)
                .await
                .map_err(ApiError::internal)?
                .ok_or_else(|| ApiError::not_found("closed pack not found"))?;
            let sscc = code
                .as_deref()
                .and_then(normalize_sscc)
                .ok_or_else(|| invalid("pack has no SSCC"))?;
            (shift, Some(sscc), disassembled)
        }
    };
    let (inn, group, gtin, date, epoch, is_set): (_, _, String, String, String, bool) =
        sqlx::query_as(
        "SELECT org.inn, g.alias, COALESCE(json_extract(s.snapshot, '$.product.gtin14'), p.gtin14),
                s.production_date, COALESCE(site.dataset_epoch, '') || ':' || COALESCE(site.restore_epoch, site.chz_order_restore_epoch, ''),
                CASE WHEN s.snapshot IS NULL THEN p.set_items IS NOT NULL
                     ELSE json_extract(s.snapshot, '$.product.setItems') IS NOT NULL END
         FROM shifts s JOIN products p ON p.id=s.product_id
             LEFT JOIN chz_product_groups g ON g.code=COALESCE(
                 json_extract(s.snapshot,'$.product.chzProductGroupCode'),p.chz_group_code)
             LEFT JOIN org_profile org ON org.id=1 CROSS JOIN site
         WHERE s.id=? AND s.status='closed' AND site.id=1
           AND site.facts_held_since IS NULL AND site.replacement_pending=0",
    )
        .bind(&shift).fetch_optional(&mut *db).await.map_err(ApiError::internal)?
        .ok_or_else(|| invalid("a stable closed shift is required"))?;
    if crate::demo::is_demo_shift(db, &shift).await? {
        return Err(crate::demo::demo_shift());
    }
    let inn = Option::<String>::filter(inn, |value| valid_inn(value))
        .ok_or_else(|| invalid("organization INN is missing"))?;
    let group = Option::<String>::filter(group, |value| {
        if kind == SourceKind::Shift {
            production_flow(value).is_some()
        } else {
            markiro_proto::chz_aggregation::supported_product_group(value)
        }
    })
    .ok_or_else(|| {
        if kind == SourceKind::Shift {
            ApiError::conflict(
                "chz_production_group",
                "production reporting is unavailable for this product group",
            )
        } else {
            ApiError::conflict(
                "unsupported_chz_group",
                "packaging changes are unavailable for this product group",
            )
        }
    })?;
    if is_set {
        return Err(invalid("set production requires a different document"));
    }
    let codes = match kind {
        _ if disassembled => Vec::new(),
        SourceKind::Shift | SourceKind::Box => {
            let sql = if kind == SourceKind::Shift {
                "SELECT s.gtin14,s.serial,s.canonical FROM scans s JOIN code_owners o ON o.scan_id=s.id
                     WHERE s.shift_id=? ORDER BY s.gtin14,s.serial LIMIT 10001"
            } else {
                "SELECT s.gtin14,s.serial,s.canonical FROM box_items i JOIN code_owners o ON o.code_hash=i.code_hash
                     JOIN scans s ON s.id=o.scan_id WHERE i.box_id=? AND i.removed_at IS NULL
                     AND i.displaced_at IS NULL ORDER BY s.gtin14,s.serial LIMIT 10001"
            };
            let rows: Vec<(String, String, String)> = sqlx::query_as(sql)
                .bind(&source_id)
                .fetch_all(&mut *db)
                .await
                .map_err(ApiError::internal)?;
            rows.into_iter()
                .map(|(gtin, serial, full)| Code {
                    cis: format!("01{gtin}21{serial}"),
                    full: (kind == SourceKind::Shift).then_some(full),
                })
                .collect()
        }
        SourceKind::Pallet => {
            let rows: Vec<Option<String>> = sqlx::query_scalar(
                "SELECT sscc FROM boxes WHERE pallet_id=? AND disassembled_at IS NULL
                 AND closed_at IS NOT NULL ORDER BY sscc LIMIT 10001",
            )
            .bind(&source_id)
            .fetch_all(&mut *db)
            .await
            .map_err(ApiError::internal)?;
            rows.into_iter()
                .map(|value| {
                    let sscc = value
                        .as_deref()
                        .and_then(normalize_sscc)
                        .ok_or_else(|| invalid("member box has no SSCC"))?;
                    Ok(Code {
                        cis: format!("00{sscc}"),
                        full: None,
                    })
                })
                .collect::<Result<Vec<_>, ApiError>>()?
        }
    };
    if codes.len() > MAX_CODES || (kind == SourceKind::Shift && codes.is_empty()) {
        return Err(invalid("code count must be between 1 and 10,000"));
    }
    if kind == SourceKind::Shift
        && codes
            .iter()
            .any(|code| code.cis.get(2..16) != Some(gtin.as_str()))
    {
        return Err(invalid("shift contains codes for another GTIN"));
    }
    Ok(Source {
        inn,
        group,
        gtin,
        production_date: date,
        epoch,
        sscc,
        disassembled,
        codes,
        shift_id: Uuid::parse_str(&shift).map_err(ApiError::internal)?,
    })
}

async fn restore_required(
    db: &mut SqliteConnection,
    kind: SourceKind,
    id: Uuid,
    environment: Environment,
    source: &Source,
) -> Result<bool, ApiError> {
    let digest = source.digest().map_err(ApiError::internal)?;
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM chz_direct_restored_shifts WHERE shift_id=?) AND NOT EXISTS (
            SELECT 1 FROM chz_direct_restore_reviews WHERE source_kind=? AND source_id=?
              AND environment=? AND participant_inn=? AND source_epoch=? AND source_digest=?
         )",
    )
    .bind(source.shift_id.to_string())
    .bind(kind.as_str())
    .bind(id.to_string())
    .bind(environment.as_str())
    .bind(&source.inn)
    .bind(&source.epoch)
    .bind(digest)
    .fetch_one(db)
    .await
    .map_err(ApiError::internal)
}

pub async fn review_restore(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath((kind, id)): ApiPath<(SourceKind, Uuid)>,
    ApiJson(review): ApiJson<RestoreReview>,
) -> Result<Json<()>, ApiError> {
    context.require_admin()?;
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let source = read_source(&mut tx, kind, id).await?;
    if source.digest().map_err(ApiError::internal)? != review.digest {
        return Err(invalid("source changed after restore review"));
    }
    if restore_required(&mut tx, kind, id, review.environment, &source).await? {
        sqlx::query(
            "INSERT INTO chz_direct_restore_reviews
                (source_kind,source_id,environment,participant_inn,source_epoch,source_digest) VALUES (?,?,?,?,?,?)
             ON CONFLICT(source_kind,source_id,environment,participant_inn)
                DO UPDATE SET source_epoch=excluded.source_epoch, source_digest=excluded.source_digest",
        )
        .bind(kind.as_str())
        .bind(id.to_string())
        .bind(review.environment.as_str())
        .bind(&source.inn)
        .bind(&source.epoch)
        .bind(&review.digest)
        .execute(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
        audit::record(&mut tx, &state.timestamp(), Entry {
            actor: context.actor(), action: actions::CHZ_DIRECT_DOCUMENT,
            target_type: Some("chz_direct_source"), target_id: Some(&id.to_string()),
            outcome: Outcome::Ok,
            details: json!({"status":"restore_reviewed","environment":review.environment,"sourceKind":kind}),
        }).await.map_err(ApiError::internal)?;
    }
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(()))
}

pub async fn preview(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath((kind, id)): ApiPath<(SourceKind, Uuid)>,
) -> Result<Json<Preview>, ApiError> {
    context.require_admin()?;
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    let source = read_source(&mut tx, kind, id).await?;
    let digest = source.digest().map_err(ApiError::internal)?;
    let mut restore_required_for = Vec::new();
    for environment in [Environment::Sandbox, Environment::Production] {
        if restore_required(&mut tx, kind, id, environment, &source).await? {
            restore_required_for.push(environment);
        }
    }

    // Defaults are editable up to signing. Never include these in the historical source digest.
    let mut certificate = None;
    let mut defaults = None;
    let mut shelf_life_days = None;
    let mut documents = Vec::new();
    let mut flow = None;
    if kind == SourceKind::Shift {
        flow = production_flow(&source.group);
        // A later catalog edit must never change the expiry printed on the shift's labels.
        let (cert, production, days): (Option<String>,Option<String>,Option<u32>) = sqlx::query_as(
            "SELECT p.chz_certificate, p.chz_production, json_extract(s.snapshot, '$.product.shelfLifeDays')
             FROM shifts s LEFT JOIN products p ON p.id=s.product_id AND p.gtin14=?
                AND p.chz_group_code=(SELECT code FROM chz_product_groups WHERE alias=?)
             WHERE s.id=?",
        )
        .bind(&source.gtin)
        .bind(&source.group)
        .bind(id.to_string())
        .fetch_one(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
        shelf_life_days = days;
        defaults = production
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(ApiError::internal)?;
        certificate = cert
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(ApiError::internal)?;
        let rows: Vec<(String,String,String,String,bool,Option<String>)>=sqlx::query_as(
            "SELECT id,environment,document_kind,status,source_digest IS ?,reported_production_date FROM (
                SELECT *,ROW_NUMBER() OVER (PARTITION BY environment, document_kind ORDER BY created_at DESC,rowid DESC) AS position
                FROM chz_direct_attempts WHERE source_kind='shift' AND source_id=? AND participant_inn=? AND product_group=?
             ) WHERE position=1"
        ).bind(&digest).bind(id.to_string()).bind(&source.inn).bind(&source.group)
          .fetch_all(&mut *tx).await.map_err(ApiError::internal)?;
        for (doc, env, document_kind, status, matches_source, production_date) in rows {
            documents.push(ProductionDocument {
                id: Uuid::parse_str(&doc).map_err(ApiError::internal)?,
                environment: serde_json::from_value(json!(env)).map_err(ApiError::internal)?,
                document_kind,
                status,
                matches_source,
                production_date,
            });
        }
    }
    let group_name = if flow.is_some() {
        sqlx::query_scalar("SELECT name FROM chz_product_groups WHERE alias=?")
            .bind(&source.group)
            .fetch_optional(&mut *tx)
            .await
            .map_err(ApiError::internal)?
    } else {
        None
    };
    let restored_shift = kind == SourceKind::Shift && is_restored_shift(&mut tx, id).await?;
    Ok(Json(Preview {
        restored_shift,
        group_name,
        defaults,
        shelf_life_days,
        certificate,
        documents,
        flow,
        digest,
        group: source.group,
        inn: source.inn,
        production_date: source.production_date,
        sscc: source.sscc,
        count: source.codes.len(),
        restore_required_for,
    }))
}

#[derive(serde::Deserialize)]
pub struct SourceQuery {
    production: Option<u8>,
}

pub async fn source(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath((kind, id)): ApiPath<(SourceKind, Uuid)>,
    ApiQuery(query): ApiQuery<SourceQuery>,
) -> Result<Json<Source>, ApiError> {
    context.require_admin()?;
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    let source = read_source(&mut tx, kind, id).await?;
    // A previous office builds the chemistry attributes for every group.
    if kind == SourceKind::Shift && source.group != "chemistry" && query.production != Some(2) {
        return Err(ApiError::conflict(
            "chz_production_group",
            "update office to report this group",
        ));
    }
    Ok(Json(source))
}

async fn is_restored_shift(db: &mut SqliteConnection, id: Uuid) -> Result<bool, ApiError> {
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM chz_direct_restored_shifts WHERE shift_id=?)")
        .bind(id.to_string())
        .fetch_one(db)
        .await
        .map_err(ApiError::internal)
}

// An application can finish in another office while an introduction is open.
// Its id and reported date are immutable. Recheck under the reservation's writer
// lock, independently of the shift digest (which deliberately excludes documents).
async fn check_introduction_review(
    db: &mut SqliteConnection,
    source: &Source,
    request: &Reserve,
) -> Result<(), ApiError> {
    let reports: Vec<(String, Option<String>, bool)> = sqlx::query_as(
        "SELECT id,reported_production_date,source_digest IS ? FROM chz_direct_attempts
         WHERE source_kind='shift' AND source_id=? AND environment=?
           AND participant_inn=? AND product_group=? AND document_kind='UTILISATION'
           AND status IN ('CHECKED_OK','ACCEPTED','SUCCESS') LIMIT 2",
    )
    .bind(&request.digest)
    .bind(request.source_id.to_string())
    .bind(request.environment.as_str())
    .bind(&source.inn)
    .bind(&source.group)
    .fetch_all(&mut *db)
    .await
    .map_err(ApiError::internal)?;
    let changed =
        || ApiError::conflict("chz_application_changed", "review the current application");
    let (accepted, reported) = match reports.as_slice() {
        [] => (None, None),
        [(id, date, true)] => (Some(id.as_str()), date.as_deref()),
        _ => return Err(changed()),
    };
    if request.production_date.is_some() {
        if request
            .reviewed_application_id
            .map(|id| id.to_string())
            .as_deref()
            != accepted
        {
            return Err(changed());
        }
    } else if reported.is_some_and(|date| date != source.production_date) {
        // Protocol 9 always signs the frozen shift date.
        return Err(ApiError::conflict(
            "chz_production_date_required",
            "update the office and review the reported production date",
        ));
    }
    if reported.is_none()
        && is_restored_shift(db, request.source_id).await?
        && (request.production_date.is_none()
            || request.confirmed_restored_date != request.production_date)
    {
        return Err(ApiError::conflict(
            "chz_restore_date_required",
            "confirm the production date against SUZ after restore",
        ));
    }
    Ok(())
}

pub async fn reserve(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiJson(request): ApiJson<Reserve>,
) -> Result<Json<Attempt>, ApiError> {
    context.require_admin()?;
    if !request.kind.allowed_for(request.source_kind)
        || request.id.is_nil()
        || request.count == 0
        || request.count > MAX_CODES
        || !valid_digest(&request.payload_digest)
        || (request.kind == Kind::Application) != request.oms_id.is_some()
    {
        return Err(invalid("operation does not match the source"));
    }
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    crate::license::gate::require_chz(&state, &mut tx).await?;
    let source = read_source(&mut tx, request.source_kind, request.source_id).await?;
    if let Some(value) = request.production_date.as_deref() {
        let today = (state.clock.now() + time::Duration::hours(3)).date();
        let date =
            crate::shifts::civil_date(value).ok_or_else(|| invalid("invalid production date"))?;
        if request.source_kind != SourceKind::Shift
            || match request.kind {
                Kind::Application => date > today,
                Kind::Introduction => {
                    date > today.saturating_add(time::Duration::days(1))
                        || (date.year(), date.month(), date.day())
                            < (today.year() - 20, today.month(), today.day())
                }
                _ => true,
            }
        {
            return Err(invalid("production date outside permitted range"));
        }
    }
    if !request.kind.allowed_for_group(&source.group)
        || (request.source_kind == SourceKind::Shift && request.count != source.codes.len())
    {
        return Err(invalid(
            "document does not match the product group or code count",
        ));
    }
    if restore_required(
        &mut tx,
        request.source_kind,
        request.source_id,
        request.environment,
        &source,
    )
    .await?
    {
        return Err(ApiError::conflict(
            "chz_direct_restore_required",
            "reconcile direct documents after restore",
        ));
    }
    if source.digest().map_err(ApiError::internal)? != request.digest {
        return Err(invalid("source changed after review"));
    }
    if request.kind == Kind::Introduction {
        check_introduction_review(&mut tx, &source, &request).await?;
    }
    let conflict: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM chz_direct_attempts
           WHERE environment=? AND participant_inn=? AND source_kind=? AND source_id=?
             AND ((document_kind=? AND source_kind='shift' AND status IN ('CHECKED_OK','ACCEPTED','SUCCESS'))
                  OR status NOT IN ('CHECKED_OK','ACCEPTED','SUCCESS','rejected','REJECTED',
                                    'CHECKED_NOT_OK','PARSE_ERROR','PROCESSING_ERROR','FAILED','cancelled')))",
    )
    .bind(request.environment.as_str())
    .bind(&source.inn)
    .bind(request.source_kind.as_str())
    .bind(request.source_id.to_string())
    .bind(request.kind.api_type())
    .fetch_one(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    if conflict {
        return Err(invalid("a document for this source already exists"));
    }
    let at = format_timestamp(state.clock.now());
    sqlx::query(
        "INSERT INTO chz_direct_attempts (id,environment,source_kind,source_id,shift_id,document_kind,
          participant_inn,product_group,oms_id,status,created_at,updated_at,count,source_digest,payload_digest,source_epoch,post_started,sender_device_id,reported_production_date)
         VALUES (?,?,?,?,?,?,?,?,?,'reserved',?,?,?,?,?,?,0,?,?)",
    ).bind(request.id.to_string()).bind(request.environment.as_str()).bind(request.source_kind.as_str())
        .bind(request.source_id.to_string()).bind(source.shift_id.to_string()).bind(request.kind.api_type())
        .bind(source.inn).bind(source.group).bind(request.oms_id.map(|id| id.to_string()))
        .bind(&at).bind(&at).bind(request.count as i64)
        .bind(&request.digest).bind(&request.payload_digest).bind(source.epoch).bind(&context.device_id).bind(request.production_date)
        .execute(&mut *tx).await.map_err(ApiError::internal)?;
    log(&mut tx, &context, &at, request.id, "reserved").await?;
    let attempt = read_attempt(&mut tx, request.id).await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(attempt))
}

#[derive(sqlx::FromRow)]
struct Stored {
    id: String,
    environment: String,
    source_id: String,
    shift_id: String,
    document_kind: String,
    participant_inn: String,
    product_group: String,
    oms_id: Option<String>,
    status: String,
    source_epoch: Option<String>,
    payload_digest: Option<String>,
    reported_production_date: Option<String>,
    sender_device_name: Option<String>,
    external_id: Option<String>,
    created_at: String,
    updated_at: String,
    count: i64,
    errors_json: String,
}

async fn read_attempt(db: &mut SqliteConnection, id: Uuid) -> Result<Attempt, ApiError> {
    let row: Stored = sqlx::query_as(
        "SELECT d.*, sender.name AS sender_device_name FROM chz_direct_attempts d
         JOIN org_profile org ON org.id=1 AND org.inn=d.participant_inn
         LEFT JOIN devices sender ON sender.id=d.sender_device_id WHERE d.id=?",
    )
    .bind(id.to_string())
    .fetch_optional(db)
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::not_found("document not found"))?;
    let uuid = |text: &str| Uuid::parse_str(text).map_err(ApiError::internal);
    Ok(Attempt {
        id: uuid(&row.id)?,
        environment: serde_json::from_value(json!(row.environment)).map_err(ApiError::internal)?,
        source_id: uuid(&row.source_id)?,
        shift_id: uuid(&row.shift_id)?,
        document_kind: row.document_kind,
        participant_inn: row.participant_inn,
        product_group: row.product_group,
        production_date: row.reported_production_date,
        oms_id: row.oms_id.as_deref().map(uuid).transpose()?,
        status: row.status,
        source_epoch: row.source_epoch,
        payload_digest: row.payload_digest,
        sender_device_name: row.sender_device_name,
        external_id: row.external_id,
        created_at: row.created_at,
        updated_at: row.updated_at,
        count: row.count as usize,
        errors: serde_json::from_str(&row.errors_json).map_err(ApiError::internal)?,
    })
}

pub async fn details(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<Attempt>, ApiError> {
    context.require_admin()?;
    let mut conn = state.pool.acquire().await.map_err(ApiError::internal)?;
    Ok(Json(read_attempt(&mut conn, id).await?))
}

pub async fn update(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(update): ApiJson<Update>,
) -> Result<Json<Attempt>, ApiError> {
    context.require_admin()?;
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    if matches!(
        update,
        Update::BeginPost {} | Update::Observed { .. } | Update::Recovered { .. }
    ) {
        crate::license::gate::require_chz(&state, &mut tx).await?;
    }
    let attempt = read_attempt(&mut tx, id).await?;
    let (post_started, sender_device_id): (bool, Option<String>) =
        sqlx::query_as("SELECT post_started,sender_device_id FROM chz_direct_attempts WHERE id=?")
            .bind(id.to_string())
            .fetch_one(&mut *tx)
            .await
            .map_err(ApiError::internal)?;
    let original_sender = sender_device_id.as_deref() == Some(context.device_id.as_str());
    let sender_stopped = matches!(
        update,
        Update::SenderStopped {
            stopped: true,
            absent: true
        }
    );
    let (status, number, errors) = match update {
        Update::BeginPost {} if attempt.status == "reserved" && original_sender => {
            let (kind, digest): (String, String) = sqlx::query_as(
                "SELECT source_kind,source_digest FROM chz_direct_attempts WHERE id=?",
            )
            .bind(id.to_string())
            .fetch_one(&mut *tx)
            .await
            .map_err(ApiError::internal)?;
            let kind: SourceKind =
                serde_json::from_value(json!(kind)).map_err(ApiError::internal)?;
            let source = read_source(&mut tx, kind, attempt.source_id).await?;
            if restore_required(
                &mut tx,
                kind,
                attempt.source_id,
                attempt.environment,
                &source,
            )
            .await?
                || source.digest().map_err(ApiError::internal)? != digest
            {
                return Err(invalid("source changed before posting"));
            }
            sqlx::query("UPDATE chz_direct_attempts SET post_started=1 WHERE id=?")
                .bind(id.to_string())
                .execute(&mut *tx)
                .await
                .map_err(ApiError::internal)?;
            ("sending".to_owned(), None, Vec::new())
        }
        Update::AbortUnsent {} | Update::Interrupted {}
            if attempt.status == "reserved" && original_sender =>
        {
            ("cancelled".to_owned(), None, Vec::new())
        }
        Update::AbortUnsent {} if attempt.status == "cancelled" => return Ok(Json(attempt)),
        Update::Interrupted {} if attempt.status == "sending" && original_sender => {
            ("unknown".to_owned(), None, Vec::new())
        }
        Update::Interrupted {} if original_sender => return Ok(Json(attempt)),
        Update::Recovered {
            number,
            digest,
            status,
            errors,
        } if matches!(attempt.status.as_str(), "sending" | "unknown" | "cancelled")
            && attempt.external_id.is_none()
            && post_started
            && attempt.payload_digest.as_deref() == Some(digest.as_str())
            && valid_document_id(&number)
            && valid_document_id(&status) =>
        {
            (status, Some(number), errors)
        }

        Update::Submitted { number }
            if original_sender
                && matches!(attempt.status.as_str(), "sending" | "unknown" | "cancelled")
                && post_started
                && attempt.external_id.is_none()
                && valid_document_id(&number) =>
        {
            ("submitted".to_owned(), Some(number), Vec::new())
        }
        Update::Rejected { reason }
            if original_sender
                && matches!(attempt.status.as_str(), "sending" | "unknown")
                && attempt.external_id.is_none()
                && post_started =>
        {
            ("rejected".to_owned(), None, vec![reason])
        }
        Update::Unknown {} if original_sender && attempt.status == "sending" => {
            ("unknown".to_owned(), None, Vec::new())
        }
        Update::SenderStopped {
            stopped: true,
            absent: true,
        } if attempt.status == "sending" && attempt.external_id.is_none() && post_started => {
            ("cancelled".to_owned(), None, Vec::new())
        }
        Update::SenderStopped {
            stopped: true,
            absent: true,
        } if attempt.status == "cancelled" => return Ok(Json(attempt)),
        Update::ConfirmedAbsent {}
            if attempt.external_id.is_none()
                && (attempt.status == "unknown"
                    || (attempt.status == "reserved"
                        && crate::clock::parse_timestamp(&attempt.updated_at).is_ok_and(
                            |at| state.clock.now() - at >= time::Duration::minutes(2),
                        ))) =>
        {
            ("cancelled".to_owned(), None, Vec::new())
        }

        Update::Observed { status, errors }
            if attempt.external_id.is_some() && valid_document_id(&status) =>
        {
            // Polls from different offices can finish out of order. An error
            // must not unlock a full resend once any codes were processed.
            if (attempt.status == "CANCELLED" && status != "CANCELLED")
                || (processed(&attempt.status) && !processed(&status))
                || (terminal(&attempt.status) && !terminal(&status))
            {
                return Ok(Json(attempt));
            }
            (status, attempt.external_id.clone(), errors)
        }
        Update::Unknown {} if attempt.status == "unknown" => return Ok(Json(attempt)),
        Update::Rejected { reason }
            if attempt.status == "rejected" && attempt.errors.first() == Some(&reason) =>
        {
            return Ok(Json(attempt))
        }
        Update::Submitted { number } if attempt.external_id.as_deref() == Some(&number) => {
            return Ok(Json(attempt))
        }
        _ => return Err(invalid("unexpected document status")),
    };
    if let Some(number) = &number {
        let already_linked: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM chz_direct_attempts
             WHERE environment=? AND participant_inn=? AND product_group=? AND external_id=? AND id!=?)",
        ).bind(attempt.environment.as_str()).bind(&attempt.participant_inn).bind(&attempt.product_group)
            .bind(number).bind(id.to_string()).fetch_one(&mut *tx).await.map_err(ApiError::internal)?;
        if already_linked {
            return Err(invalid("remote document is linked to another attempt"));
        }
    }
    let errors: Vec<_> = errors
        .into_iter()
        .take(100)
        .map(|s| s.chars().take(800).collect::<String>())
        .collect();
    let at = format_timestamp(state.clock.now());
    if status != attempt.status || errors != attempt.errors || number != attempt.external_id {
        sqlx::query("UPDATE chz_direct_attempts SET status=?,external_id=?,errors_json=?,updated_at=? WHERE id=?")
            .bind(&status).bind(number).bind(serde_json::to_string(&errors).map_err(ApiError::internal)?)
            .bind(&at).bind(id.to_string()).execute(&mut *tx).await.map_err(ApiError::internal)?;
        if sender_stopped {
            audit::record(&mut tx, &at, Entry {
                actor: context.actor(), action: actions::CHZ_DIRECT_DOCUMENT,
                target_type: Some("chz_direct_document"), target_id: Some(&id.to_string()),
                outcome: Outcome::Ok,
                details: json!({"status":status,"senderStopped":true,"senderDeviceId":sender_device_id}),
            }).await.map_err(ApiError::internal)?;
        } else {
            log(&mut tx, &context, &at, id, &status).await?;
        }
    }
    let updated = read_attempt(&mut tx, id).await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(updated))
}

async fn log(
    db: &mut SqliteConnection,
    context: &OfficeContext,
    at: &str,
    id: Uuid,
    status: &str,
) -> Result<(), ApiError> {
    audit::record(
        db,
        at,
        Entry {
            actor: context.actor(),
            action: actions::CHZ_DIRECT_DOCUMENT,
            target_type: Some("chz_direct_document"),
            target_id: Some(&id.to_string()),
            outcome: Outcome::Ok,
            details: json!({"status": status}),
        },
    )
    .await
    .map_err(ApiError::internal)
}

fn processed(status: &str) -> bool {
    super::office_chz_documents::PROCESSED_DOCUMENT_STATUSES.contains(&status)
}

fn terminal(status: &str) -> bool {
    super::office_chz_documents::TERMINAL_DOCUMENT_STATUSES.contains(&status)
}
