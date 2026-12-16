//! Counterparties (spec §4.3): the customers of contract manufacturing.
//! `GET /v1/office/counterparties` (every role), `POST` and `PUT …/{id}`
//! (administrators, `PUT` with `expectedRev`). A counterparty is archived
//! instead of deleted and is not in the station feed; a change still takes a
//! revision, like every record with a `rev`.

use axum::extract::State;
use axum::Json;
use markiro_proto::{
    CounterpartyCreate, CounterpartyRecord, CounterpartySscc, CounterpartySsccInput,
    CounterpartyUpdate, SsccExtensions,
};
use serde_json::json;
use sqlx::SqliteConnection;

use crate::audit::{self, actions, Entry, Outcome};
use crate::auth::OfficeContext;
use crate::db::{begin_write, commit_with_revision, next_revision};
use crate::error::{ApiError, ApiJson, ApiPath};
use crate::server::AppState;
use crate::validate;

const SELECT: &str = "SELECT c.id,c.name,c.inn,c.gln,c.gs1_prefixes,c.archived,c.rev,
    cs.issuer_prefix,cs.box_extension,cs.pallet_extension,
    EXISTS(SELECT 1 FROM shifts s JOIN products p ON s.product_id=p.id
        WHERE s.counterparty_id=c.id AND s.status IN ('planned','active') AND p.demo=0) AS sscc_locked
    FROM counterparties c LEFT JOIN counterparty_sscc cs ON cs.counterparty_id=c.id";

#[derive(sqlx::FromRow)]
struct CounterpartyRow {
    id: String,
    name: String,
    inn: Option<String>,
    gln: String,
    gs1_prefixes: String,
    issuer_prefix: Option<String>,
    box_extension: Option<u8>,
    pallet_extension: Option<u8>,
    sscc_locked: bool,
    archived: bool,
    rev: i64,
}

fn record(row: CounterpartyRow) -> Result<CounterpartyRecord, ApiError> {
    Ok(CounterpartyRecord {
        sscc: match (row.issuer_prefix, row.box_extension, row.pallet_extension) {
            (Some(issuer_prefix), Some(box_digit), Some(pallet)) => Some(CounterpartySscc {
                issuer_prefix,
                box_digit,
                pallet,
            }),
            (None, None, None) => None,
            _ => {
                return Err(ApiError::internal(
                    "incomplete counterparty SSCC assignment",
                ))
            }
        },
        sscc_locked: row.sscc_locked,
        id: row.id,
        name: row.name,
        inn: row.inn,
        gln: row.gln,
        gs1_prefixes: serde_json::from_str(&row.gs1_prefixes).map_err(ApiError::internal)?,
        archived: row.archived,
        rev: row.rev,
    })
}

async fn read(
    conn: &mut SqliteConnection,
    id: &str,
) -> Result<Option<CounterpartyRecord>, ApiError> {
    let row: Option<CounterpartyRow> =
        sqlx::query_as(sqlx::AssertSqlSafe(format!("{SELECT} WHERE id = ?")))
            .bind(id)
            .fetch_optional(conn)
            .await
            .map_err(ApiError::internal)?;
    row.map(record).transpose()
}

pub async fn list_counterparties(
    State(state): State<AppState>,
    _context: OfficeContext,
) -> Result<Json<Vec<CounterpartyRecord>>, ApiError> {
    let rows: Vec<CounterpartyRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{SELECT} ORDER BY archived, name, id"
    )))
    .fetch_all(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    rows.into_iter()
        .map(record)
        .collect::<Result<Vec<_>, _>>()
        .map(Json)
}

fn assignment(
    input: &CounterpartySsccInput,
    company: &validate::ValidCompany,
) -> Result<CounterpartySscc, ApiError> {
    let prefix = &input.issuer_prefix;
    if prefix != validate::issuer_prefix(&company.gln) && !company.gs1_prefixes.contains(prefix) {
        return Err(ApiError::validation(
            "sscc.issuerPrefix",
            "choose the GLN prefix or a listed GS1 prefix",
        ));
    }
    if input.box_digit > 9 || input.pallet > 9 || input.box_digit == input.pallet {
        return Err(ApiError::validation(
            "sscc.pallet",
            "choose two distinct digits",
        ));
    }
    Ok(CounterpartySscc {
        issuer_prefix: prefix.clone(),
        box_digit: input.box_digit,
        pallet: input.pallet,
    })
}

