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

pub(super) struct ChzClient {
    http: reqwest::Client,
    origin: String,
}

pub(super) enum Submission {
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RemoteDocument {
    pub number: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub status: String,
    pub sender_inn: String,
    pub body: Option<Value>,
    #[serde(default)]
    pub errors: Vec<String>,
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
        let base = format!("{}/api/v3/true-api", self.origin);
        signer_core::trueapi::obtain_token(
            &self.http,
            &base,
            use_power_of_attorney.then_some(inn),
            TokenFormat::Uuid,
            thumbprint,
            &CapiSigner::new(),
        )
        .await
    }

    pub async fn submit(&self, token: &str, pg: &str, bytes: &[u8], signature: &str) -> Submission {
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
                kind: "AGGREGATION_DOCUMENT",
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

#[cfg(test)]
mod tests {
    use serde_json::json;
    use wiremock::{
        matchers::{body_json, header, method, path, query_param},
        Mock, MockServer, ResponseTemplate,
    };

    use super::*;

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
