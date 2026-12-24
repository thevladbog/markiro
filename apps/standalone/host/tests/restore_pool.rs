mod support;
use markiro_host::{
    backup::{copy::make_copy, Backups},
    restore::restore,
    server::AppState,
};
use markiro_proto::backup::BackupTrigger;
use serde_json::{json, Value};
use sqlx::Connection;
use support::app::*;
use support::backup::{stop, worker_conn};

async fn post(a: &Admin, path: &str, data: Value) -> Value {
    let (status, response) = a
        .app
        .send(support::app::json(
            with_device(request("POST", path), &a.key),
            data,
        ))
        .await;
    assert!(status.is_success(), "device op: {status}");
    response
}
async fn issue(a: &Admin, shift: Option<&str>) -> Value {
    let data =
        json!({"requestId":uuid::Uuid::new_v4(),"shiftId":shift,"boxes":2,"pallets":0,"copies":0});
    let (s, r) = a.call("POST", "/v1/office/sscc/pools", Some(data)).await;
    assert!(s.is_success());
    r
}
async fn backup(a: &Admin) -> std::path::PathBuf {
    let dir = a.app.dir().join("backups");
    std::fs::create_dir_all(&dir).unwrap();
    let mut conn = worker_conn(&a.app).await;
    let manifest = make_copy(
        &mut conn,
        &dir,
        a.app.state.now(),
        BackupTrigger::Scheduled,
        &a.app.state.host_id,
    )
    .await
    .unwrap();
    conn.close().await.unwrap();
    dir.join(&manifest.file)
}

async fn roll_back(a: &mut Admin, copy: &std::path::Path, lost: bool) {
    let paths = stop(&a.app).await;
    if lost {
        std::fs::rename(paths.database_file(), a.app.dir().join("unavailable.db")).unwrap();
    }
    restore(&paths, copy, false, a.app.state.now())
        .await
        .unwrap();
    let pool = markiro_host::db::open(&paths.database_file())
        .await
        .unwrap();
    let host = a.app.state.host_id.clone();
    let backups = Backups::from_paths(&paths, host.clone());
    a.app.state = AppState::new(pool, host, a.app.clock.clone()).with_backups(backups);
    let account = &bootstrap_body()["admin"];
    a.token = login(
        &a.app,
        &a.key,
        account["login"].as_str().unwrap(),
        account["password"].as_str().unwrap(),
    )
    .await;
}
async fn resume(a: &Admin) {
    assert!(a
        .call("POST", "/v1/office/backups/resume", None)
        .await
        .0
        .is_success());
}

#[tokio::test]
async fn an_unreadable_history_holds_old_stock_and_separates_exports_even_after_a_second_restore() {
    let mut a = admin().await;
    shift_setup(&a).await;
    let roll = issue(&a, None).await;
    let copy = backup(&a).await;
    roll_back(&mut a, &copy, true).await;
    let endpoint = format!("/v1/office/sscc/pools/{}", roll["id"].as_str().unwrap());
    resume(&a).await;
    let (status, old) = a.call("GET", &endpoint, None).await;
    assert!(
        status.is_success(),
        "pool read {status} {}",
        old["error"]["code"]
    );
    assert_eq!(old["items"][0]["status"], "held");
    assert_eq!(old["useIdForExport"], true);
    let (status, list) = a.call("GET", "/v1/office/sscc/pools", None).await;
    assert!(status.is_success());
    assert_eq!(list["pools"][0]["id"], old["id"]);
    assert_eq!(list["pools"][0]["useIdForExport"], true);
    let next = issue(&a, None).await;
    assert_eq!(next["useIdForExport"], true);
    assert_eq!(
        next["number"].as_str().unwrap()[3..]
            .parse::<i64>()
            .unwrap(),
        2 + markiro_host::restore::SHIFT_NUMBER_MARGIN
    );
    roll_back(&mut a, &copy, false).await;
    resume(&a).await;
    let last = issue(&a, None).await;
    assert_ne!(next["number"], last["number"]);
    assert_eq!(last["useIdForExport"], true);
}

async fn device_get(a: &Admin, path: &str) -> Value {
    let (status, result) = a
        .app
        .send(empty(with_device(request("GET", path), &a.key)))
        .await;
    assert!(status.is_success(), "device read: {status}");
    result
}

