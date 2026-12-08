//! Office output is reserved before crossing into the Windows spooler.
//! Confirmation records physical output as reported by an office user.
use serde::Serialize;

use super::*;

const LIMIT: u32 = 500;
const HISTORY_PAGE: u32 = 50;

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Job {
    id: String,
    #[serde(skip)]
    epoch: String,
    #[serde(skip)]
    device_id: String,
    first: u32,
    quantity: u32,
    template: String,
    queue: Option<String>,
    state: String,
    spooler_id: Option<u32>,
    created_at: String,
    updated_at: String,
    actor: String,
    confirmed_count: u32,
    next_first: Option<u32>,
    next_quantity: Option<u32>,
}

const JOBS: &str = "SELECT candidate.*,
    CASE WHEN next_first IS NOT NULL THEN COALESCE(
        (SELECT min(p.n) FROM chz_order_printed_codes p JOIN chz_order_print_jobs confirmed_job ON confirmed_job.id=p.job_id
          WHERE p.order_local_id=candidate.order_local_id AND p.n>candidate.next_first
            AND p.n<candidate.first+candidate.quantity
            AND (p.job_id=candidate.id OR (candidate.state='confirmed' AND confirmed_job.rowid>candidate.insertion_order))),
        candidate.first+candidate.quantity)-candidate.next_first END next_quantity
  FROM (
    SELECT j.*,
        (SELECT count(*) FROM chz_order_printed_codes p WHERE p.job_id=j.id) confirmed_count,
        (SELECT min(c.n) FROM chz_order_codes c WHERE c.order_local_id=j.order_local_id
            AND c.n>=j.first AND c.n<j.first+j.quantity AND NOT EXISTS (
                 SELECT 1 FROM chz_order_printed_codes p JOIN chz_order_print_jobs confirmed_job ON confirmed_job.id=p.job_id
                   WHERE p.order_local_id=j.order_local_id AND p.n=c.n
                     AND (p.job_id=j.id OR (j.state='confirmed' AND confirmed_job.rowid>j.rowid)))) next_first,
        j.rowid AS insertion_order
      FROM chz_order_print_jobs j
  ) candidate";

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Code {
    n: u32,
    cis: String,
    first_printed_at: Option<String>,
    first_job_id: Option<String>,
    actor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryQuery {
    #[serde(default)]
    offset: u32,
    #[serde(default)]
    job_offset: u32,
    #[serde(default)]
    search: String,
    printed: Option<bool>,
    first: Option<u32>,
    quantity: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    codes: Vec<Code>,
    jobs: Vec<Job>,
    confirmed_count: u32,
    range_confirmed_count: u32,
    first_printed_at: Option<String>,
    more_codes: bool,
    more_jobs: bool,
}

fn bounds(first: u32, quantity: u32) -> Result<u32, ApiError> {
    if first == 0 || !(1..=LIMIT).contains(&quantity) {
        return Err(ApiError::validation("range", "invalid print range"));
    }
    first
        .checked_add(quantity - 1)
        .ok_or_else(|| ApiError::validation("range", "invalid print range"))
}

pub async fn history(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<HistoryQuery>,
) -> Result<Json<History>, ApiError> {
    context.require_admin()?;
    if query.search.len() > 150 {
        return Err(ApiError::validation("search", "search is too long"));
    }
    let id = id.to_string();
    let mut tx = state.pool.begin().await.map_err(ApiError::internal)?;
    row(&mut tx, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("no such code order"))?;
    let (confirmed_count, first_printed_at) = sqlx::query_as(
        "SELECT count(*),min(confirmed_at) FROM chz_order_printed_codes WHERE order_local_id=? AND is_first=1",
    )
    .bind(&id).fetch_one(&mut *tx).await.map_err(ApiError::internal)?;
    let range_confirmed_count = match (query.first, query.quantity) {
        (Some(first), Some(quantity)) => sqlx::query_scalar(
            "SELECT count(*) FROM chz_order_printed_codes WHERE order_local_id=? AND is_first=1 AND n BETWEEN ? AND ?",
        )
        .bind(&id).bind(first).bind(bounds(first, quantity)?)
        .fetch_one(&mut *tx).await.map_err(ApiError::internal)?,
        _ => 0,
    };
    let mut codes: Vec<Code> = sqlx::query_as(
        "SELECT c.n,c.cis,p.confirmed_at first_printed_at,p.job_id first_job_id,p.actor
           FROM chz_order_codes c LEFT JOIN chz_order_printed_codes p
                ON p.is_first=1 AND p.order_local_id=c.order_local_id AND p.n=c.n
          WHERE c.order_local_id=? AND (?='' OR cast(c.n AS TEXT)=? OR instr(c.cis,?)>0)
            AND (? IS NULL OR (p.job_id IS NOT NULL)=?)
          ORDER BY c.n LIMIT ? OFFSET ?",
    )
    .bind(&id)
    .bind(&query.search)
    .bind(&query.search)
    .bind(&query.search)
    .bind(query.printed)
    .bind(query.printed)
    .bind(HISTORY_PAGE + 1)
    .bind(query.offset)
    .fetch_all(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    let mut jobs: Vec<Job> = sqlx::query_as(&format!(
        "{JOBS} WHERE candidate.order_local_id=? ORDER BY candidate.created_at DESC,candidate.insertion_order DESC LIMIT ? OFFSET ?",
    ))
    .bind(&id)
    .bind(HISTORY_PAGE + 1)
    .bind(query.job_offset)
    .fetch_all(&mut *tx)
    .await
    .map_err(ApiError::internal)?;
    let more_codes = codes.len() > HISTORY_PAGE as usize;
    let more_jobs = jobs.len() > HISTORY_PAGE as usize;
    codes.truncate(HISTORY_PAGE as usize);
    jobs.truncate(HISTORY_PAGE as usize);
    Ok(Json(History {
        codes,
        jobs,
        confirmed_count,
        range_confirmed_count,
        first_printed_at,
        more_codes,
        more_jobs,
    }))
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum PrintEvent {
    Begin {
        id: Uuid,
        epoch: String,
        first: u32,
        quantity: u32,
        template: String,
        queue: Option<String>,
    },
    Finish {
        id: Uuid,
        epoch: String,
        state: PrintResult,
        spooler_id: Option<u32>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PrintResult {
    Queued,
    Unknown,
    Failed,
    Saved,
}

impl PrintResult {
    fn state(&self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Unknown => "unknown",
            Self::Failed => "failed",
            Self::Saved => "saved",
        }
    }
}

#[derive(Serialize)]
pub struct TransitionResult {
    allowed: bool,
    job: Job,
}

async fn job(conn: &mut SqliteConnection, order: &str, id: &str) -> Result<Option<Job>, ApiError> {
    sqlx::query_as(&format!(
        "{JOBS} WHERE candidate.order_local_id=? AND candidate.id=?"
    ))
    .bind(order)
    .bind(id)
    .fetch_optional(conn)
    .await
    .map_err(ApiError::internal)
}

async fn audit_print(
    conn: &mut SqliteConnection,
    context: &OfficeContext,
    order: &str,
    at: &str,
    outcome: Outcome,
    details: Value,
) -> Result<(), ApiError> {
    audit::record(
        conn,
        at,
        Entry {
            actor: context.actor(),
            action: actions::CHZ_ORDER_PRINT,
            target_type: Some("chz_order"),
            target_id: Some(order),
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
    ApiPath(order_id): ApiPath<Uuid>,
    ApiJson(event): ApiJson<PrintEvent>,
) -> Result<Json<TransitionResult>, ApiError> {
    context.require_admin()?;
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let site = Site::read(&mut tx).await?;
    let epoch = match &event {
        PrintEvent::Begin { epoch, .. } | PrintEvent::Finish { epoch, .. } => epoch,
    };
    if site.epoch() != *epoch {
        return Err(conflict("chz_order_epoch"));
    }
    site.require_writable(&mut tx).await?;
    let order_id = order_id.to_string();
    let order = row(&mut tx, &order_id)
        .await?
        .ok_or_else(|| ApiError::not_found("no such code order"))?;
    let at = format_timestamp(state.clock.now());
    let (id, allowed) = match event {
        PrintEvent::Begin {
            id,
            epoch,
            first,
            quantity,
            template,
            queue,
        } => {
            let last = bounds(first, quantity)?;
            if id.is_nil()
                || last > order.received_count
                || !matches!(
                    template.as_str(),
                    "product_v1" | "code_v1" | "square20_v1" | "round20_v1"
                )
                || queue.as_ref().is_some_and(|q| {
                    q.trim().is_empty() || q.len() > 1024 || q.chars().any(char::is_control)
                })
            {
                return Err(ApiError::validation("range", "invalid print job"));
            }
            let id = id.to_string();
            if let Some(previous) = job(&mut tx, &order_id, &id).await? {
                if previous.first != first
                    || previous.quantity != quantity
                    || previous.template != template
                    || previous.queue != queue
                    || previous.epoch != epoch
                    || previous.device_id != context.device_id
                {
                    return Err(conflict("chz_print_job"));
                }
                return Ok(Json(TransitionResult {
                    allowed: false,
                    job: previous,
                }));
            }
            if queue.is_some() {
                let pending: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM chz_order_print_jobs
                      WHERE order_local_id=? AND queue IS NOT NULL AND state IN ('preparing','queued','unknown')
                        AND first<=? AND first+quantity-1>=?)",
                )
                .bind(&order_id).bind(last).bind(first).fetch_one(&mut *tx).await.map_err(ApiError::internal)?;
                if pending {
                    return Err(conflict("chz_print_pending"));
                }
            }
            sqlx::query("INSERT INTO chz_order_print_jobs
                  (id,order_local_id,epoch,device_id,first,quantity,template,queue,state,created_at,updated_at,actor)
                   VALUES (?,?,?,?,?,?,?,?,'preparing',?,?,?)")
                .bind(&id).bind(&order_id).bind(&epoch).bind(&context.device_id)
                .bind(first).bind(quantity).bind(&template).bind(&queue)
                .bind(&at).bind(&at).bind(&context.user.name).execute(&mut *tx).await
                .map_err(|error| ApiError::conflict_on_unique_violation(error, "chz_print_job", "print job already exists"))?;
            audit_print(&mut tx, &context, &order_id, &at, Outcome::Ok,
                json!({"event":"begin","jobId":id,"first":first,"quantity":quantity,"template":template,"output":if queue.is_some(){"windows"}else{"pdf"}})
            ).await?;
            (id, true)
        }
        PrintEvent::Finish {
            id,
            epoch,
            state,
            spooler_id,
        } => {
            let id = id.to_string();
            let previous = job(&mut tx, &order_id, &id)
                .await?
                .ok_or_else(|| ApiError::not_found("no such print job"))?;
            if previous.epoch != epoch || previous.device_id != context.device_id {
                return Err(conflict("chz_print_job"));
            }
            let valid = match state {
                PrintResult::Queued => {
                    previous.queue.is_some() && spooler_id.is_some_and(|id| id > 0)
                }
                PrintResult::Unknown => previous.queue.is_some() && spooler_id != Some(0),
                PrintResult::Saved => previous.queue.is_none() && spooler_id.is_none(),
                PrintResult::Failed => spooler_id.is_none(),
            };
            if !valid {
                return Err(ApiError::validation("state", "invalid print receipt"));
            }
            if previous.state == "preparing" {
                sqlx::query(
                    "UPDATE chz_order_print_jobs SET state=?,spooler_id=?,updated_at=? WHERE id=?",
                )
                .bind(state.state())
                .bind(spooler_id)
                .bind(&at)
                .bind(&id)
                .execute(&mut *tx)
                .await
                .map_err(ApiError::internal)?;
                audit_print(&mut tx, &context, &order_id, &at,
                    if matches!(state, PrintResult::Unknown | PrintResult::Failed) { Outcome::Failed } else { Outcome::Ok },
                    json!({"event":state.state(),"jobId":id,"first":previous.first,"quantity":previous.quantity,"spoolerId":spooler_id})
                ).await?;
            } else if previous.state != "confirmed"
                && (previous.state != state.state() || previous.spooler_id != spooler_id)
            {
                return Err(conflict("chz_print_job"));
            }
            (id, false)
        }
    };
    let job = job(&mut tx, &order_id, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("no such print job"))?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(TransitionResult { allowed, job }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Confirm {
    id: Uuid,
    epoch: String,
    first: u32,
    quantity: u32,
}

pub async fn confirm(
    State(state): State<AppState>,
    context: OfficeContext,
    ApiPath(order_id): ApiPath<Uuid>,
    ApiJson(request): ApiJson<Confirm>,
) -> Result<Json<TransitionResult>, ApiError> {
    context.require_admin()?;
    let mut tx = begin_write(&state.pool).await.map_err(ApiError::internal)?;
    context.require_admin_in(&mut tx).await?;
    let site = Site::read(&mut tx).await?;
    if site.epoch() != request.epoch {
        return Err(conflict("chz_order_epoch"));
    }
    site.require_writable(&mut tx).await?;
    let id = request.id.to_string();
    let order_id = order_id.to_string();
    let previous = job(&mut tx, &order_id, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("no such print job"))?;
    if previous.queue.is_none() || previous.state == "failed" {
        return Err(conflict("chz_print_job"));
    }
    let now = state.clock.now();
    // A grant can still be in flight or the driver can still be opening the
    // queue. Give native submission time to settle before manual recovery.
    if previous.epoch == request.epoch
        && matches!(previous.state.as_str(), "preparing" | "unknown")
        && previous.spooler_id.is_none()
        && now - parse_timestamp(&previous.created_at).map_err(ApiError::internal)?
            < time::Duration::seconds(90)
    {
        return Err(conflict("chz_print_in_progress"));
    }
    // Zero confirms that the operator stopped the job and found no printed codes.
    let last = if request.quantity == 0 {
        request.first
    } else {
        bounds(request.first, request.quantity)?
    };
    if request.first < previous.first || last > previous.first + previous.quantity - 1 {
        return Err(ApiError::validation(
            "range",
            "range is outside the print job",
        ));
    }
    let at = format_timestamp(now);
    let inserted = sqlx::query(
        "INSERT INTO chz_order_printed_codes (job_id,order_local_id,n,confirmed_at,actor,is_first)
         SELECT ?,c.order_local_id,c.n,?,?,NOT EXISTS (
            SELECT 1 FROM chz_order_printed_codes p WHERE p.order_local_id=c.order_local_id AND p.n=c.n AND p.is_first=1)
           FROM chz_order_codes c
          WHERE c.order_local_id=? AND c.n BETWEEN ? AND ? AND ?>0
         ON CONFLICT(job_id,n) DO NOTHING",
    )
    .bind(&id).bind(&at).bind(&context.user.name).bind(&order_id).bind(request.first).bind(last).bind(request.quantity)
    .execute(&mut *tx).await.map_err(ApiError::internal)?.rows_affected();
    if inserted > 0 || previous.state != "confirmed" {
        sqlx::query("UPDATE chz_order_print_jobs SET state='confirmed',updated_at=? WHERE id=?")
            .bind(&at)
            .bind(&id)
            .execute(&mut *tx)
            .await
            .map_err(ApiError::internal)?;
        audit_print(&mut tx, &context, &order_id, &at, Outcome::Ok,
            json!({"event":"confirm","jobId":id,"first":request.first,"quantity":request.quantity,"newConfirmations":inserted})).await?;
    }
    let job = job(&mut tx, &order_id, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("no such print job"))?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(TransitionResult {
        allowed: false,
        job,
    }))
}
