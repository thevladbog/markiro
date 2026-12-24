//! In-process router harness: real SQLite in a temp dir, a manual clock, and
//! `MockConnectInfo` so routes that check the peer address can be exercised.

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;

use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::request::Builder;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use markiro_host::clock::ManualClock;
use markiro_host::server::{router, AppState};
use serde_json::Value;
use tower::ServiceExt;

pub const LOOPBACK: ([u8; 4], u16) = ([127, 0, 0, 1], 50_000);
pub const LAN: ([u8; 4], u16) = ([192, 168, 1, 20], 50_000);

/// 2026-09-21T14:13:20Z — a fixed start for the manual clock.
pub const START: i64 = 1_790_000_000;

/// The certificate fingerprint `TestApp` reports: "ab" 32 times.
pub fn test_fingerprint() -> String {
    "ab".repeat(32)
}

/// The LAN addresses `TestApp` reports for pairing payloads.
pub const TEST_ADDRESSES: [Ipv4Addr; 2] =
    [Ipv4Addr::new(10, 0, 0, 5), Ipv4Addr::new(192, 168, 1, 10)];

pub struct TestApp {
    pub state: AppState,
    pub clock: Arc<ManualClock>,
    _dir: tempfile::TempDir,
}

impl TestApp {
    pub async fn new() -> Self {
        Self::with_host_id(&uuid::Uuid::new_v4().to_string()).await
    }

    /// A host whose `hostId` is `host_id`: the license fixtures of plan
    /// ЛЦ-1 are issued to one.
    pub async fn with_host_id(host_id: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let pool = markiro_host::db::open(&dir.path().join("host.db"))
            .await
            .unwrap();
        Self::with_database(dir, pool, host_id)
    }

    pub fn with_database(dir: tempfile::TempDir, pool: sqlx::SqlitePool, host_id: &str) -> Self {
        let clock = Arc::new(ManualClock::new(
            time::OffsetDateTime::from_unix_timestamp(START).unwrap(),
        ));
        let state = AppState::new(pool, host_id.to_owned(), clock.clone())
            .with_endpoint(test_fingerprint(), 45710)
            .with_addresses(|| TEST_ADDRESSES.to_vec());
        Self {
            state,
            clock,
            _dir: dir,
        }
    }

    /// Send `request` as if it came from `peer`; returns the status and the
    /// JSON body (`Value::Null` when the body is empty).
    pub async fn send_from(
        &self,
        peer: impl Into<SocketAddr>,
        request: Request<Body>,
    ) -> (StatusCode, Value) {
        let response = router(self.state.clone())
            .layer(MockConnectInfo(peer.into()))
            .oneshot(request)
            .await
            .unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap()
        };
        (status, body)
    }

    pub async fn send(&self, request: Request<Body>) -> (StatusCode, Value) {
        self.send_from(LOOPBACK, request).await
    }

    /// The temporary data folder: `host.db` is in it.
    pub fn dir(&self) -> &std::path::Path {
        self._dir.path()
    }

    /// Keep update packages in `<dir>/updates` for a host of `version` (plan
    /// ОБН-3), the test release key trusted, the store started as the
    /// service starts it.
    pub fn keep_updates(&mut self, version: &str) -> Arc<markiro_host::updates::UpdateStore> {
        let store = markiro_host::updates::UpdateStore::new(
            self.dir().join("updates"),
            markiro_proto::trust::update_keyset(),
            version,
        );
        self.keep_updates_with(store)
    }

    /// [`Self::keep_updates`] with a store a test built (a small limit).
    pub fn keep_updates_with(
        &mut self,
        store: markiro_host::updates::UpdateStore,
    ) -> Arc<markiro_host::updates::UpdateStore> {
        store.open_blocking().unwrap();
        let store = Arc::new(store);
        self.state = self.state.clone().with_updates(store.clone());
        store
    }
}

/// A request builder with the protocol header already set.
pub fn request(method: &str, path: &str) -> Builder {
    Request::builder().method(method).uri(path).header(
        markiro_proto::PROTOCOL_HEADER,
        markiro_proto::PROTOCOL_VERSION.to_string(),
    )
}

