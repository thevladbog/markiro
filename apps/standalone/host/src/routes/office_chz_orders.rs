pub mod printing;

use std::collections::HashSet;

use axum::{
    extract::{FromRequest, Request, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use markiro_proto::chz_orders::rules::{unit_rules, Verification};
use markiro_proto::chz_orders::{
    BufferStatus, CodesPage, CodesRow, Event, Format, Options, Order, OrderStatus, ReceiptDeadline,
    ReleaseMethod, Reserve, Transition, MAX_BLOCK_CODES, MAX_ORDER_CODES,
};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use sqlx::{QueryBuilder, Sqlite, SqliteConnection};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::audit::{self, actions, Entry, Outcome};
use crate::auth::OfficeContext;
use crate::clock::{format_timestamp, parse_timestamp};
use crate::db::begin_write;
use crate::error::{ApiError, ApiJson, ApiPath, ApiQuery};
use crate::server::AppState;

const PAGE_SIZE: u32 = 1_000;

#[derive(sqlx::FromRow)]
struct Site {
    dataset_epoch: Option<String>,
    restore_epoch: Option<String>,
    held: bool,
}

impl Site {
    async fn read(conn: &mut SqliteConnection) -> Result<Self, ApiError> {
        sqlx::query_as(
            "SELECT dataset_epoch, COALESCE(restore_epoch,chz_order_restore_epoch) AS restore_epoch, facts_held_since IS NOT NULL AS held FROM site WHERE id = 1",
        )
        .fetch_one(conn)
        .await
        .map_err(ApiError::internal)
    }

    fn epoch(&self) -> String {
        format!(
            "{}/{}",
            self.dataset_epoch.as_deref().unwrap_or("-"),
            self.restore_epoch.as_deref().unwrap_or("-"),
        )
    }

    async fn require_writable(&self, conn: &mut SqliteConnection) -> Result<(), ApiError> {
        if self.held {
            return Err(conflict("chz_order_restore"));
        }
        crate::cloud_history::require_ready(conn).await
    }

    fn restored_since(&self, known: Option<&str>) -> bool {
        self.restore_epoch.is_some() && self.restore_epoch.as_deref() != known
    }
}

fn conflict(constraint: &str) -> ApiError {
    ApiError::conflict(
        constraint,
        "the current code order does not allow this action",
    )
}

fn enum_text<T: DeserializeOwned>(raw: String) -> Result<T, ApiError> {
    serde_json::from_value(Value::String(raw)).map_err(ApiError::internal)
}

fn uuid(raw: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(raw).map_err(ApiError::internal)
}

fn release_text(method: ReleaseMethod) -> &'static str {
    match method {
        ReleaseMethod::Production => "PRODUCTION",
        ReleaseMethod::Import => "IMPORT",
    }
}

fn buffer_text(status: BufferStatus) -> &'static str {
    match status {
        BufferStatus::Pending => "PENDING",
        BufferStatus::Active => "ACTIVE",
        BufferStatus::Exhausted => "EXHAUSTED",
        BufferStatus::Rejected => "REJECTED",
        BufferStatus::Closed => "CLOSED",
    }
}

struct Profile {
    options: Options,
    product_name: String,
}

async fn profile(conn: &mut SqliteConnection, id: Uuid) -> Result<Profile, ApiError> {
    let (gtin, product_name, group, inn): (String, String, Option<String>, Option<String>) =
        sqlx::query_as(
            "SELECT p.gtin14,p.name,g.alias,org.inn FROM products p
             LEFT JOIN chz_product_groups g ON g.code=p.chz_group_code
             LEFT JOIN org_profile org ON org.id=1
             WHERE p.id=? AND p.archived=0 AND p.demo=0 AND p.set_items IS NULL",
        )
        .bind(id.to_string())
        .fetch_optional(conn)
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(|| ApiError::not_found("no eligible product"))?;
    let rules = group.as_deref().and_then(unit_rules).ok_or_else(|| {
        ApiError::conflict(
            "unsupported_chz_group",
            "UNIT orders are unavailable for this product group",
        )
    })?;
    let participant_inn = inn
        .as_deref()
        .and_then(crate::inn::normalize)
        .ok_or_else(|| {
            ApiError::validation("participantInn", "a valid organization INN is required")
        })?;
    Ok(Profile {
        options: Options {
            product_id: id,
            gtin: crate::validate::gtin14("gtin", &gtin)?,
            product_group: rules.group.to_owned(),
            participant_inn,
            payment_selectable: rules.payment_selectable,
            formats: rules
                .formats
                .iter()
                .map(|format| Format {
                    template_id: format.id,
                    name: match format.verification {
                        Verification::Ai93 => "Короткий код",
                        Verification::Ai91And92(_) => "Полный код",
                    }
                    .into(),
                    serial_length: format.serial_length,
                })
                .collect(),
            serial_length: rules.formats[0].serial_length,
        },
        product_name,
    })
}

// V1 offices require a numeric paymentType and only read the top-level
// serialLength. Don't expose a partial format list or silently choose one.
fn check_options_compatibility(headers: &HeaderMap, options: &Options) -> Result<(), ApiError> {
    let v1_compatible = options.payment_selectable
        && options
            .formats
            .iter()
            .all(|format| format.serial_length == options.serial_length);
    check_order_schema(headers, v1_compatible)
}