/// All allocations and both floors use the same transaction as the customer edit.
/// The key is the physical SSCC range, even when two customers share it.
async fn configure(
    conn: &mut SqliteConnection,
    id: &str,
    input: &CounterpartySsccInput,
    rev: i64,
) -> Result<serde_json::Value, ApiError> {
    let prefix = &input.issuer_prefix;
    if prefix == crate::demo::DEMO_PREFIX && crate::demo::present(conn).await? {
        return Err(ApiError::validation(
            "sscc.issuerPrefix",
            "reserved for demo",
        ));
    }
    let digits = SsccExtensions {
        box_digit: input.box_digit,
        pallet: input.pallet,
    };
    super::sscc::check_assignment(conn, prefix, digits, Some(id)).await?;
    let mut changes = json!({});
    for (field, digit, pallet, serial, expected) in [
        (
            "boxNextSerial",
            input.box_digit,
            false,
            input.box_next_serial,
            input.box_rev,
        ),
        (
            "palletNextSerial",
            input.pallet,
            true,
            input.pallet_next_serial,
            input.pallet_rev,
        ),
    ] {
        let before: Option<i64> = sqlx::query_scalar(
            "SELECT rev FROM sscc_counters WHERE issuer_prefix=? AND extension=?",
        )
        .bind(prefix)
        .bind(digit)
        .fetch_optional(&mut *conn)
        .await
        .map_err(ApiError::internal)?;
        super::sscc::ensure_counter(conn, prefix, digit, pallet, rev).await?;
        let Some(next) = serial else { continue };
        let current: i64 = sqlx::query_scalar(
            "SELECT next_serial FROM sscc_counters WHERE issuer_prefix=? AND extension=?",
        )
        .bind(prefix)
        .bind(digit)
        .fetch_one(&mut *conn)
        .await
        .map_err(ApiError::internal)?;
        if next < current as u64 {
            return Err(ApiError::new(
                axum::http::StatusCode::CONFLICT,
                markiro_proto::codes::SSCC_BELOW_FLOOR,
                "an SSCC counter only moves forward",
            )
            .with_details(json!({"field":field,"minSerial":current})));
        }
        if next >= validate::serial_capacity(prefix) {
            return Err(ApiError::validation(
                &format!("sscc.{field}"),
                "serial does not fit the prefix",
            ));
        }
        if before != expected {
            return Err(ApiError::stale_revision(before.unwrap_or(0)));
        }
        if next == current as u64 {
            continue;
        }
        super::sscc::require_unlocked_counter(conn, prefix, digit).await?;
        sqlx::query(
            "UPDATE sscc_counters SET next_serial=?,rev=? WHERE issuer_prefix=? AND extension=?",
        )
        .bind(next as i64)
        .bind(rev)
        .bind(prefix)
        .bind(digit)
        .execute(&mut *conn)
        .await
        .map_err(ApiError::internal)?;
        changes[field] = json!({"from":current,"to":next});
    }
    sqlx::query(
        "INSERT INTO counterparty_sscc (counterparty_id,issuer_prefix,box_extension,pallet_extension)
         VALUES (?,?,?,?) ON CONFLICT(counterparty_id) DO UPDATE SET issuer_prefix=excluded.issuer_prefix,
         box_extension=excluded.box_extension,pallet_extension=excluded.pallet_extension",
    )
        .bind(id).bind(prefix).bind(input.box_digit).bind(input.pallet).execute(conn).await.map_err(ApiError::internal)?;
    Ok(changes)
}

pub async fn create_counterparty(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiJson(create): ApiJson<CounterpartyCreate>,
) -> Result<Json<CounterpartyRecord>, ApiError> {
    context.require_admin()?;
    let company = validate::company(
        "",
        &create.name,
        create.inn.as_deref(),
        &create.gln,
        &create.gs1_prefixes,
    )?;
    let at = state.timestamp();
    let id = uuid::Uuid::new_v4().to_string();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    sqlx::query(
        "INSERT INTO counterparties (id, name, inn, gln, gs1_prefixes, archived, rev) \
         VALUES (?, ?, ?, ?, ?, 0, ?)",
    )
    .bind(&id)
    .bind(&company.name)
    .bind(&company.inn)
    .bind(&company.gln)
    .bind(serde_json::to_string(&company.gs1_prefixes).map_err(ApiError::internal)?)
    .bind(rev)
    .execute(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    let mut details = json!({ "name": company.name, "gln": company.gln });
    if let Some(input) = &create.sscc {
        details["sscc"] = json!(assignment(input, &company)?);
        details["counters"] = configure(&mut tx, &id, input, rev).await?;
    }
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: context.actor(),
            action: actions::COUNTERPARTY_CREATE,
            target_type: Some("counterparty"),
            target_id: Some(&id),
            outcome: Outcome::Ok,
            details,
        },
    )
    .await
    .map_err(ApiError::internal)?;
    let created = read(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::internal("counterparty vanished"))?;
    commit_with_revision(tx, &state.revisions, rev)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(created))
}

