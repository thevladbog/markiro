mod support;

use axum::http::StatusCode;
use serde_json::{json, Value};
use support::app::{admin, audit_rows, audit_trail, empty, host_revision, request, with_device};

const BEREG: &str = "ООО «Северный берег»";

fn new_counterparty() -> Value {
    json!({
        "name": " ООО «Северный берег» ",
        "inn": " ",
        "gln": "4601234000017",
        "gs1Prefixes": ["4601234", " 4601234 ", "4609876"]
    })
}

fn full(inn: Value, archived: bool, expected_rev: i64) -> Value {
    json!({
        "name": BEREG,
        "inn": inn,
        "gln": "4601234000017",
        "gs1Prefixes": ["4601234", "4609876"],
        "archived": archived,
        "expectedRev": expected_rev
    })
}

#[tokio::test]
async fn an_administrator_creates_lists_and_updates_counterparties() {
    let admin = admin().await;
    let (status, created) = admin
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(new_counterparty()),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let id = created["id"].as_str().unwrap().to_owned();
    // The wizard took revision 1.
    assert_eq!(host_revision(&admin.app).await, 2);
    assert_eq!(
        created,
        json!({
            "id": id, "name": BEREG, "inn": null, "gln": "4601234000017",
            "gs1Prefixes": ["4601234", "4609876"], "archived": false, "rev": 2
        })
    );
    assert_eq!(
        audit_trail(&admin.app, "counterparty.create").await,
        vec![admin.row(
            "counterparty.create",
            "counterparty",
            &id,
            json!({ "name": BEREG, "gln": "4601234000017" })
        )]
    );
    let (status, list) = admin.call("GET", "/v1/office/counterparties", None).await;
    assert_eq!((status, list), (StatusCode::OK, json!([created])));

    let path = format!("/v1/office/counterparties/{id}");
    let (status, archived) = admin
        .call("PUT", &path, Some(full(json!("7812345678"), true, 2)))
        .await;
    assert_eq!(status, StatusCode::OK, "{archived}");
    assert_eq!(
        (
            archived["inn"].clone(),
            archived["archived"].clone(),
            archived["rev"].clone()
        ),
        (json!("7812345678"), json!(true), json!(3))
    );
    assert_eq!(
        audit_trail(&admin.app, "counterparty.update").await,
        vec![admin.row(
            "counterparty.update",
            "counterparty",
            &id,
            json!({
                "changed": ["inn", "archived"],
                "inn": { "from": null, "to": "7812345678" },
                "archived": { "from": false, "to": true }
            })
        )]
    );

    // The same values again change nothing.
    let (status, unchanged) = admin
        .call("PUT", &path, Some(full(json!("7812345678"), true, 3)))
        .await;
    assert_eq!((status, unchanged), (StatusCode::OK, archived));
    assert_eq!(host_revision(&admin.app).await, 3);
    assert_eq!(
        audit_trail(&admin.app, "counterparty.update").await.len(),
        1
    );

    // An update over an old revision is refused, and changes nothing: no
    // revision and no audit row, of any action.
    let rows = audit_rows(&admin.app).await;
    let (status, body) = admin
        .call("PUT", &path, Some(full(Value::Null, false, 2)))
        .await;
    assert_eq!(
        (
            status,
            body["error"]["code"].clone(),
            body["error"]["details"]["currentRev"].clone()
        ),
        (StatusCode::CONFLICT, json!("stale_revision"), json!(3))
    );
    assert_eq!(host_revision(&admin.app).await, 3);
    assert_eq!(audit_rows(&admin.app).await, rows);
}