// Existing orders store the chosen format. Numeric orders stay readable even
// when creating a new order in the same group requires an updated office.
fn check_order_schema(headers: &HeaderMap, v1_compatible: bool) -> Result<(), ApiError> {
    if v1_compatible
        || headers
            .get(markiro_proto::chz_orders::ORDER_SCHEMA_HEADER)
            .is_some_and(|value| value == markiro_proto::chz_orders::ORDER_SCHEMA_V2)
    {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::BAD_REQUEST,
        markiro_proto::codes::PROTOCOL_UNSUPPORTED,
        "Update the office application to use this code order format",
    )
    .with_details(json!({"requiredCapability":"chz-orders-v2", "updateRequired":true})))
}

pub async fn options(
    State(state): State<AppState>,
    context: OfficeContext,
    headers: HeaderMap,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<Options>, ApiError> {
    context.require_admin()?;
    let mut conn = state.pool.acquire().await.map_err(ApiError::internal)?;
    let options = profile(&mut conn, id).await?.options;
    check_options_compatibility(&headers, &options)?;
    Ok(Json(options))
}

#[derive(sqlx::FromRow)]
struct OrderRow {
    id: String,
    product_id: String,
    product_name: String,
    gtin: String,
    product_group: String,
    participant_inn: String,
    environment: String,
    oms_id: String,
    quantity: u32,
    template_id: u32,
    release_method: String,
    payment_type: Option<u32>,
    serial_numbers: String,
    status: String,
    order_id: Option<String>,
    received_count: u32,
    attempt_id: Option<String>,
    receive_attempt_id: Option<String>,
    receive_quantity: Option<u32>,
    buffer_status: Option<String>,
    available_count: Option<u32>,
    expires_at: Option<String>,
    report_due_at: Option<String>,
    rejection_reason: Option<String>,
    known_restore_epoch: Option<String>,
    created_at: String,
    updated_at: String,
}

async fn row(conn: &mut SqliteConnection, id: &str) -> Result<Option<OrderRow>, ApiError> {
    sqlx::query_as("SELECT * FROM chz_orders WHERE id=?")
        .bind(id)
        .fetch_optional(conn)
        .await
        .map_err(ApiError::internal)
}

async fn view(conn: &mut SqliteConnection, row: OrderRow, site: &Site) -> Result<Order, ApiError> {
    let blocks: Vec<(String, u32, Option<String>)> = sqlx::query_as(
        "SELECT block_id,count,report_due_at FROM chz_order_blocks WHERE order_local_id=? ORDER BY first_n",
    )
    .bind(&row.id)
    .fetch_all(conn)
    .await
    .map_err(ApiError::internal)?;
    let receipt_deadlines: Vec<ReceiptDeadline> = blocks
        .into_iter()
        .map(|(block, count, report_due_at)| {
            Ok(ReceiptDeadline {
                block_id: uuid(&block)?,
                count,
                report_due_at,
            })
        })
        .collect::<Result<_, ApiError>>()?;
    let receive_needs_reconciliation = row.order_id.is_some()
        && (row.received_count < row.quantity || row.receive_attempt_id.is_some())
        && site.restored_since(row.known_restore_epoch.as_deref());
    Ok(Order {
        id: uuid(&row.id)?,
        product_id: uuid(&row.product_id)?,
        oms_id: uuid(&row.oms_id)?,
        environment: enum_text(row.environment)?,
        quantity: row.quantity,
        template_id: row.template_id,
        release_method: enum_text(row.release_method)?,
        payment_type: row.payment_type,
        serial_numbers: serde_json::from_str(&row.serial_numbers).map_err(ApiError::internal)?,
        product_name: row.product_name,
        gtin: row.gtin,
        product_group: row.product_group,
        participant_inn: row.participant_inn,
        status: enum_text(row.status)?,
        order_id: row.order_id.as_deref().map(uuid).transpose()?,
        received_count: row.received_count,
        epoch: site.epoch(),
        attempt_id: row.attempt_id.as_deref().map(uuid).transpose()?,
        receive_attempt_id: row.receive_attempt_id.as_deref().map(uuid).transpose()?,
        receive_quantity: row.receive_quantity,
        receive_needs_reconciliation,
        block_ids: receipt_deadlines
            .iter()
            .map(|block| block.block_id)
            .collect(),
        receipt_deadlines,
        buffer_status: row.buffer_status.map(enum_text).transpose()?,
        available_count: row.available_count,
        expires_at: row.expires_at,
        report_due_at: row.report_due_at,
        rejection_reason: row.rejection_reason,
        created_at: row.created_at,
        updated_at: row.updated_at,
    })
}

async fn read(
    conn: &mut SqliteConnection,
    id: &str,
    site: &Site,
) -> Result<(Order, bool), ApiError> {
    let row = row(conn, id)
        .await?
        .ok_or_else(|| ApiError::not_found("no such code order"))?;
    let restored = site.restored_since(row.known_restore_epoch.as_deref());
    Ok((view(conn, row, site).await?, restored))
}

pub async fn get(
    State(state): State<AppState>,
    context: OfficeContext,
    headers: HeaderMap,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<Order>, ApiError> {
    context.require_admin()?;
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    let site = Site::read(&mut tx).await?;
    let (order, _) = read(&mut tx, &id.to_string(), &site).await?;
    check_order_schema(&headers, order.payment_type.is_some())?;
    Ok(Json(order))
}

// GS1 AI encodable character set 82. The country prefix in the emitted serial
// is supplied by OMS and is excluded from an order's SELF_MADE input.
fn serial_char(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"!\"%&'()*+,-./:;<=>?_".contains(&byte)
}

fn validate_request(request: &Reserve, options: &Options) -> Result<(), ApiError> {
    if request.id.is_nil() || request.oms_id.is_nil() {
        return Err(ApiError::validation("id", "invalid code order identity"));
    }
    if !(1..=MAX_ORDER_CODES).contains(&request.quantity) {
        return Err(ApiError::validation("quantity", "invalid code quantity"));
    }
    let Some(format) = options
        .formats
        .iter()
        .find(|f| f.template_id == request.template_id)
    else {
        return Err(ApiError::validation(
            "templateId",
            "template is unavailable for this product group",
        ));
    };
    if !unit_rules(&options.product_group).is_some_and(|r| r.allows_payment(request.payment_type)) {
        return Err(ApiError::validation("paymentType", "invalid payment type"));
    }
    let serials = &request.serial_numbers;
    if serials.is_empty() {
        return Ok(());
    }
    let mut unique = HashSet::with_capacity(serials.len().min(MAX_ORDER_CODES as usize));
    if serials.len() != request.quantity as usize
        || serials.iter().any(|serial| {
            serial.len() != format.serial_length
                || !serial.bytes().all(serial_char)
                || !unique.insert(serial)
        })
    {
        return Err(ApiError::validation(
            "serialNumbers",
            "serial numbers must be unique and match the quantity and format",
        ));
    }
    Ok(())
}

pub async fn reserve(
    State(state): State<AppState>,
    context: OfficeContext,
    headers: HeaderMap,
    request: Request,
) -> Result<Json<Order>, ApiError> {
    // A batch of custom serials can be several MiB. Check the role before
    // buffering the body and recheck it under the write lock below.
    context.require_admin()?;
    let ApiJson(request) = ApiJson::<Reserve>::from_request(request, &state).await?;
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let site = Site::read(&mut tx).await?;
    let id = request.id.to_string();
    let serial_numbers =
        serde_json::to_string(&request.serial_numbers).map_err(ApiError::internal)?;
    if let Some(existing) = row(&mut tx, &id).await? {
        if existing.product_id != request.product_id.to_string()
            || existing.environment != request.environment.as_str()
            || existing.oms_id != request.oms_id.to_string()
            || existing.quantity != request.quantity
            || existing.template_id != request.template_id
            || existing.release_method != release_text(request.release_method)
            || existing.payment_type != request.payment_type
            || existing.serial_numbers != serial_numbers
        {
            return Err(conflict("chz_order_request"));
        }
        check_order_schema(&headers, existing.payment_type.is_some())?;
        return Ok(Json(view(&mut tx, existing, &site).await?));
    }
    site.require_writable(&mut tx).await?;
    crate::license::gate::require_chz(&state, &mut tx).await?;
    let profile = profile(&mut tx, request.product_id).await?;
    check_options_compatibility(&headers, &profile.options)?;
    validate_request(&request, &profile.options)?;
    let at = format_timestamp(state.clock.now());
    sqlx::query(
        "INSERT INTO chz_orders (id,product_id,product_name,gtin,product_group,participant_inn,environment,
         oms_id,quantity,template_id,release_method,payment_type,serial_numbers,status,known_restore_epoch,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'reserved',?,?,?)",
    )
    .bind(&id)
    .bind(request.product_id.to_string())
    .bind(profile.product_name)
    .bind(profile.options.gtin)
    .bind(profile.options.product_group)
    .bind(profile.options.participant_inn)
    .bind(request.environment.as_str())
    .bind(request.oms_id.to_string())
    .bind(request.quantity)
    .bind(request.template_id)
    .bind(release_text(request.release_method))
    .bind(request.payment_type)
    .bind(&serial_numbers)
    .bind(&site.restore_epoch)
    .bind(&at)
    .bind(&at)
    .execute(&mut *tx)
    .await
    .map_err(|error| {
        ApiError::conflict_on_unique_violation(error, "chz_order_pending", "there is an unresolved order for this GTIN")
    })?;
    let (order, _) = read(&mut tx, &id, &site).await?;
    record_audit(
        &mut tx, &context, &order, &at, "reserve", Outcome::Ok,
        json!({"productId":order.product_id,"quantity":order.quantity,"templateId":order.template_id}),
    ).await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(order))
}

