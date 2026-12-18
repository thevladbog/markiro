//! Preprinted SSCCs reserve serials at issue, but become packages only on close.
//! A one-serial evidence block ties a claim to the existing offline fact protocol.
use crate::{
    audit::{self, Actor, Entry, Outcome},
    auth::{AuthDevice, OfficeContext},
    db::{begin_write, commit_with_revision, next_revision},
    error::{ApiError, ApiJson, ApiPath},
    server::AppState,
    validate,
};
use axum::{extract::State, http::StatusCode, Json};
use markiro_proto::{DeviceKind, SsccBlock, SsccExtensions, SsccPool};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqliteConnection;
use ApiError as E;
type Db = SqliteConnection;
type Response = Result<Json<Value>, E>;
fn conflict(code: &str) -> E {
    E::new(StatusCode::CONFLICT, code, "SSCC pool conflict")
}
fn mismatch() -> E {
    conflict("sscc_pool_mismatch")
}
fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub(super) fn decode(value: Option<&str>) -> Result<Option<SsccPool>, E> {
    value
        .map(serde_json::from_str)
        .transpose()
        .map_err(E::internal)
}
pub(super) async fn ensure_editable(c: &mut Db, id: &str) -> Result<(), E> {
    let locked: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sscc_pools WHERE shift_id=?1
         UNION ALL SELECT 1 FROM sscc_pool_items WHERE claim_shift=?1)",
    )
    .bind(id)
    .fetch_one(c)
    .await
    .map_err(E::internal)?;
    if locked {
        return Err(E::conflict("sscc_pool", "shift already has labels"));
    }
    Ok(())
}
pub(super) async fn configure(c: &mut Db, id: &str, policy: Option<&SsccPool>) -> Result<(), E> {
    if let Some(p) = policy {
        let (valid, pallets): (bool, bool) = sqlx::query_as(
            "SELECT s.mode='aggregation' AND p.demo=0 AND p.set_items IS NULL,s.pallets_enabled
         FROM shifts s JOIN products p ON s.product_id=p.id WHERE s.id=?",
        )
        .bind(id)
        .fetch_one(&mut *c)
        .await
        .map_err(E::internal)?;
        if !valid
            || !matches!(p.source.as_str(), "general" | "shift")
            || !(if pallets {
                matches!(
                    p.order.as_str(),
                    "PBM" | "PMB" | "BPM" | "BMP" | "MPB" | "MBP"
                )
            } else {
                matches!(p.order.as_str(), "BM" | "MB")
            })
        {
            return Err(E::validation("ssccPool", "invalid mode, source or order"));
        }
    }
    sqlx::query("UPDATE shifts SET sscc_pool=? WHERE id=?")
        .bind(
            policy
                .map(serde_json::to_string)
                .transpose()
                .map_err(E::internal)?,
        )
        .bind(id)
        .execute(c)
        .await
        .map_err(E::internal)?;
    Ok(())
}
struct Owner {
    customer: Option<String>,
    prefix: String,
    digits: SsccExtensions,
}
async fn owner(c: &mut Db, customer: Option<&str>) -> Result<Owner, E> {
    if let Some((prefix, digits)) = super::sscc::customer_issuer(c, customer).await? {
        return Ok(Owner {
            customer: customer.map(String::from),
            prefix,
            digits,
        });
    }
    let prefix: String = sqlx::query_scalar("SELECT substr(gln,1,9) FROM org_profile WHERE id=1")
        .fetch_one(&mut *c)
        .await
        .map_err(E::internal)?;
    Ok(Owner {
        customer: None,
        prefix,
        digits: super::sscc::digits(c).await?,
    })
}
struct Scope {
    owner: Owner,
    pallets: bool,
    dedicated: bool,
}
async fn scope(c: &mut Db, id: &str, device: Option<&str>) -> Result<Scope, E> {
    let (customer, pallets, policy, snapshot): (Option<String>, bool, String, Option<String>) =
        sqlx::query_as(
            "SELECT s.counterparty_id,s.pallets_enabled,s.sscc_pool,s.snapshot FROM shifts s
 WHERE s.id=?1 AND s.sscc_pool IS NOT NULL AND s.status IN ('planned','active') AND
 (?2 IS NULL OR (s.status='active' AND EXISTS (SELECT 1 FROM shift_participants sp
 WHERE sp.shift_id=s.id AND sp.device_id=?2 AND sp.state='active')))",
        )
        .bind(id)
        .bind(device)
        .fetch_optional(&mut *c)
        .await
        .map_err(E::internal)?
        .ok_or_else(mismatch)?;
    let mut issuer = owner(c, customer.as_deref()).await?;
    if let Some(snapshot) = snapshot {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct IssuerSnapshot {
            issuer_prefix: String,
            #[serde(default)]
            sscc_extensions: Option<SsccExtensions>,
        }
        let frozen: IssuerSnapshot = serde_json::from_str(&snapshot).map_err(E::internal)?;
        issuer.prefix = frozen.issuer_prefix;
        issuer.digits = frozen.sscc_extensions.unwrap_or_default();
    }
    Ok(Scope {
        owner: issuer,
        pallets,
        dedicated: decode(Some(&policy))?.ok_or_else(mismatch)?.source == "shift",
    })
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Issue {
    request_id: String,
    shift_id: Option<String>,
    counterparty_id: Option<String>,
    boxes: u32,
    pallets: u32,
    copies: u32,
    // Optimistic guard for a preview shown before confirmation.
    issuer_prefix: Option<String>,
    box_extension: Option<u8>,
    pallet_extension: Option<u8>,
    box_start: Option<i64>,
    pallet_start: Option<i64>,
}
async fn reserve(
    c: &mut Db,
    prefix: &str,
    ext: u8,
    n: u32,
    start: Option<i64>,
    rev: i64,
) -> Result<i64, E> {
    if n == 0 {
        return Ok(0);
    }
    let begin: i64 = sqlx::query_scalar(
        "UPDATE sscc_counters SET next_serial=next_serial+?3,rev=?4
 WHERE issuer_prefix=?1 AND extension=?2 AND next_serial+?3<=?5 RETURNING next_serial-?3",
    )
    .bind(prefix)
    .bind(ext)
    .bind(n)
    .bind(rev)
    .bind(i64::try_from(validate::serial_capacity(prefix)).map_err(E::internal)?)
    .fetch_optional(&mut *c)
    .await
    .map_err(E::internal)?
    .ok_or_else(|| conflict("sscc_exhausted"))?;
    if start.is_some_and(|s| s != begin) {
        return Err(conflict("sscc_pool_stale"));
    }
    Ok(begin)
}
fn sscc(prefix: &str, ext: u8, serial: i64) -> String {
    let width = 16 - prefix.len();
    let mut digits = format!("{ext}{prefix}{serial:0width$}");
    let sum = digits
        .bytes()
        .enumerate()
        .map(|(i, b)| u32::from(b - b'0') * if i % 2 == 0 { 3 } else { 1 })
        .sum::<u32>();
    digits.push_str(&((10 - sum % 10) % 10).to_string());
    digits
}
async fn log(
    c: &mut Db,
    at: &str,
    actor: Actor<'_>,
    action: &str,
    id: &str,
    details: Value,
) -> Result<(), E> {
    audit::record(
        c,
        at,
        Entry {
            actor,
            action,
            target_type: Some("sscc_pool"),
            target_id: Some(id),
            outcome: Outcome::Ok,
            details,
        },
    )
    .await
    .map_err(E::internal)
}
pub async fn issue(
    State(app): State<AppState>,
    ctx: OfficeContext,
    ApiJson(r): ApiJson<Issue>,
) -> Response {
    validate::client_uuid("requestId", &r.request_id)?;
    if r.boxes > 50000
        || r.pallets > 50000
        || r.boxes + r.pallets == 0
        || r.boxes + r.pallets > 50000
        || (if r.pallets == 0 {
            r.copies != 0
        } else {
            !(1..=10).contains(&r.copies)
                || r.boxes % r.pallets != 0
                || r.boxes + r.copies * r.pallets > 100_000
        })
    {
        return Err(E::validation("boxes", "invalid roll dimensions"));
    }
    let payload = serde_json::to_string(&r).map_err(E::internal)?;
    let mut tx = begin_write(&app.pool).await.map_err(E::internal)?;
    ctx.require_shift_planning_in(&mut tx).await?;
    if let Some((id, saved)) = sqlx::query_as::<_, (String, String)>(
        "SELECT id,payload FROM sscc_pools WHERE request_id=?",
    )
    .bind(&r.request_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(E::internal)?
    {
        if payload != saved {
            return Err(E::validation("requestId", "request body changed"));
        }
        return read(&mut tx, &id).await;
    }
    crate::cloud_history::require_ready(&mut tx).await?;
    let o = if let Some(id) = &r.shift_id {
        let s = scope(&mut tx, id, None).await?;
        if !s.dedicated || (!s.pallets && r.pallets > 0) {
            return Err(mismatch());
        }
        s.owner
    } else {
        if let Some(id) = &r.counterparty_id {
            crate::shifts::check_counterparty(&mut tx, id).await?;
        }
        owner(&mut tx, r.counterparty_id.as_deref()).await?
    };
    if (r.counterparty_id.is_some() && r.counterparty_id != o.customer)
        || r.issuer_prefix.as_ref().is_some_and(|p| p != &o.prefix)
        || r.box_extension.is_some_and(|e| e != o.digits.box_digit)
        || r.pallet_extension.is_some_and(|e| e != o.digits.pallet)
    {
        return Err(mismatch());
    }
    if r.pallets > 0 {
        crate::license::seats::require_feature(
            &app,
            &mut tx,
            crate::license::seats::Feature::Pallets,
        )
        .await?;
    }
    let at = app.timestamp();
    let id = uuid();
    let rev = next_revision(&mut tx).await.map_err(E::internal)?;
    let mut b = reserve(
        &mut tx,
        &o.prefix,
        o.digits.box_digit,
        r.boxes,
        r.box_start,
        rev,
    )
    .await?;
    let mut p = reserve(
        &mut tx,
        &o.prefix,
        o.digits.pallet,
        r.pallets,
        r.pallet_start,
        rev,
    )
    .await?;
    sqlx::query(
        "INSERT INTO sscc_pools(id,request_id,payload,created_at,counterparty_id,shift_id,
          issuer_prefix,box_extension,pallet_extension,boxes,pallets,copies,pool_seq)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,(SELECT coalesce(max(pool_seq),0)+1 FROM sscc_pools
   WHERE substr(created_at,1,4)=substr(?,1,4)))",
    )
    .bind(&id)
    .bind(&r.request_id)
    .bind(payload)
    .bind(&at)
    .bind(&o.customer)
    .bind(&r.shift_id)
    .bind(&o.prefix)
    .bind(o.digits.box_digit)
    .bind(o.digits.pallet)
    .bind(r.boxes)
    .bind(r.pallets)
    .bind(r.copies)
    .bind(&at)
    .execute(&mut *tx)
    .await
    .map_err(E::internal)?;
    let step = 1 + r.boxes / r.pallets.max(1);
    let mut pos = 1;
    for i in 0..r.boxes + r.pallets {
        let (kind, ext, serial) = if r.pallets > 0 && i % step == 0 {
            p += 1;
            ("pallet", o.digits.pallet, p - 1)
        } else {
            b += 1;
            ("box", o.digits.box_digit, b - 1)
        };
        sqlx::query(
            "INSERT INTO sscc_pool_items(sscc,pool_id,position,kind,serial,extension,issuer_prefix)
         VALUES(?,?,?,?,?,?,?)",
        )
        .bind(sscc(&o.prefix, ext, serial))
        .bind(&id)
        .bind(pos)
        .bind(kind)
        .bind(serial)
        .bind(ext)
        .bind(&o.prefix)
        .execute(&mut *tx)
        .await
        .map_err(E::internal)?;
        pos += if kind == "pallet" { r.copies } else { 1 };
    }
    let details = json!({
        "shiftId":r.shift_id,"counterpartyId":o.customer,
        "boxes":r.boxes,"pallets":r.pallets,"copies":r.copies,
        "issuerPrefix":o.prefix,"boxExtension":o.digits.box_digit,"palletExtension":o.digits.pallet,
    });
    log(
        &mut tx,
        &at,
        ctx.actor(),
        audit::actions::SSCC_POOL_ISSUE,
        &id,
        details,
    )
    .await?;
    let result = read(&mut tx, &id).await?;
    commit_with_revision(tx, &app.revisions, rev)
        .await
        .map_err(E::internal)?;
    Ok(result)
}
#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Pool {
    unavailable_boxes: u32,
    free_boxes: u32,
    free_pallets: u32,
    used: u32,
    id: String,
    number: String,
    created_at: String,
    shift_id: Option<String>,
    counterparty_id: Option<String>,
    issuer_prefix: String,
    box_extension: u8,
    pallet_extension: u8,
    boxes: u32,
    pallets: u32,
    copies: u32,
    printed: u32,
}
#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    sscc: String,
    position: u32,
    kind: String,
    status: String,
    device_id: Option<String>,
}
// Only a dedicated roll has a product. Read it in the same transaction as
// the roll, without loading the shift's scans or exposing its full snapshot.
async fn shift_label(c: &mut Db, id: &str) -> Result<Value, E> {
    #[derive(sqlx::FromRow)]
    struct Plan {
        number_month_key: String,
        number_seq: i64,
        number_origin: String,
        production_date: String,
        lot_number: Option<String>,
        box_capacity: u32,
        pallet_box_capacity: Option<u32>,
        box_template_id: String,
        pallet_template_id: Option<String>,
        snapshot: Option<String>,
        status: String,
    }
    let plan = sqlx::query_as::<_, Plan>(
        "SELECT number_month_key, number_seq, number_origin, production_date, lot_number,
                box_capacity, pallet_box_capacity, box_template_id, pallet_template_id,
                snapshot, status FROM shifts WHERE id=?",
    )
    .bind(id)
    .fetch_one(&mut *c)
    .await
    .map_err(E::internal)?;
    let origin = plan.number_origin.parse().map_err(E::internal)?;
    let number = crate::shifts::format_number(&plan.number_month_key, plan.number_seq, origin);
    let mut label = json!({
        "number":number, "productionDate":plan.production_date, "lotNumber":plan.lot_number,
        "boxCapacity":plan.box_capacity, "palletBoxCapacity":plan.pallet_box_capacity,
        "boxTemplateId":plan.box_template_id, "palletTemplateId":plan.pallet_template_id,
    });
    if let Some(raw) = plan.snapshot {
        let frozen: markiro_proto::ShiftSnapshot =
            serde_json::from_str(&raw).map_err(E::internal)?;
        label["product"] = json!(frozen.product);
        label["counterpartyName"] = json!(frozen.counterparty_name);
        label["logo"] = json!(frozen.organization.and_then(|org| org.logo));
    } else if plan.status == "planned" {
        let (product, customer): (String, Option<String>) = sqlx::query_as(
            "SELECT json_object('id',p.id,'name',p.name,'printName',p.print_name,
                     'gtin14',p.gtin14,'egaisCode',p.egais_code,
                     'chzProductGroupCode',p.chz_group_code,'shelfLifeDays',p.shelf_life_days),
                    cp.name
             FROM shifts s JOIN products p ON p.id=s.product_id
             LEFT JOIN counterparties cp ON cp.id=s.counterparty_id WHERE s.id=?",
        )
        .bind(id)
        .fetch_one(&mut *c)
        .await
        .map_err(E::internal)?;
        label["product"] = serde_json::from_str(&product).map_err(E::internal)?;
        label["counterpartyName"] = json!(customer);
        label["logo"] = json!(super::org_logo::read_logo(c).await?);
    } else {
        // Never reconstruct a historical shift from today's catalog.
        return Ok(Value::Null);
    }
    Ok(label)
}

