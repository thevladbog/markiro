use markiro_proto::chz_aggregation::{Aggregation, Environment, Level};
use serde::Serialize;
use signer_core::signer::CertificateSummary;
use uuid::Uuid;

use crate::device::DeviceState;
#[cfg(windows)]
use crate::host_client::HostResponse;

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Error {
    Local {
        code: &'static str,
    },
    #[cfg(windows)]
    Host {
        host: HostResponse,
    },
}

impl From<&'static str> for Error {
    fn from(code: &'static str) -> Self {
        Self::Local { code }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResultView {
    http_status: Option<u16>,
    errors: Vec<String>,
    unrecorded_document_id: Option<String>,
}

#[tauri::command]
pub(crate) async fn chz_certificates(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
) -> Result<Vec<CertificateSummary>, Error> {
    #[cfg(windows)]
    {
        windows::require_chz_admin(&state, &office_token).await?;
        tauri::async_runtime::spawn_blocking(windows::certificates)
            .await
            .map_err(|_| "signing_failed")?
    }
    #[cfg(not(windows))]
    {
        let _ = (state, office_token);
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_check_connection(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    environment: Environment,
    thumbprint: String,
    use_power_of_attorney: bool,
) -> Result<(), Error> {
    #[cfg(windows)]
    {
        windows::check_connection(
            &state,
            &office_token,
            environment,
            &thumbprint,
            use_power_of_attorney,
        )
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            office_token,
            environment,
            thumbprint,
            use_power_of_attorney,
        );
        Err("windows_required".into())
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn chz_submit(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    shift_id: Uuid,
    environment: Environment,
    level: Level,
    thumbprint: String,
    use_power_of_attorney: bool,
    document: Aggregation,
    expected_product_group: String,
) -> Result<ResultView, Error> {
    #[cfg(windows)]
    {
        let office = windows::Office::new(&state, &office_token, shift_id, environment, level);
        office
            .submit(
                thumbprint,
                use_power_of_attorney,
                document,
                expected_product_group,
            )
            .await
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            office_token,
            shift_id,
            environment,
            level,
            thumbprint,
            use_power_of_attorney,
            document,
            expected_product_group,
        );
        Err("windows_required".into())
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn chz_refresh(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    shift_id: Uuid,
    environment: Environment,
    level: Level,
    thumbprint: String,
    use_power_of_attorney: bool,
    document_id: Option<String>,
) -> Result<ResultView, Error> {
    #[cfg(windows)]
    {
        let office = windows::Office::new(&state, &office_token, shift_id, environment, level);
        office
            .refresh(thumbprint, use_power_of_attorney, document_id)
            .await
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            office_token,
            shift_id,
            environment,
            level,
            thumbprint,
            use_power_of_attorney,
            document_id,
        );
        Err("windows_required".into())
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn chz_run_code_check(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    shift_id: Option<Uuid>,
    environment: Environment,
    thumbprint: String,
    use_power_of_attorney: bool,
) -> Result<bool, Error> {
    #[cfg(windows)]
    {
        windows::run_code_check(
            &state,
            &office_token,
            shift_id,
            environment,
            &thumbprint,
            use_power_of_attorney,
        )
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            office_token,
            shift_id,
            environment,
            thumbprint,
            use_power_of_attorney,
        );
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_catalog_import(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    environment: Environment,
    thumbprint: String,
    use_power_of_attorney: bool,
    gtins: Vec<String>,
) -> Result<Vec<serde_json::Value>, Error> {
    #[cfg(windows)]
    {
        if !api::catalog_import::valid_selection(&gtins) {
            return Err("invalid_report".into());
        }
        let (client, token, _) = windows::authenticated_client(
            &state,
            &office_token,
            environment,
            &thumbprint,
            use_power_of_attorney,
            false,
        )
        .await?;
        Ok(client.import_cards(&token, &gtins).await?)
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            office_token,
            environment,
            thumbprint,
            use_power_of_attorney,
            gtins,
        );
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_catalog_photo(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    url: String,
) -> Result<serde_json::Value, Error> {
    #[cfg(windows)]
    {
        windows::require_chz_admin(&state, &office_token).await?;
        Ok(api::catalog_import::photo(&url).await?)
    }
    #[cfg(not(windows))]
    {
        let _ = (state, office_token, url);
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_catalog_card(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    environment: Environment,
    thumbprint: String,
    use_power_of_attorney: bool,
    gtin: String,
    silent: bool,
) -> Result<serde_json::Value, Error> {
    #[cfg(windows)]
    {
        if gtin.len() != 14 || !gtin.bytes().all(|b| b.is_ascii_digit()) {
            return Err("invalid_report".into());
        }
        let (client, token, _) = windows::authenticated_client(
            &state,
            &office_token,
            environment,
            &thumbprint,
            use_power_of_attorney,
            silent,
        )
        .await?;
        let card = client.catalog(&token, &gtin).await?;
        serde_json::to_value(card).map_err(|_| "chz_invalid_response".into())
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            office_token,
            environment,
            thumbprint,
            use_power_of_attorney,
            gtin,
            silent,
        );
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_pack_contents(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    environment: Environment,
    thumbprint: String,
    use_power_of_attorney: bool,
    sscc: String,
) -> Result<Option<Vec<String>>, Error> {
    #[cfg(windows)]
    {
        let sscc =
            markiro_proto::office_pallet_create::normalize_sscc(&sscc).ok_or("invalid_report")?;
        let (client, token, _) = windows::authenticated_client(
            &state,
            &office_token,
            environment,
            &thumbprint,
            use_power_of_attorney,
            false,
        )
        .await?;
        client
            .pack_contents(&token, &format!("00{sscc}"))
            .await
            .map_err(Error::from)
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            office_token,
            environment,
            thumbprint,
            use_power_of_attorney,
            sscc,
        );
        Err("windows_required".into())
    }
}

#[derive(serde::Deserialize, Serialize)]
pub(crate) struct SyncCursor {
    id: String,
    date: String,
}

#[derive(Serialize)]
pub(crate) struct SyncResult {
    changed: u64,
    next: Option<SyncCursor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<Error>,
}

#[cfg(windows)]
fn sync_failed(changed: u64, failure: Error) -> Result<SyncResult, Error> {
    if changed == 0 {
        return Err(failure);
    }
    Ok(SyncResult {
        changed,
        next: None,
        failure: Some(failure),
    })
}

// Reserve space for the batch envelope and keep its JSON under Axum's 2 MiB limit.
#[cfg(any(windows, test))]
fn sync_batches(
    rows: Vec<markiro_proto::chz_remote_documents::RemoteDocumentRow>,
) -> Result<Vec<Vec<markiro_proto::chz_remote_documents::RemoteDocumentRow>>, &'static str> {
    const ROW_BYTES: usize = 2 * 1024 * 1024 - 4096;
    let mut batches = Vec::new();
    let mut batch = Vec::new();
    let mut bytes = 0;
    for mut row in rows {
        row.trim_diagnostics();
        let size = serde_json::to_vec(&row)
            .map_err(|_| "chz_invalid_response")?
            .len()
            + 1;
        if size > ROW_BYTES {
            return Err("chz_invalid_response");
        }
        if bytes + size > ROW_BYTES {
            batches.push(std::mem::take(&mut batch));
            bytes = 0;
        }
        bytes += size;
        batch.push(row);
    }
    if !batch.is_empty() {
        batches.push(batch);
    }
    Ok(batches)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn chz_sync_documents(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    environment: Environment,
    thumbprint: String,
    use_power_of_attorney: bool,
    product_group: String,
    direction: markiro_proto::chz_remote_documents::Direction,
    cursor: Option<SyncCursor>,
) -> Result<SyncResult, Error> {
    #[cfg(windows)]
    {
        if product_group.is_empty()
            || product_group.len() > 40
            || !product_group
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_' || c == b'-')
        {
            return Err("unsupported_chz_group".into());
        }
        let (client, token, participant_inn) = windows::authenticated_client(
            &state,
            &office_token,
            environment,
            &thumbprint,
            use_power_of_attorney,
            false,
        )
        .await?;
        let cursor_pair = cursor
            .as_ref()
            .map(|cursor| (cursor.id.as_str(), cursor.date.as_str()));
        let page = client
            .document_list(
                &token,
                &product_group,
                &participant_inn,
                direction,
                cursor_pair,
            )
            .await?;
        if page.results.len() > 50 {
            return Err("chz_invalid_response".into());
        }
        let next = page
            .results
            .last()
            .filter(|_| page.next_page)
            .map(|row| SyncCursor {
                id: row.number.clone(),
                date: row.doc_date.clone(),
            });
        // An inclusive page can contain a newer result for the cursor row.
        let mut changed = 0;
        for documents in sync_batches(page.results)? {
            let request = markiro_proto::chz_remote_documents::ImportRemoteDocuments {
                environment,
                participant_inn: participant_inn.clone(),
                product_group: product_group.clone(),
                direction,
                documents,
            };
            let result = windows::post(
                &state,
                &office_token,
                "/v1/office/chz-documents/remote",
                &request,
            )
            .await
            .and_then(|response| {
                response
                    .body
                    .and_then(|body| body.as_u64())
                    .ok_or_else(|| Error::from("invalid_response"))
            });
            match result {
                Ok(count) => changed += count,
                Err(failure) => return sync_failed(changed, failure),
            }
        }
        if page.next_page
            && next
                .as_ref()
                .is_none_or(|next| cursor.as_ref().is_some_and(|prior| prior.id == next.id))
        {
            return sync_failed(changed, "chz_invalid_response".into());
        }
        Ok(SyncResult {
            changed,
            next,
            failure: None,
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            office_token,
            environment,
            thumbprint,
            use_power_of_attorney,
            product_group,
            direction,
            cursor,
        );
        Err("windows_required".into())
    }
}

#[cfg(any(test, windows))]
pub(crate) mod api;

#[cfg(any(test, windows))]
fn check_chz_license(body: serde_json::Value) -> Result<(), &'static str> {
    let license: markiro_proto::license::OfficeLicense =
        serde_json::from_value(body).map_err(|_| "invalid_response")?;
    if !license.features.chz_integration {
        return Err("feature_disabled");
    }
    Ok(())
}

#[cfg(any(test, windows))]
fn document_requires_body(view: &markiro_proto::chz_aggregation::ShiftAggregation) -> bool {
    view.restore_check_required
        || view
            .report
            .as_ref()
            .is_none_or(|report| report.document_id.is_none() || report.needs_document_body)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn chz_license_requires_explicit_permission_from_the_host() {
        let mut wire: serde_json::Value =
            serde_json::from_str(include_str!("../../proto/fixtures/office-license.json")).unwrap();
        assert_eq!(check_chz_license(wire.clone()), Ok(()));
        wire["features"]["chzIntegration"] = json!(false);
        assert_eq!(check_chz_license(wire.clone()), Err("feature_disabled"));
        wire["features"]["chzIntegration"] = json!("true");
        assert_eq!(check_chz_license(wire.clone()), Err("invalid_response"));
        assert_eq!(check_chz_license(json!({})), Err("invalid_response"));
    }

    #[test]
    fn refresh_reads_the_linked_document_body_when_restored() {
        let mut wire: serde_json::Value =
            serde_json::from_str(include_str!("../../proto/fixtures/chz-aggregation.json"))
                .unwrap();
        wire["report"]["state"] = json!("submitted");
        wire["report"]["documentId"] = json!("CHZ_123");
        let ordinary = serde_json::from_value(wire.clone()).unwrap();
        assert!(!document_requires_body(&ordinary));

        wire["restoreCheckRequired"] = json!(true);
        let restored = serde_json::from_value(wire).unwrap();
        assert!(document_requires_body(&restored));
    }
}

#[cfg(windows)]
pub(crate) mod windows {
    use super::*;
    use markiro_proto::chz_aggregation::{
        supported_product_group, valid_document_id, valid_inn, Event, ShiftAggregation,
    };
    use signer_core::{signer::Signer, signer_capi::CapiSigner, SignerError};

    use super::api::{ChzClient, Submission};

    use markiro_proto::chz_code_checks::{Claim, ClaimRequest, Code, Update};

    pub(crate) async fn post<T: Serialize>(
        device: &DeviceState,
        token: &str,
        path: &str,
        command: &T,
    ) -> Result<HostResponse, Error> {
        let value = serde_json::to_value(command).map_err(|_| "invalid_report")?;
        let response = device
            .request_within("POST", path, Some(&value), Some(token), None)
            .await
            .map_err(|error| error.code())?;
        if (200..300).contains(&response.status) {
            Ok(response)
        } else {
            Err(Error::Host { host: response })
        }
    }

    pub(super) async fn run_code_check(
        device: &DeviceState,
        office_token: &str,
        shift_id: Option<Uuid>,
        environment: Environment,
        thumbprint: &str,
        poa: bool,
    ) -> Result<bool, Error> {
        static CHECK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let Ok(_check) = CHECK.try_lock() else {
            return Ok(false);
        };
        require_chz(device, office_token).await?;
        let started = post(
            device,
            office_token,
            "/v1/office/chz-code-checks/claim",
            &ClaimRequest {
                environment,
                shift_id,
            },
        )
        .await?;
        let claim: Option<Claim> =
            serde_json::from_value(started.body.unwrap_or(serde_json::Value::Null))
                .map_err(|_| "invalid_response")?;
        let Some(claim) = claim else {
            return Ok(false);
        };
        let route = format!("/v1/office/chz-code-checks/{}", claim.attempt_id);
        let execute = async {
            if claim.total > 0 {
                let client = ChzClient::new(environment).map_err(|_| "chz_unreachable")?;
                let token = client
                    .authenticate_for_check(
                        &claim.participant_inn,
                        poa,
                        thumbprint,
                        shift_id.is_none(),
                    )
                    .await
                    .map_err(signing_error)?;
                let mut after = None;
                let mut remaining = claim.total as usize;
                while remaining > 0 {
                    let path = match &after {
                        Some(hash) => format!("{route}/codes?after={hash}"),
                        None => format!("{route}/codes"),
                    };
                    let codes: Vec<Code> = office_get(device, office_token, &path).await?;
                    if codes.is_empty() || codes.len() > remaining {
                        return Err("invalid_response".into());
                    }
                    let rows = client
                        .inspect_codes(&token.token, &claim.product_group, &codes)
                        .await?;
                    post(device, office_token, &route, &Update::Batch { rows }).await?;
                    remaining -= codes.len();
                    after = codes.last().map(|code| code.hash.clone());
                }
            }
            post(device, office_token, &route, &Update::Finish {}).await?;
            Ok::<_, Error>(true)
        };
        match execute.await {
            Ok(done) => Ok(done),
            Err(error) => {
                let reason = match &error {
                    Error::Local { code } => *code,
                    Error::Host { .. } => "host_unreachable",
                }
                .to_owned();
                // A failed attempt remains retryable on the host. A source
                // change already invalidates it and needs no failure record.
                let _ = post(device, office_token, &route, &Update::Fail { reason }).await;
                Err(error)
            }
        }
    }

    pub(super) struct Office<'a> {
        device: &'a DeviceState,
        token: &'a str,
        route: String,
        environment: Environment,
    }

    pub(crate) fn signing_error(error: SignerError) -> Error {
        match error {
            SignerError::CryptoProviderMissing(_) => "provider_missing",
            SignerError::CertNotFound(_) | SignerError::CertExpired(_) => "certificate_unusable",
            SignerError::ContainerUnavailable(_) => "container_unavailable",
            SignerError::PinRequired => "pin_required",
            SignerError::TrueApi(_) => "authentication_refused",
            SignerError::Network(_) => "chz_unreachable",
            _ => "signing_failed",
        }
        .into()
    }

    pub(crate) async fn office_get<T: serde::de::DeserializeOwned>(
        device: &DeviceState,
        token: &str,
        path: &str,
    ) -> Result<T, Error> {
        let response = device
            .request_within("GET", path, None, Some(token), None)
            .await
            .map_err(|error| error.code())?;
        if response.status != 200 {
            return Err(Error::Host { host: response });
        }
        serde_json::from_value(response.body.ok_or("invalid_response")?)
            .map_err(|_| "invalid_response".into())
    }

    // The office contacts True API and СУЗ directly. Re-read the paired host's
    // license before external I/O, even when the webview has saved settings.
    pub(crate) async fn require_chz(device: &DeviceState, token: &str) -> Result<(), Error> {
        let body = office_get(device, token, "/v1/office/license").await?;
        Ok(check_chz_license(body)?)
    }

    pub(crate) async fn require_chz_admin(device: &DeviceState, token: &str) -> Result<(), Error> {
        let user: markiro_proto::OfficeUser = office_get(device, token, "/v1/office/me").await?;
        if user.role != markiro_proto::OfficeRole::Admin {
            return Err("forbidden".into());
        }
        require_chz(device, token).await
    }

    pub(crate) async fn authenticated_client(
        device: &DeviceState,
        office_token: &str,
        environment: Environment,
        thumbprint: &str,
        use_power_of_attorney: bool,
        silent: bool,
    ) -> Result<(ChzClient, String, String), Error> {
        require_chz_admin(device, office_token).await?;
        let org: markiro_proto::OrgProfile =
            office_get(device, office_token, "/v1/office/org").await?;
        let inn = org.inn.filter(|inn| valid_inn(inn)).ok_or("invalid_inn")?;
        let client = ChzClient::new(environment).map_err(|_| "chz_unreachable")?;
        let token = client
            .authenticate_for_check(&inn, use_power_of_attorney, thumbprint, silent)
            .await
            .map_err(signing_error)?;
        Ok((client, token.token, inn))
    }

    pub(super) async fn check_connection(
        device: &DeviceState,
        token: &str,
        environment: Environment,
        thumbprint: &str,
        use_power_of_attorney: bool,
    ) -> Result<(), Error> {
        require_chz_admin(device, token).await?;
        let org: markiro_proto::OrgProfile = office_get(device, token, "/v1/office/org").await?;
        let inn = org.inn.filter(|inn| valid_inn(inn)).ok_or("invalid_inn")?;
        check_certificate(thumbprint).await?;
        ChzClient::new(environment)
            .map_err(|_| "chz_unreachable")?
            .authenticate(&inn, use_power_of_attorney, thumbprint)
            .await
            .map_err(signing_error)?;
        Ok(())
    }

    async fn check_certificate(thumbprint: &str) -> Result<(), Error> {
        let thumbprint = thumbprint.to_owned();
        tauri::async_runtime::spawn_blocking(move || require_certificate(&thumbprint))
            .await
            .map_err(|_| "signing_failed")?
    }

    pub(super) fn certificates() -> Result<Vec<CertificateSummary>, Error> {
        CapiSigner::new().list_certificates().map_err(signing_error)
    }

    fn require_certificate(thumbprint: &str) -> Result<(), Error> {
        let now = time::OffsetDateTime::now_utc();
        let usable = certificates()?.into_iter().any(|cert| {
            cert.thumbprint == thumbprint
                && cert.has_private_key
                && time::OffsetDateTime::parse(
                    &cert.not_after,
                    &time::format_description::well_known::Rfc3339,
                )
                .is_ok_and(|expires| expires > now)
        });
        if usable {
            Ok(())
        } else {
            Err("certificate_unusable".into())
        }
    }

    impl<'a> Office<'a> {
        pub(super) fn new(
            device: &'a DeviceState,
            token: &'a str,
            shift: Uuid,
            environment: Environment,
            level: Level,
        ) -> Self {
            Self {
                device,
                token,
                environment,
                route: format!(
                    "/v1/office/shifts/{shift}/chz-aggregation/{}/{}",
                    environment.as_str(),
                    level.as_str()
                ),
            }
        }

        pub(super) async fn read(&self, event: Option<Event>) -> Result<ShiftAggregation, Error> {
            let body = event
                .map(serde_json::to_value)
                .transpose()
                .map_err(|_| "invalid_report")?;
            let response = self
                .device
                .request_within(
                    if body.is_some() { "POST" } else { "GET" },
                    &self.route,
                    body.as_ref(),
                    Some(self.token),
                    None,
                )
                .await
                .map_err(|error| error.code())?;
            if (200..300).contains(&response.status) {
                let body = response.body.ok_or("invalid_response")?;
                serde_json::from_value(body).map_err(|_| "invalid_response".into())
            } else {
                Err(Error::Host { host: response })
            }
        }

        pub(super) async fn submit(
            &self,
            thumbprint: String,
            use_power_of_attorney: bool,
            document: Aggregation,
            expected_product_group: String,
        ) -> Result<ResultView, Error> {
            let view = self.read(None).await?;
            if view.product_group != expected_product_group {
                return Err("chz_stale_source".into());
            }
            if view.restore_check_required {
                return Err("chz_restore_check".into());
            }
            if view.report.is_some_and(|report| report.state != "rejected") {
                return Err("attempt_exists".into());
            }
            if document.participant_id != view.participant_inn
                || !valid_inn(&view.participant_inn)
                || !supported_product_group(&view.product_group)
                || document.aggregation_units.is_empty()
            {
                return Err("invalid_report".into());
            }

            let bytes = serde_json::to_vec(&document).map_err(|_| "invalid_report")?;
            let digest = document.digest().map_err(|_| "invalid_report")?;
            require_chz(self.device, self.token).await?;
            let client = ChzClient::new(self.environment).map_err(|_| "chz_unreachable")?;
            check_certificate(&thumbprint).await?;
            let token = client
                .authenticate(&view.participant_inn, use_power_of_attorney, &thumbprint)
                .await
                .map_err(signing_error)?;
            let (bytes, signature) = tauri::async_runtime::spawn_blocking(move || {
                CapiSigner::new()
                    .sign_detached(&thumbprint, &bytes)
                    .map(|signature| (bytes, signature))
            })
            .await
            .map_err(|_| "signing_failed")?
            .map_err(signing_error)?;

            // The reservation is releasable until the host commits BeginPost.
            // A missing BeginPost reply never grants permission to send.
            let attempt_id = Uuid::new_v4();
            self.read(Some(Event::Reserve {
                attempt_id,
                participant_inn: view.participant_inn,
                product_group: view.product_group.clone(),
                digest,
            }))
            .await?;
            self.read(Some(Event::BeginPost { attempt_id })).await?;

            let (event, http_status, errors) = match client
                .submit(&token.token, &view.product_group, &bytes, &signature)
                .await
            {
                Submission::Sent(document_id) => (
                    Event::Sent {
                        attempt_id,
                        document_id,
                    },
                    None,
                    vec![],
                ),
                Submission::Rejected {
                    status: http_status,
                    message,
                } => (
                    Event::Rejected {
                        attempt_id,
                        http_status,
                    },
                    Some(http_status),
                    message.into_iter().collect(),
                ),
                Submission::Unknown => (Event::Unknown { attempt_id }, None, vec![]),
            };
            let remote_id = match &event {
                Event::Sent { document_id, .. } => Some(document_id.clone()),
                _ => None,
            };
            let unrecorded_document_id = match self.read(Some(event)).await {
                Ok(_) => None,
                // Keep the receipt visible even if the LAN host went away.
                Err(_) if remote_id.is_some() => remote_id,
                Err(error) => return Err(error),
            };
            Ok(ResultView {
                http_status,
                errors,
                unrecorded_document_id,
            })
        }

        pub(super) async fn refresh(
            &self,
            thumbprint: String,
            use_power_of_attorney: bool,
            document_id: Option<String>,
        ) -> Result<ResultView, Error> {
            let view = self.read(None).await?;
            let need_body = document_requires_body(&view);
            let report = view.report.filter(|report| report.state != "rejected");
            if !view.restore_check_required
                && report.as_ref().is_none_or(|report| report.can_release)
            {
                return Err("no_report".into());
            }
            let stored_id = report
                .as_ref()
                .and_then(|report| report.document_id.as_deref());
            let id = stored_id
                .or(document_id.as_deref())
                .filter(|value| valid_document_id(value))
                .ok_or("invalid_document_id")?;
            let (inn, group) = report
                .as_ref()
                .map_or((&view.participant_inn, &view.product_group), |report| {
                    (&report.participant_inn, &report.product_group)
                });
            if !valid_inn(inn) || group.is_empty() {
                return Err("invalid_report".into());
            }
            require_chz(self.device, self.token).await?;
            let client = ChzClient::new(self.environment).map_err(|_| "chz_unreachable")?;
            let token = client
                .authenticate(inn, use_power_of_attorney, &thumbprint)
                .await
                .map_err(signing_error)?;
            let remote = client
                .document(&token.token, group, id, need_body)
                .await
                .map_err(Error::from)?;

            if remote.number != id
                || remote.kind != "AGGREGATION_DOCUMENT"
                || remote.sender_inn != *inn
            {
                return Err("document_mismatch".into());
            }
            let event = if need_body {
                let document = remote
                    .body
                    .and_then(|body| serde_json::from_value::<Aggregation>(body).ok())
                    .ok_or("document_mismatch")?;
                if document.participant_id != *inn
                    || report.as_ref().is_some_and(|report| {
                        document.digest().ok().as_deref() != Some(report.digest.as_str())
                    })
                {
                    return Err("document_mismatch".into());
                }
                Event::VerifyDocument {
                    attempt_id: report.as_ref().map(|report| report.attempt_id),
                    document_id: id.to_owned(),
                    status: remote.status,
                    product_group: group.to_owned(),
                    document,
                }
            } else {
                Event::Status {
                    attempt_id: report.as_ref().ok_or("no_report")?.attempt_id,
                    document_id: id.to_owned(),
                    status: remote.status,
                }
            };
            self.read(Some(event)).await?;
            Ok(ResultView {
                http_status: None,
                errors: remote.errors,
                unrecorded_document_id: None,
            })
        }
    }
}

#[cfg(test)]
mod sync_tests {
    use super::*;
    use markiro_proto::chz_remote_documents::RemoteDocumentRow;

    #[test]
    fn large_diagnostics_split_by_json_bytes_without_skipping_inclusive_rows() {
        let rows = (0..50)
            .map(|id| RemoteDocumentRow {
                number: id.to_string(),
                kind: "AGGREGATION_DOCUMENT".into(),
                status: "CHECKED_NOT_OK".into(),
                doc_date: "2026-12-09T01:00:00Z".into(),
                received_at: None,
                sender_inn: None,
                receiver_inn: None,
                errors: Some(vec!["\u{1d}".repeat(1200); 25]),
                download_desc: None,
            })
            .collect();
        let batches = sync_batches(rows).unwrap();
        assert!(batches.len() > 1);
        for batch in &batches {
            assert!(serde_json::to_vec(batch).unwrap().len() < 2 * 1024 * 1024 - 4096);
        }
        let sequence: Vec<_> = batches
            .into_iter()
            .flatten()
            .map(|row| row.number)
            .collect();
        assert_eq!(
            sequence,
            (0..50).map(|id| id.to_string()).collect::<Vec<_>>()
        );
    }
}