/// Retire an unsubmitted draft, leaving its identity reserved for exact retries.
pub async fn cancel_reserve(
    State(state): State<AppState>,
    context: OfficeContext,
    headers: HeaderMap,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<Order>, ApiError> {
    context.require_admin()?;
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let site = Site::read(&mut tx).await?;
    let id = id.to_string();
    let (order, restored) = read(&mut tx, &id, &site).await?;
    check_order_schema(&headers, order.payment_type.is_some())?;
    if order.status == OrderStatus::Cancelled {
        return Ok(Json(order));
    }
    site.require_writable(&mut tx).await?;
    if order.status != OrderStatus::Reserved || restored {
        return Err(conflict("chz_order_cancel"));
    }
    let at = format_timestamp(state.clock.now());
    sqlx::query("UPDATE chz_orders SET status='cancelled',updated_at=? WHERE id=?")
        .bind(&at)
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    record_audit(
        &mut tx,
        &context,
        &order,
        &at,
        "cancelReserve",
        Outcome::Ok,
        json!({}),
    )
    .await?;
    let (cancelled, _) = read(&mut tx, &id, &site).await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(cancelled))
}

#[derive(Default)]
struct Change {
    audit: Option<(&'static str, Outcome, Value)>,
    send_allowed: bool,
    receive_allowed: bool,
}

impl Change {
    fn new(event: &'static str, details: Value) -> Self {
        Self {
            audit: Some((event, Outcome::Ok, details)),
            ..Self::default()
        }
    }

