mod support;

use axum::http::StatusCode;
use serde_json::{json, Value};
use support::app::{
    admin, audit_trail, box_closed, box_id, close_from_office, empty, fact, instant, issue_block,
    issue_pallet_block, login, ok_scan, open_pallet_floor, pair_device, pallet_closed, pallet_id,
    plan_shift, receipts, record_id, request, seed_office_user, shift_body, shift_setup,
    with_device, with_session, Admin,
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
async fn chz_license_is_rechecked_before_post_but_does_not_prevent_release() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let path = route(&shift, "sandbox", "boxes");
    let source = preview(&admin, &path).await;
    let id = Uuid::new_v4();
    assert_post(&admin, &path, reserve(id, &source), StatusCode::OK).await;
    let direct = "/v1/office/chz-direct";
    let box_path = format!("{direct}/box/{}", box_id(1));
    let (_, review) = admin
        .call("GET", &format!("{box_path}/preview"), None)
        .await;
    let document = json!({
        "id":id, "environment":"sandbox", "sourceKind":"box", "sourceId":box_id(1),
        "kind":"add_members", "digest":review["digest"], "count":1, "payloadDigest":"a".repeat(64)
    });
    assert_post(&admin, direct, document.clone(), StatusCode::OK).await;
    let file = support::license::file(&admin.app.state.host_id, |terms| {
        terms["features"]["chzIntegration"] = json!(false);
    });
    support::license::load_ok(&admin, &file).await;
    let direct_path = format!("{direct}/{id}");
    for (url, body) in [
        (path.as_str(), json!({"event":"begin_post","attemptId":id})),
        (direct_path.as_str(), json!({"state":"begin_post"})),
    ] {
        let denied = assert_post(&admin, url, body, StatusCode::CONFLICT).await;
        assert_eq!(
            denied["error"]["details"],
            json!({"constraint":"feature_disabled","feature":"chzIntegration"})
        );
    }
    assert_post(
        &admin,
        &path,
        json!({"event":"release","attemptId":id}),
        StatusCode::OK,
    )
    .await;
    assert_post(
        &admin,
        &direct_path,
        json!({"state":"abort_unsent"}),
        StatusCode::OK,
    )
    .await;
    let mut next = document;
    next["id"] = json!(Uuid::new_v4());
    let mut legacy = reserve(Uuid::new_v4(), &source);
    legacy["event"] = json!("claim");
    legacy["aggregateCount"] = json!(1);
    for (url, body) in [
        (path.as_str(), reserve(Uuid::new_v4(), &source)),
        (path.as_str(), legacy),
        (direct, next),
    ] {
        let denied = assert_post(&admin, url, body, StatusCode::CONFLICT).await;
        assert_eq!(denied["error"]["details"]["constraint"], "feature_disabled");
    }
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

#[tokio::test]
async fn deleting_a_restored_planned_shift_only_removes_its_own_holds() {
    let admin = admin().await;
    let setup = shift_setup(&admin).await;
    let first = plan_shift(&admin, shift_body(&setup)).await;
    let mut second_body = shift_body(&setup);
    second_body["lineId"] = json!(setup.other_line);
    let second = plan_shift(&admin, second_body).await;
    let first = first["id"].as_str().unwrap();
    let second = second["id"].as_str().unwrap();
    sqlx::query(
        "INSERT INTO chz_restore_checks VALUES (?, 'sandbox', 'boxes'), (?, 'production', 'boxes')",
    )
    .bind(first)
    .bind(second)
    .execute(&admin.app.state.pool)
    .await
    .unwrap();

    let (status, body) = admin
        .call("DELETE", &format!("/v1/office/shifts/{first}"), None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    let remaining: Vec<(String, String, String)> =
        sqlx::query_as("SELECT shift_id, environment, level FROM chz_restore_checks")
            .fetch_all(&admin.app.state.pool)
            .await
            .unwrap();
    assert_eq!(
        remaining,
        vec![(second.into(), "production".into(), "boxes".into())]
    );
}

#[tokio::test]
async fn restore_absence_retires_only_the_explicit_unlinked_attempt() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let path = route(&shift, "sandbox", "boxes");
    let source = preview(&admin, &path).await;
    let id = Uuid::new_v4();
    let confirm = |id| json!({"event": "confirm_no_document", "attemptId": id});
    assert_post(&admin, &path, reserve(id, &source), StatusCode::OK).await;
    assert_post(
        &admin,
        &path,
        json!({"event": "begin_post", "attemptId": id}),
        StatusCode::OK,
    )
    .await;
    assert_post(&admin, &path, confirm(id), StatusCode::CONFLICT).await;

    sqlx::query("INSERT INTO chz_restore_checks VALUES (?, 'sandbox', 'boxes')")
        .bind(&shift)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    assert_post(
        &admin,
        &path,
        json!({"event": "release", "attemptId": id}),
        StatusCode::CONFLICT,
    )
    .await;
    assert_post(&admin, &path, confirm(Uuid::new_v4()), StatusCode::CONFLICT).await;
    assert_post(
        &admin,
        &path,
        json!({"event": "confirm_no_document"}),
        StatusCode::CONFLICT,
    )
    .await;
    let view = assert_post(&admin, &path, confirm(id), StatusCode::OK).await;
    assert_eq!(view["report"]["state"], "rejected");
    assert_eq!(view["report"]["attemptId"], id.to_string());
    assert!(view.get("restoreCheckRequired").is_none());
    assert_post(&admin, &path, confirm(id), StatusCode::CONFLICT).await;
    let audit = audit_trail(&admin.app, "chz.aggregation").await;
    assert_eq!(
        audit.last(),
        Some(&admin.row(
            "chz.aggregation",
            "shift",
            &shift,
            json!({
                "attemptId": id, "environment": "sandbox", "level": "boxes",
                "state": "restore_no_document_confirmed", "result": {}
            }),
        ))
    );

    let next = Uuid::new_v4();
    assert_post(&admin, &path, reserve(next, &source), StatusCode::OK).await;
    assert_post(&admin, &path, confirm(id), StatusCode::CONFLICT).await;
}

#[tokio::test]
async fn restores_existing_link_only_after_the_matching_document_body() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let path = route(&shift, "sandbox", "boxes");
    let source = preview(&admin, &path).await;
    let id = Uuid::new_v4();
    assert_post(&admin, &path, reserve(id, &source), StatusCode::OK).await;
    for event in [
        json!({"event": "begin_post", "attemptId": id}),
        json!({"event": "sent", "attemptId": id, "documentId": "CHZ_123"}),
    ] {
        assert_post(&admin, &path, event, StatusCode::OK).await;
    }
    sqlx::query("INSERT INTO chz_restore_checks VALUES (?, 'sandbox', 'boxes')")
        .bind(&shift)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    assert_post(
        &admin,
        &path,
        json!({"event": "confirm_no_document", "attemptId": id}),
        StatusCode::CONFLICT,
    )
    .await;
    assert_post(
        &admin, &path,
        json!({"event": "status", "attemptId": id, "documentId": "CHZ_123", "status": "CHECKED_OK"}),
        StatusCode::CONFLICT,
    ).await;
    let mut mismatched = verify(Some(id), &source);
    mismatched["document"]["aggregationUnits"][0]["sntins"] = json!(["different"]);
    assert_post(&admin, &path, mismatched, StatusCode::CONFLICT).await;
    let (_, held) = admin.call("GET", &path, None).await;
    assert_eq!(held["restoreCheckRequired"], true);
    let verified = assert_post(&admin, &path, verify(Some(id), &source), StatusCode::OK).await;
    assert!(verified.get("restoreCheckRequired").is_none());
    assert_eq!(verified["report"]["documentId"], "CHZ_123");
}

