mod support;

use axum::http::StatusCode;
use serde_json::json;
use support::app::{admin, close_from_office, open_floor, shift_setup};

#[tokio::test]
async fn closing_a_shift_queues_it_in_each_environment() {
    let a = admin().await;
    let setup = shift_setup(&a).await;
    let floor = open_floor(&a, &setup, &a.key, &setup.line).await;
    close_from_office(&a, &floor.shift, "Партия завершена").await;
    for environment in ["sandbox", "production"] {
        let path = format!(
            "/v1/office/shifts/{}/chz-code-check/{environment}",
            floor.shift
        );
        let (status, body) = a.call("GET", &path, None).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["state"], "queued");
    }
    let (_, body) = a
        .call(
            "POST",
            "/v1/office/chz-code-checks/claim",
            Some(json!({
                "shiftId": floor.shift, "environment": "sandbox"
            })),
        )
        .await;
    assert_eq!(body["shiftId"], floor.shift);
}

#[tokio::test]
async fn verifies_owning_codes_and_expires_fresh_results_without_another_query_to_chz() {
    use serde_json::Value;
    use support::app::{
        box_id, code_hash, fact, instant, login, ok_scan, receipts, record_id, seed_office_user,
    };
    use time::{format_description::well_known::Rfc3339, Duration};

    let a = admin().await;
    let setup = shift_setup(&a).await;
    let floor = open_floor(&a, &setup, &a.key, &setup.line).await;
    let scans = (1..=3)
        .map(|n| {
            fact(
                &record_id(n),
                "scan",
                &floor.shift,
                ok_scan(n, &box_id(1), &instant(n, 0)),
            )
        })
        .collect::<Vec<_>>();
    let accepted = receipts(&a.app, &a.key, &scans).await;
    assert!(
        accepted
            .iter()
            .all(|result| result["outcome"] == "accepted"),
        "{accepted:?}"
    );
    close_from_office(&a, &floor.shift, "Партия завершена").await;

    let claim_path = "/v1/office/chz-code-checks/claim";
    let claim_request = json!({"environment": "production", "shiftId": null});
    let (status, claim) = a
        .call("POST", claim_path, Some(claim_request.clone()))
        .await;
    assert_eq!(status, StatusCode::OK, "{claim}");
    assert_eq!(claim["shiftId"], floor.shift);
    assert_eq!(claim["total"], 3);
    assert_eq!(
        a.call("POST", claim_path, Some(claim_request.clone()))
            .await,
        (StatusCode::OK, Value::Null)
    );
    let attempt = claim["attemptId"].as_str().unwrap();
    let route = format!("/v1/office/chz-code-checks/{attempt}");
    let (status, codes) = a.call("GET", &format!("{route}/codes"), None).await;
    assert_eq!(status, StatusCode::OK, "{codes}");
    assert_eq!(codes.as_array().unwrap().len(), 3);
    assert_eq!(
        codes[0],
        json!({"hash": code_hash(1), "cis": "010460068200001321S000001"})
    );

    let password = uuid::Uuid::new_v4().to_string();
    seed_office_user(&a.app, "other-admin", "admin", &password).await;
    let other = login(&a.app, &a.key, "other-admin", &password).await;
    assert_eq!(
        a.call_as(&other, "GET", &format!("{route}/codes"), None)
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        a.call_as(&other, "POST", &route, Some(json!({"event": "finish"})))
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        a.call("POST", &route, Some(json!({"event": "finish"})))
            .await
            .0,
        StatusCode::CONFLICT
    );

    let expiry = (a.app.state.now() + Duration::seconds(2))
        .format(&Rfc3339)
        .unwrap();
    let batch = json!({"event": "batch", "rows": [
        {"hash": code_hash(1), "status": "APPLIED", "expiresAt": expiry},
        {"hash": code_hash(2), "status": "WRITTEN_OFF"},
        {"hash": code_hash(3), "status": "EMITTED"}
    ]});
    let mut invalid_batch = batch.clone();
    invalid_batch["rows"][2]["hash"] = json!(code_hash(42));
    assert_eq!(
        a.call("POST", &route, Some(invalid_batch)).await.0,
        StatusCode::CONFLICT
    );
    let saved: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM chz_code_check_results WHERE attempt_id = ?")
            .bind(attempt)
            .fetch_one(&a.app.state.pool)
            .await
            .unwrap();
    assert_eq!(saved, 0, "the invalid batch must be rolled back in full");
    assert_eq!(
        a.call("POST", &route, Some(batch)).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        a.call("POST", &route, Some(json!({"event": "finish"})))
            .await
            .0,
        StatusCode::NO_CONTENT
    );

    let summary = format!(
        "/v1/office/shifts/{}/chz-code-check/production",
        floor.shift
    );
    let problems = format!("{summary}/problems?page=1");
    let (_, zero) = a.call("GET", &summary, None).await;
    assert_eq!(
        (
            zero["state"].as_str(),
            zero["problems"].as_u64(),
            zero["unverified"].as_u64()
        ),
        (Some("problems"), Some(1), Some(1))
    );
    let (_, rows) = a.call("GET", &problems, None).await;
    assert_eq!(rows["total"], 1);
    assert_eq!(rows["rows"][0]["reason"], "circulation");
    a.app.clock.advance(Duration::seconds(2));
    let (_, rows) = a.call("GET", &problems, None).await;
    assert_eq!(rows["total"], 2);
    assert_eq!(rows["rows"][0]["reason"], "expired");
    let audit: (String, String, String, String, String) = sqlx::query_as(
        "SELECT actor_id, target_type, target_id, result, details FROM audit_log WHERE action='chz.code_check'"
    ).fetch_one(&a.app.state.pool).await.unwrap();
    assert_eq!(
        (audit.0, audit.1, audit.2, audit.3),
        (
            a.id.clone(),
            "shift".into(),
            floor.shift.clone(),
            "ok".into()
        )
    );
    assert_eq!(
        serde_json::from_str::<Value>(&audit.4).unwrap(),
        json!({
            "attemptId": attempt, "environment": "production", "total": 3, "reason": null
        })
    );

    // A changed owner (for example after reconciling delayed station facts)
    // immediately invalidates the displayed snapshot and queues another check.
    sqlx::query("DELETE FROM code_owners WHERE code_hash = ?")
        .bind(code_hash(2))
        .execute(&a.app.state.pool)
        .await
        .unwrap();
    let (_, next) = a.call("GET", &summary, None).await;
    assert_eq!(next["state"], "queued");
    let (_, rows) = a.call("GET", &problems, None).await;
    assert_eq!(rows["total"], 0);
    let (_, next) = a.call("POST", claim_path, Some(claim_request)).await;
    assert_ne!(next["attemptId"], attempt);
    assert_eq!(next["total"], 2);
}