    fn unsuccessful(event: &'static str, details: Value) -> Self {
        Self {
            audit: Some((event, Outcome::Failed, details)),
            ..Self::default()
        }
    }
}

async fn record_audit(
    conn: &mut SqliteConnection,
    context: &OfficeContext,
    order: &Order,
    at: &str,
    event: &'static str,
    outcome: Outcome,
    mut details: Value,
) -> Result<(), ApiError> {
    details["event"] = json!(event);
    details["environment"] = json!(order.environment);
    audit::record(
        conn,
        at,
        Entry {
            actor: context.actor(),
            action: actions::CHZ_ORDER,
            target_type: Some("chz_order"),
            target_id: Some(&order.id.to_string()),
            outcome,
            details,
        },
    )
    .await
    .map_err(ApiError::internal)
}

pub async fn transition(
    State(state): State<AppState>,
    context: OfficeContext,
    headers: HeaderMap,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(event): ApiJson<Event>,
) -> Result<Json<Transition>, ApiError> {
    context.require_admin()?;
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let site = Site::read(&mut tx).await?;
    if site.epoch() != event.epoch() {
        return Err(conflict("chz_order_epoch"));
    }
    site.require_writable(&mut tx).await?;
    let id = id.to_string();
    let (mut order, restored) = read(&mut tx, &id, &site).await?;
    check_order_schema(&headers, order.payment_type.is_some())?;
    if matches!(
        event,
        Event::BeginSend { .. }
            | Event::BeginReceive { .. }
            | Event::RecordStatus { .. }
            | Event::LinkOrder { .. }
    ) {
        crate::license::gate::require_chz(&state, &mut tx).await?;
    }
    let now = state.clock.now();
    let change = apply(&mut tx, &site, &id, &order, restored, event, now).await?;
    if let Some((event, outcome, details)) = change.audit {
        let at = format_timestamp(now);
        sqlx::query("UPDATE chz_orders SET updated_at=? WHERE id=?")
            .bind(&at)
            .bind(&id)
            .execute(&mut *tx)
            .await
            .map_err(ApiError::internal)?;
        record_audit(&mut tx, &context, &order, &at, event, outcome, details).await?;
        order = read(&mut tx, &id, &site).await?.0;
    }
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(Transition {
        order,
        send_allowed: change.send_allowed,
        receive_allowed: change.receive_allowed,
    }))
}

