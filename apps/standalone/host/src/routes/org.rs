//! Organization profile: `GET /v1/office/org` (every role) and
//! `PUT /v1/office/org` (administrators, with `expectedRev`).

use axum::extract::State;
use axum::Json;
use markiro_proto::{OrgProfile, OrgProfileInput, OrgProfileUpdate};
use serde_json::json;
use sqlx::SqliteConnection;

use crate::audit::{self, actions, Entry, Outcome};
use crate::auth::OfficeContext;
use crate::db::{begin_write, commit_with_revision, next_revision};
use crate::error::{ApiError, ApiJson};
use crate::server::AppState;
use crate::validate;

type OrgRow = (String, Option<String>, String, String, String, bool, i64);

async fn read_org(conn: &mut SqliteConnection) -> Result<OrgProfile, ApiError> {
    let row: Option<OrgRow> = sqlx::query_as(
        "SELECT name, inn, gln, gs1_prefixes, time_zone, use_lot_numbers, rev FROM org_profile WHERE id = 1",
    )
    .fetch_optional(conn)
    .await
    .map_err(ApiError::internal)?;
    let (name, inn, gln, gs1_prefixes, time_zone, use_lot_numbers, rev) =
        row.ok_or_else(|| ApiError::not_found("the host is not initialized"))?;
    Ok(OrgProfile {
        name,
        inn,
        gln,
        gs1_prefixes: serde_json::from_str(&gs1_prefixes).map_err(ApiError::internal)?,
        time_zone,
        use_lot_numbers,
        rev,
    })
}

pub async fn get_org(
    State(state): State<AppState>,
    _context: OfficeContext,
) -> Result<Json<OrgProfile>, ApiError> {
    let mut conn = state.pool.acquire().await.map_err(ApiError::internal)?;
    read_org(&mut conn).await.map(Json)
}

pub async fn put_org(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiJson(update): ApiJson<OrgProfileUpdate>,
) -> Result<Json<OrgProfile>, ApiError> {
    context.require_admin()?;
    let org = validate::org(
        "",
        &OrgProfileInput {
            name: update.name,
            inn: update.inn,
            gln: update.gln,
            gs1_prefixes: update.gs1_prefixes,
            time_zone: update.time_zone,
        },
    )?;
    let at = state.timestamp();
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let current = read_org(&mut tx).await?;
    if current.rev != update.expected_rev {
        return Err(ApiError::stale_revision(current.rev));
    }
    if current.inn != org.inn {
        let unresolved: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM chz_direct_attempts WHERE participant_inn = ?
               AND status IN ('reserved','sending','unknown'))",
        )
        .bind(&current.inn)
        .fetch_one(&mut *tx)
        .await
        .map_err(ApiError::internal)?;
        if unresolved {
            return Err(ApiError::conflict(
                "chz_direct_pending",
                "reconcile outgoing Chestny Znak documents before changing the organization INN",
            ));
        }
    }
    // The demo prefix's counters are the demo shifts' (spec 2026-10-21): no organization takes
    // that prefix while the demo data is there.
    if validate::issuer_prefix(&org.gln) == crate::demo::DEMO_PREFIX
        && crate::demo::present(&mut tx).await?
    {
        return Err(ApiError::validation(
            "gln",
            "this GLN's prefix is the demo data's; remove the demo data first",
        ));
    }
    let use_lot_numbers = update.use_lot_numbers.unwrap_or(current.use_lot_numbers);
    let Some(details) = audit::update_details(&[
        ("name", json!(current.name), json!(org.name)),
        ("inn", json!(current.inn), json!(org.inn)),
        ("gln", json!(current.gln), json!(org.gln)),
        (
            "gs1Prefixes",
            json!(current.gs1_prefixes),
            json!(org.gs1_prefixes),
        ),
        ("timeZone", json!(current.time_zone), json!(org.time_zone)),
        (
            "useLotNumbers",
            json!(current.use_lot_numbers),
            json!(use_lot_numbers),
        ),
    ]) else {
        // Nothing actually changed: report the profile as-is without bumping
        // the revision, writing a row nobody changed, or auditing a no-op.
        return Ok(Json(current));
    };
    if validate::issuer_prefix(&org.gln) != validate::issuer_prefix(&current.gln) {
        let issued:bool=sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM shifts s WHERE s.status IN ('planned','active') AND s.sscc_pool IS NOT NULL
              AND NOT EXISTS(SELECT 1 FROM counterparty_sscc c WHERE c.counterparty_id=s.counterparty_id)
              AND (s.status='active' OR EXISTS(SELECT 1 FROM sscc_pools p WHERE p.shift_id=s.id)
                   OR EXISTS(SELECT 1 FROM sscc_pool_items i WHERE i.claim_shift=s.id)))")
          .fetch_one(&mut *tx).await.map_err(ApiError::internal)?;
        if issued {
            return Err(ApiError::conflict(
                "sscc_pool",
                "issuer prefix required by a preprinted shift",
            ));
        }
    }
    let rev = next_revision(&mut tx).await.map_err(ApiError::internal)?;
    sqlx::query(
        "UPDATE org_profile SET name = ?, inn = ?, gln = ?, gs1_prefixes = ?, time_zone = ?, use_lot_numbers = ?, rev = ? WHERE id = 1",
    )
    .bind(&org.name)
    .bind(&org.inn)
    .bind(&org.gln)
    .bind(serde_json::to_string(&org.gs1_prefixes).map_err(ApiError::internal)?)
    .bind(&org.time_zone)
    .bind(use_lot_numbers)
    .bind(rev)
    .execute(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    // A new GLN means a new issuer prefix: give it counters at the first
    // serials. Existing counters, including the old prefix's, stay as they are.
    let prefix = validate::issuer_prefix(&org.gln).to_owned();
    let digits = super::sscc::digits(&mut tx).await?;
    super::sscc::ensure_counters(&mut tx, &prefix, digits, rev).await?;
    audit::record(
        &mut tx,
        &at,
        Entry {
            actor: context.actor(),
            action: actions::ORG_UPDATE,
            target_type: Some("org_profile"),
            target_id: Some("1"),
            outcome: Outcome::Ok,
            details,
        },
    )
    .await
    .map_err(ApiError::internal)?;
    let updated = read_org(&mut tx).await?;
    commit_with_revision(tx, &state.revisions, rev)
        .await
        .map_err(ApiError::internal)?;
    // Another INN may no longer be the license's (plan ЛЦ-2, spec §4.9).
    state.license.refresh_after_write(&state).await;
    Ok(Json(updated))
}