#[tokio::test]
async fn the_legacy_aggregation_claim_grants_post_permission_once() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let path = route(&shift, "sandbox", "boxes");
    let source = preview(&admin, &path).await;
    let id = Uuid::new_v4();
    let claim = json!({
        "event": "claim", "attemptId": id, "aggregateCount": 1,
        "participantInn": source["participantInn"], "productGroup": source["productGroup"],
        "digest": source["preview"]["digest"], "expectedLateDataAt": source["lateDataAt"]
    });
    let mut stale = claim.clone();
    stale["digest"] = json!("a".repeat(64));
    let refused = assert_post(&admin, &path, stale, StatusCode::CONFLICT).await;
    assert_eq!(
        refused["error"]["details"]["constraint"],
        "chz_stale_source"
    );
    let mut bad_count = claim.clone();
    bad_count["aggregateCount"] = json!(2);
    assert_post(&admin, &path, bad_count, StatusCode::CONFLICT).await;

    let mut stale_late_data = claim.clone();
    stale_late_data["expectedLateDataAt"] = json!("2026-10-08T09:00:00Z");
    assert_post(&admin, &path, stale_late_data, StatusCode::CONFLICT).await;

    let allowed = assert_post(&admin, &path, claim.clone(), StatusCode::OK).await;
    assert_eq!(allowed["report"]["state"], "sending");
    assert_eq!(allowed["report"]["attemptId"], id.to_string());
    assert!(allowed["report"].get("canRelease").is_none());
    for event in [
        claim,
        json!({"event": "begin_post", "attemptId": id}),
        json!({"event": "release", "attemptId": id}),
        json!({"event": "status", "attemptId": id, "documentId": "CHZ_123", "status": "CHECKED_OK"}),
    ] {
        assert_post(&admin, &path, event, StatusCode::CONFLICT).await;
    }
    for event in [
        json!({"event": "sent", "attemptId": id, "documentId": "CHZ_123"}),
        json!({"event": "status", "attemptId": id, "documentId": "CHZ_123", "status": "CHECKED_OK"}),
    ] {
        assert_post(&admin, &path, event, StatusCode::OK).await;
    }
}

#[tokio::test]
async fn pallet_preview_and_reserve_report_bad_composition_before_missing_coverage() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let path = route(&shift, "sandbox", "pallets");
    sqlx::query(
        "UPDATE pallets SET sscc = NULL, closed_at = NULL, block_id = NULL, serial = NULL, \
         box_count_reported = NULL WHERE shift_id = ?",
    )
    .bind(&shift)
    .execute(&admin.app.state.pool)
    .await
    .unwrap();
    let (status, view) = admin.call("GET", &path, None).await;
    assert_eq!(status, StatusCode::OK, "{view}");
    for (status, body) in [
        admin
            .call("GET", &format!("{path}?preview=true"), None)
            .await,
        post(
            &admin,
            &path,
            json!({
                "event": "reserve", "attemptId": Uuid::new_v4(),
                "participantInn": view["participantInn"], "productGroup": view["productGroup"],
                "digest": "a".repeat(64),
            }),
        )
        .await,
    ] {
        assert_eq!(status, StatusCode::CONFLICT, "{body}");
        assert_eq!(body["error"]["details"]["constraint"], "PALLET_NOT_CLOSED");
    }
}