async fn apply(
    conn: &mut SqliteConnection,
    site: &Site,
    id: &str,
    order: &Order,
    restored: bool,
    event: Event,
    now: OffsetDateTime,
) -> Result<Change, ApiError> {
    match event {
        Event::BeginSend { attempt_id, .. } => {
            begin_send(conn, id, order, restored, attempt_id).await
        }
        Event::AbortSend { attempt_id, .. } => {
            if restored {
                return Err(conflict("chz_order_send"));
            }
            if attempt_id.is_nil() {
                return Err(ApiError::validation("attemptId", "invalid attempt id"));
            }
            let inserted = sqlx::query(
                "INSERT INTO chz_order_aborted_sends (order_local_id,attempt_id) VALUES (?,?) ON CONFLICT DO NOTHING",
            )
            .bind(id)
            .bind(attempt_id.to_string())
            .execute(&mut *conn)
            .await
            .map_err(ApiError::internal)?
            .rows_affected() != 0;
            if order.status == OrderStatus::Sending && order.attempt_id == Some(attempt_id) {
                sqlx::query("UPDATE chz_orders SET status='reserved',attempt_id=NULL WHERE id=?")
                    .bind(id)
                    .execute(conn)
                    .await
                    .map_err(ApiError::internal)?;
            }
            if !inserted {
                return Ok(Change::default());
            }
            Ok(Change::new("abortSend", json!({"attemptId":attempt_id})))
        }
        Event::SendUnknown { attempt_id, .. } => {
            require_send_attempt(order, attempt_id)?;
            if order.status != OrderStatus::Sending {
                return Ok(Change::default());
            }
            sqlx::query("UPDATE chz_orders SET status='unknown' WHERE id=?")
                .bind(id)
                .execute(conn)
                .await
                .map_err(ApiError::internal)?;
            Ok(Change::unsuccessful(
                "sendUnknown",
                json!({"attemptId":attempt_id}),
            ))
        }
        Event::SendRejected {
            attempt_id,
            rejection_reason,
            ..
        } => {
            require_send_attempt(order, attempt_id)?;
            if order.status == OrderStatus::Rejected {
                return Ok(Change::default());
            }
            if order.status != OrderStatus::Sending || restored {
                return Err(conflict("chz_order_send"));
            }
            sqlx::query("UPDATE chz_orders SET status='rejected',rejection_reason=? WHERE id=?")
                .bind(clean_reason(rejection_reason))
                .bind(id)
                .execute(conn)
                .await
                .map_err(ApiError::internal)?;
            Ok(Change::unsuccessful(
                "sendRejected",
                json!({"attemptId":attempt_id}),
            ))
        }
        Event::SendAccepted {
            attempt_id,
            order_id,
            ..
        } => link(conn, id, order, attempt_id, order_id, false, restored).await,
        Event::LinkOrder {
            attempt_id,
            order_id,
            production_order_id,
            ..
        } => {
            if production_order_id != order.id {
                return Err(conflict("chz_order_link"));
            }
            link(conn, id, order, attempt_id, order_id, true, restored).await
        }
        Event::RecordStatus {
            order_id,
            buffer_status,
            available_count,
            expires_at,
            report_due_at,
            rejection_reason,
            ..
        } => {
            require_external(order, order_id)?;
            if available_count.is_some_and(|count| count > order.quantity) {
                return Err(ApiError::validation(
                    "availableCount",
                    "invalid available count",
                ));
            }
            for (field, date) in [("expiresAt", &expires_at), ("reportDueAt", &report_due_at)] {
                if date
                    .as_deref()
                    .is_some_and(|text| parse_timestamp(text).is_err())
                {
                    return Err(ApiError::validation(field, "expected an RFC 3339 date"));
                }
            }
            let rejection_reason = clean_reason(rejection_reason);
            let expires_at = expires_at.or_else(|| order.expires_at.clone());
            let report_due_at = earliest_deadline(order.report_due_at.as_deref(), report_due_at);
            if order.buffer_status == buffer_status
                && order.available_count == available_count
                && order.expires_at == expires_at
                && order.report_due_at == report_due_at
                && order.rejection_reason == rejection_reason
            {
                return Ok(Change::default());
            }
            sqlx::query(
                "UPDATE chz_orders SET buffer_status=?,available_count=?,expires_at=?,report_due_at=?,rejection_reason=? WHERE id=?",
            )
            .bind(buffer_status.map(buffer_text)).bind(available_count).bind(expires_at)
            .bind(report_due_at).bind(rejection_reason).bind(id)
            .execute(conn).await.map_err(ApiError::internal)?;
            Ok(Change::new(
                "recordStatus",
                json!({"orderId":order_id,"bufferStatus":buffer_status,"availableCount":available_count}),
            ))
        }
        Event::BeginReceive {
            order_id,
            attempt_id,
            quantity,
            ..
        } => {
            require_external(order, order_id)?;
            begin_receive(conn, id, order, attempt_id, quantity, now).await
        }
        Event::ReleaseReceive {
            order_id,
            attempt_id,
            ..
        } => {
            require_external(order, order_id)?;
            if order.receive_needs_reconciliation {
                return Err(conflict("chz_order_receive_restore"));
            }
            if attempt_id.is_nil() {
                return Err(ApiError::validation("attemptId", "invalid attempt id"));
            }
            match attempt_phase(conn, id, attempt_id).await?.as_deref() {
                None => {
                    // The client may have lost the grant reply before the
                    // host got the request. Retire this ID even in that order.
                    sqlx::query(
                        "INSERT INTO chz_order_receive_attempts (order_local_id,attempt_id,phase) VALUES (?,?,'released')",
                    )
                    .bind(id)
                    .bind(attempt_id.to_string())
                    .execute(conn)
                    .await
                    .map_err(ApiError::internal)?;
                }
                Some("active") => {
                    require_receive_attempt(order, attempt_id)?;
                    finish_receive(conn, id, attempt_id, "released").await?;
                }
                Some(_) => return Ok(Change::default()),
            }
            Ok(Change::new(
                "releaseReceive",
                json!({"orderId":order_id,"attemptId":attempt_id}),
            ))
        }
        Event::SaveBlock {
            order_id,
            attempt_id,
            block_id,
            codes,
            received_at,
            ..
        } => {
            require_external(order, order_id)?;
            save_block(
                conn,
                id,
                order,
                order_id,
                attempt_id,
                block_id,
                codes,
                received_at,
                now,
            )
            .await
        }
        Event::ConfirmReceive {
            order_id,
            attempt_id,
            mut block_ids,
            ..
        } => {
            require_external(order, order_id)?;
            let mut stored = order.block_ids.clone();
            block_ids.sort_unstable();
            stored.sort_unstable();
            if stored != block_ids {
                return Err(conflict("chz_order_blocks"));
            }
            if !order.receive_needs_reconciliation
                && attempt_phase(conn, id, attempt_id).await?.as_deref() == Some("confirmed")
            {
                return Ok(Change::default());
            }
            require_receive_attempt(order, attempt_id)?;
            if !order.receive_needs_reconciliation {
                return Err(conflict("chz_order_receive_restore"));
            }
            finish_receive(conn, id, attempt_id, "confirmed").await?;
            sqlx::query("UPDATE chz_orders SET known_restore_epoch=? WHERE id=?")
                .bind(&site.restore_epoch)
                .bind(id)
                .execute(conn)
                .await
                .map_err(ApiError::internal)?;
            Ok(Change::new(
                "confirmReceive",
                json!({"orderId":order_id,"attemptId":attempt_id,"blockCount":stored.len()}),
            ))
        }
    }
}

fn require_send_attempt(order: &Order, attempt_id: Uuid) -> Result<(), ApiError> {
    if order.attempt_id != Some(attempt_id) {
        return Err(conflict("chz_order_send"));
    }
    Ok(())
}