/// A `PUT` over a revision that is not the counterparty's is stale whichever
/// side it errs on: one older than the record (it changed since it was read)
/// and one ahead of it (a client that never read it). Each answers the
/// record's own revision and writes nothing; the same body over the right
/// revision is accepted, so the revision is the only thing wrong with it.
#[tokio::test]
async fn a_put_over_a_revision_older_or_ahead_of_the_counterparty_is_stale() {
    let admin = admin().await;
    let (status, created) = admin
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(new_counterparty()),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let path = format!(
        "/v1/office/counterparties/{}",
        created["id"].as_str().unwrap()
    );
    let (status, changed) = admin
        .call("PUT", &path, Some(full(json!("7812345678"), false, 2)))
        .await;
    assert_eq!(status, StatusCode::OK, "{changed}");
    let rev = changed["rev"].as_i64().unwrap();
    let revision = host_revision(&admin.app).await;
    let rows = audit_rows(&admin.app).await;
    for (side, expected_rev) in [("older", rev - 1), ("ahead", rev + 1)] {
        let (status, refused) = admin
            .call(
                "PUT",
                &path,
                Some(full(json!("7812345678"), true, expected_rev)),
            )
            .await;
        assert_eq!(
            (
                status,
                refused["error"]["code"].clone(),
                refused["error"]["details"]["currentRev"].clone()
            ),
            (StatusCode::CONFLICT, json!("stale_revision"), json!(rev)),
            "{side}"
        );
        assert_eq!(host_revision(&admin.app).await, revision, "{side}");
        assert_eq!(audit_rows(&admin.app).await, rows, "{side}");
        let (_, list) = admin.call("GET", "/v1/office/counterparties", None).await;
        assert_eq!(list, json!([changed.clone()]), "{side}");
    }
    let (status, accepted) = admin
        .call("PUT", &path, Some(full(json!("7812345678"), true, rev)))
        .await;
    assert_eq!(status, StatusCode::OK, "{accepted}");
    assert_eq!(
        (accepted["archived"].clone(), accepted["rev"].clone()),
        (json!(true), json!(revision + 1))
    );
}

/// `inn` is part of the whole record a `PUT` carries, so leaving it out clears
/// it exactly as `null` does.
#[tokio::test]
async fn an_update_without_an_inn_clears_it_just_like_a_null() {
    let admin = admin().await;
    let mut body = new_counterparty();
    body["inn"] = json!("7812345678");
    let (status, created) = admin
        .call("POST", "/v1/office/counterparties", Some(body))
        .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    assert_eq!(created["inn"], json!("7812345678"));
    let id = created["id"].as_str().unwrap().to_owned();
    let path = format!("/v1/office/counterparties/{id}");

    // `inn: null` clears it...
    let (status, cleared) = admin
        .call("PUT", &path, Some(full(Value::Null, false, 2)))
        .await;
    assert_eq!(status, StatusCode::OK, "{cleared}");
    assert_eq!(
        (cleared["inn"].clone(), cleared["rev"].clone()),
        (Value::Null, json!(3))
    );
    // ...it can be set again...
    let (status, set) = admin
        .call("PUT", &path, Some(full(json!("7812345678"), false, 3)))
        .await;
    assert_eq!(status, StatusCode::OK, "{set}");
    assert_eq!(
        (set["inn"].clone(), set["rev"].clone()),
        (json!("7812345678"), json!(4))
    );
    // ...and leaving `inn` out clears it again.
    let mut without = full(Value::Null, false, 4);
    without.as_object_mut().unwrap().remove("inn");
    let (status, cleared_again) = admin.call("PUT", &path, Some(without)).await;
    assert_eq!(status, StatusCode::OK, "{cleared_again}");
    assert_eq!(
        (cleared_again["inn"].clone(), cleared_again["rev"].clone()),
        (Value::Null, json!(5))
    );

    let inn = |from: Value, to: Value| {
        admin.row(
            "counterparty.update",
            "counterparty",
            &id,
            json!({ "changed": ["inn"], "inn": { "from": from, "to": to } }),
        )
    };
    assert_eq!(
        audit_trail(&admin.app, "counterparty.update").await,
        vec![
            inn(json!("7812345678"), Value::Null),
            inn(Value::Null, json!("7812345678")),
            inn(json!("7812345678"), Value::Null),
        ]
    );
}

