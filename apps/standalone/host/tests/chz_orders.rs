#[path = "support/history.rs"]
mod history;
mod support;

use axum::http::StatusCode;
use serde_json::{json, Value};
use support::app::{
    admin, audit_trail, cloud_import_request, empty, host_revision, request, shift_setup,
    with_device, Admin, IMPORT_ID,
};
use uuid::Uuid;

const COLLECTION: &str = "/v1/office/chz-orders";
const OMS: &str = "cdf12109-10d3-11e6-8b6f-0050569977a1";
const EXTERNAL: &str = "b024ae09-ef7c-449e-b461-05d8eb116c79";
const BLOCK: &str = "012cc7b0-c9e4-4511-8058-2de1f97a87b0";
const RAW: &str = "0104600682000013215ABC12\u{1d}93VXQI";
const RAW_2: &str = "0104600682000013215ABC34\u{1d}93ABCD";

fn draft(id: Uuid, product: &str) -> Value {
    json!({
        "id": id, "productId": product, "environment": "sandbox", "omsId": OMS,
        "quantity": 2, "templateId": 20, "releaseMethod": "PRODUCTION",
        "paymentType": 2, "serialNumbers": ["ABC12", "ABC34"],
    })
}

async fn current_office(
    admin: &Admin,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let builder = support::app::with_session(request(method, path), &admin.key, &admin.token)
        .header("x-markiro-chz-order-schema", "2");
    let request = match body {
        Some(body) => support::app::json(builder, body),
        None => empty(builder),
    };
    admin.app.send(request).await
}

