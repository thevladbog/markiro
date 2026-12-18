mod support;

use axum::http::StatusCode;
use serde_json::json;
use support::app::admin;

#[tokio::test]
async fn issue_is_retry_safe_and_boxes_only_leaves_pallet_counter_untouched() {
    let admin = admin().await;
    let path = "/v1/office/sscc/pools";
    let over = json!({"requestId":uuid::Uuid::new_v4(),"boxes":0,"pallets":10001,"copies":10});
    assert!(admin
        .call("POST", path, Some(over))
        .await
        .0
        .is_client_error());
    let body = json!({"requestId":uuid::Uuid::new_v4(),"boxes":120,"pallets":0,"copies":0});
    let counters = || admin.call("GET", "/v1/office/sscc", None);
    let before = counters().await.1;
    let (status, roll) = admin.call("POST", path, Some(body.clone())).await;
    assert_eq!(status, StatusCode::OK, "{roll}");
    let year = &roll["createdAt"].as_str().unwrap()[2..4];
    assert_eq!(roll["number"], format!("P{year}001"));
    assert!(roll.get("shiftLabel").is_none());
    assert_eq!(roll["items"].as_array().unwrap().len(), 120);
    assert_eq!(admin.call("POST", path, Some(body)).await.1, roll);
    let after = counters().await.1;
    for (a, b) in before["counters"]
        .as_array()
        .unwrap()
        .iter()
        .zip(after["counters"].as_array().unwrap())
    {
        let delta = if a["extension"] == 0 { 120 } else { 0 };
        assert_eq!(a["nextSerial"].as_u64().unwrap() + delta, b["nextSerial"]);
    }
    let next = json!({"requestId":uuid::Uuid::new_v4(),"boxes":1,"pallets":0,"copies":0});
    let (_, second) = admin.call("POST", path, Some(next)).await;
    assert_eq!(second["number"], format!("P{year}002"));
    let list = admin.call("GET", path, None).await.1;
    assert_eq!(list["pools"][0]["number"], second["number"]);
    assert_eq!(list["pools"][1]["number"], roll["number"]);
}

#[tokio::test]
async fn pool_numbers_backfill_in_creation_order_and_restart_each_year() {
    use sqlx::Connection;
    let mut db = sqlx::SqliteConnection::connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql(
        "CREATE TABLE sscc_pools(id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
        INSERT INTO sscc_pools VALUES ('z','2025-12-31T23:59:59Z'),
        ('b','2026-01-01T00:00:00Z'),('a','2026-01-01T00:00:00Z');",
    )
    .execute(&mut db)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!("../migrations/0080_pool_numbers.sql"))
        .execute(&mut db)
        .await
        .unwrap();
    let numbers: Vec<String> = sqlx::query_scalar("SELECT number FROM sscc_pools ORDER BY rowid")
        .fetch_all(&mut db)
        .await
        .unwrap();
    assert_eq!(numbers, ["P25001", "P26001", "P26002"]);
    let thousandth: String = sqlx::query_scalar(
        "INSERT INTO sscc_pools(id,created_at,pool_seq) VALUES('x','2026-03-15T12:00:00Z',1000) RETURNING number",
    ).fetch_one(&mut db).await.unwrap();
    assert_eq!(thousandth, "P261000");
}

use serde_json::Value;
use support::app::{
    empty, json as json_request, pair_device, plan_shift, request, shift_body, shift_setup,
    with_device, Admin,
};
async fn select_line(admin: &Admin, key: &str, line: &str) {
    let (status, body) = admin
        .app
        .send(json_request(
            with_device(request("PUT", "/v1/device/line"), key),
            json!({ "lineId": line }),
        ))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
}

/// A device request with `key`; returns the status and the body.
async fn device_call(
    admin: &Admin,
    key: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let builder = with_device(request(method, path), key);
    match body {
        Some(body) => admin.app.send(json_request(builder, body)).await,
        None => admin.app.send(empty(builder)).await,
    }
}