#[tokio::test]
async fn an_archived_counterparty_can_be_brought_back() {
    let admin = admin().await;
    let (_, created) = admin
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(new_counterparty()),
        )
        .await;
    let id = created["id"].as_str().unwrap().to_owned();
    let path = format!("/v1/office/counterparties/{id}");
    let (status, archived) = admin
        .call("PUT", &path, Some(full(Value::Null, true, 2)))
        .await;
    assert_eq!(status, StatusCode::OK, "{archived}");
    assert_eq!(archived["archived"], json!(true));

    let (status, restored) = admin
        .call("PUT", &path, Some(full(Value::Null, false, 3)))
        .await;
    assert_eq!(status, StatusCode::OK, "{restored}");
    assert_eq!(
        (restored["archived"].clone(), restored["rev"].clone()),
        (json!(false), json!(4))
    );
    let (_, list) = admin.call("GET", "/v1/office/counterparties", None).await;
    assert_eq!(list, json!([restored]));
    let archive = |from: bool, to: bool| {
        admin.row(
            "counterparty.update",
            "counterparty",
            &id,
            json!({ "changed": ["archived"], "archived": { "from": from, "to": to } }),
        )
    };
    assert_eq!(
        audit_trail(&admin.app, "counterparty.update").await,
        vec![archive(false, true), archive(true, false)]
    );
}

