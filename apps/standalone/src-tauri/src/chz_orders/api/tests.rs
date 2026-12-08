use serde_json::json;
use uuid::Uuid;
use wiremock::{
    matchers::{body_json, header, method, path, query_param},
    Mock, MockServer, ResponseTemplate,
};

use super::*;

const OMS: &str = "cdf12109-10d3-11e6-8b6f-0050569977a1";
const DEVICE: &str = "b7b1abc9-f4ee-47db-8a20-f80ac83504e8";
const ORDER: &str = "b024ae09-ef7c-449e-b461-05d8eb116c79";
const BLOCK: &str = "a024ae09-ef7c-449e-b461-05d8eb116c90";
const GTIN: &str = "04601653030046";
const CODE: &str = "010460165303004621=rxDV3M\u{001d}93VXQI";
const TOKEN: &str = "fixture-token";

#[tokio::test]
async fn suz_auth_signs_the_exact_challenge_and_binds_connection_and_oms() {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v3/true-api/auth/key"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "uuid": DEVICE, "data": "exact challenge"
        })))
        .expect(1)
        .mount(&mock)
        .await;
    Mock::given(method("POST"))
        .and(path(format!("/api/v3/true-api/auth/simpleSignIn/{DEVICE}")))
        .and(body_json(
            json!({"uuid": DEVICE, "data": "attached", "inn": "7707083893"}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"token": TOKEN})))
        .expect(1)
        .mount(&mock)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/v3/ping"))
        .and(query_param("omsId", OMS))
        .and(header("clientToken", TOKEN))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"omsId": OMS})))
        .expect(1)
        .mount(&mock)
        .await;

    let client = Client::at_origins(&mock.uri(), &mock.uri()).unwrap();
    let session = client
        .authenticate(
            OMS.parse().unwrap(),
            DEVICE.parse().unwrap(),
            Some("7707083893"),
            |bytes| async move {
                assert_eq!(bytes, b"exact challenge");
                Ok("attached".into())
            },
        )
        .await
        .unwrap();
    client.ping(&session).await.unwrap();
}

const BODY: &str = r#"{"productGroup":"milk","products":[{"gtin":"04601653030046","quantity":1,"serialNumberType":"OPERATOR","templateId":20,"cisType":"UNIT"}],"attributes":{"releaseMethodType":"PRODUCTION","paymentType":2}}"#;

fn session() -> Session {
    Session {
        oms_id: OMS.parse().unwrap(),
        token: HeaderValue::from_static(TOKEN),
    }
}

#[tokio::test]
async fn suz_submit_sends_the_exact_signed_bytes_once() {
    use wiremock::matchers::body_string;

    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/v3/order"))
        .and(query_param("omsId", OMS))
        .and(header("clientToken", TOKEN))
        .and(header("X-Signature", "detached"))
        .and(header("Content-Type", "application/json"))
        .and(body_string(BODY))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "omsId": OMS, "orderId": ORDER
        })))
        .expect(1)
        .mount(&mock)
        .await;
    let client = Client::at_origins(&mock.uri(), &mock.uri()).unwrap();
    let result = client
        .submit(
            &session(),
            BODY.as_bytes().to_vec(),
            HeaderValue::from_static("detached"),
        )
        .await;
    assert!(
        matches!(result, Submission::Accepted(order) if order == ORDER.parse::<Uuid>().unwrap())
    );
}

#[tokio::test]
async fn suz_unknown_allocation_recovers_through_list_and_repeat() {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v3/codes"))
        .and(query_param("omsId", OMS))
        .and(query_param("orderId", ORDER))
        .and(query_param("gtin", GTIN))
        .and(query_param("quantity", "1"))
        .and(header("clientToken", TOKEN))
        .respond_with(ResponseTemplate::new(502))
        .expect(1)
        .mount(&mock)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/v3/order/codes/blocks"))
        .and(query_param("omsId", OMS))
        .and(query_param("orderId", ORDER))
        .and(query_param("gtin", GTIN))
        .and(header("clientToken", TOKEN))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "omsId": OMS, "orderId": ORDER, "gtin": GTIN,
            "blocks": [{"blockId": BLOCK, "quantity": 1, "blockDateTime": 1573986891}]
        })))
        .expect(1)
        .mount(&mock)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/v3/order/codes/retry"))
        .and(query_param("omsId", OMS))
        .and(query_param("blockId", BLOCK))
        .and(header("clientToken", TOKEN))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "omsId": OMS, "blockId": BLOCK, "codes": [CODE]
        })))
        .expect(1)
        .mount(&mock)
        .await;
    let client = Client::at_origins(&mock.uri(), &mock.uri()).unwrap();
    let order = ORDER.parse().unwrap();
    let session = session();
    assert!(matches!(
        client.issue(&session, order, GTIN, 1).await,
        Err(IssueError::Unknown)
    ));
    let blocks = client.blocks(&session, order, GTIN).await.unwrap();
    assert_eq!(blocks[0].block_date_time, Some(1573986891));
    let codes = client.repeat(&session, &blocks[0]).await.unwrap();
    assert_eq!(codes.codes, vec![CODE.to_owned()]);
}

#[tokio::test]
async fn suz_allocation_never_follows_a_redirect() {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v3/codes"))
        .respond_with(ResponseTemplate::new(307).insert_header("Location", "/elsewhere"))
        .expect(1)
        .mount(&mock)
        .await;
    Mock::given(path("/elsewhere"))
        .respond_with(ResponseTemplate::new(200))
        .expect(0)
        .mount(&mock)
        .await;
    let client = Client::at_origins(&mock.uri(), &mock.uri()).unwrap();
    assert!(matches!(
        client
            .issue(&session(), ORDER.parse().unwrap(), GTIN, 1)
            .await,
        Err(IssueError::Unknown)
    ));
}

