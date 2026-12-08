mod support;

use axum::http::StatusCode;
use serde_json::{json, Value};
use support::app::{
    admin, box_closed, box_id, close_from_office, empty, fact, instant, issue_block,
    issue_pallet_block, login, ok_scan, open_pallet_floor, pallet_closed, pallet_id, receipts,
    record_id, request, seed_office_user, shift_setup, with_device, with_session, Admin,
};
use uuid::Uuid;

async fn closed_shift(admin: &Admin, with_box: bool) -> String {
    let setup = shift_setup(admin).await;
    let floor = open_pallet_floor(admin, &setup, &admin.key, &setup.line).await;
    if with_box {
        let block = issue_block(&admin.app, &floor.key, &Uuid::new_v4().to_string()).await;
        let pallets = issue_pallet_block(&admin.app, &floor.key, &Uuid::new_v4().to_string()).await;
        let mut closed = box_closed(
            &box_id(1),
            &block,
            1500,
            &[1],
            &instant(10, 0),
            &instant(11, 0),
        );
        closed["palletId"] = json!(pallet_id(1));
        let result = receipts(
            &admin.app,
            &floor.key,
            &[
                fact(
                    &record_id(1),
                    "scan",
                    &floor.shift,
                    ok_scan(1, &box_id(1), &instant(10, 0)),
                ),
                fact(&record_id(2), "box_closed", &floor.shift, closed),
                fact(
                    &record_id(3),
                    "pallet_closed",
                    &floor.shift,
                    pallet_closed(
                        &pallet_id(1),
                        &pallets,
                        40,
                        1,
                        &instant(11, 0),
                        &instant(12, 0),
                    ),
                ),
            ],
        )
        .await;
        assert!(
            result
                .iter()
                .all(|receipt| receipt["outcome"] == "accepted"),
            "{result:?}"
        );
    }
    close_from_office(admin, &floor.shift, "Партия завершена").await;
    floor.shift
}

fn route(shift: &str, environment: &str, level: &str) -> String {
    format!("/v1/office/shifts/{shift}/chz-aggregation/{environment}/{level}")
}

async fn preview(admin: &Admin, path: &str) -> Value {
    let (status, view) = admin
        .call("GET", &format!("{path}?preview=true"), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{view}");
    view
}

fn reserve(id: Uuid, preview: &Value) -> Value {
    json!({
        "event": "reserve", "attemptId": id, "productGroup": preview["productGroup"],
        "participantInn": preview["participantInn"], "digest": preview["preview"]["digest"],
    })
}

fn verify(id: Option<Uuid>, report: &Value) -> Value {
    json!({
        "event": "verify_document", "attemptId": id, "documentId": "CHZ_123", "status": "CHECKED_OK",
        "productGroup": report["productGroup"], "document": report["preview"]["document"],
    })
}

async fn post(admin: &Admin, path: &str, event: Value) -> (StatusCode, Value) {
    admin.call("POST", path, Some(event)).await
}

async fn assert_post(admin: &Admin, path: &str, event: Value, expected: StatusCode) -> Value {
    let (status, view) = post(admin, path, event).await;
    assert_eq!(status, expected, "{view}");
    view
}

#[tokio::test]
async fn coordinates_offices_and_releases_only_before_permission_to_post() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let sandbox = route(&shift, "sandbox", "boxes");
    let source = preview(&admin, &sandbox).await;
    let first = Uuid::new_v4();
    let second = Uuid::new_v4();
    let (a, b) = tokio::join!(
        post(&admin, &sandbox, reserve(first, &source)),
        post(&admin, &sandbox, reserve(second, &source)),
    );
    let (id, success, refused) = if a.0 == StatusCode::OK {
        (first, a, b)
    } else {
        (second, b, a)
    };
    assert_eq!(success.0, StatusCode::OK, "{}", success.1);
    assert_eq!(refused.0, StatusCode::CONFLICT);
    assert_eq!(success.1["report"]["canRelease"], true);

    assert_post(
        &admin,
        &sandbox,
        json!({"event": "release", "attemptId": id}),
        StatusCode::OK,
    )
    .await;
    assert_post(
        &admin,
        &sandbox,
        json!({"event": "begin_post", "attemptId": id}),
        StatusCode::CONFLICT,
    )
    .await;
    let id = Uuid::new_v4();
    assert_post(&admin, &sandbox, reserve(id, &source), StatusCode::OK).await;
    let begin = json!({"event": "begin_post", "attemptId": id});
    assert_post(&admin, &sandbox, begin.clone(), StatusCode::OK).await;
    assert_post(&admin, &sandbox, begin, StatusCode::CONFLICT).await;
    assert_post(
        &admin,
        &sandbox,
        json!({"event": "release", "attemptId": id}),
        StatusCode::CONFLICT,
    )
    .await;
    assert_post(
        &admin,
        &sandbox,
        json!({"event": "unknown", "attemptId": id}),
        StatusCode::OK,
    )
    .await;
    assert_post(
        &admin,
        &sandbox,
        reserve(Uuid::new_v4(), &source),
        StatusCode::CONFLICT,
    )
    .await;
    let (status, prod) = admin
        .call("GET", &route(&shift, "production", "boxes"), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{prod}");
    assert_eq!(prod.get("report"), Some(&Value::Null));

    let mut unmatched = verify(Some(id), &source);
    unmatched["document"]["aggregationUnits"][0]["sntins"] = json!(["different"]);
    assert_post(&admin, &sandbox, unmatched, StatusCode::CONFLICT).await;
    let view = assert_post(&admin, &sandbox, verify(Some(id), &source), StatusCode::OK).await;
    assert_eq!(view["report"]["status"], "CHECKED_OK");
    assert_eq!(view["report"]["documentId"], "CHZ_123");
    let audit_count = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM audit_log WHERE action = 'chz.aggregation'",
        )
        .fetch_one(&admin.app.state.pool)
        .await
        .unwrap()
    };
    let before = audit_count().await;
    assert_post(&admin, &sandbox, verify(Some(id), &source), StatusCode::OK).await;
    assert_eq!(audit_count().await, before);
    let audit: (String, String, String, String, String) = sqlx::query_as(
        "SELECT actor_id, target_type, target_id, result, details FROM audit_log
         WHERE action = 'chz.aggregation' ORDER BY id DESC LIMIT 1",
    )
    .fetch_one(&admin.app.state.pool)
    .await
    .unwrap();
    assert_eq!(
        (&audit.0, audit.1.as_str(), &audit.2, audit.3.as_str()),
        (&admin.id, "shift", &shift, "ok")
    );
    assert_eq!(
        serde_json::from_str::<Value>(&audit.4).unwrap(),
        json!({
            "attemptId": id, "environment": "sandbox", "level": "boxes", "state": "document_verified",
            "result": { "documentId": "CHZ_123", "status": "CHECKED_OK" }
        })
    );
    assert_eq!(
        preview(&admin, &route(&shift, "sandbox", "pallets")).await["boxesProcessed"],
        true
    );
}