/// The audit row of an update names each changed field, in the record's
/// order, with the stored old value and the stored (trimmed, de-duplicated)
/// new one.
#[tokio::test]
async fn an_update_records_a_changed_name_gln_and_prefixes_with_both_values() {
    let admin = admin().await;
    let (_, created) = admin
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(new_counterparty()),
        )
        .await;
    let id = created["id"].as_str().unwrap().to_owned();
    let (status, updated) = admin
        .call(
            "PUT",
            &format!("/v1/office/counterparties/{id}"),
            Some(json!({
                "name": " ООО «Южный берег» ",
                "inn": null,
                "gln": "4601234000024",
                "gs1Prefixes": ["4601234", "4605555", " 4609876 ", "4605555"],
                "archived": false,
                "expectedRev": 2
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{updated}");
    assert_eq!(
        audit_trail(&admin.app, "counterparty.update").await,
        vec![admin.row(
            "counterparty.update",
            "counterparty",
            &id,
            json!({
                "changed": ["name", "gln", "gs1Prefixes"],
                "name": { "from": BEREG, "to": "ООО «Южный берег»" },
                "gln": { "from": "4601234000017", "to": "4601234000024" },
                "gs1Prefixes": {
                    "from": ["4601234", "4609876"],
                    "to": ["4601234", "4605555", "4609876"]
                }
            })
        )]
    );
}

#[tokio::test]
async fn counterparties_are_not_in_the_station_feed() {
    let admin = admin().await;
    let (status, _) = admin
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(new_counterparty()),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, feed) = admin
        .app
        .send(empty(with_device(
            request("GET", "/v1/changes?since=1"),
            &admin.key,
        )))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        feed,
        json!({ "hostId": admin.app.state.host_id, "rev": 2, "hasMore": false, "items": [] })
    );
}

#[tokio::test]
async fn counterparty_fields_follow_the_organization_rules() {
    let admin = admin().await;
    for (body, field) in [
        (
            json!({ "name": " ", "gln": "4601234000017", "gs1Prefixes": [] }),
            "name",
        ),
        (
            json!({ "name": "Берег", "inn": "12345", "gln": "4601234000017", "gs1Prefixes": [] }),
            "inn",
        ),
        (
            json!({ "name": "Берег", "gln": "460123400001", "gs1Prefixes": [] }),
            "gln",
        ),
        (
            json!({ "name": "Берег", "gln": "4601234000017", "gs1Prefixes": ["46"] }),
            "gs1Prefixes",
        ),
    ] {
        let (status, error) = admin
            .call("POST", "/v1/office/counterparties", Some(body))
            .await;
        assert_eq!(
            (status, error["error"]["details"]["field"].clone()),
            (StatusCode::BAD_REQUEST, json!(field))
        );
    }
    let (status, error) = admin
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(
                json!({ "name": "Берег", "gln": "4601234000017", "gs1Prefixes": [], "notes": "" }),
            ),
        )
        .await;
    assert_eq!(
        (status, error["error"]["code"].clone()),
        (StatusCode::BAD_REQUEST, json!("validation_failed"))
    );
    // A body that cannot be read names no field: there is none to name.
    assert!(
        error["error"]["details"]["field"].is_null(),
        "an unknown field is not one field's error: {error}"
    );
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM counterparties")
        .fetch_one(&admin.app.state.pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
    assert!(audit_trail(&admin.app, "counterparty.create")
        .await
        .is_empty());
}

/// A name is free text with one rule: no control character. A NUL first
/// used to pass `trim` but fail the table's CHECK (SQLite's `length()` stops
/// at a NUL) as a 500; a NUL inside passed the CHECK, so two names that look
/// the same could both be stored.
#[tokio::test]
async fn a_counterparty_name_with_a_control_character_is_refused() {
    let admin = admin().await;
    let refused = |body: &(StatusCode, Value), label: &str| {
        assert_eq!(
            (
                body.0,
                body.1["error"]["code"].clone(),
                body.1["error"]["details"]["field"].clone()
            ),
            (
                StatusCode::BAD_REQUEST,
                json!("validation_failed"),
                json!("name")
            ),
            "{label}"
        );
    };
    for name in ["\u{0}ООО «Берег»", "ООО\u{0} «Берег»", "ООО\t«Берег»"]
    {
        let created = admin
            .call(
                "POST",
                "/v1/office/counterparties",
                Some(json!({ "name": name, "gln": "4601234000017", "gs1Prefixes": [] })),
            )
            .await;
        refused(&created, &format!("create {name:?}"));
    }

    // The same on an update of an existing counterparty.
    let (_, existing) = admin
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(new_counterparty()),
        )
        .await;
    let path = format!(
        "/v1/office/counterparties/{}",
        existing["id"].as_str().unwrap()
    );
    let revision = host_revision(&admin.app).await;
    for name in ["\u{0}ООО «Берег»", "ООО\u{0} «Берег»", "ООО\t«Берег»"]
    {
        let mut body = full(Value::Null, false, 2);
        body["name"] = json!(name);
        let updated = admin.call("PUT", &path, Some(body)).await;
        refused(&updated, &format!("update {name:?}"));
    }
    assert_eq!(host_revision(&admin.app).await, revision);
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM counterparties")
        .fetch_one(&admin.app.state.pool)
        .await
        .unwrap();
    assert_eq!(count, 1, "only the valid one exists");
    assert_eq!(
        audit_trail(&admin.app, "counterparty.create").await.len(),
        1
    );
    assert!(audit_trail(&admin.app, "counterparty.update")
        .await
        .is_empty());
}

#[tokio::test]
async fn technologists_read_counterparties_but_do_not_change_them() {
    let admin = admin().await;
    let (_, created) = admin
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(new_counterparty()),
        )
        .await;
    let tech = admin.technologist().await;

    let (status, list) = admin
        .call_as(&tech, "GET", "/v1/office/counterparties", None)
        .await;
    assert_eq!((status, list), (StatusCode::OK, json!([created.clone()])));
    let (status, _) = admin
        .call_as(
            &tech,
            "POST",
            "/v1/office/counterparties",
            Some(new_counterparty()),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let path = format!(
        "/v1/office/counterparties/{}",
        created["id"].as_str().unwrap()
    );
    let (status, _) = admin
        .call_as(&tech, "PUT", &path, Some(full(Value::Null, true, 2)))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(
        audit_trail(&admin.app, "counterparty.create").await.len(),
        1
    );
    assert!(audit_trail(&admin.app, "counterparty.update")
        .await
        .is_empty());
}

