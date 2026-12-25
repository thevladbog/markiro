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
    assert_eq!(list["pools"][1]["hasShiftLabel"], false);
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
async fn conditional_stock_binds_the_checked_grants_device_and_restore_epoch() {
    let a = admin().await;
    let setup = shift_setup(&a).await;
    let (other, second) = pair_device(&a.app, "station").await;
    sqlx::query("UPDATE lines SET max_stations=2 WHERE id=?")
        .bind(&setup.line)
        .execute(&a.app.state.pool)
        .await
        .unwrap();
    let mut body = shift_body(&setup);
    body["ssccPool"] = json!({"source":"general","order":"BM"});
    let shift = plan_shift(&a, body).await;
    let id = shift["id"].as_str().unwrap();
    for key in [&a.key, &second] {
        select_line(&a, key, &setup.line).await;
        let (status, result) = device_call(
            &a,
            key,
            "POST",
            &format!("/v1/device/shifts/{id}/enter"),
            Some(json!({"supports":["sscc_pool","multi-station-v1","sscc-extensions-v1"]})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{result}");
    }
    let (_, roll) = a
        .call(
            "POST",
            "/v1/office/sscc/pools",
            Some(json!({"requestId":uuid::Uuid::new_v4(),"boxes":2,"pallets":0,"copies":0})),
        )
        .await;
    let path = format!("/v1/device/sscc/stock/{id}");
    let get = async |key: &str, version: &str| {
        let (status, result) =
            device_call(&a, key, "GET", &format!("{path}?ifVersion={version}"), None).await;
        assert_eq!(status, StatusCode::OK, "{result}");
        result
    };
    // Older stations receive exactly the previous response.
    let legacy = device_call(&a, &a.key, "GET", &path, None).await.1;
    assert_eq!(legacy, json!({"boxes":2,"pallets":0,"assigned":[]}));
    let first = get(&second, "").await;
    let version = first["version"].as_str().expect("full versioned stock");
    assert_eq!(version.len(), 64);
    assert_eq!(get(&second, version).await, json!({"unchanged":version}));
    let other_station = get(&a.key, version).await;
    assert_eq!(other_station["assigned"], json!([]));
    assert_ne!(other_station["version"], version);

    // Assignment moves a box from free to dedicated without changing the total.
    let action = format!("/v1/office/sscc/pools/{}", roll["id"].as_str().unwrap());
    let (status, result) = a
        .call(
            "POST",
            &action,
            Some(json!({"action":"assign","shiftId":id,"deviceId":other,"from":1,"to":1})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    let assigned = get(&second, version).await;
    assert_eq!(assigned["boxes"], first["boxes"]);
    assert_eq!(assigned["assigned"][0]["sscc"], roll["items"][0]["sscc"]);
    assert_ne!(assigned["version"], version);
    let version = assigned["version"].as_str().unwrap();
    assert_eq!(get(&second, version).await, json!({"unchanged":version}));
    // Two snapshots with one claimed and one assigned box each. Even the
    // length of the assignment list stays the same while its contents change.
    let (status, result) = a
        .call(
            "POST",
            &action,
            Some(json!({"action":"assign","shiftId":id,"deviceId":other,"from":2,"to":2})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    let select_assignment = async |position: i64| {
        sqlx::query("UPDATE sscc_pool_items SET assigned=(position=?) WHERE pool_id=?")
            .bind(position)
            .bind(roll["id"].as_str().unwrap())
            .execute(&a.app.state.pool)
            .await
            .unwrap();
    };
    select_assignment(1).await;
    let before = get(&second, version).await;
    select_assignment(2).await;
    let assigned = get(&second, before["version"].as_str().unwrap()).await;
    assert_eq!(assigned["boxes"], before["boxes"]);
    assert_eq!(assigned["pallets"], before["pallets"]);
    assert_eq!(assigned["assigned"].as_array().unwrap().len(), 1);
    assert_eq!(assigned["assigned"][0]["sscc"], roll["items"][1]["sscc"]);
    assert_ne!(assigned["version"], before["version"]);
    let version = assigned["version"].as_str().unwrap();
    sqlx::query("UPDATE site SET restore_epoch=? WHERE id=1")
        .bind(uuid::Uuid::new_v4().to_string())
        .execute(&a.app.state.pool)
        .await
        .unwrap();
    let restored = get(&second, version).await;
    assert_eq!(restored["assigned"], assigned["assigned"]);
    assert_ne!(restored["version"], version);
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
async fn dedicated_roll_locks_label_fields_from_issue_even_before_paper_is_confirmed() {
    use support::app::{audit_trail, host_revision, office_template};
    let a = admin().await;
    let setup = shift_setup(&a).await;
    let another = office_template(&a, "box", true, Value::Null).await;
    let mut body = shift_body(&setup);
    body["ssccPool"] = json!({"source":"shift","order":"BM"});
    let shift = plan_shift(&a, body).await;
    let id = shift["id"].as_str().unwrap();
    let path = format!("/v1/office/shifts/{id}");
    let (status, roll) = a
        .call(
            "POST",
            "/v1/office/sscc/pools",
            Some(json!({
                "requestId":uuid::Uuid::new_v4(),"shiftId":id,"boxes":2,"pallets":0,"copies":0
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{roll}");
    assert_eq!(roll["shiftLabel"]["productionDate"], "2026-10-08");
    assert_eq!(roll["shiftLabel"]["boxCapacity"], 12);
    let url = format!("/v1/office/sscc/pools/{}", roll["id"].as_str().unwrap());
    let revision = host_revision(&a.app).await;
    for printed in [0, 2] {
        let current = if printed == 0 {
            roll.clone()
        } else {
            a.call(
                "POST",
                &url,
                Some(json!({"action":"printed","position":printed})),
            )
            .await
            .1
        };
        assert_eq!(current["printed"], printed);
        for mut edit in [
            json!({"productionDate":"2026-10-12","boxCapacity":6}),
            json!({"productionDate":"2026-10-12"}),
            json!({"boxCapacity":6}),
            json!({"boxTemplateId":another}),
            json!({"lotNumber":"B42"}),
        ] {
            edit["expectedRev"] = shift["rev"].clone();
            let (status, error) = a.call("PUT", &path, Some(edit)).await;
            assert_eq!(status, StatusCode::CONFLICT, "{error}");
            assert_eq!(error["error"]["details"]["constraint"], "sscc_pool");
        }
        assert_eq!(host_revision(&a.app).await, revision);
        assert!(audit_trail(&a.app, "shift.update").await.is_empty());
        assert_eq!(a.call("GET", &path, None).await.1, shift);
        assert_eq!(a.call("GET", &url, None).await.1, current);
    }
    let (status, changed) = a
        .call(
            "PUT",
            &path,
            Some(json!({
                "expectedRev":shift["rev"],"plannedQty":96,"plannedDate":"2026-10-12",
                "boxCapacity":12,"boxTemplateId":setup.template,"productionDate":"2026-10-08"
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{changed}");
    assert_eq!(changed["plannedQty"], 96);
    assert_eq!(changed["plannedDate"], "2026-10-12");
    assert_eq!(
        a.call("GET", &url, None).await.1["shiftLabel"],
        roll["shiftLabel"]
    );
    // A held roll can still return to service after inspection. Only permanent
    // spoilage of every label releases the plan, never the history.
    sqlx::query("UPDATE sscc_pool_items SET held_at='restore' WHERE pool_id=?")
        .bind(roll["id"].as_str().unwrap())
        .execute(&a.app.state.pool)
        .await
        .unwrap();
    let update = || {
        a.call(
            "PUT",
            &path,
            Some(json!({
                "expectedRev":changed["rev"],"productionDate":"2026-10-12","boxCapacity":6
            })),
        )
    };
    for item in roll["items"].as_array().unwrap() {
        assert_eq!(update().await.0, StatusCode::CONFLICT);
        assert_eq!(
            a.call(
                "POST",
                &url,
                Some(json!({
                    "action":"spoil","sscc":item["sscc"]
                }))
            )
            .await
            .0,
            StatusCode::OK
        );
    }
    let (status, changed) = update().await;
    assert_eq!(status, StatusCode::OK, "{changed}");
    assert_eq!(changed["boxCapacity"], 6);
    assert_eq!(
        a.call("GET", &url, None).await.1["shiftLabel"],
        roll["shiftLabel"]
    );
    let (_, replacement) = a
        .call(
            "POST",
            "/v1/office/sscc/pools",
            Some(json!({
                "requestId":uuid::Uuid::new_v4(),"shiftId":id,"boxes":2,"pallets":0,"copies":0
            })),
        )
        .await;
    assert_eq!(replacement["shiftLabel"]["boxCapacity"], 6);
    assert_eq!(replacement["shiftLabel"]["productionDate"], "2026-10-12");
}

#[tokio::test]
async fn dedicated_roll_replays_issued_product_lot_and_layout_through_first_entry() {
    let a = admin().await;
    let setup = shift_setup(&a).await;
    sqlx::query("UPDATE label_templates SET spec=json_set(spec,'$.elements',json(?)) WHERE id=?")
        .bind(json!([{"kind":"field","field":"shift.lotNumber"}]).to_string())
        .bind(&setup.template)
        .execute(&a.app.state.pool)
        .await
        .unwrap();
    let mut body = shift_body(&setup);
    body["lotNumber"] = json!("A123");
    body["ssccPool"] = json!({"source":"shift","order":"BM"});
    let shift = plan_shift(&a, body).await;
    let id = shift["id"].as_str().unwrap();
    let make =
        || json!({"requestId":uuid::Uuid::new_v4(),"shiftId":id,"boxes":2,"pallets":0,"copies":0});
    let issue = |request| a.call("POST", "/v1/office/sscc/pools", Some(request));
    let request = make();
    let (status, roll) = issue(request.clone()).await;
    assert_eq!(status, StatusCode::OK, "{roll}");
    let url = format!("/v1/office/sscc/pools/{}", roll["id"].as_str().unwrap());
    let label = &roll["shiftLabel"];
    assert_eq!(label["lotNumber"], "A123");
    let (status, error) = a
        .call(
            "PUT",
            &format!("/v1/office/shifts/{id}"),
            Some(json!({
                "expectedRev":shift["rev"],"lotNumber":null
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{error}");
    assert_eq!(error["error"]["details"]["constraint"], "sscc_pool");
    sqlx::query("UPDATE products SET print_name='Другой товар', shelf_life_days=3 WHERE id=?")
        .bind(&setup.product)
        .execute(&a.app.state.pool)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE label_templates SET spec=json_set(spec,'$.widthMm',100),rev=rev+1 WHERE id=?",
    )
    .bind(&setup.template)
    .execute(&a.app.state.pool)
    .await
    .unwrap();
    assert_eq!(a.call("GET", &url, None).await.1, roll);
    assert_eq!(issue(request).await.1, roll);
    assert_eq!(label["boxTemplate"]["spec"]["widthMm"], 58);
    assert_eq!(issue(make()).await.1["shiftLabel"], *label);
    select_line(&a, &a.key, &setup.line).await;
    let (status, entered) = device_call(
        &a,
        &a.key,
        "POST",
        &format!("/v1/device/shifts/{id}/enter"),
        Some(
            json!({"supports":["sscc_pool","lot-number","multi-station-v1","sscc-extensions-v1"]}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{entered}");
    for key in ["product", "boxTemplate", "lotNumber"] {
        assert_eq!(entered["snapshot"][key], label[key]);
    }
    assert_eq!(issue(make()).await.1["shiftLabel"], *label);
    let (status, repeat) = a
        .call(
            "POST",
            &url,
            Some(json!({
                "action":"reprint","sscc":roll["items"][0]["sscc"]
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{repeat}");
    assert_eq!(repeat, roll);
}

#[tokio::test]
async fn upgrade_uses_only_a_snapshot_that_predates_the_legacy_roll() {
    use markiro_host::{
        backup::{copy::make_copy, Backups},
        restore::restore,
        server::AppState,
    };
    use markiro_proto::backup::BackupTrigger;
    use sqlx::Connection;
    use support::app::{bootstrap_body, host_revision, login};
    use support::backup::{stop, worker_conn};
    let mut a = admin().await;
    let setup = shift_setup(&a).await;
    let mut body = shift_body(&setup);
    body["ssccPool"] = json!({"source":"shift","order":"BM"});
    let planned = plan_shift(&a, body.clone()).await;
    let shift = plan_shift(&a, body).await;
    let id = shift["id"].as_str().unwrap();
    let issue = |id: &str| {
        a.call(
            "POST",
            "/v1/office/sscc/pools",
            Some(json!({
                "requestId":uuid::Uuid::new_v4(),"shiftId":id,"boxes":2,"pallets":0,"copies":0
            })),
        )
    };
    let (status, pending) = issue(planned["id"].as_str().unwrap()).await;
    assert_eq!(status, StatusCode::OK, "{pending}");
    let (status, before) = issue(id).await;
    assert_eq!(status, StatusCode::OK, "{before}");
    select_line(&a, &a.key, &setup.line).await;
    let (status, entered) = device_call(
        &a,
        &a.key,
        "POST",
        &format!("/v1/device/shifts/{id}/enter"),
        Some(json!({"supports":["sscc_pool","multi-station-v1","sscc-extensions-v1"]})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{entered}");
    let (status, after) = issue(id).await;
    assert_eq!(status, StatusCode::OK, "{after}");
    // Both records share the same clock tick. The audit sequence, not a
    // comparison of timestamps, proves the order of the transactions.
    assert_eq!(before["createdAt"], after["createdAt"]);
    // Simulate the last release in a throwaway test database. Only the
    // fixture loses the two new tables before the real backup and restore.
    let mut conn = worker_conn(&a.app).await;
    sqlx::raw_sql(
        "DROP VIEW sscc_usable_shift_pools;
         DROP TABLE sscc_pool_labels;
         DROP TRIGGER sscc_pool_issued;
         DROP TABLE sscc_pool_number_floors;
         DELETE FROM _sqlx_migrations WHERE version IN (84,85);
         UPDATE products SET shelf_life_days=3;",
    )
    .execute(&mut conn)
    .await
    .unwrap();
    let dir = a.app.dir().join("backups");
    std::fs::create_dir_all(&dir).unwrap();
    let copy = make_copy(
        &mut conn,
        &dir,
        a.app.state.now(),
        BackupTrigger::Scheduled,
        &a.app.state.host_id,
    )
    .await
    .unwrap();
    conn.close().await.unwrap();
    let paths = stop(&a.app).await;
    restore(&paths, &dir.join(copy.file), false, a.app.state.now())
        .await
        .unwrap();
    let db = markiro_host::db::open(&paths.database_file())
        .await
        .unwrap();
    let host = a.app.state.host_id.clone();
    a.app.state = AppState::new(db, host.clone(), a.app.clock.clone())
        .with_backups(Backups::from_paths(&paths, host));
    let user = &bootstrap_body()["admin"];
    a.token = login(
        &a.app,
        &a.key,
        user["login"].as_str().unwrap(),
        user["password"].as_str().unwrap(),
    )
    .await;
    let revision = host_revision(&a.app).await;
    let (status, error) = a
        .call(
            "PUT",
            &format!("/v1/office/shifts/{}", planned["id"].as_str().unwrap()),
            Some(json!({"expectedRev":planned["rev"],"boxCapacity":6})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{error}");
    assert_eq!(error["error"]["details"]["constraint"], "sscc_pool");
    assert_eq!(host_revision(&a.app).await, revision);
    assert_eq!(
        a.call("POST", "/v1/office/backups/resume", None).await.0,
        StatusCode::OK
    );
    let url = |roll: &Value| format!("/v1/office/sscc/pools/{}", roll["id"].as_str().unwrap());
    let (status, list) = a.call("GET", "/v1/office/sscc/pools", None).await;
    assert_eq!(status, StatusCode::OK, "{list}");
    let pools = list["pools"].as_array().unwrap();
    for (roll, saved) in [(&pending, false), (&before, false), (&after, true)] {
        let row = pools.iter().find(|p| p["id"] == roll["id"]).unwrap();
        assert_eq!(row["hasShiftLabel"], saved);
        assert!(row.get("shiftLabel").is_none());
    }
    for roll in [&pending, &before] {
        let (status, uncertain) = a.call("GET", &url(roll), None).await;
        assert_eq!(status, StatusCode::OK, "{uncertain}");
        assert_eq!(uncertain["items"][0]["sscc"], roll["items"][0]["sscc"]);
        assert_eq!(uncertain["items"][0]["status"], "held");
        assert_eq!(uncertain["shiftLabel"], Value::Null);
    }
    let (_, proven) = a.call("GET", &url(&after), None).await;
    assert_eq!(proven["shiftLabel"], after["shiftLabel"]);
    assert_eq!(proven["shiftLabel"]["product"]["shelfLifeDays"], 10);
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
    assert_eq!(issued["hasShiftLabel"], true);
    let label = &issued["shiftLabel"];
    assert_eq!(label["number"], shift["number"]);
    assert_eq!(label["productionDate"], "2026-10-08");
    assert_eq!(label["boxCapacity"], 12);
    assert_eq!(label["palletBoxCapacity"], 40);
    assert_eq!(label["product"]["printName"], "Молоко 3,2%");
    assert_eq!(label["product"]["gtin14"], "04600682000013");
    assert_eq!(label["palletTemplateId"], template);
    for mut edit in [
        json!({"palletBoxCapacity":30}),
        json!({"palletTemplateId":setup.template}),
    ] {
        edit["expectedRev"] = shift["rev"].clone();
        let (status, error) = admin
            .call("PUT", &format!("/v1/office/shifts/{id}"), Some(edit))
            .await;
        assert_eq!(status, StatusCode::CONFLICT, "{error}");
        assert_eq!(error["error"]["details"]["constraint"], "sscc_pool");
    }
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