async fn read(c: &mut Db, id: &str) -> Response {
    let roll = sqlx::query_as::<_, Pool>("SELECT * FROM sscc_pool_summary WHERE id=?")
        .bind(id)
        .fetch_optional(&mut *c)
        .await
        .map_err(E::internal)?
        .ok_or_else(|| E::not_found("pool"))?;
    let items = sqlx::query_as::<_, Item>(
        "SELECT i.sscc,i.position,i.kind,b.device_id,CASE
 WHEN i.spoiled_at IS NOT NULL THEN 'spoiled' WHEN i.held_at IS NOT NULL THEN 'held' WHEN b.consumed_through IS NOT NULL THEN 'used'
 WHEN b.revoked_at IS NOT NULL THEN 'revoked' WHEN i.assigned THEN 'assigned'
 WHEN i.block_id IS NOT NULL THEN 'claimed'
 ELSE 'free' END AS status FROM sscc_pool_items i
 LEFT JOIN sscc_blocks b ON b.id=i.block_id WHERE i.pool_id=? ORDER BY i.position",
    )
    .bind(id)
    .fetch_all(&mut *c)
    .await
    .map_err(E::internal)?;
    let mut v = json!(roll);
    if let Some(shift_id) = &roll.shift_id {
        v["shiftLabel"] = shift_label(c, shift_id).await?;
    }
    v["items"] = json!(items);
    Ok(Json(v))
}
pub async fn list(State(app): State<AppState>, _ctx: OfficeContext) -> Response {
    let mut tx = app.pool.begin().await.map_err(E::internal)?;
    #[derive(sqlx::FromRow, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Target {
        id: String,
        name: String,
        kind: String,
        line_id: Option<String>,
        line_name: Option<String>,
    }
    let devices = if _ctx.require_shift_planning().is_ok() {
        _ctx.require_shift_planning_in(&mut tx).await?;
        sqlx::query_as::<_, Target>(
            "SELECT d.id,d.name,d.kind,d.line_id,l.name AS line_name FROM devices d
          LEFT JOIN lines l ON l.id=d.line_id
          WHERE d.revoked_at IS NULL AND d.kind IN ('station','handheld')
          ORDER BY d.name,l.name,d.paired_at,d.id",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(E::internal)?
    } else {
        Vec::new()
    };
    let pools = sqlx::query_as::<_, Pool>(
        "SELECT * FROM sscc_pool_summary ORDER BY created_at DESC,pool_seq DESC",
    )
    .fetch_all(&mut *tx)
    .await
    .map_err(E::internal)?;
    Ok(Json(json!({"pools":pools,"devices":devices})))
}
pub async fn detail(
    State(app): State<AppState>,
    _ctx: OfficeContext,
    ApiPath(id): ApiPath<String>,
) -> Response {
    let mut tx = app.pool.begin().await.map_err(E::internal)?;
    read(&mut tx, &id).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Claim {
    shift_id: Option<String>,
    sscc: String,
    kind: String,
    request_id: String,
    #[serde(default, with = "markiro_proto::nullable")]
    expected_counterparty_id: Option<Option<String>>,
}
#[derive(sqlx::FromRow)]
struct Label {
    pool_id: String,
    sscc: String,
    kind: String,
    serial: i64,
    extension: u8,
    issuer_prefix: String,
    shift_id: Option<String>,
    counterparty_id: Option<String>,
    held_at: Option<String>,
    spoiled_at: Option<String>,
    block_id: Option<String>,
    device_id: Option<String>,
    request_id: Option<String>,
    claim_shift: Option<String>,
    consumed_through: Option<i64>,
    revoked_at: Option<String>,
    assigned: bool,
}
const LABEL:&str="SELECT i.*,p.counterparty_id,p.shift_id,b.request_id,b.device_id,b.consumed_through,b.revoked_at
 FROM sscc_pool_items i JOIN sscc_pools p ON i.pool_id=p.id LEFT JOIN sscc_blocks b ON b.id=i.block_id ";
impl Label {
    fn grant(&self, id: &str) -> Result<Value, E> {
        let serial = self.serial.try_into().map_err(E::internal)?;
        Ok(
            json!({"sscc":self.sscc,"kind":self.kind,"counterpartyId":self.counterparty_id,"block":SsccBlock{
 id:id.to_string(),issuer_prefix:self.issuer_prefix.clone(),extension:self.extension,from_serial:serial,to_serial:serial}}),
        )
    }
    async fn bind(
        &self,
        c: &mut Db,
        r: &Claim,
        device: &str,
        at: &str,
        assigned: bool,
    ) -> Result<Value, E> {
        if self.held_at.is_some() {
            return Err(conflict("sscc_pool_held"));
        }
        if self.spoiled_at.is_some() {
            return Err(conflict("sscc_pool_spoiled"));
        }
        if self.kind != r.kind
            || r.expected_counterparty_id
                .as_ref()
                .is_some_and(|id| id != &self.counterparty_id)
        {
            return Err(mismatch());
        }
        if let Some(id) = &self.block_id {
            if self.revoked_at.is_none()
                && self.consumed_through.is_none()
                && self.device_id.as_deref() == Some(device)
                && self.claim_shift == r.shift_id
                && (self.assigned || self.request_id.as_ref() == Some(&r.request_id))
            {
                return self.grant(id);
            }
            return Err(
                conflict("sscc_pool_taken").with_details(json!({"deviceId":self.device_id}))
            );
        }
        if sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM sscc_blocks WHERE device_id=? AND request_id=?)",
        )
        .bind(device)
        .bind(&r.request_id)
        .fetch_one(&mut *c)
        .await
        .map_err(E::internal)?
        {
            return Err(E::validation("requestId", "request body changed"));
        }
        if crate::cloud_history::reserved_sscc(c, &self.sscc).await? {
            return Err(conflict("sscc_pool_taken"));
        }
        let id = uuid();
        sqlx::query(
            "INSERT INTO sscc_blocks (id,issuer_prefix,extension,device_id,
             request_id,from_serial,to_serial,issued_at) VALUES(?1,?2,?3,?4,?5,?6,?6,?7)",
        )
        .bind(&id)
        .bind(&self.issuer_prefix)
        .bind(self.extension)
        .bind(device)
        .bind(&r.request_id)
        .bind(self.serial)
        .bind(at)
        .execute(&mut *c)
        .await
        .map_err(E::internal)?;
        sqlx::query("UPDATE sscc_pool_items SET block_id=?,claim_shift=?,assigned=? WHERE sscc=?")
            .bind(&id)
            .bind(&r.shift_id)
            .bind(assigned)
            .bind(&self.sscc)
            .execute(&mut *c)
            .await
            .map_err(E::internal)?;
        self.grant(&id)
    }
    fn matches(&self, id: Option<&str>, s: &Scope) -> bool {
        let pallet = self.kind == "pallet";
        (!pallet || s.pallets)
            && self.shift_id.as_deref() == id.filter(|_| s.dedicated)
            && self.counterparty_id == s.owner.customer
            && self.issuer_prefix == s.owner.prefix
            && self.extension
                == if pallet {
                    s.owner.digits.pallet
                } else {
                    s.owner.digits.box_digit
                }
    }
}
async fn device_ok(c: &mut Db, d: &AuthDevice) -> Result<(), E> {
    d.require_kinds_in(
        c,
        &[DeviceKind::Station, DeviceKind::Handheld],
        "only a station or a handheld uses labels",
    )
    .await?;
    Ok(())
}
pub async fn claim(
    State(app): State<AppState>,
    d: AuthDevice,
    ApiJson(r): ApiJson<Claim>,
) -> Response {
    validate::client_uuid("requestId", &r.request_id)?;
    let mut tx = begin_write(&app.pool).await.map_err(E::internal)?;
    device_ok(&mut tx, &d).await?;
    crate::cloud_history::require_ready(&mut tx).await?;
    let label = sqlx::query_as::<_, Label>(sqlx::AssertSqlSafe(format!("{LABEL} WHERE i.sscc=?")))
        .bind(&r.sscc)
        .fetch_optional(&mut *tx)
        .await
        .map_err(E::internal)?
        .ok_or_else(mismatch)?;
    let s = if let Some(id) = &r.shift_id {
        scope(&mut tx, id, Some(&d.id)).await?
    } else {
        if r.kind != "pallet" {
            return Err(mismatch());
        }
        crate::license::seats::require_feature(
            &app,
            &mut tx,
            crate::license::seats::Feature::Pallets,
        )
        .await?;
        Scope {
            owner: owner(&mut tx, label.counterparty_id.as_deref()).await?,
            pallets: true,
            dedicated: false,
        }
    };
    if !label.matches(r.shift_id.as_deref(), &s) {
        return Err(mismatch());
    }
    let at = app.timestamp();
    let grant = label.bind(&mut tx, &r, &d.id, &at, false).await?;
    if label.block_id.is_none() {
        log(
            &mut tx,
            &at,
            Actor::Device(&d.id),
            audit::actions::SSCC_POOL_CLAIM,
            &label.pool_id,
            json!({"shiftId":r.shift_id,"sscc":r.sscc,"kind":r.kind}),
        )
        .await?;
    }
    tx.commit().await.map_err(E::internal)?;
    Ok(Json(grant))
}
pub async fn stock(
    State(app): State<AppState>,
    d: AuthDevice,
    ApiPath(id): ApiPath<String>,
) -> Response {
    let mut tx = app.pool.begin().await.map_err(E::internal)?;
    device_ok(&mut tx, &d).await?;
    crate::cloud_history::require_ready(&mut tx).await?;
    let shift = (id != "warehouse").then_some(id.as_str());
    let s = if let Some(id) = shift {
        Some(scope(&mut tx, id, Some(&d.id)).await?)
    } else {
        None
    };
    let pool_shift = shift.filter(|_| s.as_ref().is_some_and(|s| s.dedicated));
    let (boxes, pallets): (i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER(WHERE i.kind='box'),count(*) FILTER(WHERE i.kind='pallet')
 FROM sscc_pool_items i JOIN sscc_pools p ON i.pool_id=p.id
 WHERE p.shift_id IS ?1 AND i.held_at IS NULL AND i.spoiled_at IS NULL AND i.block_id IS NULL AND
 ((?2 IS NULL AND i.kind='pallet' AND (
   (p.counterparty_id IS NULL AND EXISTS (SELECT 1 FROM org_profile o
     WHERE o.id=1 AND substr(o.gln,1,9)=i.issuer_prefix AND o.pallet_extension=i.extension))
   OR EXISTS(SELECT 1 FROM counterparty_sscc c WHERE c.counterparty_id=p.counterparty_id
     AND c.issuer_prefix=i.issuer_prefix AND c.pallet_extension=i.extension)))
 OR (p.counterparty_id IS ?3 AND i.issuer_prefix=?2 AND
 ((i.kind='box' AND i.extension=?4) OR (i.kind='pallet' AND i.extension=?5))))",
    )
    .bind(pool_shift)
    .bind(s.as_ref().map(|x| &x.owner.prefix))
    .bind(s.as_ref().and_then(|x| x.owner.customer.as_ref()))
    .bind(s.as_ref().map(|x| x.owner.digits.box_digit))
    .bind(
        s.as_ref()
            .filter(|x| x.pallets)
            .map(|x| x.owner.digits.pallet),
    )
    .fetch_one(&mut *tx)
    .await
    .map_err(E::internal)?;
    let labels = sqlx::query_as::<_, Label>(sqlx::AssertSqlSafe(format!(
        "{LABEL} WHERE i.claim_shift IS ? AND i.assigned AND b.device_id=?
         AND b.revoked_at IS NULL AND b.consumed_through IS NULL"
    )))
    .bind(shift)
    .bind(&d.id)
    .fetch_all(&mut *tx)
    .await
    .map_err(E::internal)?;
    let mut assigned = Vec::new();
    let (mut boxes, mut pallets) = (boxes, pallets);
    for label in labels {
        if s.as_ref().is_some_and(|s| !label.matches(shift, s)) {
            continue;
        }
        if shift.is_none() {
            let current = owner(&mut tx, label.counterparty_id.as_deref()).await?;
            if !label.matches(
                None,
                &Scope {
                    owner: current,
                    pallets: true,
                    dedicated: false,
                },
            ) {
                continue;
            }
        }
        assigned.push(label.grant(label.block_id.as_deref().ok_or_else(mismatch)?)?);
        if label.kind == "box" {
            boxes += 1
        } else {
            pallets += 1
        }
    }
    Ok(Json(
        json!({"boxes":boxes,"pallets":pallets,"assigned":assigned}),
    ))
}
#[derive(Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    Printed {
        position: u32,
    },
    Spoil {
        sscc: String,
    },
    Verify {
        sscc: String,
    },
    Reprint {
        sscc: String,
    },
    Assign {
        device_id: String,
        shift_id: Option<String>,
        from: u32,
        to: u32,
    },
}
pub async fn action(
    State(app): State<AppState>,
    ctx: OfficeContext,
    ApiPath(id): ApiPath<String>,
    ApiJson(a): ApiJson<Action>,
) -> Response {
    let mut tx = begin_write(&app.pool).await.map_err(E::internal)?;
    ctx.require_shift_planning_in(&mut tx).await?;
    let at = app.timestamp();
    let pool = sqlx::query_as::<_, Pool>("SELECT * FROM sscc_pool_summary WHERE id=?")
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(E::internal)?
        .ok_or_else(|| E::not_found("pool"))?;
    let size = pool.boxes + pool.copies * pool.pallets;
    match &a {
        Action::Printed { position } => {
            if *position > size || *position < pool.printed {
                return Err(mismatch());
            }
            sqlx::query("UPDATE sscc_pools SET printed=? WHERE id=?")
                .bind(*position)
                .bind(&id)
                .execute(&mut *tx)
                .await
                .map_err(E::internal)?;
        }
        Action::Spoil { sscc } => {
            let updated = sqlx::query(
                "UPDATE sscc_pool_items SET spoiled_at=coalesce(spoiled_at,?)
                 WHERE pool_id=? AND sscc=? AND block_id IS NULL",
            )
            .bind(&at)
            .bind(&id)
            .bind(sscc)
            .execute(&mut *tx)
            .await
            .map_err(E::internal)?;
            if updated.rows_affected() != 1 {
                return Err(conflict("sscc_pool_taken"));
            }
        }
        Action::Verify { sscc } => {
            crate::cloud_history::require_ready(&mut tx).await?;
            let result = sqlx::query(
                "UPDATE sscc_pool_items SET held_at=NULL WHERE pool_id=? AND sscc=?
                 AND block_id IS NULL AND held_at IS NOT NULL AND spoiled_at IS NULL",
            )
            .bind(&id)
            .bind(sscc)
            .execute(&mut *tx)
            .await
            .map_err(E::internal)?;
            if result.rows_affected() != 1 {
                return Err(mismatch());
            }
        }
        Action::Reprint { sscc } => {
            let printable:bool=sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM sscc_pool_items i LEFT JOIN sscc_blocks b ON b.id=i.block_id
                 WHERE i.pool_id=? AND i.sscc=? AND i.held_at IS NULL AND i.spoiled_at IS NULL AND b.revoked_at IS NULL)")
        .bind(&id)
        .bind(sscc).fetch_one(&mut *tx).await.map_err(E::internal)?;
            if !printable {
                return Err(mismatch());
            }
        }
        Action::Assign {
            device_id,
            shift_id,
            from,
            to,
        } => {
            if *from == 0 || from > to || *to > size {
                return Err(mismatch());
            }
            crate::cloud_history::require_ready(&mut tx).await?;
            assign(
                &app,
                &mut tx,
                &pool,
                device_id,
                shift_id.as_deref(),
                *from..=*to,
                &at,
            )
            .await?;
        }
    }
    log(
        &mut tx,
        &at,
        ctx.actor(),
        audit::actions::SSCC_POOL_UPDATE,
        &id,
        json!(a),
    )
    .await?;
    let result = read(&mut tx, &id).await?;
    tx.commit().await.map_err(E::internal)?;
    Ok(result)
}

