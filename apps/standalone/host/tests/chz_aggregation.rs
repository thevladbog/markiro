mod support;

use axum::http::StatusCode;
use serde_json::{json, Value};
use support::app::{
    admin, close_from_office, empty, login, open_pallet_floor, request, seed_office_user,
    shift_setup, with_device, with_session, Admin,
};
use uuid::Uuid;

async fn closed_shift(admin: &Admin) -> String {
    let setup = shift_setup(admin).await;
    let floor = open_pallet_floor(admin, &setup, &admin.key, &setup.line).await;
    close_from_office(admin, &floor.shift, "Партия завершена").await;
    floor.shift
}

fn claim(attempt: Uuid, product_group: &Value) -> Value {
    json!({
        "event": "claim",
        "attemptId": attempt,
        "productGroup": product_group,
        "participantInn": "7707083893",
        "digest": "a".repeat(64),
        "aggregateCount": 2,
    })
}

#[tokio::test]
async fn coordinates_reports_across_office_clients_without_resending_an_ambiguous_request() {
    let admin = admin().await;
    let shift = closed_shift(&admin).await;
    let sandbox = format!("/v1/office/shifts/{shift}/chz-aggregation/sandbox/boxes");
    let pallets = format!("/v1/office/shifts/{shift}/chz-aggregation/sandbox/pallets");
    let production = format!("/v1/office/shifts/{shift}/chz-aggregation/production/boxes");
    let (status, empty_view) = admin.call("GET", &sandbox, None).await;
    assert_eq!(status, StatusCode::OK, "{empty_view}");
    assert!(empty_view["report"].is_null());
    let product_group = empty_view["productGroup"].clone();
    assert_eq!(empty_view["participantInn"], "7707083893");
    assert!(!product_group.as_str().unwrap().is_empty());

    assert_eq!(
        admin
            .call(
                "POST",
                &pallets,
                Some(claim(Uuid::new_v4(), &product_group))
            )
            .await
            .0,
        StatusCode::CONFLICT
    );
    let mut stale = claim(Uuid::new_v4(), &product_group);
    stale["expectedLateDataAt"] = json!("2026-09-21T14:13:20Z");
    let (status, error) = admin.call("POST", &sandbox, Some(stale)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error["error"]["details"]["field"], "expectedLateDataAt");

    let first = Uuid::new_v4();
    let second = Uuid::new_v4();
    let (a, b) = tokio::join!(
        admin.call("POST", &sandbox, Some(claim(first, &product_group))),
        admin.call("POST", &sandbox, Some(claim(second, &product_group))),
    );
    let (winner, success, refused) = if a.0 == StatusCode::OK {
        (first, a, b)
    } else {
        (second, b, a)
    };
    assert_eq!(success.0, StatusCode::OK, "{:?}", success.1);
    assert_eq!(refused.0, StatusCode::CONFLICT);
    assert_eq!(success.1["report"]["state"], "sending");

    let unknown = json!({ "event": "unknown", "attemptId": winner });
    let (status, view) = admin.call("POST", &sandbox, Some(unknown)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(view["report"]["state"], "unknown");
    assert_eq!(
        admin
            .call(
                "POST",
                &sandbox,
                Some(claim(Uuid::new_v4(), &product_group))
            )
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert!(admin.call("GET", &production, None).await.1["report"].is_null());

    let checked = json!({
        "event": "status", "attemptId": winner, "documentId": "CHZ_123", "status": "CHECKED_OK",
    });
    let (status, view) = admin.call("POST", &sandbox, Some(checked.clone())).await;
    assert_eq!(status, StatusCode::OK, "{view}");
    assert_eq!(view["report"]["documentId"], "CHZ_123");
    assert_eq!(view["report"]["status"], "CHECKED_OK");
    assert_eq!(
        admin.call("POST", &sandbox, Some(checked)).await.0,
        StatusCode::OK
    );
    let (status, pallet_view) = admin
        .call(
            "POST",
            &pallets,
            Some(claim(Uuid::new_v4(), &product_group)),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{pallet_view}");
    assert_eq!(pallet_view["boxesProcessed"], true);

    let audit: Vec<(String, String, String, String, String)> = sqlx::query_as(
        "SELECT actor_id, target_type, target_id, result, details FROM audit_log \
         WHERE action = 'chz.aggregation' ORDER BY id",
    )
    .fetch_all(&admin.app.state.pool)
    .await
    .unwrap();
    assert_eq!(audit.len(), 4);
    let (actor, target_type, target, result, details) = &audit[2];
    assert_eq!(
        (actor, target_type.as_str(), target, result.as_str()),
        (&admin.id, "shift", &shift, "ok")
    );
    assert_eq!(
        serde_json::from_str::<Value>(details).unwrap(),
        json!({
            "attemptId": winner, "environment": "sandbox", "level": "boxes", "state": "submitted",
            "result": { "documentId": "CHZ_123", "status": "CHECKED_OK" }
        })
    );
}

#[tokio::test]
async fn office_session_and_admin_role_are_required() {
    let admin = admin().await;
    let shift = closed_shift(&admin).await;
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
        claim(Uuid::new_v4(), &json!("water")),
    );
    assert_eq!(admin.app.send(write).await.0, StatusCode::FORBIDDEN);
}