#[tokio::test]
async fn incomplete_restore_holds_only_new_issuance_on_disputed_counters() {
    let admin = admin().await;
    let roll = |boxes, pallets| json!({"requestId":uuid::Uuid::new_v4(),"boxes":boxes,"pallets":pallets,"copies":if pallets == 0 { 0 } else { 1 }});
    let block =
        || json!({"requestId":uuid::Uuid::new_v4(),"issuerPrefix":"460068200","extension":0});
    let issue = |body| admin.call("POST", "/v1/office/sscc/pools", Some(body));
    let reserve = |body| {
        device_call(
            &admin,
            &admin.key,
            "POST",
            "/v1/device/sscc/blocks",
            Some(body),
        )
    };
    let old_roll = roll(2, 0);
    let old_block = block();
    let rolled = issue(old_roll.clone()).await;
    let reserved = reserve(old_block.clone()).await;
    assert_eq!(rolled.0, StatusCode::OK);
    assert_eq!(reserved.0, StatusCode::OK);

    // Three 50k rolls outside the copy exceed the 100k restore margin.
    sqlx::query("UPDATE sscc_counters SET history_incomplete=1,next_serial=110000 WHERE issuer_prefix='460068200' AND extension=0")
        .execute(&admin.app.state.pool).await.unwrap();
    let since = "2026-10-09T15:00:00Z";
    sqlx::query("UPDATE site SET facts_held_since=? WHERE id=1")
        .bind(since)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    assert_eq!(reserve(old_block).await, reserved);
    let mut safe = block();
    safe["extension"] = json!(1);
    assert_eq!(reserve(safe).await.0, StatusCode::OK);
    let counters = || admin.call("GET", "/v1/office/sscc", None);
    let before = counters().await;
    let new_roll = roll(1, 1);
    let new_block = block();
    for (status, error) in [
        issue(new_roll.clone()).await,
        reserve(new_block.clone()).await,
    ] {
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{error}");
        assert_eq!(error["error"]["code"], "restore_pending");
        assert_eq!(error["error"]["details"], json!({"since":since}));
    }
    assert_eq!(counters().await, before);
    let counter = before.1["counters"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["extension"] == 0)
        .unwrap();
    let advanced = admin
        .call(
            "PUT",
            "/v1/office/sscc/counters/460068200/0",
            Some(json!({"expectedRev":counter["rev"],"nextSerial":160000})),
        )
        .await;
    assert_eq!(advanced.0, StatusCode::OK, "{advanced:?}");
    assert_eq!(
        reserve(new_block.clone()).await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    sqlx::query("UPDATE site SET facts_held_since=NULL WHERE id=1")
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    assert_eq!(issue(old_roll).await, rolled);
    assert_eq!(issue(new_roll).await.0, StatusCode::OK);
    assert_eq!(reserve(new_block).await.1["fromSerial"], 160001);
}

#[tokio::test]
async fn concurrent_claim_has_one_winner_and_one_replay() {
    let admin = admin().await;
    let setup = shift_setup(&admin).await;
    let (_, second) = pair_device(&admin.app, "station").await;
    sqlx::query("UPDATE lines SET max_stations=2 WHERE id=?")
        .bind(&setup.line)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let mut body = shift_body(&setup);
    body["ssccPool"] = json!({"source":"general","order":"BM"});
    let shift = plan_shift(&admin, body.clone()).await;
    assert_eq!(shift["ssccPool"], body["ssccPool"]);
    for key in [&admin.key, &second] {
        select_line(&admin, key, &setup.line).await;
        let (status, result) = device_call(
            &admin,
            key,
            "POST",
            &format!("/v1/device/shifts/{}/enter", shift["id"].as_str().unwrap()),
            Some(json!({"supports":["sscc_pool","multi-station-v1","sscc-extensions-v1"]})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{result}");
        assert_eq!(result["snapshot"]["ssccPool"], body["ssccPool"]);
    }
    let (_, registry) = admin.call("GET", "/v1/office/sscc/pools", None).await;
    let stations: Vec<_> = registry["devices"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|device| device["lineId"] == setup.line && device["kind"] == "station")
        .collect();
    assert_eq!(stations.len(), 2);
    assert!(stations
        .iter()
        .all(|device| device["lineName"] == "Линия 1"));
    let (_, org) = admin.call("GET", "/v1/office/org", None).await;
    let (status,result)=admin.call("PUT","/v1/office/org",Some(json!({
        "name":org["name"],"inn":org["inn"],"gln":"4601234000017","gs1Prefixes":org["gs1Prefixes"],
        "timeZone":org["timeZone"],"expectedRev":org["rev"]
    }))).await;
    assert_eq!(status, StatusCode::CONFLICT, "{result}");
    assert_eq!(result["error"]["details"]["constraint"], "sscc_pool");
    let (_, roll) = admin
        .call(
            "POST",
            "/v1/office/sscc/pools",
            Some(json!({"requestId":uuid::Uuid::new_v4(),"boxes":2,"pallets":0,"copies":0})),
        )
        .await;
    let claim = json!({"requestId":uuid::Uuid::new_v4(),"kind":"box","shiftId":shift["id"],"sscc":roll["items"][0]["sscc"]});
    let ask = |key| {
        device_call(
            &admin,
            key,
            "POST",
            "/v1/device/sscc/claim",
            Some(claim.clone()),
        )
    };
    let (a, b) = tokio::join!(ask(&admin.key), ask(&second));
    let (win, lose, key) = if a.0 == StatusCode::OK {
        (a, b, &admin.key)
    } else {
        (b, a, &second)
    };
    assert_eq!(win.0, StatusCode::OK, "{win:?} {lose:?}");
    assert_eq!(lose.0, StatusCode::CONFLICT);
    assert_eq!(win, ask(key).await);
    assert_eq!(win.1["block"]["fromSerial"], 1500);
    use support::app::{accepted, box_closed, box_id, fact, instant, ok_scan, receipts, record_id};
    let id = shift["id"].as_str().unwrap();
    let mut close = box_closed(
        &box_id(1),
        &win.1["block"],
        1500,
        &[1],
        &instant(1, 0),
        &instant(2, 0),
    );
    close["sscc"] = win.1["sscc"].clone();
    let batch = [
        fact(
            &record_id(1),
            "scan",
            id,
            ok_scan(1, &box_id(1), &instant(1, 0)),
        ),
        fact(&record_id(2), "box_closed", id, close),
    ];
    assert_eq!(
        receipts(&admin.app, key, &batch).await,
        vec![accepted(&record_id(1)), accepted(&record_id(2))]
    );
    assert_eq!(ask(key).await.0, StatusCode::CONFLICT);
    let list = admin.call("GET", "/v1/office/sscc/pools", None).await.1;
    assert_eq!(list["pools"][0]["used"], 1);
    assert_eq!(list["pools"][0]["freeBoxes"], 1);
    let rows = admin
        .call(
            "GET",
            &format!("/v1/office/shifts/{id}/export-source"),
            None,
        )
        .await
        .1;
    assert_eq!(rows["boxes"][0]["sscc"], win.1["sscc"], "{rows}");
    assert_eq!(rows["items"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn dedicated_roll_copies_spoilage_and_exclusive_offline_stock() {
    use support::app::{pallet_shift_body, pallet_template};
    let admin = admin().await;
    let setup = shift_setup(&admin).await;
    let template = pallet_template(&admin).await;
    let mut body = pallet_shift_body(&setup, &template);
    body["ssccPool"] = json!({"source":"shift","order":"MBP"});
    let shift = plan_shift(&admin, body.clone()).await;
    let id = shift["id"].as_str().unwrap();
    let (_,issued)=admin.call("POST","/v1/office/sscc/pools",Some(json!({"requestId":uuid::Uuid::new_v4(),"shiftId":id,"boxes":112,"pallets":2,"copies":2}))).await;
    let items = issued["items"]
        .as_array()
        .unwrap_or_else(|| panic!("{issued}"));
    assert_eq!(items.len(), 114);
    let label = &issued["shiftLabel"];
    assert_eq!(label["number"], shift["number"]);
    assert_eq!(label["productionDate"], "2026-10-08");
    assert_eq!(label["boxCapacity"], 12);
    assert_eq!(label["palletBoxCapacity"], 40);
    assert_eq!(label["product"]["printName"], "Молоко 3,2%");
    assert_eq!(label["product"]["gtin14"], "04600682000013");
    assert_eq!(label["palletTemplateId"], template);
    assert_eq!(items[0]["kind"], "pallet");
    assert_eq!(items[1]["position"], 3);
    assert_eq!(items[57]["position"], 59);
    assert_eq!(items[113]["position"], 116);
    let path = format!("/v1/office/sscc/pools/{}", issued["id"].as_str().unwrap());
    let action = |payload| admin.call("POST", &path, Some(payload));
    let printed = action(json!({"action":"printed","position":58})).await;
    assert_eq!(printed.1["printed"], 58, "{printed:?}");
    assert_eq!(
        action(json!({"action":"spoil","sscc":items[1]["sscc"]}))
            .await
            .1["freeBoxes"],
        111
    );
    select_line(&admin, &admin.key, &setup.line).await;
    let device = device_call(&admin, &admin.key, "GET", "/v1/device", None)
        .await
        .1;
    let assign =
        action(json!({"action":"assign","shiftId":id,"deviceId":device["id"],"from":2,"to":2}))
            .await;
    assert_eq!(assign.1["freePallets"], 1, "{assign:?}");
    let enter = format!("/v1/device/shifts/{id}/enter");
    assert_ne!(
        device_call(&admin, &admin.key, "POST", &enter, Some(json!({})))
            .await
            .0,
        StatusCode::OK
    );
    let entered = device_call(
        &admin,
        &admin.key,
        "POST",
        &enter,
        Some(json!({"supports":["sscc_pool","multi-station-v1","sscc-extensions-v1"]})),
    )
    .await;
    assert_eq!(entered.0, StatusCode::OK, "{entered:?}");
    // A catalog edit after opening must not change the data on a new roll.
    sqlx::query("UPDATE products SET print_name='Другой товар', shelf_life_days=3 WHERE id=?")
        .bind(&setup.product)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let detail = admin.call("GET", &path, None).await.1;
    assert_eq!(detail["shiftLabel"], *label);
    assert_eq!(label["product"]["shelfLifeDays"], 10);
    let stock = device_call(
        &admin,
        &admin.key,
        "GET",
        &format!("/v1/device/sscc/stock/{id}"),
        None,
    )
    .await;
    assert_eq!(
        stock.1["assigned"][0]["sscc"], items[0]["sscc"],
        "{stock:?}"
    );
    assert_eq!(stock.1["pallets"], 2);
    let extra=admin.call("POST","/v1/office/sscc/pools",Some(json!({"requestId":uuid::Uuid::new_v4(),"shiftId":id,"boxes":20,"pallets":0,"copies":0}))).await;
    assert_eq!(extra.1["freeBoxes"], 20);
    let general = admin
        .call(
            "POST",
            "/v1/office/sscc/pools",
            Some(json!({"requestId":uuid::Uuid::new_v4(),"boxes":1,"pallets":0,"copies":0})),
        )
        .await;
    for sscc in [
        &general.1["items"][0]["sscc"],
        &items[1]["sscc"],
        &items[0]["sscc"],
    ] {
        let refused = device_call(
            &admin,
            &admin.key,
            "POST",
            "/v1/device/sscc/claim",
            Some(json!({"requestId":uuid::Uuid::new_v4(),"kind":"box","shiftId":id,"sscc":sscc})),
        )
        .await;
        assert_eq!(refused.0, StatusCode::CONFLICT, "{refused:?}");
    }
}

#[tokio::test]
async fn pool_only_edits_are_validated_persisted_and_audited() {
    let a = admin().await;
    let setup = shift_setup(&a).await;
    let shift = plan_shift(&a, shift_body(&setup)).await;
    let id = shift["id"].as_str().unwrap();
    let path = format!("/v1/office/shifts/{id}");
    let update = |rev: Value, pool: Value| {
        a.call(
            "PUT",
            &path,
            Some(json!({"expectedRev":rev,"ssccPool":pool})),
        )
    };
    let invalid = update(
        shift["rev"].clone(),
        json!({"source":"general","order":"PBM"}),
    )
    .await;
    assert!(invalid.0.is_client_error(), "{invalid:?}");
    let policy = json!({"source":"general","order":"MB"});
    let (status, changed) = update(shift["rev"].clone(), policy.clone()).await;
    assert_eq!(status, StatusCode::OK, "{changed}");
    assert_eq!(changed["ssccPool"], policy);
    let (status, cleared) = update(changed["rev"].clone(), Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{cleared}");
    assert!(cleared.get("ssccPool").is_none());
    let row = |from: Value, to: Value| {
        a.row(
            "shift.update",
            "shift",
            id,
            json!({"changed":["ssccPool"],"ssccPool":{"from":from,"to":to}}),
        )
    };
    assert_eq!(
        support::app::audit_trail(&a.app, "shift.update").await,
        vec![row(Value::Null, policy.clone()), row(policy, Value::Null)]
    );
}

#[tokio::test]
async fn uncertain_stock_cannot_be_reused_until_physically_verified() {
    let a = admin().await;
    let path = "/v1/office/sscc/pools";
    let (_, issued) = a
        .call(
            "POST",
            path,
            Some(json!({"requestId":uuid::Uuid::new_v4(),"boxes":2,"pallets":0,"copies":0})),
        )
        .await;
    let id = issued["id"].as_str().unwrap();
    let one = format!("{path}/{id}");
    sqlx::query("UPDATE sscc_pool_items SET held_at='restore' WHERE pool_id=?")
        .bind(id)
        .execute(&a.app.state.pool)
        .await
        .unwrap();
    let (_, roll) = a.call("GET", &one, None).await;
    assert_eq!(roll["freeBoxes"], 0);
    assert_eq!(roll["items"][0]["status"], "held");
    let label = &roll["items"][0]["sscc"];
    let (_, verified) = a
        .call("POST", &one, Some(json!({"action":"verify","sscc":label})))
        .await;
    assert_eq!(verified["freeBoxes"], 1);
    assert_eq!(verified["items"][1]["status"], "held");
}