#[tokio::test]
async fn document_registry_retains_attempts_and_links_them_to_their_shift() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let route = route(&shift, "sandbox", "boxes");
    let source = preview(&admin, &route).await;
    let first = Uuid::new_v4();
    assert_post(&admin, &route, reserve(first, &source), StatusCode::OK).await;
    assert_post(
        &admin,
        &route,
        json!({"event": "release", "attemptId": first}),
        StatusCode::OK,
    )
    .await;
    let second = Uuid::new_v4();
    assert_post(&admin, &route, reserve(second, &source), StatusCode::OK).await;
    let path = "/v1/office/chz-documents";
    let (status, list) = admin
        .call(
            "GET",
            &format!("{path}?type=aggregation&environment=sandbox&query={shift}"),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{list}");
    assert_eq!(list["total"], 2);
    assert!(list["rows"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["id"] == json!(first)));

    let (status, details) = admin
        .call("GET", &format!("{path}/aggregation/{first}"), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{details}");
    assert_eq!(details["document"]["shiftId"], shift);
    assert_eq!(details["document"]["environment"], "sandbox");
    assert_eq!(details["document"]["state"], "cancelled");
    assert_eq!(details["history"][1]["event"], "released");

    let lower = details["document"]["updatedAt"].as_str().unwrap();
    let (status, found) = admin
        .call("GET", &format!("{path}?query={first}&from={lower}"), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{found}");
    assert_eq!(found["total"], 1);
    let (status, excluded) = admin
        .call("GET", &format!("{path}?query={first}&to={lower}"), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{excluded}");
    assert_eq!(excluded["total"], 0);

    let (_, test_contour) = admin
        .call("GET", &format!("{path}?environment=production"), None)
        .await;
    assert_eq!(test_contour["total"], 0);
    for event in [
        json!({"event": "begin_post", "attemptId": second}),
        json!({"event": "sent", "attemptId": second, "documentId": "CHZ_123"}),
        json!({"event": "status", "attemptId": second, "documentId": "CHZ_123", "status": "CHECKED_NOT_OK"}),
    ] {
        assert_post(&admin, &route, event, StatusCode::OK).await;
    }
    let (_, submitted) = admin
        .call("GET", &format!("{path}/aggregation/{second}"), None)
        .await;
    let history = submitted["history"].as_array().unwrap();
    assert_eq!(history.last().unwrap()["event"], "status_changed");
    assert_eq!(history.last().unwrap()["remoteStatus"], "CHECKED_NOT_OK");

    sqlx::query("INSERT INTO chz_restore_checks VALUES (?, 'sandbox', 'boxes')")
        .bind(&shift)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let (_, held) = admin
        .call(
            "GET",
            &format!("{path}?state=reconcile&query={shift}"),
            None,
        )
        .await;
    assert_eq!(held["total"], 1);
    assert_eq!(held["rows"][0]["id"], json!(second));
    let (_, historical) = admin
        .call("GET", &format!("{path}/aggregation/{first}"), None)
        .await;
    assert_eq!(historical["document"]["state"], "cancelled");

    let password = Uuid::new_v4().to_string();
    seed_office_user(&admin.app, "registry-tech", "technologist", &password).await;
    let token = login(&admin.app, &admin.key, "registry-tech", &password).await;
    let read = empty(with_session(request("GET", path), &admin.key, &token));
    assert_eq!(admin.app.send(read).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn external_document_sync_preserves_status_and_deduplicates_by_contour() {
    let admin = admin().await;
    let sync = "/v1/office/chz-documents/remote";
    let payload = json!({
        "environment":"sandbox", "participantInn":"7707083893", "productGroup":"milk", "direction":"outgoing",
        "documents":[{
            "number":"test-document.xml", "type":"LP_INTRODUCE_GOODS", "status":"CHECKED_NOT_OK",
            "docDate":"2026-12-09T01:00:00Z", "receivedAt":"2026-12-09T01:00:01Z",
            "senderInn":"7707083893", "errors":["Ошибка в карточке товара"]
        }]
    });
    let (status, count) = admin.call("POST", sync, Some(payload.clone())).await;
    assert_eq!(status, StatusCode::OK, "{count}");
    assert_eq!(count, json!(1));
    let (status, count) = admin.call("POST", sync, Some(payload.clone())).await;
    assert_eq!(status, StatusCode::OK, "{count}");
    assert_eq!(count, json!(0));
    let mut stale = payload.clone();
    stale["documents"][0]["status"] = json!("IN_PROGRESS");
    stale["documents"][0]["errors"] = json!([]);
    let (status, changed) = admin.call("POST", sync, Some(stale)).await;
    assert_eq!(status, StatusCode::OK, "{changed}");
    assert_eq!(changed, json!(0));
    let (status, list) = admin
        .call(
            "GET",
            "/v1/office/chz-documents?type=production&environment=sandbox",
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{list}");
    assert_eq!(list["total"], 1);
    let doc = &list["rows"][0];
    assert_eq!(doc["externalId"], "test-document.xml");
    assert_eq!(doc["remoteKind"], "LP_INTRODUCE_GOODS");
    assert_eq!(doc["state"], "rejected");
    let (status, record) = admin
        .call(
            "GET",
            &format!("{sync}/{}", doc["id"].as_str().unwrap()),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{record}");
    let fixture: Value =
        serde_json::from_str(include_str!("../../proto/fixtures/chz-remote-details.json")).unwrap();
    assert_eq!(record, fixture);

    let mut production = payload;
    production["environment"] = json!("production");
    production["documents"][0]["status"] = json!("CHECKED_OK");
    production["documents"][0]["errors"] = json!([]);
    assert_eq!(
        assert_post(&admin, sync, production, StatusCode::OK).await,
        1
    );
    let list_path = "/v1/office/chz-documents?type=production&environment";
    for (contour, expected) in [("sandbox", "rejected"), ("production", "registered")] {
        let (status, list) = admin
            .call("GET", &format!("{list_path}={contour}"), None)
            .await;
        assert_eq!(status, StatusCode::OK, "{list}");
        assert_eq!(list["total"], 1);
        assert_eq!(list["rows"][0]["externalId"], "test-document.xml");
        assert_eq!(list["rows"][0]["state"], expected);
        if contour == "production" {
            assert_ne!(list["rows"][0]["id"], doc["id"]);
        }
    }
}

#[tokio::test]
async fn cancelled_remote_documents_stay_cancelled_after_sync_replay() {
    let admin = admin().await;
    let sync = "/v1/office/chz-documents/remote";
    let accepted = json!({
        "environment":"sandbox", "participantInn":"7707083893", "productGroup":"milk", "direction":"outgoing",
        "documents":[{
            "number":"shipment-1", "type":"LP_SHIP_GOODS", "status":"ACCEPTED",
            "docDate":"2026-12-09T01:00:00Z", "receivedAt":"2026-12-09T01:00:01Z",
            "senderInn":"7707083893"
        }]
    });
    let mut cancelled = accepted.clone();
    cancelled["documents"][0]["status"] = json!("CANCELLED");
    assert_eq!(
        assert_post(&admin, sync, accepted.clone(), StatusCode::OK).await,
        1
    );
    assert_eq!(
        assert_post(&admin, sync, cancelled, StatusCode::OK).await,
        1
    );
    let list_path = "/v1/office/chz-documents?state=cancelled";
    let (status, list) = admin.call("GET", list_path, None).await;
    assert_eq!(status, StatusCode::OK, "{list}");
    assert_eq!(list["total"], 1);
    assert_eq!(assert_post(&admin, sync, accepted, StatusCode::OK).await, 0);
    let (_, list) = admin.call("GET", list_path, None).await;
    assert_eq!(list["rows"][0]["externalId"], "shipment-1");
}

async fn accepted_application(admin: &Admin) -> (String, Value) {
    let shift = closed_shift(admin, true).await;
    // The test fixture closes a milk shift. Take a chemistry snapshot for this СУЗ operation.
    sqlx::query("UPDATE shifts SET snapshot=json_set(snapshot,'$.product.chzProductGroupCode',35) WHERE id=?")
        .bind(&shift).execute(&admin.app.state.pool).await.unwrap();
    let base = "/v1/office/chz-direct";
    let (status, preview) = admin
        .call("GET", &format!("{base}/shift/{shift}/preview"), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    let id = Uuid::new_v4();
    let payload = json!({
        "id":id, "environment":"sandbox", "sourceKind":"shift", "sourceId":shift,
        "kind":"application", "digest":preview["digest"], "count":1,"productionDate":"2024-02-29",
        "omsId":Uuid::new_v4(), "payloadDigest":"a".repeat(64)
    });
    assert_post(admin, base, payload.clone(), StatusCode::OK).await;
    let (_, review) = admin
        .call("GET", &format!("{base}/shift/{shift}/preview"), None)
        .await;
    assert_eq!(review["documents"][0]["productionDate"], "2024-02-29");
    assert_eq!(review["digest"], preview["digest"]);
    let path = format!("{base}/{id}");
    let (_, saved) = admin.call("GET", &path, None).await;
    assert_eq!(saved["productionDate"], "2024-02-29");
    assert_post(admin, &path, json!({"state":"begin_post"}), StatusCode::OK).await;
    assert_post(
        admin,
        &path,
        json!({"state":"submitted","number":Uuid::new_v4()}),
        StatusCode::OK,
    )
    .await;
    (path, payload)
}

#[tokio::test]
async fn chz_license_blocks_status_sync_without_losing_the_original_submission() {
    let admin = admin().await;
    let (direct, application) = accepted_application(&admin).await;
    let shift = application["sourceId"].as_str().unwrap();
    let path = route(shift, "sandbox", "boxes");
    let source = preview(&admin, &path).await;
    let id = Uuid::new_v4();
    assert_post(&admin, &path, reserve(id, &source), StatusCode::OK).await;
    assert_post(
        &admin,
        &path,
        json!({"event":"begin_post","attemptId":id}),
        StatusCode::OK,
    )
    .await;
    let file = support::license::file(&admin.app.state.host_id, |terms| {
        terms["features"]["chzIntegration"] = json!(false);
    });
    support::license::load_ok(&admin, &file).await;
    assert_post(
        &admin,
        &path,
        json!({"event":"sent","attemptId":id,"documentId":"CHZ_123"}),
        StatusCode::OK,
    )
    .await;
    for (url, body) in [
        (
            &direct,
            json!({"state":"observed","status":"SUCCESS","errors":[]}),
        ),
        (
            &path,
            json!({"event":"status","attemptId":id,"documentId":"CHZ_123","status":"CHECKED_OK"}),
        ),
    ] {
        let denied = assert_post(&admin, url, body, StatusCode::CONFLICT).await;
        assert_eq!(
            denied["error"]["details"],
            json!({"constraint":"feature_disabled","feature":"chzIntegration"})
        );
    }
    assert_eq!(
        admin.call("GET", &path, None).await.1["report"]["documentId"],
        "CHZ_123"
    );
    assert_eq!(
        admin.call("GET", &direct, None).await.1["status"],
        "submitted"
    );
}

#[tokio::test]
async fn suz_failed_application_is_rejected_and_allows_a_new_attempt() {
    let admin = admin().await;
    let (path, mut payload) = accepted_application(&admin).await;
    assert_post(
        &admin,
        &path,
        json!({"state":"observed","status":"FAILED","errors":[]}),
        StatusCode::OK,
    )
    .await;
    let (_, list) = admin
        .call(
            "GET",
            "/v1/office/chz-documents?type=production&state=rejected",
            None,
        )
        .await;
    assert_eq!(list["total"], 1);
    payload["id"] = json!(Uuid::new_v4());
    assert_post(&admin, "/v1/office/chz-direct", payload, StatusCode::OK).await;
}

#[tokio::test]
async fn legacy_introduction_cannot_lose_an_accepted_production_date_override() {
    let a = admin().await;
    let (path, report) = accepted_application(&a).await;
    assert_post(
        &a,
        &path,
        json!({"state":"observed","status":"SUCCESS","errors":[]}),
        StatusCode::OK,
    )
    .await;
    let route = "/v1/office/chz-direct";
    let mut entry = json!({
        "id":Uuid::new_v4(), "environment":"sandbox", "sourceKind":"shift",
        "sourceId":report["sourceId"], "kind":"introduction", "count":1,
        "digest":report["digest"], "payloadDigest":"b".repeat(64)
    });
    let error = assert_post(&a, route, entry.clone(), StatusCode::CONFLICT).await;
    assert_eq!(
        error["error"]["details"]["constraint"],
        "chz_production_date_required"
    );

    // An override in the sandbox cannot block an old office in production.
    entry["environment"] = json!("production");
    assert_post(&a, route, entry.clone(), StatusCode::OK).await;
    entry["environment"] = json!("sandbox");
    entry["id"] = json!(Uuid::new_v4());
    // Another office opened its preview before the successful application.
    // Even an explicit date is unsafe until the signer has reviewed that report.
    entry["productionDate"] = json!("2024-02-28");
    let stale = assert_post(&a, route, entry.clone(), StatusCode::CONFLICT).await;
    assert_eq!(
        stale["error"]["details"]["constraint"],
        "chz_application_changed"
    );
    entry["reviewedApplicationId"] = json!(Uuid::new_v4());
    assert_post(&a, route, entry.clone(), StatusCode::CONFLICT).await;
    entry["reviewedApplicationId"] = report["id"].clone();
    let saved = assert_post(&a, route, entry, StatusCode::OK).await;
    assert_eq!(saved["productionDate"], "2024-02-28");
}

#[tokio::test]
async fn restored_introduction_needs_the_date_checked_against_suz_after_the_journal_review() {
    let a = admin().await;
    let shift = closed_shift(&a, true).await;
    sqlx::query("INSERT INTO chz_direct_restored_shifts (shift_id) VALUES (?)")
        .bind(&shift)
        .execute(&a.app.state.pool)
        .await
        .unwrap();
    let route = "/v1/office/chz-direct";
    let source = format!("{route}/shift/{shift}");
    let (_, preview) = a.call("GET", &format!("{source}/preview"), None).await;
    assert_post(
        &a,
        &format!("{source}/restore-review"),
        json!({"environment":"sandbox","digest":preview["digest"]}),
        StatusCode::OK,
    )
    .await;
    let (_, reviewed) = a.call("GET", &format!("{source}/preview"), None).await;
    assert_eq!(reviewed["restoredShift"], true);
    assert_eq!(reviewed["restoreRequiredFor"], json!(["production"]));
    let mut entry = json!({
        "id":Uuid::new_v4(), "environment":"sandbox", "sourceKind":"shift",
        "sourceId":shift, "kind":"introduction", "count":1,
        "digest":preview["digest"], "payloadDigest":"b".repeat(64)
    });
    assert_post(&a, route, entry.clone(), StatusCode::CONFLICT).await;
    entry["productionDate"] = json!("2024-02-28");
    let error = assert_post(&a, route, entry.clone(), StatusCode::CONFLICT).await;
    assert_eq!(
        error["error"]["details"]["constraint"],
        "chz_restore_date_required"
    );
    entry["confirmedRestoredDate"] = json!("2024-02-29");
    assert_post(&a, route, entry.clone(), StatusCode::CONFLICT).await;
    entry["confirmedRestoredDate"] = entry["productionDate"].clone();
    let saved = assert_post(&a, route, entry, StatusCode::OK).await;
    assert_eq!(saved["productionDate"], "2024-02-28");
}

#[tokio::test]
async fn late_failure_cannot_release_a_successfully_processed_application() {
    let admin = admin().await;
    let (path, mut payload) = accepted_application(&admin).await;
    for status in ["SUCCESS", "FAILED"] {
        let doc = assert_post(
            &admin,
            &path,
            json!({"state":"observed","status":status,"errors":[]}),
            StatusCode::OK,
        )
        .await;
        assert_eq!(doc["status"], "SUCCESS");
    }
    payload["id"] = json!(Uuid::new_v4());
    assert_post(
        &admin,
        "/v1/office/chz-direct",
        payload,
        StatusCode::BAD_REQUEST,
    )
    .await;
}

#[tokio::test]
async fn suz_partially_processed_application_requires_reconciliation_before_resending() {
    let admin = admin().await;
    let (path, mut payload) = accepted_application(&admin).await;
    assert_post(
        &admin,
        &path,
        json!({"state":"observed","status":"PARTIALLY","errors":[]}),
        StatusCode::OK,
    )
    .await;
    let (_, list) = admin
        .call(
            "GET",
            "/v1/office/chz-documents?type=production&state=reconcile",
            None,
        )
        .await;
    assert_eq!(list["total"], 1);
    let current = assert_post(
        &admin,
        &path,
        json!({"state":"observed","status":"PENDING","errors":[]}),
        StatusCode::OK,
    )
    .await;
    assert_eq!(current["status"], "PARTIALLY");
    let late = assert_post(
        &admin,
        &path,
        json!({"state":"observed","status":"FAILED","errors":["Late response"]}),
        StatusCode::OK,
    )
    .await;
    assert_eq!(late["status"], "PARTIALLY");
    assert_eq!(late["errors"], json!([]));
    payload["id"] = json!(Uuid::new_v4());
    assert_post(
        &admin,
        "/v1/office/chz-direct",
        payload,
        StatusCode::BAD_REQUEST,
    )
    .await;
}

#[tokio::test]
async fn direct_pack_reservation_is_exclusive_before_external_submission() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let box_id = box_id(1);
    let path = format!("/v1/office/chz-direct/box/{box_id}/preview");
    let (status, review) = admin.call("GET", &path, None).await;
    assert_eq!(status, StatusCode::OK, "{review}");
    assert_eq!(review["count"], 1);
    let id = Uuid::new_v4();
    let mut entry = json!({
        "id":id, "environment":"sandbox", "sourceKind":"box", "sourceId":box_id,
        "kind":"add_members", "digest":review["digest"], "count":1,
        "payloadDigest":"a".repeat(64)
    });
    let url = "/v1/office/chz-direct";
    let (status, result) = admin.call("POST", url, Some(entry.clone())).await;
    assert_eq!(status, StatusCode::OK, "{result}");
    assert_eq!(result["shiftId"], shift);
    assert_eq!(result["status"], "reserved");
    let route = format!("{url}/{id}");
    let (_, org) = admin.call("GET", "/v1/office/org", None).await;
    let (status, result) = admin
        .call(
            "PUT",
            "/v1/office/org",
            Some(json!({
                "name":org["name"], "inn":"7728168971", "gln":org["gln"],
                "gs1Prefixes":org["gs1Prefixes"], "timeZone":org["timeZone"],
                "expectedRev":org["rev"]
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{result}");
    assert_eq!(
        result["error"]["details"]["constraint"],
        "chz_direct_pending"
    );
    assert_post(
        &admin,
        &route,
        json!({"state":"begin_post"}),
        StatusCode::OK,
    )
    .await;
    let (status, result) = admin
        .call("POST", &route, Some(json!({"state":"begin_post"})))
        .await;
    assert!(!status.is_success(), "{result}");
    let (status, result) = admin
        .call("POST", &route, Some(json!({"state":"confirmed_absent"})))
        .await;
    assert!(!status.is_success(), "{result}");
    entry["id"] = json!(Uuid::new_v4());
    let (status, result) = admin.call("POST", url, Some(entry.clone())).await;
    assert!(!status.is_success(), "{result}");
    let (status, result) = admin
        .call(
            "POST",
            &format!("{url}/{id}"),
            Some(json!({"state":"unknown"})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    assert_eq!(result["status"], "unknown");
    let (status, result) = admin.call("POST", url, Some(entry)).await;
    assert!(!status.is_success(), "{result}");
    let (status, list) = admin
        .call("GET", "/v1/office/chz-documents?type=aggregation", None)
        .await;
    assert_eq!(status, StatusCode::OK, "{list}");
    assert_eq!(list["rows"][0]["direct"], true);
    assert_eq!(list["rows"][0]["state"], "reconcile");

    let (status, released) = admin
        .call(
            "POST",
            &format!("{url}/{id}"),
            Some(json!({"state":"confirmed_absent"})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{released}");
    assert_eq!(released["status"], "cancelled");
    let recovered = json!({
        "state":"recovered", "number":"test-recovery", "digest":"b".repeat(64),
        "status":"IN_PROGRESS", "errors":[]
    });
    let (status, result) = admin.call("POST", &route, Some(recovered.clone())).await;
    assert!(!status.is_success(), "{result}");
    let mut recovered = recovered;
    recovered["digest"] = json!("a".repeat(64));
    let (status, recovered) = admin.call("POST", &route, Some(recovered)).await;
    assert_eq!(status, StatusCode::OK, "{recovered}");
    assert_eq!(recovered["externalId"], "test-recovery");

    let sync = "/v1/office/chz-documents/remote";
    let mut batch = json!({
        "environment":"production", "participantInn":"7707083893", "productGroup":"milk", "direction":"outgoing",
        "documents":[{
            "number":"test-recovery", "type":"REAGGREGATION_DOCUMENT", "status":"CHECKED_NOT_OK",
            "docDate":"2026-12-09T01:00:00Z", "receivedAt":"2026-12-09T01:00:01Z",
            "senderInn":"7707083893", "errors":["Ошибка в реестре ЧЗ"]
        }]
    });
    assert_post(&admin, sync, batch.clone(), StatusCode::OK).await;
    let (_, details) = admin.call("GET", &route, None).await;
    assert_eq!(details["status"], "IN_PROGRESS");
    batch["environment"] = json!("sandbox");
    assert_post(&admin, sync, batch.clone(), StatusCode::OK).await;
    let (_, details) = admin.call("GET", &route, None).await;
    assert_eq!(details["status"], "CHECKED_NOT_OK");
    assert_eq!(details["errors"], json!(["Ошибка в реестре ЧЗ"]));
    let (_, list) = admin
        .call(
            "GET",
            "/v1/office/chz-documents?type=aggregation&environment=sandbox",
            None,
        )
        .await;
    assert_eq!(list["total"], 1);
    assert_eq!(list["rows"][0]["id"], json!(id));
    assert_eq!(list["rows"][0]["state"], "rejected");

    // A linked local attempt can pick up an already archived snapshot.
    sqlx::query("UPDATE chz_direct_attempts SET status='submitted',errors_json='[]' WHERE id=?")
        .bind(id.to_string())
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let before = audit_trail(&admin.app, "chz.documents.sync").await.len();
    let changed = assert_post(&admin, sync, batch.clone(), StatusCode::OK).await;
    assert_eq!(changed, 1);
    let events = audit_trail(&admin.app, "chz.documents.sync").await;
    assert_eq!(events.len(), before + 1);
    assert_eq!(events.last().unwrap().1.as_deref(), Some(admin.id.as_str()));
    assert_eq!(
        events.last().unwrap().6,
        json!({
            "environment":"sandbox","productGroup":"milk","changed":1,"localUpdates":1
        })
    );

    assert_post(
        &admin,
        &route,
        json!({
            "state":"observed", "status":"CHECKED_NOT_OK", "errors":["Детали при сверке"]
        }),
        StatusCode::OK,
    )
    .await;
    sqlx::query("UPDATE chz_direct_attempts SET updated_at='2027-01-01T10:00:00Z' WHERE id=?")
        .bind(id.to_string())
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    assert_eq!(
        assert_post(&admin, sync, batch.clone(), StatusCode::OK).await,
        0
    );
    let (_, details) = admin.call("GET", &route, None).await;
    assert_eq!(details["errors"], json!(["Детали при сверке"]));
    assert_eq!(
        audit_trail(&admin.app, "chz.documents.sync").await.len(),
        events.len()
    );

    // A conflicting late failure, even in a newer import, cannot make the
    // registered document eligible for a full resubmission.
    assert_post(
        &admin,
        &route,
        json!({"state":"observed","status":"CHECKED_OK","errors":[]}),
        StatusCode::OK,
    )
    .await;
    batch["documents"][0]["receivedAt"] = json!("2027-01-01T10:01:00Z");
    assert_post(&admin, sync, batch.clone(), StatusCode::OK).await;
    let (_, retained) = admin.call("GET", &route, None).await;
    assert_eq!(retained["status"], "CHECKED_OK");
    assert_eq!(retained["errors"], json!([]));

    assert_post(
        &admin,
        &route,
        json!({"state":"observed","status":"CANCELLED","errors":[]}),
        StatusCode::OK,
    )
    .await;
    batch["documents"][0]["receivedAt"] = json!("2027-01-02T10:00:00Z");
    assert_eq!(
        assert_post(&admin, sync, batch.clone(), StatusCode::OK).await,
        1
    );
    let (_, details) = admin.call("GET", &route, None).await;
    assert_eq!(details["status"], "CANCELLED");

    batch["documents"][0]["status"] = json!("CANCELLED");
    assert_eq!(assert_post(&admin, sync, batch, StatusCode::OK).await, 1);
    let (_, cancelled) = admin
        .call(
            "GET",
            "/v1/office/chz-documents?type=aggregation&environment=sandbox&state=cancelled",
            None,
        )
        .await;
    assert_eq!(cancelled["total"], 1);
    assert_eq!(cancelled["rows"][0]["id"], json!(id));

    let stale = assert_post(
        &admin,
        &route,
        json!({"state":"observed","status":"CHECKED_OK","errors":[]}),
        StatusCode::OK,
    )
    .await;
    assert_eq!(stale["status"], "CANCELLED");
}

#[tokio::test]
async fn an_admin_on_another_device_can_attest_a_stopped_sender() {
    let admin = admin().await;
    closed_shift(&admin, true).await;
    let box_id = box_id(1);
    let url = "/v1/office/chz-direct";
    let (_, preview) = admin
        .call("GET", &format!("{url}/box/{box_id}/preview"), None)
        .await;
    let id = Uuid::new_v4();
    let mut entry = json!({
        "id":id, "environment":"sandbox", "sourceKind":"box", "sourceId":box_id,
        "kind":"add_members", "digest":preview["digest"], "count":1,
        "payloadDigest":"a".repeat(64)
    });
    let reserved = assert_post(&admin, url, entry.clone(), StatusCode::OK).await;
    assert!(reserved["senderDeviceName"].is_string());
    let path = format!("{url}/{id}");
    let (_, key) = pair_device(&admin.app, "office").await;
    let password = Uuid::new_v4().to_string();
    let other_id = seed_office_user(&admin.app, "other-admin", "admin", &password).await;
    let token = login(&admin.app, &key, "other-admin", &password).await;

    let call_other = |event| {
        admin.app.send(support::app::json(
            with_session(request("POST", &path), &key, &token),
            event,
        ))
    };
    assert!(!call_other(json!({"state":"begin_post"}))
        .await
        .0
        .is_success());
    assert_post(&admin, &path, json!({"state":"begin_post"}), StatusCode::OK).await;
    assert!(!call_other(json!({"state":"interrupted"}))
        .await
        .0
        .is_success());
    for outcome in [
        json!({"state":"unknown"}),
        json!({"state":"rejected","reason":"unexpected receipt"}),
        json!({"state":"submitted","number":"unexpected-document"}),
    ] {
        let (status, error) = call_other(outcome).await;
        assert!(!status.is_success(), "{error}");
    }
    let (_, active) = admin.call("GET", &path, None).await;
    assert_eq!(active["status"], "sending");

    assert!(!call_other(json!({"state":"confirmed_absent"}))
        .await
        .0
        .is_success());
    assert!(
        !call_other(json!({"state":"sender_stopped","stopped":true,"absent":false}))
            .await
            .0
            .is_success()
    );
    let (status, cancelled) =
        call_other(json!({"state":"sender_stopped","stopped":true,"absent":true})).await;
    assert_eq!(status, StatusCode::OK, "{cancelled}");
    assert_eq!(cancelled["status"], "cancelled");
    let sender: String =
        sqlx::query_scalar("SELECT sender_device_id FROM chz_direct_attempts WHERE id=?")
            .bind(id.to_string())
            .fetch_one(&admin.app.state.pool)
            .await
            .unwrap();
    let audit = audit_trail(&admin.app, "chz.document").await.pop().unwrap();
    assert_eq!(
        audit,
        (
            "office_user".into(),
            Some(other_id),
            "chz.document".into(),
            Some("chz_direct_document".into()),
            Some(id.to_string()),
            "ok".into(),
            json!({"status":"cancelled","senderStopped":true,"senderDeviceId":sender}),
        )
    );
    let next = Uuid::new_v4();
    entry["id"] = json!(next);
    let next_path = format!("{url}/{next}");
    assert_post(&admin, url, entry, StatusCode::OK).await;
    assert_post(
        &admin,
        &next_path,
        json!({"state":"begin_post"}),
        StatusCode::OK,
    )
    .await;
    assert_post(
        &admin,
        &next_path,
        json!({"state":"unknown"}),
        StatusCode::OK,
    )
    .await;
    let rejected = assert_post(
        &admin,
        &next_path,
        json!({"state":"rejected","reason":"invalid report"}),
        StatusCode::OK,
    )
    .await;
    assert_eq!(rejected["status"], "rejected");
}

#[tokio::test]
async fn backup_reconciliation_holds_an_unseen_source_until_each_contour_is_reviewed() {
    let admin = admin().await;
    let shift = closed_shift(&admin, true).await;
    let retained_epoch = Uuid::new_v4().to_string();
    sqlx::query("UPDATE site SET chz_order_restore_epoch=? WHERE id=1")
        .bind(retained_epoch)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO chz_direct_restored_shifts (shift_id) VALUES (?)")
        .bind(shift)
        .execute(&admin.app.state.pool)
        .await
        .unwrap();
    let box_id = box_id(1);
    let source = format!("/v1/office/chz-direct/box/{box_id}");
    let (status, preview) = admin.call("GET", &format!("{source}/preview"), None).await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert_eq!(
        preview["restoreRequiredFor"],
        json!(["sandbox", "production"])
    );
    let mut entry = json!({
        "id":Uuid::new_v4(), "environment":"sandbox", "sourceKind":"box", "sourceId":box_id,
        "kind":"add_members", "digest":preview["digest"], "count":1,
        "payloadDigest":"a".repeat(64)
    });
    let route = "/v1/office/chz-direct";
    let (status, error) = admin.call("POST", route, Some(entry.clone())).await;
    assert_eq!(status, StatusCode::CONFLICT, "{error}");
    assert_post(
        &admin,
        &format!("{source}/restore-review"),
        json!({"environment":"sandbox","digest":preview["digest"]}),
        StatusCode::OK,
    )
    .await;
    let (_, preview) = admin.call("GET", &format!("{source}/preview"), None).await;
    assert_eq!(preview["restoreRequiredFor"], json!(["production"]));
    assert_post(&admin, route, entry.clone(), StatusCode::OK).await;
    entry["id"] = json!(Uuid::new_v4());
    entry["environment"] = json!("production");
    let (status, error) = admin.call("POST", route, Some(entry)).await;
    assert_eq!(status, StatusCode::CONFLICT, "{error}");
}

#[tokio::test]
async fn beer_production_accepts_only_the_combined_suz_application() {
    let a = admin().await;
    let shift = closed_shift(&a, true).await;
    sqlx::query("UPDATE shifts SET snapshot=json_set(snapshot,'$.product.chzProductGroupCode',15) WHERE id=?")
        .bind(&shift).execute(&a.app.state.pool).await.unwrap();
    let route = "/v1/office/chz-direct";
    let (status, preview) = a
        .call("GET", &format!("{route}/shift/{shift}/preview"), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert_eq!(preview["group"], "beer");
    let mut body = json!({"id":Uuid::new_v4(),"environment":"sandbox","sourceKind":"shift","sourceId":shift,
        "kind":"introduction","digest":preview["digest"],"count":1,"payloadDigest":"a".repeat(64)});
    assert!(a
        .call("POST", route, Some(body.clone()))
        .await
        .0
        .is_client_error());
    body["kind"] = json!("application");
    body["omsId"] = json!(Uuid::new_v4());
    assert_post(&a, route, body, StatusCode::OK).await;
}

#[tokio::test]
async fn shift_registry_filters_direct_reports_by_number_and_exact_identity() {
    let a = admin().await;
    let (_, payload) = accepted_application(&a).await;
    let id = payload["sourceId"].as_str().unwrap();
    let route = "/v1/office/chz-documents";
    let (_, all) = a.call("GET", route, None).await;
    let number = all["rows"][0]["shiftNumber"].as_str().unwrap();
    let (status, list) = a
        .call("GET", &format!("{route}?shiftId={id}&query={number}"), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{list}");
    assert_eq!(list["total"], 1);
    let (_, other) = a
        .call(
            "GET",
            &format!("{route}?shiftId={}&query={number}", Uuid::new_v4()),
            None,
        )
        .await;
    assert_eq!(other["total"], 0);
    let (_, preview) = a
        .call(
            "GET",
            &format!("/v1/office/chz-direct/shift/{id}/preview"),
            None,
        )
        .await;
    assert_eq!(preview["documents"][0]["id"], payload["id"]);
    assert_eq!(preview["documents"][0]["matchesSource"], true);
    assert_eq!(preview["documents"][0]["environment"], "sandbox");
    assert!(preview.get("codes").is_none());
}

#[tokio::test]
async fn production_preview_uses_matching_live_defaults_without_changing_the_shift_digest() {
    let a = admin().await;
    let shift = closed_shift(&a, true).await;
    let route = format!("/v1/office/chz-direct/shift/{shift}");
    let cert = json!({"kind":"CONFORMITY_DECLARATION","number":"D-17","date":"2024-02-29"});
    let (_, before) = a.call("GET", &format!("{route}/preview"), None).await;
    assert_eq!(before["group"], "milk");
    assert_eq!(before["flow"], "separate");
    assert!(a
        .call("GET", &format!("{route}/source"), None)
        .await
        .0
        .is_client_error());
    assert_eq!(
        a.call("GET", &format!("{route}/source?production=2"), None)
            .await
            .0,
        StatusCode::OK
    );
    sqlx::query(
        "UPDATE products SET chz_certificate=?,chz_production=?,shelf_life_days=17 WHERE id=(SELECT product_id FROM shifts WHERE id=?)",
    )
    .bind(cert.to_string())
    .bind(json!({"tnved":"0401201100"}).to_string())
    .bind(&shift)
    .execute(&a.app.state.pool)
    .await
    .unwrap();
    let (_, after) = a.call("GET", &format!("{route}/preview"), None).await;
    assert_eq!(after["defaults"]["tnved"], "0401201100");
    // The labels for this shift already used the 10 days frozen when it opened.
    assert_eq!(after["shelfLifeDays"], 10);
    assert_eq!(after["certificate"], cert);
    assert_eq!(after["digest"], before["digest"]);
    sqlx::query(
        "UPDATE products SET chz_group_code=35 WHERE id=(SELECT product_id FROM shifts WHERE id=?)",
    )
    .bind(&shift)
    .execute(&a.app.state.pool)
    .await
    .unwrap();
    let (_, different) = a.call("GET", &format!("{route}/preview"), None).await;
    assert_eq!(different["group"], "milk");
    assert!(different.get("defaults").is_none());
    assert_eq!(different["shelfLifeDays"], 10);
    assert!(different.get("certificate").is_none());
}
