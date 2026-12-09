//! СУЗ-Облако API 3.0, §§4.4.1–4.4.6, 4.4.25 and 9.3.2.
use std::{future::Future, time::Duration};

#[cfg(windows)]
use markiro_proto::chz_aggregation::Environment;
use reqwest::{
    header::{HeaderValue, ACCEPT, CONTENT_TYPE},
    Method, RequestBuilder, Response, StatusCode,
};
use serde::{de::DeserializeOwned, Deserialize};
use uuid::Uuid;

const TIMEOUT: Duration = Duration::from_secs(30);
const MAX_RESPONSE: usize = 2 * 1024 * 1024;

pub(super) struct Client {
    http: reqwest::Client,
    suz: String,
    true_api: String,
}

pub(super) struct Session {
    oms_id: Uuid,
    token: HeaderValue,
}

pub(super) enum Submission {
    Accepted(Uuid),
    Rejected(&'static str),
    Unknown,
}

pub(super) enum IssueError {
    Refused(&'static str),
    Unknown,
}

#[derive(Deserialize)]
struct Challenge {
    uuid: Uuid,
    data: String,
}

#[derive(Deserialize)]
struct AuthReply {
    token: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ping {
    oms_id: Uuid,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Created {
    oms_id: Uuid,
    order_id: Uuid,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Buffer {
    pub oms_id: Option<Uuid>,
    pub order_id: Option<Uuid>,
    pub gtin: String,
    pub template_id: u32,
    pub cis_type: Option<String>,
    pub buffer_status: String,
    pub available_codes: i32,
    pub total_codes: i32,
    pub total_passed: i32,
    pub expired_date: Option<Timestamp>,
    pub rejection_reason: Option<String>,
    pub production_order_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum Timestamp {
    Millis(i64),
    Text(String),
}

impl Timestamp {
    pub fn millis(&self) -> Option<i64> {
        match self {
            Self::Millis(value) => Some(*value),
            Self::Text(value) => value.parse().ok(),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Codes {
    oms_id: Uuid,
    pub block_id: Uuid,
    pub codes: Vec<String>,
}

impl Codes {
    fn is_valid(&self, oms_id: Uuid, max: usize) -> bool {
        self.oms_id == oms_id
            && !self.block_id.is_nil()
            && !self.codes.is_empty()
            && self.codes.len() <= max
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Blocks {
    order_id: Uuid,
    oms_id: Uuid,
    gtin: String,
    blocks: Vec<Block>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Block {
    pub block_id: Uuid,
    pub quantity: u32,
    pub block_date_time: Option<i64>,
}

#[cfg(windows)]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    oms_id: Uuid,
    report_id: Uuid,
    report_status: Option<String>,
    error_reason: Option<String>,
}

#[derive(Deserialize)]
struct Refusal {
    success: bool,
}

impl Client {
    #[cfg(windows)]
    pub fn new(environment: Environment) -> Result<Self, &'static str> {
        let suz = match environment {
            Environment::Sandbox => "https://suz.sandbox.crptech.ru",
            Environment::Production => "https://suzgrid.crpt.ru",
        };
        Self::at_origins(suz, environment.origin())
    }

    fn at_origins(suz: &str, true_api: &str) -> Result<Self, &'static str> {
        let http = reqwest::Client::builder()
            .timeout(TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            // The documented GET /codes allocates a block. It is also a write.
            .retry(reqwest::retry::never())
            .build()
            .map_err(|_| "chz_unreachable")?;
        Ok(Self {
            http,
            suz: suz.to_owned(),
            true_api: true_api.to_owned(),
        })
    }

    pub async fn authenticate<F>(
        &self,
        oms_id: Uuid,
        connection: Uuid,
        inn: Option<&str>,
        sign_attached: impl FnOnce(Vec<u8>) -> F,
    ) -> Result<Session, &'static str>
    where
        F: Future<Output = Result<String, &'static str>>,
    {
        #[derive(serde::Serialize)]
        struct SignIn<'a> {
            uuid: Uuid,
            data: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            inn: Option<&'a str>,
        }

        let auth = format!("{}/api/v3/true-api/auth", self.true_api);
        let challenge: Challenge = read(self.http.get(format!("{auth}/key"))).await?;
        if challenge.uuid.is_nil() || challenge.data.is_empty() {
            return Err("chz_invalid_response");
        }
        let signature = sign_attached(challenge.data.into_bytes()).await?;
        let reply: AuthReply = read(
            self.http
                .post(format!("{auth}/simpleSignIn/{connection}"))
                .json(&SignIn {
                    uuid: challenge.uuid,
                    data: &signature,
                    inn,
                }),
        )
        .await?;
        let token = reply
            .token
            .filter(|value| !value.is_empty() && value.len() <= 4096)
            .ok_or("authentication_refused")?;
        let mut token = HeaderValue::from_str(&token).map_err(|_| "chz_invalid_response")?;
        token.set_sensitive(true);
        Ok(Session { oms_id, token })
    }

    fn request(&self, method: Method, path: &str, session: &Session) -> RequestBuilder {
        self.http
            .request(method, format!("{}/api/v3/{path}", self.suz))
            .header(ACCEPT, "application/json")
            .header("clientToken", session.token.clone())
            .query(&[("omsId", session.oms_id)])
    }

    pub async fn ping(&self, session: &Session) -> Result<(), &'static str> {
        let response: Ping = read(self.request(Method::GET, "ping", session)).await?;
        if response.oms_id != session.oms_id {
            return Err("chz_invalid_response");
        }
        Ok(())
    }

    pub async fn submit(
        &self,
        session: &Session,
        body: Vec<u8>,
        mut signature: HeaderValue,
    ) -> Submission {
        signature.set_sensitive(true);
        let Ok(response) = self
            .request(Method::POST, "order", session)
            .header(CONTENT_TYPE, "application/json")
            .header("X-Signature", signature)
            .body(body)
            .send()
            .await
        else {
            return Submission::Unknown;
        };
        match response.status() {
            StatusCode::OK => match bounded_json::<Created>(response).await {
                Ok(created) if created.oms_id == session.oms_id && !created.order_id.is_nil() => {
                    Submission::Accepted(created.order_id)
                }
                _ => Submission::Unknown,
            },
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                Submission::Rejected("authentication_refused")
            }
            StatusCode::TOO_MANY_REQUESTS => Submission::Rejected("chz_rate_limit"),
            StatusCode::BAD_REQUEST | StatusCode::NOT_FOUND | StatusCode::PAYLOAD_TOO_LARGE => {
                if definitely_refused(response).await {
                    Submission::Rejected("chz_order_rejected")
                } else {
                    Submission::Unknown
                }
            }
            _ => Submission::Unknown,
        }
    }

    #[cfg(windows)]
    pub async fn apply(
        &self,
        session: &Session,
        body: Vec<u8>,
        mut signature: HeaderValue,
    ) -> Submission {
        signature.set_sensitive(true);
        let Ok(response) = self
            .request(Method::POST, "utilisation", session)
            .header(CONTENT_TYPE, "application/json")
            .header("X-Signature", signature)
            .body(body)
            .send()
            .await
        else {
            return Submission::Unknown;
        };
        match response.status() {
            StatusCode::OK => match bounded_json::<Report>(response).await {
                Ok(report) if report.oms_id == session.oms_id && !report.report_id.is_nil() => {
                    Submission::Accepted(report.report_id)
                }
                _ => Submission::Unknown,
            },
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                Submission::Rejected("authentication_refused")
            }
            StatusCode::TOO_MANY_REQUESTS => Submission::Rejected("chz_rate_limit"),
            StatusCode::BAD_REQUEST | StatusCode::NOT_FOUND | StatusCode::PAYLOAD_TOO_LARGE => {
                if definitely_refused(response).await {
                    Submission::Rejected("chz_order_rejected")
                } else {
                    Submission::Unknown
                }
            }
            _ => Submission::Unknown,
        }
    }

    #[cfg(windows)]
    pub async fn application_status(
        &self,
        session: &Session,
        report_id: Uuid,
    ) -> Result<(String, Vec<String>), &'static str> {
        let reply: Report = read(
            self.request(Method::GET, "report/info", session)
                .query(&[("reportId", report_id)]),
        )
        .await?;
        if reply.oms_id != session.oms_id || reply.report_id != report_id {
            return Err("chz_invalid_response");
        }
        Ok((
            reply.report_status.ok_or("chz_invalid_response")?,
            reply.error_reason.into_iter().collect(),
        ))
    }

    #[cfg(any(windows, test))]
    pub(crate) async fn verify_application_receipt(
        &self,
        session: &Session,
        report_id: Uuid,
        inn: &str,
        digest: &str,
    ) -> Result<(), &'static str> {
        #[derive(Deserialize)]
        struct Receipts {
            results: Vec<Receipt>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Receipt {
            source_doc_id: Uuid,
            workflow: String,
            details: Participant,
            operations: Vec<Operation>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Participant {
            participant_inn: String,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Operation {
            operation_type: String,
            doc_id: Option<Uuid>,
            doc_hash: Option<String>,
            details: serde_json::Value,
        }
        let receipt: Receipts = read(
            self.request(Method::POST, "receipts/receipt/search", session)
                .json(&serde_json::json!({"filter":{
                    "sourceDocIds":[report_id], "workflowTypes":["REPORT_UTILIZE"]
                }})),
        )
        .await?;
        if receipt.results.iter().any(|receipt| {
            receipt.source_doc_id == report_id
                && receipt.workflow == "REPORT_UTILIZE"
                && receipt.details.participant_inn == inn
                && receipt.operations.iter().any(|op| {
                    op.operation_type == "REPORT_UTILIZE_RECEIVED"
                        && op.doc_id == Some(report_id)
                        && op
                            .doc_hash
                            .as_deref()
                            .is_some_and(|hash| hash.eq_ignore_ascii_case(digest))
                        && op.details["omsId"]
                            .as_str()
                            .and_then(|id| Uuid::parse_str(id).ok())
                            == Some(session.oms_id)
                })
        }) {
            Ok(())
        } else {
            Err("chz_order_remote_mismatch")
        }
    }

    pub async fn status(
        &self,
        session: &Session,
        order_id: Uuid,
        gtin: &str,
    ) -> Result<Buffer, &'static str> {
        let mut buffers: Vec<Buffer> = read(
            self.request(Method::GET, "order/status", session)
                .query(&[("orderId", order_id)])
                .query(&[("gtin", gtin)]),
        )
        .await?;
        let buffer = buffers.pop().ok_or("chz_invalid_response")?;
        if !buffers.is_empty()
            || buffer.gtin != gtin
            || buffer.oms_id.is_some_and(|id| id != session.oms_id)
            || buffer.order_id.is_some_and(|id| id != order_id)
        {
            return Err("chz_invalid_response");
        }
        Ok(buffer)
    }

    pub async fn issue(
        &self,
        session: &Session,
        order_id: Uuid,
        gtin: &str,
        quantity: u32,
    ) -> Result<Codes, IssueError> {
        let response = self
            .request(Method::GET, "codes", session)
            .query(&[("orderId", order_id)])
            .query(&[("gtin", gtin)])
            .query(&[("quantity", quantity)])
            .send()
            .await
            .map_err(|_| IssueError::Unknown)?;
        match response.status() {
            StatusCode::OK => {
                let codes: Codes = bounded_json(response)
                    .await
                    .map_err(|_| IssueError::Unknown)?;
                if codes.is_valid(session.oms_id, quantity as usize) {
                    Ok(codes)
                } else {
                    Err(IssueError::Unknown)
                }
            }
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                Err(IssueError::Refused("authentication_refused"))
            }
            StatusCode::TOO_MANY_REQUESTS => Err(IssueError::Refused("chz_rate_limit")),
            StatusCode::BAD_REQUEST | StatusCode::NOT_FOUND => {
                if definitely_refused(response).await {
                    Err(IssueError::Refused("chz_order_not_ready"))
                } else {
                    Err(IssueError::Unknown)
                }
            }
            _ => Err(IssueError::Unknown),
        }
    }

    pub async fn blocks(
        &self,
        session: &Session,
        order_id: Uuid,
        gtin: &str,
    ) -> Result<Vec<Block>, &'static str> {
        let response: Blocks = read(
            self.request(Method::GET, "order/codes/blocks", session)
                .query(&[("orderId", order_id)])
                .query(&[("gtin", gtin)]),
        )
        .await?;
        if response.oms_id != session.oms_id
            || response.order_id != order_id
            || response.gtin != gtin
        {
            return Err("chz_invalid_response");
        }
        Ok(response.blocks)
    }

    pub async fn repeat(&self, session: &Session, block: &Block) -> Result<Codes, &'static str> {
        let result: Codes = read(
            self.request(Method::GET, "order/codes/retry", session)
                .query(&[("blockId", block.block_id)]),
        )
        .await?;
        if result.block_id != block.block_id
            || !result.is_valid(session.oms_id, block.quantity as usize)
            || result.codes.len() != block.quantity as usize
        {
            return Err("chz_invalid_response");
        }
        Ok(result)
    }
}

/// Returns the remote blocks missing from the local ledger. All known blocks
/// must still be accounted for and the remote counts must match the ledger.
pub(super) fn missing_blocks<'a>(
    blocks: &'a [Block],
    known: &[Uuid],
    received: u32,
    ordered: u32,
    passed: u32,
) -> Result<Vec<&'a Block>, &'static str> {
    use markiro_proto::chz_orders::MAX_BLOCK_CODES;
    use std::collections::HashSet;

    let known: HashSet<_> = known.iter().copied().collect();
    let mut remote = HashSet::new();
    let mut missing = Vec::new();
    let mut known_codes = 0u32;
    let mut missing_codes = 0u32;
    for block in blocks {
        if block.block_id.is_nil()
            || !remote.insert(block.block_id)
            || block.quantity == 0
            || block.quantity > MAX_BLOCK_CODES
        {
            return Err("chz_order_receive_unknown");
        }
        if known.contains(&block.block_id) {
            known_codes += block.quantity;
        } else {
            missing_codes += block.quantity;
            missing.push(block);
        }
        if known_codes > received || missing_codes > ordered.saturating_sub(received) {
            return Err("chz_order_receive_unknown");
        }
    }
    if known_codes != received || !known.is_subset(&remote) || passed != received + missing_codes {
        return Err("chz_order_receive_unknown");
    }
    missing.sort_by_key(|block| block.block_date_time);
    Ok(missing)
}

async fn definitely_refused(response: Response) -> bool {
    bounded_json::<Refusal>(response)
        .await
        .is_ok_and(|reply| !reply.success)
}

async fn read<T: DeserializeOwned>(request: RequestBuilder) -> Result<T, &'static str> {
    let response = request.send().await.map_err(|_| "chz_unreachable")?;
    match response.status() {
        StatusCode::OK => bounded_json(response).await,
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err("authentication_refused"),
        StatusCode::NOT_FOUND => Err("chz_order_not_found"),
        StatusCode::TOO_MANY_REQUESTS => Err("chz_rate_limit"),
        status if status.is_client_error() => Err("chz_request_refused"),
        _ => Err("chz_unreachable"),
    }
}

async fn bounded_json<T: DeserializeOwned>(mut response: Response) -> Result<T, &'static str> {
    if response
        .content_length()
        .is_some_and(|size| size > MAX_RESPONSE as u64)
    {
        return Err("chz_invalid_response");
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "chz_unreachable")? {
        if chunk.len() > MAX_RESPONSE - body.len() {
            return Err("chz_invalid_response");
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| "chz_invalid_response")
}

#[cfg(test)]
mod tests;