#[tokio::test]
async fn suz_status_checks_order_and_preserves_wire_status() {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v3/order/status"))
        .and(query_param("omsId", OMS))
        .and(query_param("orderId", ORDER))
        .and(query_param("gtin", GTIN))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
            "omsId": OMS, "orderId": ORDER, "gtin": GTIN, "templateId": 20,
            "totalPassed": 2, "availableCodes": 4, "totalCodes": 6,
            "bufferStatus": "ACTIVE", "expiredDate": "1596792681987", "cisType": "UNIT",
            "productionOrderId": DEVICE, "rejectionReason": null
        }])))
        .expect(1)
        .mount(&mock)
        .await;
    let client = Client::at_origins(&mock.uri(), &mock.uri()).unwrap();
    let buffer = client
        .status(&session(), ORDER.parse().unwrap(), GTIN)
        .await
        .unwrap();
    assert_eq!(buffer.template_id, 20);
    assert_eq!(buffer.cis_type.as_deref(), Some("UNIT"));
    assert_eq!(buffer.buffer_status, "ACTIVE");
    assert_eq!(buffer.total_passed, 2);
    assert_eq!(buffer.available_codes, 4);
    assert_eq!(buffer.total_codes, 6);
    assert_eq!(buffer.expired_date.unwrap().millis(), Some(1596792681987));
    assert_eq!(buffer.production_order_id.as_deref(), Some(DEVICE));
    assert!(buffer.rejection_reason.is_none());
}

#[tokio::test]
async fn suz_structured_allocation_refusal_is_distinct_from_unknown_outcome() {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v3/codes"))
        .respond_with(ResponseTemplate::new(400).set_body_json(json!({
            "globalErrors": [{"error": "fixture refusal", "errorCode": 1010}],
            "success": false
        })))
        .expect(1)
        .mount(&mock)
        .await;
    let client = Client::at_origins(&mock.uri(), &mock.uri()).unwrap();
    assert!(matches!(
        client
            .issue(&session(), ORDER.parse().unwrap(), GTIN, 1)
            .await,
        Err(IssueError::Refused("chz_order_not_ready"))
    ));
}

#[test]
fn suz_recovery_requires_all_known_blocks_and_the_exact_passed_count() {
    let old = ORDER.parse().unwrap();
    let new = BLOCK.parse().unwrap();
    let blocks = [
        Block {
            block_id: old,
            quantity: 3,
            block_date_time: None,
        },
        Block {
            block_id: new,
            quantity: 1,
            block_date_time: None,
        },
    ];
    let missing = missing_blocks(&blocks, &[old], 3, 5, 4).unwrap();
    assert_eq!(missing.len(), 1);
    assert_eq!(missing[0].block_id, new);
    assert!(missing_blocks(&blocks, &[old], 3, 5, 5).is_err());
    assert!(missing_blocks(&blocks[1..], &[old], 3, 5, 4).is_err());

    let duplicates = [
        Block {
            block_id: old,
            quantity: 3,
            block_date_time: None,
        },
        Block {
            block_id: old,
            quantity: 1,
            block_date_time: None,
        },
    ];
    assert!(missing_blocks(&duplicates, &[old], 3, 5, 4).is_err());
}

#[tokio::test]
async fn suz_submit_distinguishes_rejection_from_an_unconfirmed_response() {
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/v3/order"))
        .and(header("X-Signature", "known-refusal"))
        .respond_with(ResponseTemplate::new(400).set_body_json(json!({"success": false})))
        .expect(1)
        .mount(&mock)
        .await;
    Mock::given(method("POST"))
        .and(path("/api/v3/order"))
        .and(header("X-Signature", "unconfirmed"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "omsId": DEVICE, "orderId": ORDER
        })))
        .expect(1)
        .mount(&mock)
        .await;
    let client = Client::at_origins(&mock.uri(), &mock.uri()).unwrap();
    let known = client
        .submit(
            &session(),
            BODY.as_bytes().to_vec(),
            HeaderValue::from_static("known-refusal"),
        )
        .await;
    assert!(matches!(known, Submission::Rejected("chz_order_rejected")));

    let unconfirmed = client
        .submit(
            &session(),
            BODY.as_bytes().to_vec(),
            HeaderValue::from_static("unconfirmed"),
        )
        .await;
    assert!(matches!(unconfirmed, Submission::Unknown));
}

#[tokio::test]
async fn suz_recovers_only_a_receipt_matching_the_signed_report() {
    const INN: &str = "7707083893";
    const DIGEST: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/v3/receipts/receipt/search"))
        .and(query_param("omsId", OMS))
        .and(header("clientToken", TOKEN))
        .and(body_json(json!({
            "filter": {"sourceDocIds":[ORDER], "workflowTypes":["REPORT_UTILIZE"]}
        })))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "results": [{
                "resultDocId":BLOCK, "sourceDocId":ORDER, "workflow":"REPORT_UTILIZE",
                "details":{"participantInn":INN},
                "operations":[{
                    "operationType":"REPORT_UTILIZE_RECEIVED","docId":ORDER,"docHash":DIGEST,
                    "details":{"omsId":OMS}
                }]
            }]
        })))
        .expect(2)
        .mount(&mock)
        .await;
    let client = Client::at_origins(&mock.uri(), &mock.uri()).unwrap();
    let report = ORDER.parse().unwrap();
    client
        .verify_application_receipt(&session(), report, INN, DIGEST)
        .await
        .unwrap();
    assert_eq!(
        client
            .verify_application_receipt(&session(), report, INN, &"b".repeat(64))
            .await,
        Err("chz_order_remote_mismatch"),
    );
}