pub fn json(builder: Builder, body: Value) -> Request<Body> {
    builder
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

pub fn empty(builder: Builder) -> Request<Body> {
    builder.body(Body::empty()).unwrap()
}

/// Add `Authorization: Bearer <key>`.
pub fn with_device(builder: Builder, key: &str) -> Builder {
    builder.header("authorization", format!("Bearer {key}"))
}

/// Pair a device of `kind` from loopback; returns its id and key.
pub async fn pair_device(app: &TestApp, kind: &str) -> (String, String) {
    let (status, body) = app
        .send(json(
            request("POST", "/v1/local-pair"),
            serde_json::json!({ "kind": kind, "name": "Тестовое устройство", "appVersion": "0.1.0" }),
        ))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    (
        body["deviceId"].as_str().unwrap().to_owned(),
        body["deviceKey"].as_str().unwrap().to_owned(),
    )
}

/// A handheld paired with a code from the office, as the office hands one out (it cannot pair
/// locally); returns its key.
pub async fn pair_handheld(admin: &Admin) -> String {
    let (status, code) = admin.call("POST", "/v1/office/pairing-codes", None).await;
    assert_eq!(status, StatusCode::OK, "{code}");
    let (status, paired) = admin
        .app
        .send_from(
            LAN,
            json(
                request("POST", "/v1/pairing/claim"),
                serde_json::json!({
                    "code": code["code"], "kind": "handheld", "name": "ТСД 1",
                    "appVersion": "1.2.0", "capabilities": ["handheld-host-v1"]
                }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{paired}");
    paired["deviceKey"].as_str().unwrap().to_owned()
}

/// Insert an active office user directly; returns its id.
pub async fn seed_office_user(app: &TestApp, login: &str, role: &str, password: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let phc = markiro_host::secrets::hash_password(password);
    let mut tx = markiro_host::db::begin_write(&app.state.pool)
        .await
        .unwrap();
    let rev = markiro_host::db::next_revision(&mut tx).await.unwrap();
    sqlx::query(
        "INSERT INTO office_users (id, login, name, role, password_phc, active, created_at, rev) \
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)",
    )
    .bind(&id)
    .bind(login)
    .bind(format!("Пользователь {login}"))
    .bind(role)
    .bind(phc)
    .bind(app.state.timestamp())
    .bind(rev)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    id
}

/// Add the device key and the office session token.
pub fn with_session(builder: Builder, device_key: &str, token: &str) -> Builder {
    with_device(builder, device_key).header(markiro_proto::OFFICE_SESSION_HEADER, token)
}

/// Log in on the device; returns the session token.
pub async fn login(app: &TestApp, device_key: &str, login: &str, password: &str) -> String {
    let (status, body) = app
        .send(json(
            with_device(request("POST", "/v1/office/login"), device_key),
            serde_json::json!({ "login": login, "password": password }),
        ))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body["token"].as_str().unwrap().to_owned()
}

/// A valid wizard request.
pub fn bootstrap_body() -> Value {
    serde_json::json!({
        "admin": { "login": "admin", "name": "Ирина Смирнова", "password": "correct horse battery" },
        "org": {
            "name": "ООО «Атолл»",
            "inn": "7707083893",
            "gln": "4600682000010",
            "gs1Prefixes": ["4600682"],
            "timeZone": "Europe/Moscow"
        },
        "sscc": { "boxNextSerial": 1500, "palletNextSerial": 40 },
        "lines": ["Линия 1", "Линия 2"]
    })
}

/// [`bootstrap_body`] with stock box and pallet templates (the organization's defaults) and the
/// demo data (spec 2026-10-21), its shift produced on 2026-09-21, the test clock's day.
pub fn demo_bootstrap_body() -> Value {
    let spec = |width: u32| serde_json::json!({ "widthMm": width, "heightMm": 40, "dpi": 203, "language": "zpl", "elements": [] });
    let mut body = bootstrap_body();
    body["templates"] = serde_json::json!([
        { "name": "Коробка 58×40", "purpose": "box", "spec": spec(58), "orgDefault": true },
        { "name": "Паллета 100×150", "purpose": "pallet", "spec": spec(100), "orgDefault": true }
    ]);
    body["demoData"] = serde_json::json!({ "productionDate": "2026-09-21" });
    body
}

/// [`admin_of`] a new host whose wizard installed the demo data ([`demo_bootstrap_body`]).
pub async fn demo_admin() -> Admin {
    let app = TestApp::new().await;
    let (_, key) = pair_device(&app, "station").await;
    let (status, body) = app
        .send(json(
            with_device(request("POST", "/v1/bootstrap"), &key),
            demo_bootstrap_body(),
        ))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let token = body["session"]["token"].as_str().unwrap().to_owned();
    let id = body["session"]["user"]["id"].as_str().unwrap().to_owned();
    Admin {
        app,
        key,
        token,
        id,
    }
}

/// Run the wizard from loopback with `device_key`; returns the admin's token.
pub async fn bootstrap(app: &TestApp, device_key: &str) -> String {
    let (status, body) = app
        .send(json(
            with_device(request("POST", "/v1/bootstrap"), device_key),
            bootstrap_body(),
        ))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body["session"]["token"].as_str().unwrap().to_owned()
}

/// A host after the wizard, with the administrator signed in on the station
/// that ran it.
pub struct Admin {
    pub app: TestApp,
    pub key: String,
    pub token: String,
    pub id: String,
}

/// A new host: a paired station runs the wizard, and the administrator's
/// session stays open on it.
pub async fn admin() -> Admin {
    admin_of(TestApp::new().await).await
}

/// `admin()` on a host whose `hostId` is `host_id`.
pub async fn admin_on(host_id: &str) -> Admin {
    admin_of(TestApp::with_host_id(host_id).await).await
}

/// `admin()` on `app`: a station pairs, runs the wizard and stays signed in.
pub async fn admin_of(app: TestApp) -> Admin {
    let (_, key) = pair_device(&app, "station").await;
    let token = bootstrap(&app, &key).await;
    let (status, me) = app
        .send(empty(with_session(
            request("GET", "/v1/office/me"),
            &key,
            &token,
        )))
        .await;
    assert_eq!(status, StatusCode::OK, "{me}");
    let id = me["id"].as_str().unwrap().to_owned();
    Admin {
        app,
        key,
        token,
        id,
    }
}

impl Admin {
    /// An office request with the administrator's session.
    pub async fn call(&self, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        self.call_as(&self.token, method, path, body).await
    }

    /// An office request with another session on the same station.
    pub async fn call_as(
        &self,
        token: &str,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let builder = with_session(request(method, path), &self.key, token);
        match body {
            Some(body) => self.app.send(json(builder, body)).await,
            None => self.app.send(empty(builder)).await,
        }
    }

    /// The feed items a station gets after `since`, with this station's key.
    pub async fn feed(&self, since: i64) -> Value {
        let (status, body) = self
            .app
            .send(empty(with_device(
                request("GET", &format!("/v1/changes?since={since}")),
                &self.key,
            )))
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["items"].clone()
    }

    /// A technologist signed in on the same station; returns the token.
    pub async fn technologist(&self) -> String {
        self.technologist_session().await.0
    }

    /// A technologist signed in on the same station; returns the token and
    /// the technologist's id.
    pub async fn technologist_session(&self) -> (String, String) {
        let id = seed_office_user(&self.app, "tech", "technologist", "technologist password").await;
        let token = login(&self.app, &self.key, "tech", "technologist password").await;
        (token, id)
    }

    /// The `ok` audit row a change by this administrator writes.
    pub fn row(
        &self,
        action: &str,
        target_type: &str,
        target_id: &str,
        details: Value,
    ) -> AuditRow {
        audit_row(&self.id, action, target_type, target_id, details)
    }
}

/// The `ok` audit row a change by the office user `actor_id` writes.
pub fn audit_row(
    actor_id: &str,
    action: &str,
    target_type: &str,
    target_id: &str,
    details: Value,
) -> AuditRow {
    (
        "office_user".to_owned(),
        Some(actor_id.to_owned()),
        action.to_owned(),
        Some(target_type.to_owned()),
        Some(target_id.to_owned()),
        "ok".to_owned(),
        details,
    )
}

/// `pinPhc` of `proto/fixtures/phc-password.json`: the PIN 4821. The host
/// checks only the shape of a PIN hash, never which PIN it hides.
pub const PIN_4821: &str =
    "pbkdf2$sha256$100000$bWFya2lyby1waW4tc2FsdA==$3OKvrZ2+EfTB2zsCso90r5g8c6Ib6t+Bv+cGJOpgPmU=";

/// A new operator with `login` through the office API; returns its id and
/// revision.
pub async fn add_operator(admin: &Admin, login: &str) -> (String, i64) {
    let (status, created) = admin
        .call(
            "POST",
            "/v1/office/operators",
            Some(
                serde_json::json!({ "login": login, "name": "Анна Кузнецова", "pinPhc": PIN_4821 }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    (
        created["id"].as_str().unwrap().to_owned(),
        created["rev"].as_i64().unwrap(),
    )
}

/// A layout `levels` objects deep, the innermost one empty.
pub fn nested(levels: usize) -> Value {
    let mut spec = serde_json::json!({});
    for _ in 1..levels {
        spec = serde_json::json!({ "elements": spec });
    }
    spec
}

/// Turn the office user `user_id` off at the moment the extractor records
/// the activity of one of their sessions (it does so at most once a minute,
/// so a test moves the manual clock on first). A route that read the user as
/// active before then finds them turned off only if it reads them again
/// itself, inside its own write transaction: the trigger fires after the
/// extractor passed, so the order is the same on every run. The trigger is
/// named after the user, so one database can hold one per user.
pub async fn turn_the_user_off_at_the_next_activity(app: &TestApp, user_id: &str) {
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "CREATE TRIGGER \"turn_off_{user_id}\" AFTER UPDATE OF last_seen_at ON office_sessions \
         WHEN NEW.user_id = '{user_id}' \
         BEGIN UPDATE office_users SET active = 0 WHERE id = NEW.user_id; END"
    )))
    .execute(&app.state.pool)
    .await
    .unwrap();
}

/// The host's current revision (`host_revision.rev`).
pub async fn host_revision(app: &TestApp) -> i64 {
    sqlx::query_scalar("SELECT rev FROM host_revision WHERE id = 1")
        .fetch_one(&app.state.pool)
        .await
        .unwrap()
}

/// Every tombstone the host holds, as `(entity, id, rev)`.
pub async fn tombstones(app: &TestApp) -> Vec<(String, String, i64)> {
    sqlx::query_as("SELECT entity, id, rev FROM tombstones ORDER BY entity, id")
        .fetch_all(&app.state.pool)
        .await
        .unwrap()
}

/// Every audit row, whatever its action: a refused request or a no-op writes
/// none.
pub async fn audit_rows(app: &TestApp) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM audit_log")
        .fetch_one(&app.state.pool)
        .await
        .unwrap()
}

/// An audit row: actor kind and id, action, target type and id, result and
/// the parsed `details`.
pub type AuditRow = (
    String,
    Option<String>,
    String,
    Option<String>,
    Option<String>,
    String,
    Value,
);

/// Every audit row of `action`, oldest first.
pub async fn audit_trail(app: &TestApp, action: &str) -> Vec<AuditRow> {
    audit_trail_in(&app.state.pool, action).await
}

/// [`audit_trail`] of any pool: a database a test opened itself (plan ОБН-1).
pub async fn audit_trail_in(pool: &sqlx::SqlitePool, action: &str) -> Vec<AuditRow> {
    let rows: Vec<(
        String,
        Option<String>,
        String,
        Option<String>,
        Option<String>,
        String,
        String,
    )> = sqlx::query_as(
        "SELECT actor_kind, actor_id, action, target_type, target_id, result, details \
         FROM audit_log WHERE action = ? ORDER BY id",
    )
    .bind(action)
    .fetch_all(pool)
    .await
    .unwrap();
    rows.into_iter()
        .map(
            |(kind, id, action, target_type, target_id, result, details)| {
                (
                    kind,
                    id,
                    action,
                    target_type,
                    target_id,
                    result,
                    serde_json::from_str(&details).unwrap(),
                )
            },
        )
        .collect()
}

/// What a shift is planned from: an active product of the milk group (8)
/// that holds 12 units a box, a box template for every category, and the
/// wizard's two lines.
pub struct ShiftSetup {
    pub product: String,
    pub template: String,
    pub line: String,
    pub other_line: String,
}

/// Create the product and the template through the office API (revisions 2
/// and 3 after the wizard's 1) and find the wizard's lines.
pub async fn shift_setup(admin: &Admin) -> ShiftSetup {
    let (status, template) = admin
        .call(
            "POST",
            "/v1/office/templates",
            Some(serde_json::json!({
                "name": "Короб 58×40",
                "purpose": "box",
                "enabled": true,
                "spec": { "widthMm": 58, "heightMm": 40, "dpi": 203, "language": "zpl", "elements": [] }
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{template}");
    let (status, product) = admin
        .call(
            "POST",
            "/v1/office/products",
            Some(serde_json::json!({
                "gtin14": "04600682000013",
                "name": "Молоко 3,2% 0,9 л",
                "printName": "Молоко 3,2%",
                "chzProductGroupCode": 8,
                "boxCapacity": 12,
                "palletBoxCapacity": 40,
                "shelfLifeDays": 10
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{product}");
    let (status, lines) = admin.call("GET", "/v1/office/lines", None).await;
    assert_eq!(status, StatusCode::OK, "{lines}");
    let line = |name: &str| {
        lines
            .as_array()
            .unwrap()
            .iter()
            .find(|line| line["name"] == name)
            .and_then(|line| line["id"].as_str())
            .unwrap_or_else(|| panic!("the wizard made {name}"))
            .to_owned()
    };
    ShiftSetup {
        product: product["id"].as_str().unwrap().to_owned(),
        template: template["id"].as_str().unwrap().to_owned(),
        line: line("Линия 1"),
        other_line: line("Линия 2"),
    }
}

/// The smallest plan of a shift: the product, the first line, the template
/// and 8 October 2026.
pub fn shift_body(setup: &ShiftSetup) -> Value {
    serde_json::json!({
        "productId": setup.product,
        "lineId": setup.line,
        "productionDate": "2026-10-08",
        "boxTemplateId": setup.template
    })
}

/// The smallest shift a station creates on its own line with `request_id`.
pub fn device_shift_body(setup: &ShiftSetup, request_id: &str) -> Value {
    serde_json::json!({
        "requestId": request_id,
        "productId": setup.product,
        "boxTemplateId": setup.template,
        "productionDate": "2026-10-09"
    })
}

/// A label template of `purpose` made through the office API, enabled or
/// not, for the product groups `codes` (`Value::Null`: every group);
/// returns its id.
pub async fn office_template(admin: &Admin, purpose: &str, enabled: bool, codes: Value) -> String {
    let (status, template) = admin
        .call(
            "POST",
            "/v1/office/templates",
            Some(serde_json::json!({
                "name": "Паллета 100×150", "purpose": purpose, "enabled": enabled,
                "chzProductGroupCodes": codes,
                "spec": {
                    "widthMm": 100, "heightMm": 150, "dpi": 203, "language": "zpl",
                    "elements": []
                }
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{template}");
    template["id"].as_str().unwrap().to_owned()
}

/// An enabled pallet template for every product group; returns its id.
pub async fn pallet_template(admin: &Admin) -> String {
    office_template(admin, "pallet", true, Value::Null).await
}

/// `shift_body(setup)` with pallets of `template`, their capacity left to
/// the product's 40.
pub fn pallet_shift_body(setup: &ShiftSetup, template: &str) -> Value {
    let mut body = shift_body(setup);
    body["palletsEnabled"] = Value::Bool(true);
    body["palletTemplateId"] = Value::String(template.to_owned());
    body
}

/// The layout of a stock A4 sheet in the tests: a stub of the host's own
/// bounds (the domain reads the real layout), tagged so a test can tell
/// the sheets apart.
pub fn sheet_spec(key: &str) -> Value {
    serde_json::json!({
        "schemaVersion": 2, "kind": "pallet_sheet", "dpi": 300, "tag": key
    })
}

/// An enabled A4 sheet of the stock key `key` made through the office API;
/// returns its id.
pub async fn stock_sheet(admin: &Admin, key: &str) -> String {
    let body = serde_json::json!({ "name": key, "presetKey": key, "spec": sheet_spec(key) });
    let (status, sheet) = admin
        .call("POST", "/v1/office/pallet-sheets", Some(body))
        .await;
    assert_eq!(status, StatusCode::OK, "{sheet}");
    sheet["id"].as_str().unwrap().to_owned()
}

/// Make the sheet `id` the organization's default.
pub async fn default_sheet_is(admin: &Admin, id: &str) {
    let (status, body) = admin
        .call(
            "PUT",
            "/v1/office/pallet-sheet-default",
            Some(serde_json::json!({ "templateId": id })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
}

/// Plan a shift of `body` as the administrator; returns the record.
pub async fn plan_shift(admin: &Admin, body: Value) -> Value {
    let (status, shift) = admin.call("POST", "/v1/office/shifts", Some(body)).await;
    assert_eq!(status, StatusCode::OK, "{shift}");
    shift
}

/// The `importId` the tests send with the golden file.
pub const IMPORT_ID: &str = "8f14e45f-ceea-467a-9d9b-1c7e0b1a2d3e";

/// The request the office sends for the export tool's golden file
/// (`proto/fixtures/cloud-export-file.json`, plan IMP): the file's envelope
/// and payload under `import_id` (`cloudImportRequest` in the webview).
pub fn cloud_import_request(import_id: &str, dry_run: bool) -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../proto/fixtures/cloud-export-file.json"
    );
    let file: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    serde_json::json!({
        "importId": import_id,
        "dryRun": dry_run,
        "formatVersion": file["formatVersion"],
        "exportedAt": file["exportedAt"],
        "rehearsal": file["rehearsal"],
        "source": file["source"],
        "payload": file["payload"],
    })
}

/// A station inside an open shift: what facts are sent from.
pub struct Floor {
    pub shift: String,
    /// The shift's number, as a `conflict` receipt names it.
    pub number: String,
    pub station: String,
    pub key: String,
}

/// Put the station of `key` on `line`, plan a shift of `setup`'s product on
/// that line and enter it from the station, so the shift is open and the
/// station its owner.
pub async fn open_floor(admin: &Admin, setup: &ShiftSetup, key: &str, line: &str) -> Floor {
    open_floor_of(admin, key, line, shift_body(setup)).await
}

/// `open_floor` for a shift with pallets of a new pallet template, 40
/// boxes a pallet (the product's).
pub async fn open_pallet_floor(admin: &Admin, setup: &ShiftSetup, key: &str, line: &str) -> Floor {
    let template = pallet_template(admin).await;
    open_floor_of(admin, key, line, pallet_shift_body(setup, &template)).await
}

/// `open_floor` for a validation shift (plan РЕЖ): the station enters it
/// naming `validation-v1`.
pub async fn open_validation_floor(
    admin: &Admin,
    setup: &ShiftSetup,
    key: &str,
    line: &str,
) -> Floor {
    let mut body = shift_body(setup);
    body["mode"] = Value::String("validation".to_owned());
    open_floor_with(
        admin,
        key,
        line,
        body,
        Some(serde_json::json!({ "supports": ["validation-v1"] })),
    )
    .await
}

/// `open_floor` for a shift planned from `body`.
async fn open_floor_of(admin: &Admin, key: &str, line: &str, body: Value) -> Floor {
    open_floor_with(admin, key, line, body, None).await
}

/// `open_floor_of`, the station entering with the body `enter` (none: a
/// station of protocol 3, which sends no body).
async fn open_floor_with(
    admin: &Admin,
    key: &str,
    line: &str,
    mut body: Value,
    enter: Option<Value>,
) -> Floor {
    let (status, device) = admin
        .app
        .send(empty(with_device(request("GET", "/v1/device"), key)))
        .await;
    assert_eq!(status, StatusCode::OK, "{device}");
    let (status, moved) = admin
        .app
        .send(json(
            with_device(request("PUT", "/v1/device/line"), key),
            serde_json::json!({ "lineId": line }),
        ))
        .await;
    assert_eq!(status, StatusCode::OK, "{moved}");
    body["lineId"] = Value::String(line.to_owned());
    let shift = plan_shift(admin, body).await;
    let path = format!("/v1/device/shifts/{}/enter", shift["id"].as_str().unwrap());
    let builder = with_device(request("POST", &path), key);
    let (status, entered) = admin
        .app
        .send(match enter {
            Some(enter) => json(builder, enter),
            None => empty(builder),
        })
        .await;
    assert_eq!(status, StatusCode::OK, "{entered}");
    Floor {
        shift: shift["id"].as_str().unwrap().to_owned(),
        number: shift["number"].as_str().unwrap().to_owned(),
        station: device["id"].as_str().unwrap().to_owned(),
        key: key.to_owned(),
    }
}

/// `POST /v1/device/facts` with `key`: the status and the body.
pub async fn send_facts(app: &TestApp, key: &str, records: &[Value]) -> (StatusCode, Value) {
    app.send(json(
        with_device(request("POST", "/v1/device/facts"), key),
        serde_json::json!({ "records": records }),
    ))
    .await
}

/// The receipts of a batch the host answered 200.
pub async fn receipts(app: &TestApp, key: &str, records: &[Value]) -> Vec<Value> {
    let (status, body) = send_facts(app, key, records).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body["receipts"].as_array().unwrap().clone()
}

/// The id of record `n`, a canonical UUID.
pub fn record_id(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
}

/// The id of box `n`, a canonical UUID.
pub fn box_id(n: u32) -> String {
    format!("b0000000-0000-4000-8000-{n:012}")
}

/// A device's instant `second` seconds and `milli` milliseconds after
/// 2026-10-08T06:00:00.000Z, as `Date.toISOString` writes it.
pub fn instant(second: u32, milli: u32) -> String {
    format!(
        "2026-10-08T{:02}:{:02}:{:02}.{milli:03}Z",
        6 + second / 3600,
        second / 60 % 60,
        second % 60
    )
}

/// The hash of code `n`: 64 lower-case hex digits (the host never checks
/// that it is the hash of the code).
pub fn code_hash(n: u32) -> String {
    format!("{n:064x}")
}

/// Code `n` of `shift_setup`'s product, as the domain reads it, with a
/// group separator and a crypto tail in its canonical text.
pub fn code(n: u32) -> Value {
    serde_json::json!({
        "codeHash": code_hash(n),
        "gtin14": "04600682000013",
        "serial": format!("S{n:06}"),
        "canonical": format!("010460068200001321S{n:06}\u{1d}93Tail{n}")
    })
}

/// A record of `kind` in `shift`, with no operator.
pub fn fact(id: &str, kind: &str, shift: &str, data: Value) -> Value {
    serde_json::json!({ "id": id, "kind": kind, "shiftId": shift, "operatorId": null, "data": data })
}

/// The `data` of an accepted scan of code `n` into `box_id` at `at`.
pub fn ok_scan(n: u32, box_id: &str, at: &str) -> Value {
    serde_json::json!({
        "scannedAt": at, "verdict": "ok", "duplicateSource": null, "rawKind": "km",
        "rawLength": 38, "code": code(n), "boxId": box_id
    })
}

/// An `accepted` receipt of record `id`.
pub fn accepted(id: &str) -> Value {
    serde_json::json!({ "id": id, "outcome": "accepted" })
}

/// A `rejected` receipt of record `id` with `code`, and `field` for an
/// `invalid_record` of one field.
pub fn rejected(id: Option<&str>, code: &str, field: Option<&str>) -> Value {
    let mut receipt = serde_json::json!({ "id": id, "outcome": "rejected", "code": code });
    if let Some(field) = field {
        receipt["details"] = serde_json::json!({ "field": field });
    }
    receipt
}

/// Row counts of every table the facts write, by table name.
pub async fn fact_rows(app: &TestApp) -> Value {
    let mut counts = serde_json::Map::new();
    for table in [
        "fact_receipts",
        "scans",
        "boxes",
        "box_items",
        "code_owners",
        "code_conflicts",
        "box_exceptions",
        "shift_close_events",
    ] {
        let count: i64 =
            sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM {table}")))
                .fetch_one(&app.state.pool)
                .await
                .unwrap();
        counts.insert(table.to_owned(), Value::from(count));
    }
    Value::Object(counts)
}

/// A block of SSCC serials the station of `key` gets for request
/// `request_id` (a canonical UUID); the wizard's box counter starts at 1500
/// and a block is 2000 serials, so the first block is 1500–3499.
pub async fn issue_block(app: &TestApp, key: &str, request_id: &str) -> Value {
    let (status, block) = app
        .send(json(
            with_device(request("POST", "/v1/device/sscc/blocks"), key),
            serde_json::json!({
                "requestId": request_id, "issuerPrefix": "460068200", "extension": 0
            }),
        ))
        .await;
    assert_eq!(status, StatusCode::OK, "{block}");
    block
}

/// The SSCC of box serial `serial` under the wizard's prefix, with its GS1
/// check digit (the host never checks it; the domain's `buildSscc` writes
/// it).
pub fn sscc(serial: u64) -> String {
    sscc_under("460068200", serial)
}

/// The SSCC of a box of `serial` under `prefix`, with its check digit: the
/// serial fills what the prefix leaves of the 16 digits after the extension.
pub fn sscc_under(prefix: &str, serial: u64) -> String {
    sscc_of(0, prefix, serial)
}

/// The SSCC of pallet serial `serial` under the wizard's prefix, with its
/// check digit (extension 1).
pub fn pallet_sscc(serial: u64) -> String {
    sscc_of(1, "460068200", serial)
}

/// The SSCC of `extension`, `prefix` and `serial`, with its GS1 check digit,
/// as the domain's `buildSscc` writes it: the serial fills what the prefix
/// leaves of the 16 digits after the extension.
pub fn sscc_of(extension: u8, prefix: &str, serial: u64) -> String {
    let width = 16 - prefix.len();
    let body = format!("{extension}{prefix}{serial:0width$}");
    let sum: u32 = body
        .bytes()
        .rev()
        .enumerate()
        .map(|(place, digit)| u32::from(digit - b'0') * if place % 2 == 0 { 3 } else { 1 })
        .sum();
    format!("{body}{}", (10 - sum % 10) % 10)
}

/// A block of pallet serials (extension 1) the station of `key` gets for
/// request `request_id`; the wizard's pallet counter starts at 40 and a
/// pallet block is 200 serials, so the first block is 40–239.
pub async fn issue_pallet_block(app: &TestApp, key: &str, request_id: &str) -> Value {
    let (status, block) = app
        .send(json(
            with_device(request("POST", "/v1/device/sscc/blocks"), key),
            serde_json::json!({
                "requestId": request_id, "issuerPrefix": "460068200", "extension": 1
            }),
        ))
        .await;
    assert_eq!(status, StatusCode::OK, "{block}");
    block
}

/// The id of pallet `n`, a canonical UUID.
pub fn pallet_id(n: u32) -> String {
    format!("a0000000-0000-4000-8000-{n:012}")
}

/// The `data` of a pallet closed at `closed_at` with serial `serial` of
/// `block`, opened at `opened_at`, holding `boxes` boxes as the station
/// counted them.
pub fn pallet_closed(
    pallet_id: &str,
    block: &Value,
    serial: u64,
    boxes: u32,
    opened_at: &str,
    closed_at: &str,
) -> Value {
    serde_json::json!({
        "palletId": pallet_id, "sscc": pallet_sscc(serial), "blockId": block["id"],
        "serial": serial, "openedAt": opened_at, "closedAt": closed_at, "boxCount": boxes
    })
}

/// The domain's digest of the codes `members` (`code_hash(n)` each).
pub fn members_digest(members: &[u32]) -> String {
    let hashes: Vec<String> = members.iter().map(|n| code_hash(*n)).collect();
    markiro_host::facts::rules::box_membership_digest(&hashes)
}

/// The `data` of a box closed at `closed_at` with serial `serial` of
/// `block`, holding the codes `members` as the station saw them.
pub fn box_closed(
    box_id: &str,
    block: &Value,
    serial: u64,
    members: &[u32],
    opened_at: &str,
    closed_at: &str,
) -> Value {
    serde_json::json!({
        "boxId": box_id, "sscc": sscc(serial), "blockId": block["id"], "serial": serial,
        "openedAt": opened_at, "closedAt": closed_at, "itemCount": members.len(),
        "membershipDigest": members_digest(members)
    })
}

/// The `data` of a box exception of `kind` in `box_id` at `at`, with no
/// code, scan instant or reason; a test sets the fields its kind needs.
pub fn box_exception(kind: &str, box_id: &str, at: &str) -> Value {
    serde_json::json!({
        "exception": kind, "boxId": box_id, "codeHash": null, "targetScannedAt": null,
        "reasonCode": null, "reasonText": null, "occurredAt": at
    })
}

/// The `data` of a station's close of its shift at `closed_at`.
pub fn shift_closed(
    planned: Option<u32>,
    actual: u32,
    boxes: u32,
    reason: Option<&str>,
    closed_at: &str,
) -> Value {
    serde_json::json!({
        "plannedQtySnapshot": planned, "actualQty": actual, "closedBoxCount": boxes,
        "reasonCode": reason, "closedAt": closed_at
    })
}

/// Close the open shift `shift` from the office, as the administrator, with
/// `reason`.
pub async fn close_from_office(admin: &Admin, shift: &str, reason: &str) -> Value {
    let path = format!("/v1/office/shifts/{shift}");
    let (status, current) = admin.call("GET", &path, None).await;
    assert_eq!(status, StatusCode::OK, "{current}");
    let (status, closed) = admin
        .call(
            "POST",
            &format!("{path}/close"),
            Some(serde_json::json!({ "reason": reason, "expectedRev": current["rev"] })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{closed}");
    closed
}