async fn begin_send(
    conn: &mut SqliteConnection,
    id: &str,
    order: &Order,
    restored: bool,
    attempt: Uuid,
) -> Result<Change, ApiError> {
    if order.status != OrderStatus::Reserved {
        return Ok(Change::default());
    }
    if attempt.is_nil() {
        return Err(ApiError::validation("attemptId", "invalid attempt id"));
    }
    let abandoned: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM chz_order_aborted_sends WHERE order_local_id=? AND attempt_id=?)",
    )
    .bind(id)
    .bind(attempt.to_string())
    .fetch_one(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    if abandoned {
        return Ok(Change::default());
    }
    let status = if restored {
        // A backup may predate a send that OMS already accepted.
        "unknown"
    } else {
        require_participant(conn, order).await?;
        "sending"
    };
    sqlx::query("UPDATE chz_orders SET status=?, attempt_id=? WHERE id=?")
        .bind(status)
        .bind(attempt.to_string())
        .bind(id)
        .execute(conn)
        .await
        .map_err(|error| {
            ApiError::conflict_on_unique_violation(
                error,
                "chz_order_send",
                "attempt id already used",
            )
        })?;
    let event = if restored { "sendUnknown" } else { "beginSend" };
    let mut change = Change::new(event, json!({"attemptId":attempt,"restored":restored}));
    change.send_allowed = !restored;
    Ok(change)
}

async fn link(
    conn: &mut SqliteConnection,
    id: &str,
    order: &Order,
    attempt: Uuid,
    external: Uuid,
    verified: bool,
    restored: bool,
) -> Result<Change, ApiError> {
    require_send_attempt(order, attempt)?;
    if external.is_nil() {
        return Err(ApiError::validation("orderId", "invalid external order id"));
    }
    if order.order_id == Some(external) {
        return Ok(Change::default());
    }
    let can_link = if verified {
        matches!(order.status, OrderStatus::Unknown | OrderStatus::Sending)
    } else {
        order.status == OrderStatus::Sending && !restored
    };
    if !can_link {
        return Err(conflict("chz_order_link"));
    }
    sqlx::query("UPDATE chz_orders SET status='submitted',order_id=? WHERE id=?")
        .bind(external.to_string())
        .bind(id)
        .execute(conn)
        .await
        .map_err(|error| {
            ApiError::conflict_on_unique_violation(
                error,
                "chz_order_external_id",
                "external order is already linked",
            )
        })?;
    let event = if verified {
        "linkOrder"
    } else {
        "sendAccepted"
    };
    Ok(Change::new(
        event,
        json!({"attemptId":attempt,"orderId":external}),
    ))
}

fn clean_reason(reason: Option<String>) -> Option<String> {
    reason
        .map(|text| {
            text.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .filter(|character| !character.is_control())
                .take(1024)
                .collect::<String>()
        })
        .filter(|text| !text.is_empty())
}

fn require_external(order: &Order, external: Uuid) -> Result<(), ApiError> {
    if order.order_id != Some(external) {
        return Err(conflict("chz_order_external_id"));
    }
    Ok(())
}

fn require_receive_attempt(order: &Order, attempt: Uuid) -> Result<(), ApiError> {
    if order.receive_attempt_id != Some(attempt) {
        return Err(conflict("chz_order_receive"));
    }
    Ok(())
}

async fn attempt_phase(
    conn: &mut SqliteConnection,
    id: &str,
    attempt: Uuid,
) -> Result<Option<String>, ApiError> {
    sqlx::query_scalar(
        "SELECT phase FROM chz_order_receive_attempts WHERE order_local_id=? AND attempt_id=?",
    )
    .bind(id)
    .bind(attempt.to_string())
    .fetch_optional(conn)
    .await
    .map_err(ApiError::internal)
}

async fn require_participant(conn: &mut SqliteConnection, order: &Order) -> Result<(), ApiError> {
    let current_inn: Option<String> = sqlx::query_scalar("SELECT inn FROM org_profile WHERE id=1")
        .fetch_one(&mut *conn)
        .await
        .map_err(ApiError::internal)?;
    if current_inn
        .as_deref()
        .and_then(crate::inn::normalize)
        .as_deref()
        != Some(&order.participant_inn)
    {
        return Err(conflict("chz_order_participant_changed"));
    }
    Ok(())
}

async fn begin_receive(
    conn: &mut SqliteConnection,
    id: &str,
    order: &Order,
    attempt: Uuid,
    quantity: u32,
    now: OffsetDateTime,
) -> Result<Change, ApiError> {
    if order.receive_attempt_id.is_some() || attempt_phase(conn, id, attempt).await?.is_some() {
        return Ok(Change::default());
    }
    if attempt.is_nil() {
        return Err(ApiError::validation("attemptId", "invalid attempt id"));
    }
    let recovery = order.receive_needs_reconciliation;
    if recovery {
        if quantity != 0 {
            return Err(conflict("chz_order_receive_restore"));
        }
    } else {
        let limit = MAX_BLOCK_CODES
            .min(order.quantity - order.received_count)
            .min(order.available_count.unwrap_or(0));
        if order.status != OrderStatus::Submitted
            || order.buffer_status != Some(BufferStatus::Active)
            || order
                .expires_at
                .as_deref()
                .and_then(|date| parse_timestamp(date).ok())
                .is_some_and(|date| date <= now)
            || !(1..=limit).contains(&quantity)
        {
            return Err(conflict("chz_order_available"));
        }
        require_participant(conn, order).await?;
    }
    let started_at = (!recovery).then(|| format_timestamp(now));
    sqlx::query(
        "INSERT INTO chz_order_receive_attempts (order_local_id,attempt_id,phase,started_at) VALUES (?,?,'active',?)",
    )
    .bind(id).bind(attempt.to_string()).bind(started_at).execute(&mut *conn).await.map_err(ApiError::internal)?;
    sqlx::query("UPDATE chz_orders SET receive_attempt_id=?,receive_quantity=? WHERE id=?")
        .bind(attempt.to_string())
        .bind(quantity)
        .bind(id)
        .execute(conn)
        .await
        .map_err(ApiError::internal)?;
    let mut change = Change::new(
        "beginReceive",
        json!({"orderId":order.order_id,"attemptId":attempt,"quantity":quantity}),
    );
    change.receive_allowed = !recovery;
    Ok(change)
}