#[tokio::test]
async fn gives_a_fresh_shift_priority_over_an_eligible_retry() {
    use time::Duration;

    let a = admin().await;
    let setup = shift_setup(&a).await;
    let first = open_floor(&a, &setup, &a.key, &setup.line).await;
    close_from_office(&a, &first.shift, "Партия завершена").await;
    let claim_path = "/v1/office/chz-code-checks/claim";
    let request = json!({"environment": "sandbox", "shiftId": null});
    let (status, claim) = a.call("POST", claim_path, Some(request.clone())).await;
    assert_eq!(status, StatusCode::OK, "{claim}");
    assert_eq!(claim["shiftId"], first.shift);
    let attempt = claim["attemptId"].as_str().unwrap();
    let (status, body) = a
        .call(
            "POST",
            &format!("/v1/office/chz-code-checks/{attempt}"),
            Some(json!({"event": "fail", "reason": "chz_unreachable"})),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    a.app.clock.advance(Duration::minutes(6));
    let second = open_floor(&a, &setup, &a.key, &setup.line).await;
    close_from_office(&a, &second.shift, "Партия завершена").await;
    let (status, fresh) = a.call("POST", claim_path, Some(request.clone())).await;
    assert_eq!(status, StatusCode::OK, "{fresh}");
    assert_eq!(fresh["shiftId"], second.shift);
    let (status, retry) = a.call("POST", claim_path, Some(request)).await;
    assert_eq!(status, StatusCode::OK, "{retry}");
    assert_eq!(retry["shiftId"], first.shift);
    assert_ne!(retry["attemptId"], attempt);
}