#[tokio::test]
async fn an_unknown_counterparty_is_not_found_once_its_body_is_valid() {
    let admin = admin().await;
    let path = "/v1/office/counterparties/9b2e4a6c-0000-4000-8000-000000000000";
    let revision = host_revision(&admin.app).await;
    let rows = audit_rows(&admin.app).await;
    let mut invalid = full(Value::Null, false, 1);
    invalid["gln"] = json!("1");
    let (status, body) = admin.call("PUT", path, Some(invalid)).await;
    assert_eq!(
        (status, body["error"]["details"]["field"].clone()),
        (StatusCode::BAD_REQUEST, json!("gln"))
    );
    let (status, body) = admin
        .call("PUT", path, Some(full(Value::Null, false, 1)))
        .await;
    assert_eq!(
        (status, body["error"]["code"].clone()),
        (StatusCode::NOT_FOUND, json!("not_found"))
    );
    // Neither refusal wrote anything: no revision, no audit row of any action.
    assert_eq!(host_revision(&admin.app).await, revision);
    assert_eq!(audit_rows(&admin.app).await, rows);
}

fn configured(prefix: &str) -> Value {
    let mut body = new_counterparty();
    body["sscc"] =
        json!({"issuerPrefix":prefix,"box":2,"pallet":3,"boxNextSerial":260,"palletNextSerial":80});
    body
}