pub async fn update_counterparty(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<String>,
    ApiJson(update): ApiJson<CounterpartyUpdate>,
) -> Result<Json<CounterpartyRecord>, ApiError> {
    context.require_admin()?;
    let company = validate::company(
        "",
        &update.name,
        update.inn.as_deref(),
        &update.gln,
        &update.gs1_prefixes,
    )?;
    let at = state.timestamp();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let current = read(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("no such counterparty"))?;
    if current.rev != update.expected_rev {
        return Err(ApiError::stale_revision(current.rev));
    }
    let next = match &update.sscc {
        None => current.sscc.clone(),
        Some(input) => input
            .as_ref()
            .map(|settings| assignment(settings, &company))
            .transpose()?,
    };
    if let Some(settings) = &next {
        if settings.issuer_prefix != validate::issuer_prefix(&company.gln)
            && !company.gs1_prefixes.contains(&settings.issuer_prefix)
        {
            return Err(ApiError::validation(
                "sscc.issuerPrefix",
                "the SSCC prefix must still belong to this counterparty",
            ));
        }
    }
    let input = update.sscc.as_ref().and_then(Option::as_ref);
    let moves =
        input.is_some_and(|s| s.box_next_serial.is_some() || s.pallet_next_serial.is_some());
    let changed = next != current.sscc;
    if (changed || moves) && current.sscc_locked {
        return Err(ApiError::conflict(
            "sscc_extensions_in_use",
            "a customer shift is planned or active",
        ));
    }
    let details = audit::update_details(&[
        ("name", json!(current.name), json!(company.name)),
        ("inn", json!(current.inn), json!(company.inn)),
        ("gln", json!(current.gln), json!(company.gln)),
        (
            "gs1Prefixes",
            json!(current.gs1_prefixes),
            json!(company.gs1_prefixes),
        ),
        ("archived", json!(current.archived), json!(update.archived)),
        ("sscc", json!(current.sscc), json!(next)),
    ]);
    if details.is_none() && !moves {
        // Nothing actually changed: report the record as-is without bumping
        // the revision, writing a row nobody changed, or auditing a no-op.
        return Ok(Json(current));
    }
    let rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    let mut details = details.unwrap_or_else(|| json!({"changed":[]}));
    if changed || moves {
        if let Some(input) = input {
            let changes = configure(&mut tx, &id, input, rev).await?;
            if changes != json!({}) {
                details["counters"] = changes;
                details["assignment"] = json!(next);
            } else if details["changed"] == json!([]) {
                return Ok(Json(current));
            }
        } else {
            sqlx::query("DELETE FROM counterparty_sscc WHERE counterparty_id=?")
                .bind(&id)
                .execute(&mut *tx)
                .await
                .map_err(ApiError::internal)?;
        }
        if changed {
            crate::facts::registry_touch::counterparty_boxes(&mut tx, &id, &at).await?;
        }
    }
    sqlx::query(
        "UPDATE counterparties SET name = ?, inn = ?, gln = ?, gs1_prefixes = ?, archived = ?, \
         rev = ? WHERE id = ?",
    )
    .bind(&company.name)
    .bind(&company.inn)
    .bind(&company.gln)
    .bind(serde_json::to_string(&company.gs1_prefixes).map_err(ApiError::internal)?)
    .bind(update.archived)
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
            action: actions::COUNTERPARTY_UPDATE,
            target_type: Some("counterparty"),
            target_id: Some(&id),
            outcome: Outcome::Ok,
            details,
        },
    )
    .await
    .map_err(ApiError::internal)?;
    let updated = read(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::internal("counterparty vanished"))?;
    commit_with_revision(tx, &state.revisions, rev)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(updated))
}