#[tokio::test]
async fn an_unused_offline_allocation_keeps_its_owner_but_used_labels_do_not_restock() {
    let mut a = admin().await;
    shift_setup(&a).await;
    let (status, roll) = a
        .call(
            "POST",
            "/v1/office/sscc/pools",
            Some(json!({"requestId":uuid::Uuid::new_v4(),"boxes":0,"pallets":3,"copies":1})),
        )
        .await;
    assert!(status.is_success());
    let owner = device_get(&a, "/v1/device").await;
    let url = format!("/v1/office/sscc/pools/{}", roll["id"].as_str().unwrap());
    let assignment = |from: usize, to: usize| json!({"action":"assign","shiftId":null,"deviceId":owner["id"],"from":from,"to":to});
    assert!(a
        .call("POST", &url, Some(assignment(1, 1)))
        .await
        .0
        .is_success());
    let copy = backup(&a).await;
    assert!(a
        .call("POST", &url, Some(assignment(2, 3)))
        .await
        .0
        .is_success());
    let stock = "/v1/device/sscc/stock/warehouse";
    let before = device_get(&a, stock).await;
    assert_eq!(before["assigned"].as_array().unwrap().len(), 3);
    sqlx::query(
        "UPDATE sscc_blocks SET consumed_through=from_serial
         WHERE id IN (SELECT block_id FROM sscc_pool_items WHERE pool_id=? AND position<=2)",
    )
    .bind(roll["id"].as_str().unwrap())
    .execute(&a.app.state.pool)
    .await
    .unwrap();
    let remaining = device_get(&a, stock).await;
    assert_eq!(remaining["assigned"].as_array().unwrap().len(), 1);
    roll_back(&mut a, &copy, false).await;
    resume(&a).await;
    let restored = device_get(&a, stock).await;
    assert_eq!(restored["assigned"], remaining["assigned"]);
    assert_eq!(restored["pallets"], 1);
    let consumed: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sscc_blocks WHERE consumed_through IS NOT NULL")
            .fetch_one(&a.app.state.pool)
            .await
            .unwrap();
    assert_eq!(
        consumed, 0,
        "only replay of the actual fact can consume a restored reservation"
    );
}

#[tokio::test]
async fn warehouse_grants_stay_outside_shifts_and_a_revoked_grant_is_not_reactivated() {
    let mut a = admin().await;
    shift_setup(&a).await;
    let (status, roll) = a
        .call(
            "POST",
            "/v1/office/sscc/pools",
            Some(json!({"requestId":uuid::Uuid::new_v4(),"boxes":0,"pallets":2,"copies":1})),
        )
        .await;
    assert!(status.is_success());
    let claim = |index: usize| json!({"requestId":uuid::Uuid::new_v4(),"shiftId":null,"kind":"pallet","sscc":roll["items"][index]["sscc"]});
    let prior = post(&a, "/v1/device/sscc/claim", claim(0)).await;
    let copy = backup(&a).await;
    let later = post(&a, "/v1/device/sscc/claim", claim(1)).await;
    sqlx::query("UPDATE sscc_blocks SET revoked_at=issued_at WHERE id=?")
        .bind(prior["block"]["id"].as_str().unwrap())
        .execute(&a.app.state.pool)
        .await
        .unwrap();
    roll_back(&mut a, &copy, false).await;
    let evidence = |grant: Value| {
        let mut block = grant["block"].clone();
        block["pool"] = json!({"sscc":grant["sscc"],"kind":"pallet","shiftId":null});
        block
    };
    let valid = evidence(later);
    let mut wrong = valid.clone();
    wrong["pool"]["shiftId"] = json!(uuid::Uuid::new_v4());
    let result = post(
        &a,
        "/v1/device/sscc/blocks/known",
        json!({"blocks":[valid,wrong,evidence(prior)]}),
    )
    .await;
    assert_eq!(result["results"][0]["outcome"], "known");
    assert_eq!(result["results"][1]["outcome"], "refused");
    assert_eq!(result["results"][2]["outcome"], "refused");
}