#[tokio::test]
async fn counterparty_sscc_follows_the_shift_and_only_locks_its_owner() {
    use support::app::{json as body, pallet_shift_body, pallet_template, plan_shift, shift_setup};
    let admin = admin().await;
    let setup = shift_setup(&admin).await;
    let (status, cp) = admin
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(configured("4601234")),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{cp}");
    assert_eq!(
        cp["sscc"],
        json!({"issuerPrefix":"4601234","box":2,"pallet":3})
    );
    let path = format!("/v1/office/counterparties/{}", cp["id"].as_str().unwrap());
    let mut changes = full(Value::Null, false, cp["rev"].as_i64().unwrap());
    changes["sscc"] = json!({"issuerPrefix":"4601234","box":4,"pallet":5});
    let mut plan = pallet_shift_body(&setup, &pallet_template(&admin).await);
    plan["counterpartyId"] = cp["id"].clone();
    let shift = plan_shift(&admin, plan).await;
    let device = |m, path: &str| with_device(request(m, path), &admin.key);
    let reservation = |digit: u8| {
        json!({
            "requestId": uuid::Uuid::new_v4().to_string(), "issuerPrefix":"4601234", "extension":digit
        })
    };
    let boxes = reservation(2);
    // A configured assignment alone does not entitle an idle device to reserve either range.
    for request in [boxes.clone(), reservation(3)] {
        let (status, err) = admin
            .app
            .send(body(device("POST", "/v1/device/sscc/blocks"), request))
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{err}");
    }
    for active in [false, true] {
        let (_, list) = admin.call("GET", "/v1/office/counterparties", None).await;
        assert_eq!(list[0]["ssccLocked"], true);
        let (status, err) = admin.call("PUT", &path, Some(changes.clone())).await;
        assert_eq!(status, StatusCode::CONFLICT, "{err}");
        assert_eq!(
            err["error"]["details"]["constraint"],
            "sscc_extensions_in_use"
        );
        let (_, state) = admin.call("GET", "/v1/office/sscc", None).await;
        let counter = state["counters"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["issuerPrefix"] == "4601234" && row["extension"] == 2)
            .unwrap();
        let (status, err) = admin
            .call(
                "PUT",
                "/v1/office/sscc/counters/4601234/2",
                Some(json!({"expectedRev":counter["rev"],"nextSerial":300})),
            )
            .await;
        assert_eq!(status, StatusCode::CONFLICT, "{err}");
        assert_eq!(counter["counterpartyLocked"], true);
        assert_eq!(counter["counterpartyKind"], "box");
        if active {
            break;
        }
        let (status, _) = admin
            .app
            .send(body(
                device("PUT", "/v1/device/line"),
                json!({"lineId":setup.line}),
            ))
            .await;
        assert_eq!(status, StatusCode::OK);
        let (status, entered) = admin
            .app
            .send(body(
                device(
                    "POST",
                    &format!("/v1/device/shifts/{}/enter", shift["id"].as_str().unwrap()),
                ),
                json!({"supports":["sscc-extensions-v1"]}),
            ))
            .await;
        assert_eq!(status, StatusCode::OK, "{entered}");
        assert_eq!(entered["snapshot"]["issuerPrefix"], "4601234");
        assert_eq!(
            entered["snapshot"]["ssccExtensions"],
            json!({"box":2,"pallet":3})
        );
    }
    let original = changes.clone();
    let (status, other) = admin
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(configured("4609876")),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{other}");
    changes["expectedRev"] = other["rev"].clone();
    changes["sscc"]["issuerPrefix"] = json!("4609876");
    assert_eq!(
        admin
            .call(
                "PUT",
                &format!(
                    "/v1/office/counterparties/{}",
                    other["id"].as_str().unwrap()
                ),
                Some(changes)
            )
            .await
            .0,
        StatusCode::OK
    );
    for (request, first, last) in [(boxes.clone(), 260, 2259), (reservation(3), 80, 279)] {
        let (status, block) = admin
            .app
            .send(body(device("POST", "/v1/device/sscc/blocks"), request))
            .await;
        assert_eq!(status, StatusCode::OK, "{block}");
        assert_eq!(
            (block["fromSerial"].clone(), block["toSerial"].clone()),
            (json!(first), json!(last))
        );
    }
    support::app::close_from_office(&admin, shift["id"].as_str().unwrap(), "Завершение работы")
        .await;
    let (status, replay) = admin
        .app
        .send(body(device("POST", "/v1/device/sscc/blocks"), boxes))
        .await;
    assert_eq!(status, StatusCode::OK, "{replay}");
    assert_eq!(replay["fromSerial"], 260);
    let (status, _) = admin
        .app
        .send(body(
            device("POST", "/v1/device/sscc/blocks"),
            reservation(2),
        ))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, saved) = admin.call("PUT", &path, Some(original)).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(saved["sscc"]["box"], 4);
    assert!(saved.get("ssccLocked").is_none());
}

