pub(crate) mod catalog_import;

use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use markiro_proto::chz_aggregation::valid_document_id;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[cfg(windows)]
use {
    markiro_proto::chz_aggregation::Environment,
    signer_core::{
        contracts::TokenFormat, signer_capi::CapiSigner, trueapi::TrueApiToken, SignerError,
    },
};

const TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) struct ChzClient {
    http: reqwest::Client,
    origin: String,
}

pub(crate) enum Submission {
    Sent(String),
    Rejected {
        status: u16,
        message: Option<String>,
    },
    Unknown,
}

#[derive(Serialize)]
struct DocumentRequest<'a> {
    document_format: &'static str,
    product_document: String,
    #[serde(rename = "type")]
    kind: &'static str,
    signature: &'a str,
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct CatalogCard {
    #[serde(rename(deserialize = "good_status"))]
    pub(crate) status: String,
    #[serde(
        default,
        deserialize_with = "optional_errors",
        rename(deserialize = "good_detailed_status", serialize = "detailedStatuses")
    )]
    pub(crate) detailed_statuses: Vec<String>,
    #[serde(rename(deserialize = "good_mark_flag", serialize = "canIssue"))]
    pub(crate) can_issue: Option<bool>,
    #[serde(rename(deserialize = "good_turn_flag", serialize = "canIntroduce"))]
    pub(crate) can_introduce: Option<bool>,
    #[serde(rename(deserialize = "good_name", serialize = "name"))]
    name: Option<String>,
    #[serde(default, skip_serializing, rename(deserialize = "identified_by"))]
    identifiers: Vec<CatalogIdentifier>,
}

#[derive(Debug, Deserialize)]
struct CatalogIdentifier {
    value: String,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Deserialize)]
struct CatalogResponse {
    #[serde(default)]
    result: Vec<CatalogCard>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RemoteDocument {
    pub number: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub status: String,
    pub sender_inn: String,
    pub body: Option<Value>,
    #[serde(default, deserialize_with = "optional_errors")]
    pub errors: Vec<String>,
}

fn optional_errors<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Vec<String>, D::Error> {
    Ok(Option::<Vec<String>>::deserialize(input)?.unwrap_or_default())
}

impl ChzClient {
    #[cfg(windows)]
    pub fn new(environment: Environment) -> Result<Self, reqwest::Error> {
        Self::at_origin(environment.origin())
    }

    fn at_origin(origin: &str) -> Result<Self, reqwest::Error> {
        let http = reqwest::Client::builder()
            .timeout(TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()?;
        Ok(Self {
            http,
            origin: origin.to_owned(),
        })
    }

    #[cfg(windows)]
    pub async fn authenticate(
        &self,
        inn: &str,
        use_power_of_attorney: bool,
        thumbprint: &str,
    ) -> Result<TrueApiToken, SignerError> {
        self.authenticate_for_check(inn, use_power_of_attorney, thumbprint, false)
            .await
    }

    #[cfg(windows)]
    pub async fn authenticate_for_check(
        &self,
        inn: &str,
        use_power_of_attorney: bool,
        thumbprint: &str,
        silent: bool,
    ) -> Result<TrueApiToken, SignerError> {
        let base = format!("{}/api/v3/true-api", self.origin);
        let signer = if silent {
            CapiSigner::silent()
        } else {
            CapiSigner::new()
        };
        signer_core::trueapi::obtain_token(
            &self.http,
            &base,
            use_power_of_attorney.then_some(inn),
            TokenFormat::Uuid,
            thumbprint,
            &signer,
        )
        .await
    }

    pub async fn catalog(
        &self,
        token: &str,
        gtin: &str,
    ) -> Result<Option<CatalogCard>, &'static str> {
        if let Some(card) = self.catalog_card(token, gtin, "feed-product").await? {
            return Ok(Some(card));
        }
        self.catalog_card(token, gtin, "product").await
    }