#[tokio::test]
async fn a_box_closed_after_the_copy_replays_once_and_the_roll_number_only_increases() {
    let mut a = admin().await;
    let setup = shift_setup(&a).await;
    // A customer without an issuer uses the site's general stock.
    let (status, customer) = a
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(json!({"name":"Берег","gln":"4601234000017","gs1Prefixes":[]})),
        )
        .await;
    assert!(status.is_success());
    let mut body = shift_body(&setup);
    body["counterpartyId"] = customer["id"].clone();
    body["ssccPool"] = json!({"source":"general","order":"BM"});
    let shift = plan_shift(&a, body).await;
    let id = shift["id"].as_str().unwrap();
    assert!(a
        .app
        .send(support::app::json(
            with_device(request("PUT", "/v1/device/line"), &a.key),
            json!({"lineId":setup.line})
        ))
        .await
        .0
        .is_success());
    post(
        &a,
        &format!("/v1/device/shifts/{id}/enter"),
        json!({"supports":["sscc_pool","multi-station-v1","sscc-extensions-v1"]}),
    )
    .await;
    let r = issue(&a, None).await;
    let (_, other) = pair_device(&a.app, "station").await;
    let copy = backup(&a).await;
    let grant = post(
        &a,
        "/v1/device/sscc/claim",
        json!({
            "requestId": uuid::Uuid::new_v4(),
            "kind": "box",
            "shiftId": id,
            "sscc": r["items"][0]["sscc"]
        }),
    )
    .await;
    let mut close = box_closed(
        &box_id(1),
        &grant["block"],
        1500,
        &[1],
        &instant(1, 0),
        &instant(2, 0),
    );
    close["sscc"] = grant["sscc"].clone();
    let batch = [
        fact(
            &record_id(1),
            "scan",
            id,
            ok_scan(1, &box_id(1), &instant(1, 0)),
        ),
        fact(&record_id(2), "box_closed", id, close),
    ];
    let before = receipts(&a.app, &a.key, &batch).await;
    assert_eq!(
        before,
        vec![accepted(&record_id(1)), accepted(&record_id(2))]
    );
    let revoked = post(
        &a,
        "/v1/device/sscc/claim",
        json!({
            "requestId": uuid::Uuid::new_v4(),
            "kind": "box",
            "shiftId": id,
            "sscc": r["items"][1]["sscc"]
        }),
    )
    .await;
    sqlx::query("UPDATE sscc_blocks SET revoked_at=issued_at WHERE id=?")
        .bind(revoked["block"]["id"].as_str().unwrap())
        .execute(&a.app.state.pool)
        .await
        .unwrap();
    let second = issue(&a, None).await;
    roll_back(&mut a, &copy, false).await;
    post(&a, "/v1/device/sscc/blocks/known", json!({"blocks":[]})).await;
    let (_, state) = a.call("GET", "/v1/office/backups", None).await;
    let reconciled = state["restoreHold"]["stations"]
        .as_array()
        .unwrap()
        .iter()
        .any(|d| d["reconciled"] == true);
    // A verification request may never mint another block, even with no existing pool item.
    let mut verified = grant["block"].clone();
    verified["pool"] = json!({"sscc":grant["sscc"], "shiftId":id, "kind":"box"});
    let check = "/v1/device/sscc/blocks/known";
    let ok = post(&a, check, json!({"blocks":[verified]})).await;
    assert_eq!(ok["results"][0]["outcome"], "known");
    let (status, other_answer) = a
        .app
        .send(support::app::json(
            with_device(request("POST", check), &other),
            json!({"blocks":[verified]}),
        ))
        .await;
    assert!(status.is_success());
    assert_eq!(other_answer["results"][0]["outcome"], "refused");
    let mut revoked_label = revoked["block"].clone();
    revoked_label["pool"] = json!({"sscc":revoked["sscc"], "shiftId":id, "kind":"box"});
    let mut mismatch = verified.clone();
    mismatch["pool"]["sscc"] = revoked["sscc"].clone();
    let mut wrong_level = verified.clone();
    wrong_level["pool"]["kind"] = json!("pallet");
    let mut wrong_shift = verified.clone();
    wrong_shift["pool"]["shiftId"] = json!(uuid::Uuid::new_v4());
    let mut unknown = verified.clone();
    unknown["id"] = json!(uuid::Uuid::new_v4());
    unknown["fromSerial"] = json!(9999);
    unknown["toSerial"] = json!(9999);
    let denied = post(
        &a,
        check,
        json!({"blocks":[wrong_level,wrong_shift,unknown,revoked_label,mismatch]}),
    )
    .await;
    assert_eq!(denied["results"].as_array().unwrap().len(), 5);
    for row in denied["results"].as_array().unwrap() {
        assert_eq!(row["outcome"], "refused");
    }
    let (_, state) = a.call("GET", "/v1/office/backups", None).await;
    assert!(state["restoreHold"]["stations"]
        .as_array()
        .unwrap()
        .iter()
        .all(|d| d["reconciled"] == false));
    let checked = post(&a, check, json!({"blocks":[verified]})).await;
    assert_eq!(checked["results"][0]["outcome"], "known");
    resume(&a).await;
    let replay = receipts(&a.app, &a.key, &batch).await;
    assert!(reconciled);
    assert_eq!(replay, before);
    assert_eq!(receipts(&a.app, &a.key, &batch).await, before);
    let closed: Vec<(String, String)> =
        sqlx::query_as("SELECT id, shift_id FROM boxes WHERE sscc=? AND closed_at IS NOT NULL")
            .bind(grant["sscc"].as_str().unwrap())
            .fetch_all(&a.app.state.pool)
            .await
            .unwrap();
    assert_eq!(closed, vec![(box_id(1), id.to_owned())]);
    let endpoint = format!("/v1/office/sscc/pools/{}", r["id"].as_str().unwrap());
    let (status, restored) = a.call("GET", &endpoint, None).await;
    assert!(status.is_success());
    assert_eq!(restored["items"][0]["sscc"], grant["sscc"]);
    assert_eq!(restored["items"][0]["status"], "used");
    assert_eq!(restored["used"], 1);
    let next = issue(&a, None).await;
    assert_ne!(second["number"], next["number"]);
    assert_ne!(second["items"][0]["sscc"], next["items"][0]["sscc"]);
}