#[tokio::test]
async fn counterparty_sscc_preserves_floors_and_legacy_edits_and_rejects_rewinds_atomically() {
    let admin = admin().await;
    let (status, cp) = admin
        .call(
            "POST",
            "/v1/office/counterparties",
            Some(configured("4601234")),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{cp}");
    let path = format!("/v1/office/counterparties/{}", cp["id"].as_str().unwrap());
    let (status, legacy) = admin
        .call(
            "PUT",
            &path,
            Some(full(
                json!("7812345678"),
                false,
                cp["rev"].as_i64().unwrap(),
            )),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{legacy}");
    assert_eq!(legacy["sscc"], cp["sscc"]);
    let mut edit = full(Value::Null, false, legacy["rev"].as_i64().unwrap());
    edit["sscc"] = json!({"issuerPrefix":"4601234","box":4,"pallet":5,"boxNextSerial":300});
    let (status, next) = admin.call("PUT", &path, Some(edit.clone())).await;
    assert_eq!(status, StatusCode::OK, "{next}");
    edit["expectedRev"] = next["rev"].clone();
    let revision = host_revision(&admin.app).await;
    for invalid in [
        json!({"issuerPrefix":"4601234","box":2,"pallet":2}),
        json!({"issuerPrefix":"4601234","box":10,"pallet":3}),
        json!({"issuerPrefix":"4601234","box":2,"pallet":3,"boxNextSerial":259}),
        json!({"issuerPrefix":"4601234","box":6,"pallet":7,"palletNextSerial":1000000000u64}),
    ] {
        edit["sscc"] = invalid;
        let (status, err) = admin.call("PUT", &path, Some(edit.clone())).await;
        assert!(status.is_client_error(), "{err}");
        assert_eq!(host_revision(&admin.app).await, revision);
    }
    edit["sscc"] = cp["sscc"].clone();
    let (status, saved) = admin.call("PUT", &path, Some(edit.clone())).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    let rows: Vec<(i64,i64)>=sqlx::query_as("SELECT extension,next_serial FROM sscc_counters WHERE issuer_prefix='4601234' ORDER BY extension").fetch_all(&admin.app.state.pool).await.unwrap();
    assert_eq!(rows, vec![(2, 260), (3, 80), (4, 300), (5, 0)]);
    edit["sscc"] = Value::Null;
    edit["expectedRev"] = saved["rev"].clone();
    let (status, reset) = admin.call("PUT", &path, Some(edit)).await;
    assert_eq!(status, StatusCode::OK, "{reset}");
    assert!(reset.get("sscc").is_none());
}

#[tokio::test]
async fn shared_ranges_reject_ambiguous_assignments_and_stale_counter_edits() {
    let admin = admin().await;
    let collection = "/v1/office/counterparties";
    let (status, cp) = admin
        .call("POST", collection, Some(configured("4601234")))
        .await;
    assert_eq!(status, StatusCode::OK, "{cp}");
    let id = cp["id"].as_str().unwrap();
    assert_eq!(
        audit_trail(&admin.app, "counterparty.create").await,
        vec![admin.row(
            "counterparty.create",
            "counterparty",
            id,
            json!({"name":BEREG,"gln":"4601234000017","sscc":cp["sscc"],
            "counters":{"boxNextSerial":{"from":1,"to":260},"palletNextSerial":{"from":0,"to":80}}})
        )]
    );
    let mut second = new_counterparty();
    second["sscc"] = cp["sscc"].clone();
    let (status, shared) = admin.call("POST", collection, Some(second.clone())).await;
    assert_eq!(status, StatusCode::OK, "{shared}");
    for other in [
        json!({"issuerPrefix":"460123400","box":2,"pallet":3}),
        json!({"issuerPrefix":"4601234","box":3,"pallet":2}),
    ] {
        second["sscc"] = other;
        let (status, err) = admin.call("POST", collection, Some(second.clone())).await;
        assert_eq!(status, StatusCode::CONFLICT, "{err}");
        assert_eq!(err["error"]["details"]["constraint"], "sscc_range_overlap");
    }
    let mut edit = full(Value::Null, false, cp["rev"].as_i64().unwrap());
    edit["sscc"] = cp["sscc"].clone();
    edit["sscc"]["boxNextSerial"] = json!(300);
    edit["sscc"]["boxRev"] = cp["rev"].clone();
    let (status, advanced) = admin
        .call("PUT", &format!("{collection}/{id}"), Some(edit.clone()))
        .await;
    assert_eq!(status, StatusCode::OK, "{advanced}");
    edit["expectedRev"] = shared["rev"].clone();
    edit["sscc"]["boxNextSerial"] = json!(400);
    let (status, err) = admin
        .call(
            "PUT",
            &format!("{collection}/{}", shared["id"].as_str().unwrap()),
            Some(edit),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{err}");
    assert_eq!(err["error"]["code"], "stale_revision");
    let stored: i64 = sqlx::query_scalar(
        "SELECT next_serial FROM sscc_counters WHERE issuer_prefix='4601234' AND extension=2",
    )
    .fetch_one(&admin.app.state.pool)
    .await
    .unwrap();
    assert_eq!(stored, 300);
}