async fn finish_receive(
    conn: &mut SqliteConnection,
    id: &str,
    attempt: Uuid,
    phase: &str,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE chz_order_receive_attempts SET phase=? WHERE order_local_id=? AND attempt_id=?",
    )
    .bind(phase)
    .bind(id)
    .bind(attempt.to_string())
    .execute(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    sqlx::query("UPDATE chz_orders SET receive_attempt_id=NULL,receive_quantity=NULL WHERE id=?")
        .bind(id)
        .execute(conn)
        .await
        .map_err(ApiError::internal)?;
    Ok(())
}

fn crypto_segment(segment: Option<&str>, ai: &str, length: usize) -> bool {
    segment
        .and_then(|part| part.strip_prefix(ai))
        .is_some_and(|value| {
            value.len() == length && value.bytes().all(|byte| byte.is_ascii_graphic())
        })
}

fn validate_code<'a>(
    raw: &'a str,
    order: &Order,
    serials: &HashSet<&str>,
) -> Result<&'a str, ApiError> {
    let mut parts = raw.split('\u{1d}');
    let cis = parts.next().unwrap_or_default();
    let serial = cis.get(18..).unwrap_or_default();
    let prefix = cis.starts_with("01")
        && cis.get(2..16) == Some(order.gtin.as_str())
        && cis.get(16..18) == Some("21");
    let format = unit_rules(&order.product_group)
        .and_then(|rules| rules.format(order.template_id))
        .ok_or_else(|| ApiError::validation("codes", "unknown order format"))?;
    let serial_valid = serial.len() == format.serial_length + 1
        && serial.bytes().all(serial_char)
        && (serials.is_empty()
            || serial
                .strip_prefix('5')
                .is_some_and(|number| serials.contains(number)));
    let tail_valid = match format.verification {
        Verification::Ai93 if format.id == 20 => {
            crypto_segment(parts.next(), "93", 4)
                && parts.next().is_none_or(|part| {
                    part.strip_prefix("3103").is_some_and(|weight| {
                        weight.len() == 6 && weight.bytes().all(|b| b.is_ascii_digit())
                    })
                })
        }
        Verification::Ai91And92(length) => {
            crypto_segment(parts.next(), "91", 4) && crypto_segment(parts.next(), "92", length)
        }
        Verification::Ai93 => crypto_segment(parts.next(), "93", 4),
    };
    if !prefix || !serial_valid || !tail_valid || parts.next().is_some() {
        return Err(ApiError::validation(
            "codes",
            "invalid code for the order GTIN, serials, or template",
        ));
    }
    Ok(cis)
}

fn earliest_deadline(known: Option<&str>, candidate: Option<String>) -> Option<String> {
    match (known, candidate) {
        (Some(known), Some(candidate)) => Some(
            if parse_timestamp(known).ok() <= parse_timestamp(&candidate).ok() {
                known.to_owned()
            } else {
                candidate
            },
        ),
        (Some(known), None) => Some(known.to_owned()),
        (None, candidate) => candidate,
    }
}

async fn block_report_due_at(
    conn: &mut SqliteConnection,
    id: &str,
    order: &Order,
    attempt: Uuid,
    received_at: Option<&str>,
    now: OffsetDateTime,
) -> Result<Option<String>, ApiError> {
    if order.payment_type == Some(1) {
        return Ok(None);
    }
    let Some(days) = unit_rules(&order.product_group).and_then(|r| r.application_days) else {
        return Ok(None);
    };
    let started_at: Option<String> = sqlx::query_scalar(
        "SELECT started_at FROM chz_order_receive_attempts WHERE order_local_id=? AND attempt_id=?",
    )
    .bind(id)
    .bind(attempt.to_string())
    .fetch_one(conn)
    .await
    .map_err(ApiError::internal)?;
    // A bad timestamp hint must not prevent the host from saving issued codes.
    let observed = received_at
        .and_then(|date| parse_timestamp(date).ok())
        .filter(|&time| time <= now);
    // A verified remote block timestamp can identify older blocks after a
    // restore. The repair's own start would incorrectly extend their deadlines.
    let start = if order.receive_needs_reconciliation {
        observed
    } else {
        match (
            observed,
            started_at
                .as_deref()
                .and_then(|date| parse_timestamp(date).ok()),
        ) {
            (Some(remote), Some(local)) => Some(remote.min(local)),
            (remote, local) => remote.or(local),
        }
    };
    let Some(start) = start else {
        return Ok(None);
    };
    // §5.3.1.12 uses calendar days and annulment at the next midnight.
    // Moscow civil dates apply to the federal exchange with OMS.
    let moscow = time::UtcOffset::from_hms(3, 0, 0).map_err(ApiError::internal)?;
    let deadline = start
        .to_offset(moscow)
        .date()
        .midnight()
        .assume_offset(moscow)
        + time::Duration::days(days + 1);
    Ok(Some(format_timestamp(deadline)))
}