    async fn catalog_card(
        &self,
        token: &str,
        gtin: &str,
        method: &str,
    ) -> Result<Option<CatalogCard>, &'static str> {
        let response = self
            .http
            .get(format!("{}/api/v3/true-api/nk/{method}", self.origin))
            .bearer_auth(token)
            .query(&[("gtin", gtin)])
            .send()
            .await
            .map_err(|_| "chz_unreachable")?;
        match response.status().as_u16() {
            200 => (),
            401 | 403 | 424 => return Err("authentication_refused"),
            404 => return Ok(None),
            429 => return Err("chz_rate_limit"),
            _ => return Err("chz_unreachable"),
        }
        let reply: CatalogResponse = response.json().await.map_err(|_| "chz_invalid_response")?;
        if reply.result.is_empty() {
            return Ok(None);
        }
        reply
            .result
            .into_iter()
            .find(|row| {
                row.identifiers.iter().any(|id| {
                    id.kind == "gtin"
                        && matches!(id.value.len(), 8 | 12 | 13 | 14)
                        && id.value.trim_start_matches('0') == gtin.trim_start_matches('0')
                })
            })
            .map(Some)
            .ok_or("chz_invalid_response")
    }

    pub async fn document_list(
        &self,
        token: &str,
        group: &str,
        inn: &str,
        direction: markiro_proto::chz_remote_documents::Direction,
        cursor: Option<(&str, &str)>,
    ) -> Result<markiro_proto::chz_remote_documents::RemoteDocumentPage, &'static str> {
        let mut req = self
            .http
            .get(format!("{}/api/v4/true-api/doc/list", self.origin))
            .bearer_auth(token)
            .query(&[
                ("pg", group),
                (direction.participant_parameter(), inn),
                ("limit", "50"),
                ("order", "DESC"),
            ]);
        if let Some((id, date)) = cursor {
            req = req.query(&[
                ("did", id),
                ("orderedColumnValue", date),
                ("pageDir", "NEXT"),
            ]);
        }
        let response = req.send().await.map_err(|_| "chz_unreachable")?;
        match response.status().as_u16() {
            200 => (),
            401 | 403 => return Err("authentication_refused"),
            429 => return Err("chz_rate_limit"),
            _ => return Err("chz_unreachable"),
        }
        response.json().await.map_err(|_| "chz_invalid_response")
    }

    pub async fn pack_contents(
        &self,
        token: &str,
        cis: &str,
    ) -> Result<Option<Vec<String>>, &'static str> {
        let response = self
            .http
            .post(format!(
                "{}/api/v3/true-api/cises/aggregated/list",
                self.origin
            ))
            .bearer_auth(token)
            .json(&[cis])
            .send()
            .await
            .map_err(|_| "chz_unreachable")?;
        match response.status().as_u16() {
            200 => (),
            401 | 403 => return Err("authentication_refused"),
            429 => return Err("chz_rate_limit"),
            _ => return Err("chz_unreachable"),
        }
        let reply: Value = response.json().await.map_err(|_| "chz_invalid_response")?;
        let mut reply = match reply {
            Value::Object(reply) => reply,
            Value::Array(children) if children.is_empty() => return Ok(Some(Vec::new())),
            _ => return Err("chz_invalid_response"),
        };
        match reply.remove(cis) {
            Some(Value::Object(children)) => {
                Ok(Some(children.into_iter().map(|(code, _)| code).collect()))
            }
            Some(Value::Array(empty)) if empty.is_empty() => Ok(Some(Vec::new())),
            Some(_) => Err("chz_invalid_response"),
            None if reply.is_empty() => Ok(None),
            None => Err("chz_invalid_response"),
        }
    }

    pub async fn production_codes_ready(
        &self,
        token: &str,
        source: &markiro_proto::chz_direct::Source,
        status: &str,
    ) -> Result<(), &'static str> {
        for batch in source.codes.chunks(100) {
            let codes: Vec<_> = batch.iter().map(|code| &code.cis).collect();
            let response = self
                .http
                .post(format!("{}/api/v3/true-api/cises/info", self.origin))
                .bearer_auth(token)
                .query(&[("pg", &source.group)])
                .json(&codes)
                .send()
                .await
                .map_err(|_| "chz_unreachable")?;
            match response.status().as_u16() {
                200 => (),
                401 | 403 => return Err("authentication_refused"),
                404 => return Err("chz_source_codes_not_ready"),
                429 => return Err("chz_rate_limit"),
                _ => return Err("chz_unreachable"),
            }
            let rows: CodeResponses = response.json().await.map_err(|_| "chz_invalid_response")?;
            let rows = match rows {
                CodeResponses::List(rows) => rows,
                CodeResponses::One(row) => vec![row],
            };
            // The final check gates a signed write. A second result for the
            // same CIS (even an error) cannot be masked by a positive one.
            if rows.len() != batch.len() {
                return Err("chz_source_codes_not_ready");
            }
            let mut matching = std::collections::BTreeSet::new();
            for row in rows {
                if row.error_number() == Some(504)
                    && row
                        .cis_info
                        .as_ref()
                        .and_then(CodeInfo::correlation_cis)
                        .is_some_and(|cis| codes.iter().any(|requested| requested.as_str() == cis))
                {
                    return Err("chz_unreachable");
                }
                if row.error_code.is_some() && row.error_number() != Some(0) {
                    continue;
                }
                let Some(info) = row.cis_info else { continue };
                if info.status.as_deref() == Some(status)
                    && info.owner_inn.as_deref() == Some(source.inn.as_str())
                    && info.emission_type.as_deref() == Some("LOCAL")
                    && info.parent.as_deref().is_none_or(str::is_empty)
                    && info
                        .status_ex
                        .as_deref()
                        .is_none_or(|value| matches!(value, "" | "EMPTY"))
                {
                    if let Some(cis) = info.correlation_cis() {
                        matching.insert(cis.to_owned());
                    }
                }
            }
            if matching.len() != batch.len()
                || codes.iter().any(|cis| !matching.contains(cis.as_str()))
            {
                return Err("chz_source_codes_not_ready");
            }
        }
        Ok(())
    }

    pub async fn inspect_codes(
        &self,
        token: &str,
        group: &str,
        batch: &[markiro_proto::chz_code_checks::Code],
    ) -> Result<Vec<markiro_proto::chz_code_checks::Observation>, &'static str> {
        let payload = batch.iter().map(|code| &code.cis).collect::<Vec<_>>();
        let response = self
            .http
            .post(format!("{}/api/v3/true-api/cises/info", self.origin))
            .bearer_auth(token)
            .query(&[("pg", group)])
            .json(&payload)
            .send()
            .await
            .map_err(|_| "chz_unreachable")?;
        let status = response.status().as_u16();
        match status {
            200 | 404 => (),
            401 | 403 => return Err("authentication_refused"),
            429 => return Err("chz_rate_limit"),
            _ => return Err("chz_unreachable"),
        }
        let rows: CodeResponses = response.json().await.map_err(|_| "chz_invalid_response")?;
        let (rows, single) = match rows {
            CodeResponses::List(rows) => (rows, false),
            CodeResponses::One(row) => (vec![row], true),
        };
        // A 404 for an unknown CI has a structured result with the requested
        // CI. A generic HTTP 404 says nothing about an individual code.
        if status == 404
            && !rows.iter().any(|row| {
                row.error_number() == Some(404)
                    && row
                        .cis_info
                        .as_ref()
                        .and_then(CodeInfo::correlation_cis)
                        .is_some_and(|cis| batch.iter().any(|code| code.cis == cis))
            })
        {
            return Err("chz_invalid_response");
        }
        observations(batch, rows, single)
    }

    pub async fn submit(&self, token: &str, pg: &str, bytes: &[u8], signature: &str) -> Submission {
        self.submit_kind(token, pg, "AGGREGATION_DOCUMENT", bytes, signature)
            .await
    }

    pub async fn submit_kind(
        &self,
        token: &str,
        pg: &str,
        kind: &'static str,
        bytes: &[u8],
        signature: &str,
    ) -> Submission {
        let Ok(response) = self
            .http
            .post(format!(
                "{}/api/v3/true-api/lk/documents/create",
                self.origin
            ))
            .bearer_auth(token)
            .query(&[("pg", pg)])
            .json(&DocumentRequest {
                document_format: "MANUAL",
                product_document: STANDARD.encode(bytes),
                kind,
                signature,
            })
            .send()
            .await
        else {
            return Submission::Unknown;
        };
        match response.status().as_u16() {
            200 | 201 => {
                let Ok(text) = response.text().await else {
                    return Submission::Unknown;
                };
                let wire = text.trim();
                let id = serde_json::from_str::<String>(wire).unwrap_or_else(|_| wire.to_owned());
                if valid_document_id(&id) {
                    Submission::Sent(id)
                } else {
                    Submission::Unknown
                }
            }
            status @ (400 | 401 | 403 | 413 | 422 | 429) => {
                let message = response.json::<Value>().await.ok().and_then(|body| {
                    body.get("error_message")?
                        .as_str()
                        .map(|message| message.chars().take(500).collect())
                });
                Submission::Rejected { status, message }
            }
            _ => Submission::Unknown,
        }
    }

    pub async fn document(
        &self,
        token: &str,
        pg: &str,
        document_id: &str,
        body: bool,
    ) -> Result<RemoteDocument, &'static str> {
        if !valid_document_id(document_id) {
            return Err("invalid_document_id");
        }
        let response = self
            .http
            .get(format!(
                "{}/api/v4/true-api/doc/{document_id}/info",
                self.origin
            ))
            .bearer_auth(token)
            .query(&[("pg", pg), ("body", if body { "true" } else { "false" })])
            .send()
            .await
            .map_err(|_| "chz_unreachable")?;
        match response.status().as_u16() {
            200 => (),
            401 | 403 => return Err("authentication_refused"),
            404 => return Err("document_not_found"),
            429 => return Err("chz_rate_limit"),
            _ => return Err("chz_unreachable"),
        }
        let documents: Vec<RemoteDocument> =
            response.json().await.map_err(|_| "chz_invalid_response")?;
        let mut document = documents
            .into_iter()
            .find(|doc| doc.number == document_id)
            .ok_or("document_not_found")?;
        document.errors.truncate(10);
        for error in &mut document.errors {
            *error = error.chars().take(500).collect();
        }
        Ok(document)
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum CodeResponses {
    List(Vec<CodeResponse>),
    One(CodeResponse),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CodeResponse {
    cis_info: Option<CodeInfo>,
    error_code: Option<Value>,
}

impl CodeResponse {
    fn error_number(&self) -> Option<i64> {
        self.error_code
            .as_ref()
            .and_then(|code| code.as_i64().or_else(|| code.as_str()?.parse().ok()))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CodeInfo {
    requested_cis: Option<String>,
    cis: Option<String>,
    status: Option<String>,
    expiration_date: Option<String>,
    owner_inn: Option<String>,
    emission_type: Option<String>,
    parent: Option<String>,
    status_ex: Option<String>,
    expirations: Option<Vec<StorageExpiration>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StorageExpiration {
    expiration_storage_date: Option<String>,
}

impl CodeInfo {
    fn correlation_cis(&self) -> Option<&str> {
        self.requested_cis.as_deref().or(self.cis.as_deref())
    }

    fn expiration(self) -> Option<String> {
        self.expiration_date.or_else(|| {
            let entries = self.expirations?;
            let first = entries.first()?.expiration_storage_date.as_ref()?;
            // Different storage conditions cannot be inferred from a scan.
            entries
                .iter()
                .all(|entry| entry.expiration_storage_date.as_ref() == Some(first))
                .then(|| first.clone())
        })
    }
}

fn observations(
    requested: &[markiro_proto::chz_code_checks::Code],
    rows: Vec<CodeResponse>,
    single: bool,
) -> Result<Vec<markiro_proto::chz_code_checks::Observation>, &'static str> {
    use markiro_proto::chz_code_checks::Observation;
    use std::collections::HashMap;
    let mut by_cis: HashMap<String, Option<(CodeInfo, bool)>> = HashMap::new();
    for row in rows {
        let number = row.error_number();
        if matches!(number, Some(401 | 403)) {
            return Err("authentication_refused");
        }
        if number == Some(429) {
            return Err("chz_rate_limit");
        }
        let Some(info) = row.cis_info else {
            continue;
        };
        let Some(cis) = info.correlation_cis().map(str::to_owned) else {
            continue;
        };
        let found = match row.error_code {
            None => Some((info, false)),
            Some(_) if number == Some(404) => Some((info, true)),
            _ => None,
        };
        by_cis
            .entry(cis)
            .and_modify(|previous| *previous = None)
            .or_insert(found);
    }
    // An object envelope can deserialize without containing a code result.
    // Arrays can legitimately omit entries from a larger request.
    if single && !requested.iter().any(|code| by_cis.contains_key(&code.cis)) {
        return Err("chz_invalid_response");
    }
    Ok(requested
        .iter()
        .map(|code| {
            let outcome = by_cis.remove(&code.cis).flatten();
            let (status, expires_at, not_found) = outcome
                .map(|(mut info, not_found)| (info.status.take(), info.expiration(), not_found))
                .unwrap_or_default();
            Observation {
                hash: code.hash.clone(),
                status,
                expires_at,
                not_found,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use wiremock::{
        matchers::{body_json, header, method, path, query_param},
        Mock, MockServer, ResponseTemplate,
    };

    use super::*;

    const REQUESTED_CIS: &str = "010460068200001321test";

    async fn inspect_single_code(
        status: u16,
        response: Value,
    ) -> Result<Vec<markiro_proto::chz_code_checks::Observation>, &'static str> {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/v3/true-api/cises/info"))
            .respond_with(ResponseTemplate::new(status).set_body_json(response))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        let batch = [markiro_proto::chz_code_checks::Code {
            hash: "test".into(),
            cis: REQUESTED_CIS.into(),
        }];
        client.inspect_codes("synthetic", "milk", &batch).await
    }

    #[tokio::test]
    async fn matches_code_information_even_when_results_arrive_out_of_order() {
        use markiro_proto::chz_code_checks::Code;
        let server = MockServer::start().await;
        let code = |suffix: &str| Code {
            hash: suffix.to_owned(),
            cis: format!("010460068200001321{suffix}"),
        };
        let batch = [
            code("found"),
            code("absent"),
            code("unavailable"),
            code("storage"),
        ];
        Mock::given(method("POST"))
            .and(path("/api/v3/true-api/cises/info"))
            .and(header("Authorization", "Bearer synthetic"))
            .and(query_param("pg", "milk"))
            .and(body_json(json!(batch
                .iter()
                .map(|one| &one.cis)
                .collect::<Vec<_>>())))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                { "cisInfo": { "requestedCis": batch[1].cis }, "errorCode": "404" },
                { "cisInfo": { "requestedCis": batch[3].cis, "status": "APPLIED", "expirations": [
                    { "expirationStorageDate": "2032-01-02T03:04:05.000Z" },
                    { "expirationStorageDate": "2032-02-02T03:04:05.000Z" }
                ] } },
                { "cisInfo": { "requestedCis": batch[0].cis, "status": "APPLIED",
                    "expirationDate": "2031-01-02T03:04:05.000Z" } }
            ])))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        let results = client
            .inspect_codes("synthetic", "milk", &batch)
            .await
            .unwrap();
        assert_eq!(results[0].hash, "found");
        assert_eq!(results[0].status.as_deref(), Some("APPLIED"));
        assert_eq!(
            results[0].expires_at.as_deref(),
            Some("2031-01-02T03:04:05.000Z")
        );
        assert!(results[1].not_found);
        assert_eq!(results[2].status, None);
        assert!(!results[2].not_found);
        assert_eq!(results[3].status.as_deref(), Some("APPLIED"));
        assert_eq!(results[3].expires_at, None);
    }

    #[tokio::test]
    async fn accepts_a_structured_http_404_for_the_requested_code() {
        let results = inspect_single_code(
            404,
            json!({ "cisInfo": { "requestedCis": REQUESTED_CIS }, "errorCode": "404" }),
        )
        .await
        .unwrap();
        assert!(results[0].not_found);
    }

    #[tokio::test]
    async fn rejects_a_structured_http_404_for_a_different_code() {
        let result = inspect_single_code(
            404,
            json!([{
                "cisInfo": { "requestedCis": "010460068200001321other", "cis": REQUESTED_CIS },
                "errorCode": "404"
            }, {
                "cisInfo": { "requestedCis": REQUESTED_CIS, "status": "APPLIED" }
            }]),
        )
        .await;
        assert!(matches!(result, Err("chz_invalid_response")));
    }

    #[tokio::test]
    async fn rejects_an_http_200_error_envelope_without_a_code_result() {
        let result =
            inspect_single_code(200, json!({ "errorMessage": "service unavailable" })).await;
        assert!(matches!(result, Err("chz_invalid_response")));
    }

    #[tokio::test]
    async fn accepts_an_http_200_object_with_a_result_for_the_requested_code() {
        let results = inspect_single_code(
            200,
            json!({ "cisInfo": { "cis": REQUESTED_CIS, "status": "APPLIED" } }),
        )
        .await
        .unwrap();
        assert_eq!(results[0].status.as_deref(), Some("APPLIED"));
        assert!(!results[0].not_found);
    }

    #[tokio::test]
    async fn catalog_import_matches_trade_gtins_in_order_and_falls_back_only_for_missing_cards() {
        let server = MockServer::start().await;
        let milk = "04600682000013";
        let beer = "04607001234562";
        Mock::given(method("GET"))
            .and(path("/api/v3/true-api/nk/feed-product"))
            .and(query_param("gtins", format!("{milk};{beer}")))
            .and(header("Authorization", "Bearer synthetic"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"result":[{
                "identified_by":[{"type":"gtin","value":"4607001234562","level":"trade-unit"}],
                "good_name":"Напиток", "good_status":"draft","categories":[{"cat_id":71}],
                "good_mark_flag":false
            }]})))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/v3/true-api/nk/product"))
            .and(query_param("gtin", milk))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"result":[{
                "identified_by":[{"type":"gtin","value":milk}],"good_name":"Молоко",
                "good_status":"published","categories":[{"cat_id":72}],"brand_name":"Луг"
            }]})))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/v3/true-api/nk/categories"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"result":[
                {"cat_id":71,"category_active":true,"gismt_codes":[15,8]},
                {"cat_id":72,"category_active":true,"gismt_codes":[8]}
            ]})))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        let data = client
            .import_cards("synthetic", &[milk.into(), beer.into()])
            .await
            .unwrap();
        assert_eq!(data[0]["gtin"], milk);
        assert_eq!(data[0]["card"]["group"], 8);
        assert_eq!(data[0]["card"]["brand"], "Луг");
        assert_eq!(data[1]["card"]["group"], Value::Null);
        assert_eq!(data[1]["card"]["canIssue"], false);
    }

    #[tokio::test]
    async fn catalog_returns_the_publication_and_readiness_independently() {
        let server = MockServer::start().await;
        let gtin = "04600682000013";
        Mock::given(method("GET"))
            .and(path("/api/v3/true-api/nk/feed-product"))
            .and(query_param("gtin", gtin))
            .and(header("Authorization", "Bearer synthetic"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "result": [{
                    "identified_by": [{ "value": gtin, "type": "gtin" }],
                    "good_status": "published",
                    "good_detailed_status": ["published", "draft"],
                    "good_mark_flag": true,
                    "good_turn_flag": false
                }]
            })))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        let card = client.catalog("synthetic", gtin).await.unwrap().unwrap();
        assert_eq!(card.status, "published");
        assert_eq!(card.detailed_statuses, ["published", "draft"]);
        assert_eq!(card.can_issue, Some(true));
        assert_eq!(card.can_introduce, Some(false));
    }

    #[tokio::test]
    async fn unknown_owner_card_can_match_the_public_card_as_archived() {
        let server = MockServer::start().await;
        let gtin = "04600682000013";
        Mock::given(method("GET"))
            .and(path("/api/v3/true-api/nk/feed-product"))
            .respond_with(ResponseTemplate::new(404))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/v3/true-api/nk/product"))
            .and(query_param("gtin", gtin))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "result": [{
                    "identified_by": [{ "value": "4600682000013", "type": "gtin" }],
                    "good_status": "archived"
                }]
            })))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        let card = client.catalog("synthetic", gtin).await.unwrap().unwrap();
        assert_eq!(card.status, "archived");
        assert_eq!(card.can_issue, None);
    }

    #[tokio::test]
    async fn catalog_falls_back_when_feed_omits_result() {
        let server = MockServer::start().await;
        let gtin = "04600682000013";
        Mock::given(method("GET"))
            .and(path("/api/v3/true-api/nk/feed-product"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("GET")).and(path("/api/v3/true-api/nk/product"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "result": [{"identified_by": [{"value": gtin,"type":"gtin"}], "good_status":"published"}]
            }))).expect(1).mount(&server).await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        assert_eq!(
            client
                .catalog("synthetic", gtin)
                .await
                .unwrap()
                .unwrap()
                .status,
            "published"
        );
    }

    #[tokio::test]
    async fn pack_keeps_only_the_requested_parents_direct_children() {
        let server = MockServer::start().await;
        let parent = "00046006820000000019";
        Mock::given(method("POST"))
            .and(path("/api/v3/true-api/cises/aggregated/list"))
            .and(body_json(json!([parent])))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                (parent): {"directChild": ["unrelated-deeper-child"]}
            })))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        assert_eq!(
            client.pack_contents("synthetic", parent).await.unwrap(),
            Some(vec!["directChild".into()])
        );
    }

    #[tokio::test]
    async fn remote_document_list_preserves_receipt_errors_and_cursor() {
        let server = MockServer::start().await;
        let doc_date = "2026-12-09T01:00:00Z";
        Mock::given(method("GET"))
            .and(path("/api/v4/true-api/doc/list"))
            .and(query_param("pg", "milk"))
            .and(query_param("senderInn", "7707083893"))
            .and(query_param("did", "CHZ_1"))
            .and(query_param("orderedColumnValue", doc_date))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "nextPage": false,
                "results": [{
                    "number": "CHZ_2", "type": "LP_INTRODUCE_GOODS", "status": "CHECKED_NOT_OK",
                    "docDate": doc_date, "senderInn": "7707083893",
                    "errors": ["synthetic code-level error"]
                }]
            })))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        let reply = client
            .document_list(
                "synthetic",
                "milk",
                "7707083893",
                markiro_proto::chz_remote_documents::Direction::Outgoing,
                Some(("CHZ_1", doc_date)),
            )
            .await
            .unwrap();
        assert!(!reply.next_page);
        assert_eq!(
            reply.results[0].errors.as_deref().unwrap(),
            ["synthetic code-level error"]
        );
    }

    #[tokio::test]
    async fn production_requires_one_unambiguous_result_per_requested_code() {
        let ready = json!({
            "cisInfo": {
                "requestedCis": REQUESTED_CIS, "status": "APPLIED",
                "ownerInn": "7707083893", "emissionType": "LOCAL"
            }
        });
        let mut other = ready.clone();
        other["cisInfo"]["status"] = json!("INTRODUCED");
        let mut malformed = ready.clone();
        malformed["errorCode"] = json!("unavailable");
        for (body, expected) in [
            (json!([ready, other]), Err("chz_source_codes_not_ready")),
            (json!([other, ready]), Err("chz_source_codes_not_ready")),
            (json!([malformed]), Err("chz_source_codes_not_ready")),
            (json!([ready]), Ok(())),
        ] {
            assert_eq!(production_check(body).await, expected);
        }
    }

    #[tokio::test]
    async fn production_refuses_to_submit_a_single_code_that_is_already_inside_a_pack() {
        let body = json!([{
            "cisInfo": {
                "requestedCis": REQUESTED_CIS, "status": "APPLIED", "ownerInn": "7707083893",
                "emissionType": "LOCAL", "parent": "00046006820000000019"
            }
        }]);
        assert_eq!(
            production_check(body).await,
            Err("chz_source_codes_not_ready")
        );
    }

    async fn production_check(body: Value) -> Result<(), &'static str> {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/v3/true-api/cises/info"))
            .and(body_json(json!([REQUESTED_CIS])))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        let source = serde_json::from_value(json!({
            "inn": "7707083893", "group": "chemistry", "gtin": "04600682000013",
            "productionDate": "2026-12-09", "shiftId": uuid::Uuid::nil(),
            "codes": [{ "cis": REQUESTED_CIS }], "disassembled": false, "epoch": ":"
        }))
        .unwrap();
        client
            .production_codes_ready("synthetic", &source, "APPLIED")
            .await
    }

    #[tokio::test]
    async fn sends_the_original_document_bytes_in_the_create_envelope() {
        let server = MockServer::start().await;
        let payload = br#"{"participantId":"9705119097","aggregationUnits":[]}"#;
        Mock::given(method("POST"))
            .and(path("/api/v3/true-api/lk/documents/create"))
            .and(header("Authorization", "Bearer synthetic"))
            .and(query_param("pg", "water"))
            .and(body_json(json!({
                "type": "AGGREGATION_DOCUMENT",
                "document_format": "MANUAL",
                "product_document": STANDARD.encode(payload),
                "signature": "detached-cms"
            })))
            .respond_with(ResponseTemplate::new(201).set_body_json("CHZ_123"))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        assert!(matches!(
            client.submit("synthetic", "water", payload, "detached-cms").await,
            Submission::Sent(id) if id == "CHZ_123"
        ));
    }

    #[tokio::test]
    async fn ambiguous_create_error_never_resends() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(503))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        assert!(matches!(
            client.submit("synthetic", "water", b"{}", "cms").await,
            Submission::Unknown
        ));
    }

    #[tokio::test]
    async fn distinguishes_a_definitive_validation_refusal() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(400).set_body_json(json!({
                "error_message": "synthetic validation refusal",
            })))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        assert!(matches!(
            client.submit("synthetic", "water", b"{}", "cms").await,
            Submission::Rejected { status: 400, message: Some(message) }
                if message == "synthetic validation refusal"
        ));
    }

    #[tokio::test]
    async fn checks_aggregation_using_v4_document_info() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/api/v4/true-api/doc/CHZ_123/info"))
            .and(query_param("pg", "water"))
            .and(query_param("body", "true"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
                "number": "CHZ_123",
                "type": "AGGREGATION_DOCUMENT",
                "status": "CHECKED_NOT_OK",
                "senderInn": "9705119097",
                "body": {"participantId": "9705119097"},
                "errors": ["synthetic rejection"],
            }])))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        let reply = client
            .document("synthetic", "water", "CHZ_123", true)
            .await
            .unwrap();
        assert_eq!(reply.status, "CHECKED_NOT_OK");
        assert_eq!(reply.kind, "AGGREGATION_DOCUMENT");
        assert_eq!(reply.sender_inn, "9705119097");
        assert_eq!(reply.body.unwrap()["participantId"], "9705119097");
        assert_eq!(reply.errors, ["synthetic rejection"]);
    }
}