#[tokio::test]
async fn legacy_offices_read_numeric_orders_but_must_update_before_using_nullable_payment() {
    let admin = admin().await;
    let (old_path, old) = seed(&admin).await;
    assert_eq!(
        admin.call("GET", &old_path, None).await,
        (StatusCode::OK, old.clone())
    );
    assert_eq!(
        admin.call("DELETE", &old_path, None).await.0,
        StatusCode::OK
    );
    let product = old["productId"].as_str().unwrap();
    sqlx::query("UPDATE products SET chz_group_code=2 WHERE id=?")
        .bind(product)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let mut body = draft(Uuid::new_v4(), product);
    body["templateId"] = json!(1);
    body["paymentType"] = Value::Null;
    body["serialNumbers"] = json!([]);
    let path = format!("{COLLECTION}/{}", body["id"].as_str().unwrap());
    let refused = |(status, reply): (StatusCode, Value)| {
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(reply["error"]["code"], "protocol_unsupported");
        assert_eq!(reply["error"]["details"]["updateRequired"], true);
    };
    refused(
        admin
            .call("GET", &format!("{COLLECTION}/options/{product}"), None)
            .await,
    );
    refused(admin.call("POST", COLLECTION, Some(body.clone())).await);
    assert_eq!(
        admin.call("GET", &path, None).await.0,
        StatusCode::NOT_FOUND
    );
    let order = post(&admin, COLLECTION, body.clone(), StatusCode::OK).await;
    assert_eq!(order["paymentType"], Value::Null);
    refused(admin.call("POST", COLLECTION, Some(body)).await);
    refused(admin.call("GET", &path, None).await);
    refused(
        admin
            .call(
                "POST",
                &path,
                Some(json!({"kind":"beginSend","epoch":order["epoch"],"attemptId":Uuid::new_v4()})),
            )
            .await,
    );
    refused(admin.call("DELETE", &path, None).await);
    assert_eq!(get(&admin, &path).await, order);
    assert_eq!(
        current_office(&admin, "DELETE", &path, None).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn legacy_offices_cannot_order_formats_with_different_serial_lengths() {
    let admin = admin().await;
    let product = shift_setup(&admin).await.product;
    let options = format!("{COLLECTION}/options/{product}");
    for (group, template) in [("sweets", 67), ("meat", 74), ("toys", 34)] {
        sqlx::query("UPDATE products SET chz_group_code=(SELECT code FROM chz_product_groups WHERE alias=?) WHERE id=?")
            .bind(group).bind(&product).execute(&admin.app.state.pool).await.unwrap();
        let id = Uuid::new_v4();
        let mut body = draft(id, &product);
        body["templateId"] = json!(template);
        body["serialNumbers"] = json!(["ABC123456789", "DEF123456789"]);
        for (status, response) in [
            admin.call("GET", &options, None).await,
            admin.call("POST", COLLECTION, Some(body.clone())).await,
        ] {
            assert_eq!(status, StatusCode::BAD_REQUEST, "{group}");
            assert_eq!(response["error"]["code"], "protocol_unsupported");
            assert_eq!(response["error"]["details"]["updateRequired"], true);
        }
        let path = format!("{COLLECTION}/{id}");
        assert_eq!(
            admin.call("GET", &path, None).await.0,
            StatusCode::NOT_FOUND
        );
        let formats = get(&admin, &options).await["formats"].clone();
        let lengths: std::collections::BTreeSet<_> = formats
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f["serialLength"].as_u64().unwrap())
            .collect();
        assert_eq!(lengths, std::collections::BTreeSet::from([5, 12]));
        let order = post(&admin, COLLECTION, body, StatusCode::OK).await;
        assert_eq!(
            admin.call("GET", &path, None).await,
            (StatusCode::OK, order)
        );
        assert_eq!(admin.call("DELETE", &path, None).await.0, StatusCode::OK);
    }
    // A choice of templates is safe when they all use the same length.
    sqlx::query("UPDATE products SET chz_group_code=35 WHERE id=?")
        .bind(&product)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let (status, reply) = admin.call("GET", &options, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reply["formats"].as_array().unwrap().len(), 2);
    assert_eq!(reply["serialLength"], 5);
}

#[tokio::test]
async fn registry_distinguishes_paid_sweets_from_an_unspecified_payment_type() {
    let admin = admin().await;
    let product = shift_setup(&admin).await.product;
    for (group, template, payment, kind) in [
        ("sweets", 66, Some(1), "none"),
        ("frozen", 83, None, "unknown"),
    ] {
        sqlx::query("UPDATE products SET chz_group_code=(SELECT code FROM chz_product_groups WHERE alias=?) WHERE id=?")
            .bind(group).bind(&product).execute(&admin.app.state.pool).await.unwrap();
        let id = Uuid::new_v4();
        let mut body = draft(id, &product);
        body["templateId"] = json!(template);
        body["paymentType"] = json!(payment);
        body["serialNumbers"] = json!([]);
        let order = post(&admin, COLLECTION, body, StatusCode::OK).await;
        let path = format!("{COLLECTION}/{id}");
        let save = start_two_code_receipt(&admin, &path, &order).await;
        let codes = [RAW, RAW_2]
            .map(|raw| raw.replace("ABC", if payment.is_some() { "ABC" } else { "XYZ" }));
        post(&admin, &path, save(json!(codes)), StatusCode::OK).await;
        let list = get(&admin, "/v1/office/chz-documents?type=order").await;
        let row = list["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == order["id"])
            .unwrap();
        assert_eq!(row["expiryKind"], kind);
        assert!(row["expiresAt"].is_null());
    }
}

async fn get(admin: &Admin, path: &str) -> Value {
    let (status, body) = current_office(admin, "GET", path, None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

async fn post(admin: &Admin, path: &str, body: Value, expected: StatusCode) -> Value {
    let (status, body) = current_office(admin, "POST", path, Some(body)).await;
    assert_eq!(status, expected, "{body}");
    body
}

async fn seed(admin: &Admin) -> (String, Value) {
    let product = shift_setup(admin).await.product;
    let id = Uuid::new_v4();
    let order = post(admin, COLLECTION, draft(id, &product), StatusCode::OK).await;
    (format!("{COLLECTION}/{id}"), order)
}

async fn send(admin: &Admin, path: &str, order: &Value) {
    let attempt = Uuid::new_v4();
    let result = post(
        admin,
        path,
        json!({
            "kind": "beginSend", "epoch": order["epoch"], "attemptId": attempt,
        }),
        StatusCode::OK,
    )
    .await;
    assert_eq!(result["sendAllowed"], true);
    let result = post(admin, path, json!({
        "kind": "sendAccepted", "epoch": order["epoch"], "attemptId": attempt, "orderId": EXTERNAL,
    }), StatusCode::OK).await;
    assert_eq!(result["order"]["orderId"], EXTERNAL);
}

#[tokio::test]
async fn chz_license_stops_new_orders_and_exchange_but_keeps_an_in_flight_receipt() {
    let admin = admin().await;
    let (path, order) = seed(&admin).await;
    let product = order["productId"].as_str().unwrap();
    let reserved_id = Uuid::new_v4();
    let mut reserved = draft(reserved_id, product);
    reserved["environment"] = json!("production");
    post(&admin, COLLECTION, reserved.clone(), StatusCode::OK).await;
    let attempt = Uuid::new_v4();
    let begin = json!({"kind":"beginSend","epoch":order["epoch"],"attemptId":attempt});
    post(&admin, &path, begin.clone(), StatusCode::OK).await;
    let file = support::license::file(&admin.app.state.host_id, |terms| {
        terms["features"]["chzIntegration"] = json!(false);
    });
    support::license::load_ok(&admin, &file).await;
    post(
        &admin,
        &path,
        json!({
            "kind":"sendAccepted","epoch":order["epoch"],"attemptId":attempt,"orderId":EXTERNAL
        }),
        StatusCode::OK,
    )
    .await;
    let reserved_path = format!("{COLLECTION}/{reserved_id}");
    for (url, body) in [
        (COLLECTION, draft(Uuid::new_v4(), product)),
        (reserved_path.as_str(), begin),
        (
            path.as_str(),
            json!({"kind":"recordStatus", "epoch":order["epoch"], "orderId":EXTERNAL,
                "bufferStatus":"ACTIVE", "availableCount":2}),
        ),
        (
            path.as_str(),
            json!({"kind":"beginReceive","epoch":order["epoch"],
            "attemptId":Uuid::new_v4(),"orderId":EXTERNAL,"quantity":1}),
        ),
    ] {
        let denied = post(&admin, url, body, StatusCode::CONFLICT).await;
        assert_eq!(
            denied["error"]["details"],
            json!({"constraint":"feature_disabled","feature":"chzIntegration"})
        );
    }
    assert_eq!(get(&admin, &path).await["orderId"], EXTERNAL);
    assert_eq!(
        post(&admin, COLLECTION, reserved, StatusCode::OK).await["id"],
        json!(reserved_id)
    );
    assert_eq!(
        current_office(&admin, "DELETE", &reserved_path, None)
            .await
            .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn product_rules_come_from_live_catalog_and_reservation_retries_freeze_them() {
    let admin = admin().await;
    let product = shift_setup(&admin).await.product;
    let path = format!("{COLLECTION}/options/{product}");
    let options = get(&admin, &path).await;
    assert_eq!(options["productGroup"], "milk");
    assert_eq!(options["participantInn"], "7707083893");
    assert_eq!(options["gtin"], "04600682000013");
    assert_eq!(options["formats"][0]["templateId"], 20);
    assert_eq!(options["serialLength"], 5);
    let id = Uuid::new_v4();
    let mut invalid = draft(id, &product);
    invalid["templateId"] = json!(47);
    post(&admin, COLLECTION, invalid, StatusCode::BAD_REQUEST).await;
    let mut invalid = draft(id, &product);
    invalid["serialNumbers"] = json!(["ABC12", "ABC12"]);
    post(&admin, COLLECTION, invalid, StatusCode::BAD_REQUEST).await;

    let reserved = post(&admin, COLLECTION, draft(id, &product), StatusCode::OK).await;
    assert_eq!(reserved["status"], "reserved");
    assert_eq!(reserved["productName"], "Молоко 3,2% 0,9 л");
    sqlx::query("UPDATE products SET chz_group_code = 35, name = 'Другой продукт' WHERE id = ?")
        .bind(&product)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let options = get(&admin, &path).await;
    assert_eq!(options["productGroup"], "chemistry");
    assert_eq!(options["formats"][0]["templateId"], 46);
    assert_eq!(options["formats"][1]["templateId"], 47);
    assert_eq!(
        post(&admin, COLLECTION, draft(id, &product), StatusCode::OK).await,
        reserved
    );
    sqlx::query("UPDATE products SET chz_group_code = 15 WHERE id = ?")
        .bind(&product)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let options = get(&admin, &path).await;
    assert_eq!(options["productGroup"], "beer");
    assert_eq!(options["formats"][0]["templateId"], 18);
    assert_eq!(options["serialLength"], 6);
    assert_eq!(get(&admin, &format!("{COLLECTION}/{id}")).await, reserved);
    sqlx::query("UPDATE products SET chz_group_code = 11 WHERE id = ?")
        .bind(&product)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let (status, error) = admin.call("GET", &path, None).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        error["error"]["details"]["constraint"],
        "unsupported_chz_group"
    );
}

async fn start_two_code_receipt(
    admin: &Admin,
    path: &str,
    order: &Value,
) -> impl Fn(Value) -> Value {
    let epoch = order["epoch"].clone();
    let external = Uuid::new_v4();
    let attempt = Uuid::new_v4();
    post(
        admin,
        path,
        json!({"kind":"beginSend","epoch":epoch,"attemptId":attempt}),
        StatusCode::OK,
    )
    .await;
    post(
        admin,
        path,
        json!({"kind":"sendAccepted","epoch":epoch,"attemptId":attempt,"orderId":external}),
        StatusCode::OK,
    )
    .await;
    post(
        admin,
        path,
        json!({
            "kind":"recordStatus", "epoch":epoch,"orderId":external,"bufferStatus":"ACTIVE",
            "availableCount":2,"expiresAt":null,"reportDueAt":null,"rejectionReason":null,
        }),
        StatusCode::OK,
    )
    .await;
    let attempt = Uuid::new_v4();
    post(admin,path,json!({
            "kind":"beginReceive", "epoch":epoch,"orderId":external,"attemptId":attempt,"quantity":2,
        }),StatusCode::OK).await;
    let block = Uuid::new_v4();
    move |codes: Value| {
        json!({
            "kind":"saveBlock","epoch":epoch,"orderId":external,"attemptId":attempt,"blockId":block,"codes":codes,
        })
    }
}

#[tokio::test]
async fn all_catalog_groups_have_order_rules_or_an_explicit_refusal() {
    let admin = admin().await;
    let product = shift_setup(&admin).await.product;
    let groups: Vec<(i64, String)> =
        sqlx::query_as("SELECT code,alias FROM chz_product_groups ORDER BY code")
            .fetch_all(&admin.app.state.pool)
            .await
            .unwrap();
    let mut templates = std::collections::BTreeSet::new();
    let mut supported = 0;
    for (code, group) in groups {
        sqlx::query("UPDATE products SET chz_group_code=? WHERE id=?")
            .bind(code)
            .bind(&product)
            .execute(&admin.app.state.pool)
            .await
            .unwrap();
        let path = format!("{COLLECTION}/options/{product}");
        if matches!(
            group.as_str(),
            "pharma" | "tobacco" | "otp" | "ncp" | "alcohol" | "furs" | "pharmaraw"
        ) {
            let (status, error) = admin.call("GET", &path, None).await;
            assert_eq!(status, StatusCode::CONFLICT);
            assert_eq!(
                error["error"]["details"]["constraint"],
                "unsupported_chz_group"
            );
            continue;
        }
        let options = get(&admin, &path).await;
        assert_eq!(options["productGroup"], group);
        supported += 1;
        let selectable = options["paymentSelectable"].as_bool().unwrap();
        for format in options["formats"].as_array().unwrap() {
            let template = format["templateId"].as_u64().unwrap();
            assert!(templates.insert(template));
            let length = match template {
                18 | 28 => 6,
                8 | 36 | 37 | 72 | 73 => 19,
                20
                | 26
                | 27
                | 32
                | 38
                | 41
                | 46..=49
                | 55
                | 57..=59
                | 64..=66
                | 68
                | 75
                | 77
                | 83
                | 86 => 5,
                _ => 12,
            };
            assert_eq!(format["serialLength"], length, "{group}/{template}");
            let id = Uuid::new_v4();
            let mut request = draft(id, &product);
            request["templateId"] = json!(template);
            let numbers = [
                format!("A{template:0width$}", width = length - 1),
                format!("B{template:0width$}", width = length - 1),
            ];
            request["serialNumbers"] = json!(numbers);
            request["paymentType"] = if selectable { Value::Null } else { json!(2) };
            post(&admin, COLLECTION, request.clone(), StatusCode::BAD_REQUEST).await;
            request["paymentType"] = if selectable { json!(2) } else { Value::Null };
            let order = post(&admin, COLLECTION, request.clone(), StatusCode::OK).await;
            assert_eq!(order["paymentType"], request["paymentType"]);
            assert_eq!(order["templateId"], template);
            assert_eq!(order["serialNumbers"], request["serialNumbers"]);
            let path = format!("{COLLECTION}/{id}");
            let save = start_two_code_receipt(&admin, &path, &order).await;
            let tail = match template {
                16
                | 18
                | 20
                | 23
                | 25
                | 28
                | 29
                | 32
                | 37..=41
                | 43
                | 45
                | 47
                | 49
                | 53
                | 55
                | 57
                | 59
                | 60
                | 62
                | 64
                | 66
                | 68
                | 70
                | 72
                | 75
                | 77
                | 81
                | 83
                | 86 => "93VXQI".into(),
                _ => format!(
                    "91ABCD\u{1d}92{}",
                    "x".repeat(if template == 1 { 88 } else { 44 })
                ),
            };
            let codes = numbers.map(|serial| format!("0104600682000013215{serial}\u{1d}{tail}"));
            let response = post(&admin, &path, save(json!(codes)), StatusCode::OK).await;
            assert_eq!(response["order"]["status"], "complete");
            let due = match group.as_str() {
                "lp" | "shoes" | "perfumery" | "tires" | "electronics" => {
                    json!("2026-12-20T21:00:00Z")
                }
                "milk" => json!("2026-10-21T21:00:00Z"),
                "beer" | "nabeer" | "chemistry" => json!("2026-11-20T21:00:00Z"),
                _ if selectable => json!("2026-10-21T21:00:00Z"),
                _ => Value::Null,
            };
            assert_eq!(response["order"]["reportDueAt"], due, "{group}/{template}");
        }
    }
    assert_eq!(supported, 44);
    assert_eq!(templates.len(), 71);
}

#[tokio::test]
async fn reserve_checks_the_current_admin_role_before_reading_any_body() {
    let admin = admin().await;
    sqlx::query("UPDATE office_users SET role = 'technologist' WHERE id = ?")
        .bind(&admin.id)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();

    let unread = futures_util::stream::poll_fn::<std::io::Result<&str>, _>(|_| {
        panic!("a non-admin order body must not be read")
    });
    let req = support::app::with_session(request("POST", COLLECTION), &admin.key, &admin.token)
        .header("content-type", "application/json")
        .body(axum::body::Body::from_stream(unread))
        .unwrap();
    let (status, error) = admin.app.send(req).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(error["error"]["code"], "forbidden");
}

#[tokio::test]
async fn long_serials_fit_a_single_supported_order() {
    let admin = admin().await;
    let product = shift_setup(&admin).await.product;
    sqlx::query("UPDATE products SET chz_group_code=6 WHERE id=?")
        .bind(&product)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let mut request = draft(Uuid::new_v4(), &product);
    request["templateId"] = json!(8);
    request["paymentType"] = Value::Null;
    let quantity = markiro_proto::chz_orders::MAX_ORDER_CODES;
    request["quantity"] = json!(quantity);
    request["serialNumbers"] = json!((0..quantity)
        .map(|i| format!("{i:019}"))
        .collect::<Vec<_>>());
    let (status, order) = current_office(&admin, "POST", COLLECTION, Some(request)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        order["serialNumbers"].as_array().unwrap().len(),
        quantity as usize
    );
}

#[tokio::test]
async fn beer_unit_orders_validate_both_serial_modes_and_keep_the_application_deadline() {
    let admin = admin().await;
    let product = shift_setup(&admin).await.product;
    sqlx::query("UPDATE products SET chz_group_code = 15, name = 'Сидр' WHERE id = ?")
        .bind(&product)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let id = Uuid::new_v4();
    let mut request = draft(id, &product);
    request["serialNumbers"] = json!([]);
    post(&admin, COLLECTION, request.clone(), StatusCode::BAD_REQUEST).await;
    request["templateId"] = json!(18);
    request["serialNumbers"] = json!(["ABC12", "ABC34"]);
    post(&admin, COLLECTION, request.clone(), StatusCode::BAD_REQUEST).await;

    for own in [true, false] {
        let id = Uuid::new_v4();
        let path = format!("{COLLECTION}/{id}");
        request["id"] = json!(id);
        request["serialNumbers"] = if own {
            json!(["ABC123", "ABC345"])
        } else {
            json!([])
        };
        let order = post(&admin, COLLECTION, request.clone(), StatusCode::OK).await;
        assert_eq!(order["templateId"], 18);
        assert_eq!(order["paymentType"], 2);
        assert_eq!(order["productGroup"], "beer");
        let save = start_two_code_receipt(&admin, &path, &order).await;
        let (one, two) = if own {
            ("5ABC123", "5ABC345")
        } else {
            ("5XYZ123", "5XYZ345")
        };
        let raw = |serial: &str| format!("010460068200001321{serial}\u{1d}93VXQI");
        for bad in [
            RAW.to_string(),
            raw("5ABC123456789"),
            raw(two).replace("93VXQI", "91VXQI"),
        ] {
            post(
                &admin,
                &path,
                save(json!([raw(one), bad])),
                StatusCode::BAD_REQUEST,
            )
            .await;
        }
        if own {
            post(
                &admin,
                &path,
                save(json!([raw(one), raw("5ABC456")])),
                StatusCode::BAD_REQUEST,
            )
            .await;
        }
        let saved = post(
            &admin,
            &path,
            save(json!([raw(one), raw(two)])),
            StatusCode::OK,
        )
        .await;
        assert_eq!(saved["order"]["status"], "complete");
        assert_eq!(saved["order"]["reportDueAt"], "2026-11-20T21:00:00Z");
        let page = get(&admin, &format!("{path}/codes?after=1")).await;
        assert_eq!(page["codes"][0]["raw"], raw(two));
        assert_eq!(page["codes"][0]["cis"], format!("010460068200001321{two}"));
    }
}

#[tokio::test]
async fn an_unknown_send_cannot_retry_or_bind_an_unrelated_remote_order() {
    let admin = admin().await;
    let (path, order) = seed(&admin).await;
    let epoch = &order["epoch"];
    let attempt = Uuid::new_v4();
    let begin = json!({"kind":"beginSend", "epoch":epoch, "attemptId":attempt});
    let (a, b) = tokio::join!(
        post(&admin, &path, begin.clone(), StatusCode::OK),
        post(&admin, &path, begin, StatusCode::OK)
    );
    assert_ne!(a["sendAllowed"], b["sendAllowed"]);
    post(
        &admin,
        &path,
        json!({"kind":"sendUnknown", "epoch":epoch, "attemptId":attempt}),
        StatusCode::OK,
    )
    .await;
    let retry = post(
        &admin,
        &path,
        json!({"kind":"beginSend", "epoch":epoch, "attemptId":Uuid::new_v4()}),
        StatusCode::OK,
    )
    .await;
    assert_eq!(retry["sendAllowed"], false);
    assert_eq!(retry["order"]["status"], "unknown");
    let link = |id: Value| json!({"kind":"linkOrder","epoch":epoch,"attemptId":attempt,"orderId":EXTERNAL,"productionOrderId":id});
    post(
        &admin,
        &path,
        link(json!(Uuid::new_v4())),
        StatusCode::CONFLICT,
    )
    .await;
    let linked = post(&admin, &path, link(order["id"].clone()), StatusCode::OK).await;
    assert_eq!(linked["order"]["status"], "submitted");
    assert_eq!(linked["order"]["orderId"], EXTERNAL);
}

#[tokio::test]
async fn batch_save_is_atomic_idempotent_and_preserves_every_raw_code() {
    let admin = admin().await;
    let (path, order) = seed(&admin).await;
    let epoch = &order["epoch"];
    send(&admin, &path, &order).await;
    post(
        &admin,
        &path,
        json!({
            "kind":"recordStatus", "epoch":epoch,"orderId":EXTERNAL,"bufferStatus":"ACTIVE",
            "availableCount":2,"expiresAt":null,"reportDueAt":null,"rejectionReason":null,
        }),
        StatusCode::OK,
    )
    .await;
    let attempt = Uuid::new_v4();
    let begin = json!({"kind":"beginReceive", "epoch":epoch,"orderId":EXTERNAL,"attemptId":attempt,"quantity":2});
    let (a, b) = tokio::join!(
        post(&admin, &path, begin.clone(), StatusCode::OK),
        post(&admin, &path, begin, StatusCode::OK)
    );
    assert_ne!(a["receiveAllowed"], b["receiveAllowed"]);
    let save = |codes: Value| {
        json!({
            "kind":"saveBlock","epoch":epoch,"orderId":EXTERNAL,"attemptId":attempt,"blockId":BLOCK,"codes":codes,
        })
    };
    let bad = RAW.replace("93VXQI", "93ABCD");
    post(&admin, &path, save(json!([RAW, bad])), StatusCode::CONFLICT).await;
    assert_eq!(get(&admin, &path).await["receivedCount"], 0);
    let saved = post(&admin, &path, save(json!([RAW, RAW_2])), StatusCode::OK).await;
    assert_eq!(saved["order"]["status"], "complete");
    assert_eq!(saved["order"]["receivedCount"], 2);
    assert_eq!(saved["order"]["reportDueAt"], "2026-10-21T21:00:00Z");
    assert_eq!(
        saved["order"]["receiptDeadlines"],
        json!([{"blockId":BLOCK,"count":2,"reportDueAt":"2026-10-21T21:00:00Z"}]),
    );

    assert_eq!(saved["order"]["blockIds"], json!([BLOCK]));
    assert_eq!(
        post(&admin, &path, save(json!([RAW, RAW_2])), StatusCode::OK).await,
        saved
    );
    post(
        &admin,
        &path,
        save(json!([RAW_2, RAW])),
        StatusCode::CONFLICT,
    )
    .await;

    let page = get(&admin, &format!("{path}/codes?after=1")).await;
    assert_eq!(
        page,
        json!({"codes":[{"raw":RAW_2,"cis":"0104600682000013215ABC34"}],"nextAfter":null})
    );
    let unauthorized = empty(with_device(
        request("GET", &format!("{path}/codes")),
        &admin.key,
    ));
    assert_eq!(
        admin.app.send(unauthorized).await.0,
        StatusCode::UNAUTHORIZED
    );

    let audit = audit_trail(&admin.app, "chz.order").await;
    let final_row = audit.last().unwrap();
    assert_eq!(final_row.0, "office_user");
    assert_eq!(final_row.3.as_deref(), Some("chz_order"));
    assert_eq!(final_row.4.as_deref(), order["id"].as_str());
    assert_eq!(final_row.5, "ok");
    assert_eq!(
        final_row.6,
        json!({
            "event":"saveBlock","environment":"sandbox","orderId":EXTERNAL,"blockId":BLOCK,"count":2,
            "attemptId":attempt,
        })
    );
}

#[tokio::test]
async fn restored_order_requires_block_reconciliation_even_without_an_active_download() {
    let admin = admin().await;
    let (path, order) = seed(&admin).await;
    send(&admin, &path, &order).await;
    sqlx::query(
        "UPDATE site SET restore_epoch = 'restored', chz_order_restore_epoch = 'restored', facts_held_since = '2026-09-01T10:00:00Z'",
    )
    .execute(&admin.app.state.pool)
    .await
    .unwrap();
    let restored = get(&admin, &path).await;
    assert_ne!(restored["epoch"], order["epoch"]);
    assert_eq!(restored["receiveNeedsReconciliation"], true);
    let attempt = Uuid::new_v4();
    let begin = |epoch: &Value, quantity| {
        json!({
            "kind":"beginReceive", "epoch":epoch,"orderId":EXTERNAL,"attemptId":attempt,"quantity":quantity,
        })
    };
    post(
        &admin,
        &path,
        begin(&order["epoch"], 2),
        StatusCode::CONFLICT,
    )
    .await;
    post(
        &admin,
        &path,
        begin(&restored["epoch"], 0),
        StatusCode::CONFLICT,
    )
    .await;
    sqlx::query("UPDATE site SET facts_held_since = NULL, restore_epoch = NULL")
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let repair = post(&admin, &path, begin(&restored["epoch"], 0), StatusCode::OK).await;
    assert_eq!(repair["receiveAllowed"], false);
    assert_eq!(repair["order"]["receiveAttemptId"], json!(attempt));
    let confirm = |blocks: Value| {
        json!({
            "kind":"confirmReceive","epoch":restored["epoch"],"orderId":EXTERNAL,
            "attemptId":attempt,"blockIds":blocks,
        })
    };
    post(&admin, &path, confirm(json!([BLOCK])), StatusCode::CONFLICT).await;
    post(
        &admin,
        &path,
        json!({
            "kind":"saveBlock","epoch":restored["epoch"],"orderId":EXTERNAL,
            "attemptId":attempt,"blockId":BLOCK,"codes":[RAW],
        }),
        StatusCode::OK,
    )
    .await;
    let recovered = get(&admin, &path).await;
    assert!(recovered["reportDueAt"].is_null());
    assert_eq!(
        recovered["receiptDeadlines"],
        json!([{"blockId":BLOCK,"count":1,"reportDueAt":null}]),
    );
    let done = post(&admin, &path, confirm(json!([BLOCK])), StatusCode::OK).await;
    assert_eq!(done["order"]["receiveNeedsReconciliation"], false);
    assert!(done["order"]["receiveAttemptId"].is_null());
    assert_eq!(done["order"]["receivedCount"], 1);
}

#[tokio::test]
async fn cancel_retires_only_a_prepared_order_and_releases_the_product() {
    let admin = admin().await;
    let (path, order) = seed(&admin).await;
    let replacement = draft(Uuid::new_v4(), order["productId"].as_str().unwrap());
    post(
        &admin,
        COLLECTION,
        replacement.clone(),
        StatusCode::CONFLICT,
    )
    .await;

    let (status, cancelled) = admin.call("DELETE", &path, None).await;
    assert_eq!(status, StatusCode::OK, "{cancelled}");
    assert_eq!(cancelled["status"], "cancelled");
    assert_eq!(
        admin.call("DELETE", &path, None).await,
        (status, cancelled.clone())
    );
    let attempted = post(
        &admin,
        &path,
        json!({
            "kind":"beginSend", "epoch":order["epoch"], "attemptId":Uuid::new_v4(),
        }),
        StatusCode::OK,
    )
    .await;
    assert_eq!(attempted["sendAllowed"], false);

    let next = post(&admin, COLLECTION, replacement, StatusCode::OK).await;
    let next_path = format!("{COLLECTION}/{}", next["id"].as_str().unwrap());
    send(&admin, &next_path, &next).await;
    assert_eq!(
        admin.call("DELETE", &next_path, None).await.0,
        StatusCode::CONFLICT
    );

    let rows = audit_trail(&admin.app, "chz.order").await;
    assert_eq!(
        rows.iter()
            .filter(|row| row.6["event"] == "cancelReserve")
            .collect::<Vec<_>>(),
        vec![&admin.row(
            "chz.order",
            "chz_order",
            order["id"].as_str().unwrap(),
            json!({
                "event": "cancelReserve", "environment": "sandbox",
            })
        )],
    );
}

#[tokio::test]
async fn replacement_waits_until_an_authorized_oms_send_is_resolved() {
    let admin = admin().await;
    let (path, order) = seed(&admin).await;
    let mut import = cloud_import_request(IMPORT_ID, true);
    import["replacement"] = json!({"expectedRevision":host_revision(&admin.app).await,"history":history::request()["manifest"]});
    let attempt = Uuid::new_v4();
    post(
        &admin,
        &path,
        json!({
            "kind":"beginSend", "epoch":order["epoch"], "attemptId":attempt,
        }),
        StatusCode::OK,
    )
    .await;
    let blocked = post(
        &admin,
        "/v1/office/import",
        import.clone(),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(
        blocked["error"]["details"]["constraint"],
        "chz_order_pending"
    );

    post(
        &admin,
        &path,
        json!({
            "kind":"sendUnknown", "epoch":order["epoch"], "attemptId":attempt,
        }),
        StatusCode::OK,
    )
    .await;
    post(&admin, "/v1/office/import", import, StatusCode::OK).await;
    assert_eq!(get(&admin, &path).await["status"], "unknown");
}

#[tokio::test]
async fn replacement_keeps_issued_stock_and_its_verified_pre_import_copy() {
    use markiro_host::backup::Backups;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    let mut admin = admin().await;
    let (path, order) = seed(&admin).await;
    send(&admin, &path, &order).await;
    let epoch = &order["epoch"];
    let attempt = Uuid::new_v4();
    post(
        &admin,
        &path,
        json!({
            "kind":"recordStatus", "epoch":epoch, "orderId":EXTERNAL, "bufferStatus":"ACTIVE",
            "availableCount":2,
        }),
        StatusCode::OK,
    )
    .await;
    post(&admin, &path, json!({
        "kind":"beginReceive", "epoch":epoch, "orderId":EXTERNAL, "attemptId":attempt, "quantity":2,
    }), StatusCode::OK).await;
    post(&admin, &path, json!({
        "kind":"saveBlock", "epoch":epoch, "orderId":EXTERNAL, "attemptId":attempt, "blockId":BLOCK,
        "codes":[RAW, RAW_2],
    }), StatusCode::OK).await;

    let folder = admin.app.dir().join("backups");
    std::fs::create_dir_all(&folder).unwrap();
    let backups = Backups::new(
        admin.app.dir().to_path_buf(),
        folder,
        admin.app.dir().join("host.db"),
        admin.app.state.host_id.clone(),
    );
    admin.app.state = admin.app.state.clone().with_backups(backups);
    let mut import = cloud_import_request(IMPORT_ID, false);
    import["replacement"] = json!({"expectedRevision":host_revision(&admin.app).await,"history":history::request()["manifest"]});
    let imported = post(&admin, "/v1/office/import", import, StatusCode::OK).await;
    let file = admin
        .app
        .dir()
        .join(imported["replacement"]["backupFile"].as_str().unwrap());
    let old = SqlitePoolOptions::new()
        .connect_with(
            SqliteConnectOptions::new()
                .filename(file)
                .read_only(true)
                .immutable(true),
        )
        .await
        .unwrap();
    let copy_raw: Vec<String> =
        sqlx::query_scalar("SELECT raw FROM chz_order_codes WHERE order_local_id=? ORDER BY n")
            .bind(order["id"].as_str().unwrap())
            .fetch_all(&old)
            .await
            .unwrap();
    assert_eq!(copy_raw, [RAW, RAW_2]);

    let page = get(&admin, &format!("{path}/codes")).await;
    assert_eq!(page["codes"][0]["raw"], RAW);
    assert_eq!(page["codes"][1]["raw"], RAW_2);
    let product_exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM products WHERE id=?)")
            .bind(order["productId"].as_str().unwrap())
            .fetch_one(&admin.app.state.pool)
            .await
            .unwrap();
    assert!(!product_exists);
}

#[tokio::test]
async fn aborting_send_claim_cannot_regrant_a_delayed_or_replayed_attempt() {
    let admin = admin().await;
    let (path, order) = seed(&admin).await;
    for lost_before_grant in [false, true] {
        let attempt = Uuid::new_v4();
        let begin = json!({"kind":"beginSend", "epoch":order["epoch"], "attemptId":attempt});
        if !lost_before_grant {
            assert_eq!(
                post(&admin, &path, begin.clone(), StatusCode::OK).await["sendAllowed"],
                true
            );
        }
        let abort = json!({"kind":"abortSend", "epoch":order["epoch"], "attemptId":attempt});
        for _ in 0..2 {
            assert_eq!(
                post(&admin, &path, abort.clone(), StatusCode::OK).await["order"]["status"],
                "reserved"
            );
        }
        assert_eq!(
            post(&admin, &path, begin, StatusCode::OK).await["sendAllowed"],
            false
        );
    }
    send(&admin, &path, &order).await;
}

#[tokio::test]
async fn release_received_before_the_grant_prevents_late_allocation() {
    let admin = admin().await;
    let (path, order) = seed(&admin).await;
    send(&admin, &path, &order).await;
    post(&admin, &path, json!({
        "kind":"recordStatus", "epoch":order["epoch"], "orderId":EXTERNAL, "bufferStatus":"ACTIVE", "availableCount":2,
    }), StatusCode::OK).await;
    let attempt = Uuid::new_v4();
    let release = json!({"kind":"releaseReceive", "epoch":order["epoch"], "orderId":EXTERNAL, "attemptId":attempt});
    for _ in 0..2 {
        let reply = post(&admin, &path, release.clone(), StatusCode::OK).await;
        assert!(reply["order"]["receiveAttemptId"].is_null());
    }
    let late = json!({"kind":"beginReceive", "epoch":order["epoch"], "orderId":EXTERNAL, "attemptId":attempt, "quantity":1});
    assert_eq!(
        post(&admin, &path, late, StatusCode::OK).await["receiveAllowed"],
        false
    );
    let next = json!({"kind":"beginReceive", "epoch":order["epoch"], "orderId":EXTERNAL, "attemptId":Uuid::new_v4(), "quantity":1});
    assert_eq!(
        post(&admin, &path, next, StatusCode::OK).await["receiveAllowed"],
        true
    );
}

#[tokio::test]
async fn document_registry_prefers_the_earliest_deadline_across_fractional_seconds() {
    let admin = admin().await;
    let (path, order) = seed(&admin).await;
    send(&admin, &path, &order).await;
    post(&admin, &path, json!({
        "kind":"recordStatus", "epoch":order["epoch"], "orderId":EXTERNAL, "bufferStatus":"ACTIVE", "availableCount":2,
        "reportDueAt":"2026-10-21T21:00:00Z", "expiresAt":"2026-10-21T21:00:00.500Z",
    }), StatusCode::OK).await;
    let list = get(&admin, "/v1/office/chz-documents?type=order").await;
    assert_eq!(list["rows"][0]["expiryKind"], "application");
    assert_eq!(list["rows"][0]["expiresAt"], "2026-10-21T21:00:00Z");
}

#[tokio::test]
async fn print_ranges_are_retry_safe_and_keep_each_codes_first_confirmation() {
    let admin = admin().await;
    let (path, order) = seed(&admin).await;
    let epoch = &order["epoch"];
    send(&admin, &path, &order).await;
    post(
        &admin,
        &path,
        json!({
            "kind":"recordStatus", "epoch":epoch, "orderId":EXTERNAL, "bufferStatus":"ACTIVE",
            "availableCount":2, "expiresAt":null, "reportDueAt":null, "rejectionReason":null,
        }),
        StatusCode::OK,
    )
    .await;
    let attempt = Uuid::new_v4();
    post(&admin, &path, json!({
        "kind":"beginReceive", "epoch":epoch, "orderId":EXTERNAL, "attemptId":attempt, "quantity":2,
    }), StatusCode::OK).await;
    post(
        &admin,
        &path,
        json!({
            "kind":"saveBlock", "epoch":epoch, "orderId":EXTERNAL, "attemptId":attempt,
            "blockId":BLOCK, "codes":[RAW, RAW_2],
        }),
        StatusCode::OK,
    )
    .await;

    let print = format!("{path}/print");
    let start = |id, first, quantity, queue: Option<&str>| {
        json!({
            "kind":"begin", "id":id, "epoch":epoch, "first":first, "quantity":quantity,
            "template":"product_v1", "queue":queue,
        })
    };
    let pdf = Uuid::new_v4();
    post(&admin, &print, start(pdf, 1, 2, None), StatusCode::OK).await;
    post(
        &admin,
        &print,
        json!({
            "kind":"finish", "id":pdf, "epoch":epoch, "state":"saved", "spoolerId":null,
        }),
        StatusCode::OK,
    )
    .await;
    assert_eq!(get(&admin, &print).await["confirmedCount"], 0);

    let job = Uuid::new_v4();
    let begin = start(job, 1, 2, Some("Office queue"));
    assert_eq!(
        post(&admin, &print, begin.clone(), StatusCode::OK).await["allowed"],
        true
    );
    assert_eq!(
        post(&admin, &print, begin, StatusCode::OK).await["allowed"],
        false
    );
    post(
        &admin,
        &print,
        start(Uuid::new_v4(), 2, 1, Some("Other queue")),
        StatusCode::CONFLICT,
    )
    .await;
    post(
        &admin,
        &print,
        start(Uuid::new_v4(), 2, 2, None),
        StatusCode::BAD_REQUEST,
    )
    .await;
    post(
        &admin,
        &print,
        json!({
            "kind":"finish", "id":job, "epoch":epoch, "state":"queued", "spoolerId":5,
        }),
        StatusCode::OK,
    )
    .await;

    let confirm =
        |job, first, quantity| json!({"id":job,"epoch":epoch,"first":first,"quantity":quantity});
    let (status, invalid) = admin.call("PUT", &print, Some(confirm(job, 2, 2))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{invalid}");
    let (status, _) = admin.call("PUT", &print, Some(confirm(job, 2, 1))).await;
    assert_eq!(status, StatusCode::OK);
    let history = get(&admin, &print).await;
    assert_eq!(history["confirmedCount"], 1);
    assert!(history["codes"][0]["firstPrintedAt"].is_null());
    let first = history["codes"][1]["firstPrintedAt"].clone();
    assert!(first.is_string());
    assert_eq!(history["codes"][1]["firstJobId"], job.to_string());
    let reprint = Uuid::new_v4();
    post(
        &admin,
        &print,
        start(reprint, 2, 1, Some("Office queue")),
        StatusCode::OK,
    )
    .await;
    // A replay of an already stored confirmation changes nothing.
    let (status, _) = admin.call("PUT", &print, Some(confirm(job, 2, 1))).await;
    assert_eq!(status, StatusCode::OK);
    post(
        &admin,
        &print,
        json!({
            "kind":"finish", "id":reprint, "epoch":epoch, "state":"queued", "spoolerId":6,
        }),
        StatusCode::OK,
    )
    .await;
    let (status, _) = admin
        .call("PUT", &print, Some(confirm(reprint, 2, 1)))
        .await;
    assert_eq!(status, StatusCode::OK);
    let history = get(&admin, &print).await;
    assert_eq!(history["codes"][1]["firstPrintedAt"], first);
    assert_eq!(history["codes"][1]["firstJobId"], job.to_string());
    assert_eq!(history["jobs"].as_array().unwrap().len(), 3);
    assert!(!serde_json::to_string(&history).unwrap().contains(RAW));

    let remainder = Uuid::new_v4();
    post(
        &admin,
        &print,
        start(remainder, 1, 1, Some("Office queue")),
        StatusCode::OK,
    )
    .await;
    // A second office cannot extend an earlier partial confirmation
    // between this grant's history check and the handoff to Windows.
    let (status, error) = admin.call("PUT", &print, Some(confirm(job, 1, 2))).await;
    assert_eq!(status, StatusCode::CONFLICT, "{error}");
    assert_eq!(error["error"]["details"]["constraint"], "chz_print_pending");
    let range = get(&admin, &format!("{print}?first=1&quantity=1")).await;
    assert_eq!(range["rangeConfirmedCount"], 0);
    assert_eq!(range["confirmedCount"], 1);
    let (active, _) = admin
        .call("PUT", &print, Some(confirm(remainder, 1, 0)))
        .await;
    assert_eq!(active, StatusCode::CONFLICT);
    post(
        &admin,
        &print,
        json!({
            "kind":"finish", "id":remainder, "epoch":epoch, "state":"queued", "spoolerId":7,
        }),
        StatusCode::OK,
    )
    .await;
    let (status, _) = admin
        .call("PUT", &print, Some(confirm(remainder, 1, 1)))
        .await;
    assert_eq!(status, StatusCode::OK);
    let history = get(&admin, &print).await;
    let original = history["jobs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == job.to_string())
        .unwrap();
    assert_eq!(original["confirmedCount"], 1);
    assert!(original["nextFirst"].is_null());
    assert_eq!(history["codes"][0]["firstJobId"], remainder.to_string());
    let delayed = Uuid::new_v4();
    post(
        &admin,
        &print,
        start(delayed, 1, 1, Some("Office queue")),
        StatusCode::OK,
    )
    .await;
    let finish = |spooler_id: Option<u32>| {
        json!({
            "kind":"finish", "id":delayed, "epoch":epoch, "state":"unknown", "spoolerId":spooler_id,
        })
    };
    post(&admin, &print, finish(None), StatusCode::OK).await;
    let enriched = post(&admin, &print, finish(Some(8)), StatusCode::OK).await;
    assert_eq!(enriched["job"]["state"], "unknown");
    assert_eq!(enriched["job"]["spoolerId"], 8);
    assert_eq!(
        post(&admin, &print, finish(None), StatusCode::OK).await["job"]["spoolerId"],
        8
    );
    post(&admin, &print, finish(Some(9)), StatusCode::CONFLICT).await;

    let manually_confirmed = Uuid::new_v4();
    post(
        &admin,
        &print,
        start(manually_confirmed, 2, 1, Some("Office queue")),
        StatusCode::OK,
    )
    .await;
    admin.app.clock.advance(time::Duration::seconds(91));
    assert_eq!(
        admin
            .call("PUT", &print, Some(confirm(manually_confirmed, 2, 0)))
            .await
            .0,
        StatusCode::OK
    );
    let late = post(&admin, &print, json!({
        "kind":"finish", "id":manually_confirmed, "epoch":epoch, "state":"unknown", "spoolerId":10,
    }), StatusCode::OK).await;
    assert_eq!(late["job"]["state"], "confirmed");
    assert_eq!(late["job"]["confirmedCount"], 0);
    assert_eq!(late["job"]["spoolerId"], 10);

    let unauthorized = empty(with_device(request("GET", &print), &admin.key));
    assert_eq!(
        admin.app.send(unauthorized).await.0,
        StatusCode::UNAUTHORIZED
    );

    let audit = audit_trail(&admin.app, "chz.order.print").await;
    assert_eq!(
        audit
            .iter()
            .find(|row| row.6["event"] == "confirm" && row.6["jobId"] == remainder.to_string()),
        Some(&admin.row(
            "chz.order.print",
            "chz_order",
            order["id"].as_str().unwrap(),
            json!({
                "event":"confirm","jobId":remainder,"first":1,"quantity":1,"newConfirmations":1,
            }),
        )),
    );
}