/// A position denotes a physical label. A range intersecting either copy
/// assigns the single underlying SSCC. All labels move in one transaction.
async fn assign(
    app: &AppState,
    c: &mut Db,
    pool: &Pool,
    device: &str,
    shift: Option<&str>,
    positions: std::ops::RangeInclusive<u32>,
    at: &str,
) -> Result<(), E> {
    let valid: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM devices d
         WHERE d.id=?1 AND d.revoked_at IS NULL AND d.kind IN ('station','handheld')
           AND (?2 IS NULL OR d.line_id=(SELECT line_id FROM shifts WHERE id=?2)))",
    )
    .bind(device)
    .bind(shift)
    .fetch_one(&mut *c)
    .await
    .map_err(E::internal)?;
    if !valid {
        return Err(mismatch());
    }
    let s = if let Some(id) = shift {
        scope(c, id, None).await?
    } else {
        Scope {
            owner: owner(c, pool.counterparty_id.as_deref()).await?,
            pallets: true,
            dedicated: false,
        }
    };
    let labels = sqlx::query_as::<_, Label>(sqlx::AssertSqlSafe(format!(
        "{LABEL} WHERE i.pool_id=? AND i.position<=?
        AND i.position+CASE WHEN i.kind='pallet' THEN p.copies ELSE 1 END>?"
    )))
    .bind(&pool.id)
    .bind(*positions.end())
    .bind(*positions.start())
    .fetch_all(&mut *c)
    .await
    .map_err(E::internal)?;
    if labels.iter().any(|label| label.kind == "pallet") {
        crate::license::seats::require_feature(app, c, crate::license::seats::Feature::Pallets)
            .await?;
    }
    for label in labels {
        if (shift.is_none() && label.kind != "pallet") || !label.matches(shift, &s) {
            return Err(mismatch());
        }
        let request = Claim {
            sscc: label.sscc.clone(),
            kind: label.kind.clone(),
            shift_id: shift.map(str::to_owned),
            request_id: uuid(),
            expected_counterparty_id: None,
        };
        label.bind(c, &request, device, at, true).await?;
    }
    Ok(())
}