async fn save_block(
    conn: &mut SqliteConnection,
    id: &str,
    order: &Order,
    external: Uuid,
    attempt: Uuid,
    block: Uuid,
    codes: Vec<String>,
    received_at: Option<String>,
    now: OffsetDateTime,
) -> Result<Change, ApiError> {
    let count = u32::try_from(codes.len()).map_err(ApiError::internal)?;
    if block.is_nil() || !(1..=MAX_BLOCK_CODES).contains(&count) {
        return Err(ApiError::validation(
            "codes",
            "invalid block identifier or size",
        ));
    }
    let block_id = block.to_string();
    let recorded: Option<String> = sqlx::query_scalar(
        "SELECT attempt_id FROM chz_order_blocks WHERE order_local_id=? AND block_id=?",
    )
    .bind(id)
    .bind(&block_id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(ApiError::internal)?;
    if let Some(recorded) = recorded {
        let stored: Vec<String> = sqlx::query_scalar(
            "SELECT raw FROM chz_order_codes WHERE order_local_id=? AND block_id=? ORDER BY n",
        )
        .bind(id)
        .bind(&block_id)
        .fetch_all(conn)
        .await
        .map_err(ApiError::internal)?;
        if recorded != attempt.to_string() || stored != codes {
            return Err(conflict("chz_order_block"));
        }
        return Ok(Change::default());
    }
    require_receive_attempt(order, attempt)?;
    let remaining = order.quantity - order.received_count;
    let limit = if order.receive_needs_reconciliation {
        remaining
    } else {
        order.receive_quantity.unwrap_or(0).min(remaining)
    };
    if count > limit {
        return Err(conflict("chz_order_count"));
    }
    let own_serials = order
        .serial_numbers
        .iter()
        .map(String::as_str)
        .collect::<HashSet<_>>();
    let cis = codes
        .iter()
        .map(|raw| validate_code(raw, order, &own_serials))
        .collect::<Result<Vec<_>, _>>()?;
    let next_count = order.received_count + count;
    let block_due_at =
        block_report_due_at(conn, id, order, attempt, received_at.as_deref(), now).await?;
    let earliest = earliest_deadline(order.report_due_at.as_deref(), block_due_at.clone());
    sqlx::query(
        "INSERT INTO chz_order_blocks (order_local_id,block_id,attempt_id,first_n,count,report_due_at) VALUES (?,?,?,?,?,?)",
    )
    .bind(id).bind(&block_id).bind(attempt.to_string()).bind(order.received_count + 1).bind(count).bind(block_due_at)
    .execute(&mut *conn).await.map_err(ApiError::internal)?;
    let mut insert = QueryBuilder::<Sqlite>::new(
        "INSERT INTO chz_order_codes (order_local_id,n,block_id,environment,raw,cis) ",
    );
    insert.push_values(
        codes.iter().zip(cis).enumerate(),
        |mut values, (offset, (raw, cis))| {
            values
                .push_bind(id)
                .push_bind(order.received_count + offset as u32 + 1)
                .push_bind(&block_id)
                .push_bind(order.environment.as_str())
                .push_bind(raw)
                .push_bind(cis);
        },
    );
    insert.build().execute(&mut *conn).await.map_err(|error| {
        ApiError::conflict_on_unique_violation(error, "chz_order_codes", "duplicate marking code")
    })?;
    let phase = if next_count == order.quantity {
        "complete"
    } else {
        "submitted"
    };
    sqlx::query(
        "UPDATE chz_orders SET received_count=?,status=?,available_count=NULL,report_due_at=? WHERE id=?",
    )
    .bind(next_count).bind(phase).bind(earliest).bind(id).execute(&mut *conn).await.map_err(ApiError::internal)?;
    if !order.receive_needs_reconciliation {
        finish_receive(conn, id, attempt, "stored").await?;
    }
    Ok(Change::new(
        "saveBlock",
        json!({"orderId":external,"blockId":block,"attemptId":attempt,"count":count}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CodesQuery {
    #[serde(default)]
    after: u32,
    limit: Option<u32>,
}

pub async fn codes(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<CodesQuery>,
) -> Result<Json<CodesPage>, ApiError> {
    context.require_admin()?;
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    let id = id.to_string();
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM chz_orders WHERE id=?)")
        .bind(&id)
        .fetch_one(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
    if !exists {
        return Err(ApiError::not_found("no such code order"));
    }
    let limit = query.limit.unwrap_or(PAGE_SIZE);
    if !(1..=PAGE_SIZE).contains(&limit) {
        return Err(ApiError::validation("limit", "invalid code page size"));
    }
    let mut rows: Vec<(u32, String, String)> = sqlx::query_as(
        "SELECT n,raw,cis FROM chz_order_codes WHERE order_local_id=? AND n>? ORDER BY n LIMIT ?",
    )
    .bind(id)
    .bind(query.after)
    .bind(limit + 1)
    .fetch_all(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    let has_more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    let next_after = if has_more {
        rows.last().map(|row| row.0)
    } else {
        None
    };
    let codes = rows
        .into_iter()
        .map(|(_, raw, cis)| CodesRow { raw, cis })
        .collect();
    Ok(Json(CodesPage { codes, next_after }))
}