#[tokio::test]
async fn compares_composition_again_before_post_even_after_the_first_late_fact() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let path = route(&shift, "sandbox", "boxes");
    sqlx::query("UPDATE shifts SET late_data_at = '2026-10-08T09:00:00Z' WHERE id = ?")
        .bind(&shift)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let original = preview(&admin, &path).await;
    let id = Uuid::new_v4();
    assert_post(&admin, &path, reserve(id, &original), StatusCode::OK).await;
    // A later owning scan changes the report without re-stamping late_data_at.
    sqlx::query("UPDATE scans SET canonical = ? WHERE shift_id = ?")
        .bind("010460068200001021different")
        .bind(&shift)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let changed = preview(&admin, &path).await;
    assert_eq!(original["lateDataAt"], changed["lateDataAt"]);
    assert_ne!(original["preview"]["digest"], changed["preview"]["digest"]);
    let refused = assert_post(
        &admin,
        &path,
        json!({"event": "begin_post", "attemptId": id}),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(
        refused["error"]["details"]["constraint"],
        "chz_stale_source"
    );
    assert_post(
        &admin,
        &path,
        json!({"event": "release", "attemptId": id}),
        StatusCode::OK,
    )
    .await;

    let old = assert_post(
        &admin,
        &path,
        reserve(Uuid::new_v4(), &original),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(old["error"]["details"]["constraint"], "chz_stale_source");
    sqlx::query("UPDATE boxes SET disassembled_at = '2026-10-08T09:01:00Z' WHERE shift_id = ?")
        .bind(&shift)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let disassembled = assert_post(
        &admin,
        &path,
        reserve(Uuid::new_v4(), &changed),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(
        disassembled["error"]["details"]["constraint"],
        "BOX_COVERAGE_INCOMPLETE"
    );
}

#[tokio::test]
async fn restored_report_is_checked_per_level_even_after_station_replay_resumes() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let path = route(&shift, "sandbox", "boxes");
    let production = route(&shift, "production", "boxes");
    let source = preview(&admin, &path).await;
    sqlx::query(
        "INSERT INTO chz_restore_checks VALUES (?, 'sandbox', 'boxes'), (?, 'production', 'boxes')",
    )
    .bind(&shift)
    .bind(&shift)
    .execute(&admin.app.state.pool)
    .await
    .unwrap();
    let refused = assert_post(
        &admin,
        &path,
        reserve(Uuid::new_v4(), &source),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(
        refused["error"]["details"]["constraint"],
        "chz_restore_check"
    );
    let recovered = assert_post(&admin, &path, verify(None, &source), StatusCode::OK).await;
    assert_eq!(recovered["report"]["documentId"], "CHZ_123");
    assert!(recovered.get("restoreCheckRequired").is_none());
    let refused = assert_post(
        &admin,
        &production,
        reserve(Uuid::new_v4(), &source),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(
        refused["error"]["details"]["constraint"],
        "chz_restore_check"
    );
    assert_post(
        &admin,
        &production,
        json!({"event": "confirm_no_document"}),
        StatusCode::OK,
    )
    .await;
    assert_post(
        &admin,
        &production,
        reserve(Uuid::new_v4(), &source),
        StatusCode::OK,
    )
    .await;
}

#[tokio::test]
async fn office_session_and_admin_role_are_required() {
    let admin = admin().await;
    let shift = closed_shift(&admin, false).await;
    let path = format!("/v1/office/shifts/{shift}/chz-aggregation/sandbox/boxes");
    let request_without_session = empty(with_device(request("GET", &path), &admin.key));
    assert_eq!(
        admin.app.send(request_without_session).await.0,
        StatusCode::UNAUTHORIZED
    );

    let password = Uuid::new_v4().to_string();
    seed_office_user(&admin.app, "tech", "technologist", &password).await;
    let token = login(&admin.app, &admin.key, "tech", &password).await;
    let read = empty(with_session(request("GET", &path), &admin.key, &token));
    assert_eq!(admin.app.send(read).await.0, StatusCode::FORBIDDEN);
    let write = support::app::json(
        with_session(request("POST", &path), &admin.key, &token),
        json!({"event": "confirm_no_document"}),
    );
    assert_eq!(admin.app.send(write).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn true_api_preview_rejects_an_empty_shift() {
    let admin = admin().await;
    let shift = closed_shift(&admin, false).await;
    let path = format!("/v1/office/shifts/{shift}/chz-aggregation/sandbox/boxes?preview=true");
    let (status, body) = admin.call("GET", &path, None).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["details"]["constraint"], "SHIFT_HAS_NO_CODES");
}

#[tokio::test]
async fn legacy_box_report_requires_verified_coverage_and_never_covers_a_new_box() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let boxes = route(&shift, "sandbox", "boxes");
    let pallets = route(&shift, "sandbox", "pallets");
    let source = preview(&admin, &boxes).await;
    let attempt = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO chz_aggregation_reports
         (attempt_id, shift_id, environment, level, participant_inn, product_group, digest,
          aggregate_count, state, document_id, status, updated_at)
         VALUES (?, ?, 'sandbox', 'boxes', ?, ?, ?, 1, 'submitted', 'CHZ_123', 'CHECKED_OK', '2026-10-08T09:00:00Z')",
    )
    .bind(attempt.to_string()).bind(&shift)
    .bind(source["participantInn"].as_str().unwrap()).bind(source["productGroup"].as_str().unwrap())
    .bind(source["preview"]["digest"].as_str().unwrap())
    .execute(&admin.app.state.pool).await.unwrap();
    let (status, view) = admin.call("GET", &boxes, None).await;
    assert_eq!(status, StatusCode::OK, "{view}");
    assert_eq!(view["report"]["needsDocumentBody"], true);
    let (status, denied) = admin
        .call("GET", &format!("{pallets}?preview=true"), None)
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{denied}");
    assert_eq!(
        denied["error"]["details"]["constraint"],
        "chz_aggregation_boxes"
    );
    assert_post(
        &admin,
        &boxes,
        verify(Some(attempt), &source),
        StatusCode::OK,
    )
    .await;
    let pallet_preview = preview(&admin, &pallets).await;
    assert_eq!(pallet_preview["boxesProcessed"], true);

    sqlx::query("UPDATE boxes SET sscc = ? WHERE shift_id = ?")
        .bind(support::app::sscc(1501))
        .bind(&shift)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let (status, view) = admin.call("GET", &pallets, None).await;
    assert_eq!(status, StatusCode::OK, "{view}");
    assert_eq!(view["boxesProcessed"], false);
    let denied = assert_post(
        &admin,
        &pallets,
        reserve(Uuid::new_v4(), &pallet_preview),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(
        denied["error"]["details"]["constraint"],
        "chz_aggregation_boxes"
    );
}

#[tokio::test]
async fn tobacco_family_never_reaches_a_reservation() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let path = route(&shift, "sandbox", "boxes");
    let source = preview(&admin, &path).await;
    for code in [3, 12, 16] {
        sqlx::query(
            "UPDATE shifts SET snapshot = json_set(snapshot, '$.product.chzProductGroupCode', ?) WHERE id = ?",
        ).bind(code).bind(&shift).execute(&admin.app.state.pool).await.unwrap();
        for (status, body) in [
            admin
                .call("GET", &format!("{path}?preview=true"), None)
                .await,
            post(&admin, &path, reserve(Uuid::new_v4(), &source)).await,
        ] {
            assert_eq!(status, StatusCode::CONFLICT, "{body}");
            assert_eq!(
                body["error"]["details"]["constraint"],
                "unsupported_chz_group"
            );
        }
    }
}
