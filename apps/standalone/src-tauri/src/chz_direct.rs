use markiro_proto::{
    chz_aggregation::Environment,
    chz_direct::{Attempt, Kind, SourceKind},
};
use serde::Deserialize;
use uuid::Uuid;

use crate::{
    chz_aggregation::Error,
    chz_orders::{Connection, Journal},
    device::DeviceState,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) struct Request {
    kind: Kind,
    source_kind: SourceKind,
    source_id: Uuid,
    digest: String,
    environment: Environment,
    thumbprint: String,
    use_power_of_attorney: bool,
    suz: Option<Connection>,
    parameters: Parameters,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(windows), allow(dead_code))]
struct Parameters {
    reviewed_application_id: Option<Uuid>,
    confirmed_restored_date: Option<String>,
    production_date: Option<String>,
    expiration_date: Option<String>,
    alcohol_volume: Option<String>,
    tnved: Option<String>,
    certificate: Option<markiro_proto::ChzCertificate>,
    kpp: Option<String>,
    fias_id: Option<String>,
    document_number: Option<String>,
    document_date: Option<String>,
    batch_number: Option<String>,
    expiration_time: Option<String>,
    vsd_number: Option<String>,
    well_number: Option<String>,
    licence_number: Option<String>,
    licence_date: Option<String>,
    expected_members: Option<Vec<String>>,
    expected_local_members: Option<Vec<String>>,
}

#[tauri::command]
pub(crate) async fn chz_direct_send(
    state: tauri::State<'_, DeviceState>,
    journal: tauri::State<'_, Journal>,
    office_token: String,
    request: Request,
) -> Result<Attempt, Error> {
    #[cfg(windows)]
    {
        windows::send(&state, &journal, &office_token, request).await
    }
    #[cfg(not(windows))]
    {
        let _ = (state, journal, office_token, request);
        Err("windows_required".into())
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn chz_direct_refresh(
    state: tauri::State<'_, DeviceState>,
    journal: tauri::State<'_, Journal>,
    office_token: String,
    id: Uuid,
    thumbprint: String,
    use_power_of_attorney: bool,
    suz: Option<Connection>,
    recovery_number: Option<String>,
) -> Result<Attempt, Error> {
    #[cfg(windows)]
    {
        windows::refresh(
            &state,
            &journal,
            &office_token,
            id,
            thumbprint,
            use_power_of_attorney,
            suz,
            recovery_number,
        )
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            journal,
            office_token,
            id,
            thumbprint,
            use_power_of_attorney,
            suz,
            recovery_number,
        );
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_direct_confirm_absent(
    state: tauri::State<'_, DeviceState>,
    journal: tauri::State<'_, Journal>,
    office_token: String,
    id: Uuid,
    sender_stopped: Option<bool>,
) -> Result<Attempt, Error> {
    #[cfg(windows)]
    {
        windows::confirm_absent(
            &state,
            &journal,
            &office_token,
            id,
            sender_stopped.unwrap_or(false),
        )
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (state, journal, office_token, id, sender_stopped);
        Err("windows_required".into())
    }
}

#[cfg(windows)]
mod windows {
    use std::collections::BTreeSet;

    use markiro_proto::{
        chz_aggregation::valid_document_id,
        chz_direct::{digest_bytes, Reserve, Source, Update},
    };
    use serde_json::{json, Value};
    use signer_core::signer_capi::CapiSigner;

    use crate::{
        chz_aggregation::{
            api::{ChzClient, Submission},
            windows::{authenticated_client, office_get, post, require_chz, signing_error},
        },
        chz_orders::{windows::Suz, DirectReceipt, Ledger},
    };

    use super::payload::{application, introduction};
    use super::*;

    const ROUTE: &str = "/v1/office/chz-direct";

    pub(super) async fn send(
        device: &DeviceState,
        journal: &Journal,
        office_token: &str,
        request: Request,
    ) -> Result<Attempt, Error> {
        let _operation = journal.acquire().map_err(|_| "chz_order_busy")?;
        let mut ledger = journal
            .open()
            .await
            .map_err(|_| "chz_order_journal_storage")?;
        if !request.kind.allowed_for(request.source_kind) {
            return Err("invalid_report".into());
        }
        let source: Source = office_get(
            device,
            office_token,
            &format!(
                "{ROUTE}/{}/{}/source?production=2",
                request.source_kind.as_str(),
                request.source_id
            ),
        )
        .await?;
        if source.digest().map_err(|_| "invalid_report")? != request.digest {
            return Err("chz_source_changed".into());
        }
        let (client, token, inn) = authenticated_client(
            device,
            office_token,
            request.environment,
            &request.thumbprint,
            request.use_power_of_attorney,
            false,
        )
        .await?;
        if inn != source.inn {
            return Err("chz_source_changed".into());
        }
        if !request.kind.allowed_for_group(&source.group) {
            return Err("invalid_report".into());
        }
        let (mut payload, count) = match request.kind {
            Kind::Application | Kind::Introduction => {
                let applying = request.kind == Kind::Application;
                let payload = if applying {
                    application(&source, &request.parameters)?
                } else {
                    introduction(&source, &request.parameters)?
                };
                if !applying || matches!(source.group.as_str(), "beer" | "milk") {
                    let card = client
                        .catalog(&token, &source.gtin)
                        .await?
                        .filter(|card| {
                            (card.status == "published"
                                || card.detailed_statuses.iter().any(|s| s == "published"))
                                && card.can_issue == Some(true)
                                && card.can_introduce == Some(true)
                        })
                        .ok_or("chz_catalog_not_ready")?;
                    let _ = card;
                }
                client
                    .production_codes_ready(
                        &token,
                        &source,
                        if applying { "EMITTED" } else { "APPLIED" },
                    )
                    .await?;
                (payload, source.codes.len())
            }
            _ => pack_document(&client, &token, &source, &request).await?,
        };
        let suz = match request.kind {
            Kind::Application => {
                let connection = request
                    .suz
                    .as_ref()
                    .filter(|connection| {
                        connection.environment.as_str() == request.environment.as_str()
                            && connection.thumbprint == request.thumbprint
                            && connection.use_power_of_attorney == request.use_power_of_attorney
                    })
                    .ok_or("chz_order_connection_mismatch")?;
                Some((connect_suz(connection, &inn).await?, connection.oms_id))
            }
            _ => None,
        };
        let thumbprint = request.thumbprint.clone();
        payload.sort_all_objects();
        let bytes = serde_json::to_vec(&payload).map_err(|_| "invalid_report")?;
        let payload_digest = digest_bytes(&bytes);
        let (bytes, signature) = tauri::async_runtime::spawn_blocking(move || {
            CapiSigner::new()
                .sign_detached(&thumbprint, &bytes)
                .map(|signature| (bytes, signature))
                .map_err(signing_error)
        })
        .await
        .map_err(|_| "signing_failed")??;
        let id = Uuid::new_v4();
        let entry = Reserve {
            reviewed_application_id: request.parameters.reviewed_application_id,
            confirmed_restored_date: request.parameters.confirmed_restored_date.clone(),
            id,
            environment: request.environment,
            source_kind: request.source_kind,
            source_id: request.source_id,
            digest: request.digest.clone(),
            kind: request.kind,
            oms_id: suz.as_ref().map(|(_, id)| *id),
            count,
            payload_digest,
            production_date: (request.source_kind == SourceKind::Shift).then(|| {
                request
                    .parameters
                    .production_date
                    .clone()
                    .unwrap_or_else(|| source.production_date.clone())
            }),
        };
        let header =
            reqwest::header::HeaderValue::from_str(&signature).map_err(|_| "signing_failed")?;
        // A reservation serializes competing edits. It conveys no permission to POST.
        post(device, office_token, ROUTE, &entry).await?;
        let checked = async {
            if source.sscc.is_some() {
                // A competing station may have finished while this station was signing.
                pack_document(&client, &token, &source, &request).await?;
            }
            ledger
                .write_direct(
                    id,
                    &DirectReceipt {
                        source_epoch: source.epoch.clone(),
                        update: Update::Interrupted {},
                    },
                )
                .await
                .map_err(|_| Error::from("chz_order_journal_storage"))
        }
        .await;
        if let Err(error) = checked {
            let _ = update_attempt(device, office_token, id, &Update::AbortUnsent {}).await;
            return Err(error);
        }
        // Once the host grants this transition the office can reconcile it, but
        // cannot cancel a possibly in-flight write by ageing the timestamp.
        update_attempt(device, office_token, id, &Update::BeginPost {}).await?;

        let update = if let Some((suz, _)) = suz {
            match suz.apply(bytes, header).await {
                Ok(Some(id)) => Update::Submitted {
                    number: id.to_string(),
                },
                Err(reason) => Update::Rejected {
                    reason: reason.into(),
                },
                Ok(None) => Update::Unknown {},
            }
        } else {
            match client
                .submit_kind(
                    &token,
                    &source.group,
                    request.kind.api_type(),
                    &bytes,
                    &signature,
                )
                .await
            {
                Submission::Sent(number) => Update::Submitted { number },
                Submission::Rejected { status, message } => Update::Rejected {
                    reason: message.unwrap_or_else(|| format!("HTTP {status}")),
                },
                Submission::Unknown => Update::Unknown {},
            }
        };
        let persisted = ledger
            .write_direct(
                id,
                &DirectReceipt {
                    source_epoch: source.epoch,
                    update: update.clone(),
                },
            )
            .await
            .is_ok();
        match update_attempt(device, office_token, id, &update).await {
            Ok(doc) => {
                let _ = ledger.clear_direct(id).await;
                Ok(doc)
            }
            Err(_) if persisted => Err("chz_order_journal_pending".into()),
            Err(error) => Err(error),
        }
    }

    async fn connect_suz(connection: &Connection, inn: &str) -> Result<Suz, Error> {
        Suz::connect(connection, inn).await.map_err(|err| {
            match err {
                crate::chz_orders::Error::Local { code } => match code.as_str() {
                    "authentication_refused" => "authentication_refused",
                    "chz_unreachable" => "chz_unreachable",
                    "certificate_unusable" => "certificate_unusable",
                    "pin_required" => "pin_required",
                    _ => "chz_order_connection_mismatch",
                },
                _ => "chz_order_connection_mismatch",
            }
            .into()
        })
    }

    pub(super) async fn update_attempt(
        device: &DeviceState,
        token: &str,
        id: Uuid,
        update: &Update,
    ) -> Result<Attempt, Error> {
        let response = post(device, token, &format!("{ROUTE}/{id}"), update).await?;
        serde_json::from_value(response.body.ok_or("invalid_response")?)
            .map_err(|_| "invalid_response".into())
    }

    async fn replay(
        device: &DeviceState,
        token: &str,
        ledger: &mut Ledger,
        attempt: Attempt,
    ) -> Result<Attempt, Error> {
        let id = attempt.id;
        let Some(receipt) = ledger
            .read_direct(id)
            .await
            .map_err(|_| "chz_order_journal_storage")?
        else {
            return Ok(attempt);
        };
        if attempt.source_epoch.as_deref() != Some(receipt.source_epoch.as_str()) {
            return Err("chz_order_remote_mismatch".into());
        }
        if (attempt.external_id.is_some() || attempt.status == "cancelled")
            && matches!(
                receipt.update,
                Update::Interrupted {} | Update::Unknown {} | Update::Rejected { .. }
            )
        {
            let _ = ledger.clear_direct(id).await;
            return Ok(attempt);
        }
        let updated = update_attempt(device, token, id, &receipt.update)
            .await
            .map_err(|_| "chz_order_journal_pending")?;
        // A stale journal row can be acknowledged idempotently after a crash.
        let _ = ledger.clear_direct(id).await;
        Ok(updated)
    }

    pub(super) async fn confirm_absent(
        device: &DeviceState,
        journal: &Journal,
        office_token: &str,
        id: Uuid,
        sender_stopped: bool,
    ) -> Result<Attempt, Error> {
        let _operation = journal.acquire().map_err(|_| "chz_order_busy")?;
        let mut ledger = journal
            .open()
            .await
            .map_err(|_| "chz_order_journal_storage")?;
        let local: Attempt = office_get(device, office_token, &format!("{ROUTE}/{id}")).await?;
        let reconciled = replay(device, office_token, &mut ledger, local).await?;
        if reconciled.external_id.is_some()
            || matches!(reconciled.status.as_str(), "cancelled" | "rejected")
        {
            return Ok(reconciled);
        }
        let update = if sender_stopped && reconciled.status == "sending" {
            Update::SenderStopped {
                stopped: true,
                absent: true,
            }
        } else {
            Update::ConfirmedAbsent {}
        };
        update_attempt(device, office_token, id, &update).await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn refresh(
        device: &DeviceState,
        journal: &Journal,
        office_token: &str,
        id: Uuid,
        thumbprint: String,
        use_power_of_attorney: bool,
        suz: Option<Connection>,
        recovery_number: Option<String>,
    ) -> Result<Attempt, Error> {
        let _operation = journal.acquire().map_err(|_| "chz_order_busy")?;
        let mut ledger = journal
            .open()
            .await
            .map_err(|_| "chz_order_journal_storage")?;
        let before: Attempt = office_get(device, office_token, &format!("{ROUTE}/{id}")).await?;
        let attempt = replay(device, office_token, &mut ledger, before).await?;
        let recovery = attempt.external_id.is_none();
        let Some(number) = attempt
            .external_id
            .as_deref()
            .or(recovery_number.as_deref())
            .map(str::trim)
        else {
            return Ok(attempt);
        };
        if !valid_document_id(number) {
            return Err("invalid_document_id".into());
        }
        let digest = if recovery {
            Some(
                attempt
                    .payload_digest
                    .as_deref()
                    .ok_or("chz_order_remote_mismatch")?,
            )
        } else {
            None
        };

        let (status, errors) = if let Some(oms_id) = attempt.oms_id {
            let connection = suz
                .as_ref()
                .filter(|value| {
                    value.oms_id == oms_id
                        && value.environment.as_str() == attempt.environment.as_str()
                })
                .ok_or("chz_order_connection_mismatch")?;
            let report = Uuid::parse_str(number).map_err(|_| "invalid_document_id")?;
            require_chz(device, office_token).await?;
            let suz = connect_suz(connection, &attempt.participant_inn).await?;
            if let Some(digest) = digest {
                suz.verify_application_receipt(report, &attempt.participant_inn, digest)
                    .await?;
            }
            suz.application_status(report).await?
        } else {
            let (client, token, inn) = authenticated_client(
                device,
                office_token,
                attempt.environment,
                &thumbprint,
                use_power_of_attorney,
                false,
            )
            .await?;
            let remote = client
                .document(&token, &attempt.product_group, number, recovery)
                .await?;
            if remote.sender_inn != inn || remote.kind != attempt.document_kind {
                return Err("chz_order_remote_mismatch".into());
            }
            if let Some(digest) = digest {
                let body = remote.body.ok_or("chz_order_remote_mismatch")?;
                let mut body = match body {
                    Value::String(json) => {
                        serde_json::from_str(&json).map_err(|_| "chz_order_remote_mismatch")?
                    }
                    value => value,
                };
                body.sort_all_objects();
                if digest_bytes(
                    &serde_json::to_vec(&body).map_err(|_| "chz_order_remote_mismatch")?,
                ) != digest
                {
                    return Err("chz_order_remote_mismatch".into());
                }
            }
            (remote.status, remote.errors)
        };
        let event = match digest {
            Some(digest) => Update::Recovered {
                number: number.to_owned(),
                digest: digest.to_owned(),
                status,
                errors,
            },
            None => Update::Observed { status, errors },
        };
        update_attempt(device, office_token, id, &event).await
    }

    async fn pack_document(
        client: &ChzClient,
        token: &str,
        source: &Source,
        request: &Request,
    ) -> Result<(Value, usize), Error> {
        let sscc = source.sscc.as_ref().ok_or("invalid_report")?;
        let parent = format!("00{sscc}");
        let children = client
            .pack_contents(token, &parent)
            .await?
            .ok_or("document_not_found")?;
        let remote: BTreeSet<_> = children
            .into_iter()
            .map(|code| {
                markiro_proto::office_pallet_create::normalize_sscc(&code)
                    .map_or(code, |digits| format!("00{digits}"))
            })
            .collect();
        let reviewed: BTreeSet<_> = request
            .parameters
            .expected_members
            .as_ref()
            .ok_or("invalid_report")?
            .iter()
            .cloned()
            .collect();
        if reviewed != remote {
            return Err("chz_source_changed".into());
        }
        let local: BTreeSet<_> = source.codes.iter().map(|code| code.cis.clone()).collect();
        let reviewed_local: BTreeSet<_> = request
            .parameters
            .expected_local_members
            .as_ref()
            .ok_or("invalid_report")?
            .iter()
            .cloned()
            .collect();
        if reviewed_local != local {
            return Err("chz_source_changed".into());
        }
        if request.kind == Kind::Disaggregation
            && source.disassembled
            && local.is_empty()
            && !remote.is_empty()
        {
            return Ok((
                json!({"participant_inn":source.inn,"products_list":[{"uitu":parent}]}),
                remote.len(),
            ));
        }
        let (action, members) = match request.kind {
            Kind::AddMembers => ("ADDING", local.difference(&remote).collect::<Vec<_>>()),
            Kind::RemoveMembers if !local.is_empty() => {
                ("REMOVING", remote.difference(&local).collect())
            }
            _ => return Err("invalid_report".into()),
        };
        if members.is_empty()
            || members.len() > 10_000
            || (action == "REMOVING" && members.len() == remote.len())
        {
            return Err("invalid_report".into());
        }
        let members: Vec<_> = members
            .iter()
            .map(|code| {
                if request.source_kind == SourceKind::Pallet {
                    json!({"kitu":code})
                } else {
                    json!({"uit_uitu":code})
                }
            })
            .collect();
        Ok((
            json!({"participant_inn":source.inn,"reaggregation_type":action,"uitu":parent,"uit_uitu_list":members}),
            members.len(),
        ))
    }
}

#[cfg(any(test, windows))]
mod payload {
    use markiro_proto::chz_direct::Source;
    use serde_json::{json, Value};

    use super::{Error, Parameters};

    fn valid_date(value: &str) -> bool {
        use time::format_description::well_known::Iso8601;
        value.len() == 10 && time::Date::parse(value, &Iso8601::DATE).is_ok()
    }

    fn valid_document_date(value: &str) -> bool {
        valid_date(value)
            && value >= "1900-01-01"
            && time::Date::parse(value, &time::format_description::well_known::Iso8601::DATE)
                .is_ok_and(|d| {
                    d <= (time::OffsetDateTime::now_utc() + time::Duration::hours(3)).date()
                })
    }

    fn number(value: &Option<String>) -> Result<&str, Error> {
        Ok(value
            .as_deref()
            .filter(|v| !v.chars().any(char::is_control))
            .map(str::trim)
            .filter(|v| (1..=255).contains(&v.chars().count()))
            .ok_or("invalid_report")?)
    }
    fn identifier(value: &str) -> bool {
        value.len() == 36 && uuid::Uuid::parse_str(value).is_ok_and(|v| !v.is_nil())
    }

    fn today() -> time::Date {
        (time::OffsetDateTime::now_utc() + time::Duration::hours(3)).date()
    }

    fn production_date<'a>(
        source: &'a Source,
        p: &'a Parameters,
        application: bool,
    ) -> Result<&'a str, Error> {
        let value = p
            .production_date
            .as_deref()
            .unwrap_or(&source.production_date);
        let date = time::Date::parse(value, &time::format_description::well_known::Iso8601::DATE)
            .map_err(|_| "invalid_report")?;
        let current = today();
        let invalid = if application {
            date > current
        } else {
            date > current.saturating_add(time::Duration::days(1))
                || (date.year(), date.month(), date.day())
                    < (current.year() - 20, current.month(), current.day())
        };
        if invalid || value.len() != 10 || date.year() < 1 {
            return Err("invalid_report".into());
        }
        Ok(value)
    }

    // SUZ 3.0 §4.4.11.1.3, .5, .7, .9, .11, .19. Only unit codes.
    fn attributes(source: &Source, p: &Parameters) -> Result<Value, Error> {
        let group = source.group.as_str();
        let production = production_date(source, p, true)?;
        let date = p
            .expiration_date
            .as_deref()
            .filter(|d| {
                valid_date(d)
                    && *d >= production
                    && (group != "chemistry" || *d > today().to_string().as_str())
            })
            .ok_or("invalid_report")?;
        let mut attrs = json!({"productionDate":production});
        if group == "milk" {
            if let Some(clock) = p.expiration_time.as_deref() {
                if clock.len() != 5
                    || !clock.split_once(':').is_some_and(|(h, m)| {
                        h.len() == 2
                            && m.len() == 2
                            && h.bytes().chain(m.bytes()).all(|b| b.is_ascii_digit())
                            && h < "24"
                            && m < "60"
                    })
                {
                    return Err("invalid_report".into());
                }
                attrs["expDate72"] = json!(format!("{date}T{clock}"));
            } else {
                attrs["expDate"] = json!(date);
            }
            let parse = |s: &str| {
                time::Date::parse(s, &time::format_description::well_known::Iso8601::DATE)
                    .map_err(|_| "invalid_report")
            };
            let days = (parse(date)? - parse(production)?).whole_days();
            if let Some(batch) = p.batch_number.as_deref() {
                let prefix = format!(
                    "{}{}",
                    source.gtin,
                    production
                        .replace('-', "")
                        .get(2..)
                        .ok_or("invalid_report")?
                );
                if !batch.strip_prefix(&prefix).is_some_and(|serial| {
                    (1..=12).contains(&serial.len())
                        && serial
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"/.,-".contains(&b))
                }) {
                    return Err("invalid_report".into());
                }
                attrs["batchNumber"] = json!(batch);
            } else if (days >= 40 && production >= "2026-11-01") || production >= "2027-03-01" {
                return Err("invalid_report".into());
            }
            return Ok(attrs);
        }
        attrs["expirationDate"] = json!(date);
        if matches!(group, "beer" | "softdrinks" | "chemistry") {
            attrs["participantId"] = json!(source.inn);
        }
        if matches!(group, "beer" | "softdrinks" | "nabeer") {
            match source.inn.len() {
                10 => {
                    attrs["kpp"] = json!(p
                        .kpp
                        .as_deref()
                        .filter(|s| s.len() == 9 && s.bytes().all(|b| b.is_ascii_digit()))
                        .ok_or("invalid_report")?)
                }
                12 => {
                    attrs["fiasId"] = json!(p
                        .fias_id
                        .as_deref()
                        .filter(|s| identifier(s))
                        .ok_or("invalid_report")?)
                }
                _ => return Err("invalid_report".into()),
            }
        }
        if matches!(group, "beer" | "chemistry") {
            let alcohol = p
                .alcohol_volume
                .as_deref()
                .filter(|s| markiro_proto::valid_alcohol_volume(s))
                .ok_or("invalid_report")?;
            attrs["alcoholVolume"] = json!(alcohol);
        }
        if group == "beer" {
            attrs["documentNumber"] = json!(number(&p.document_number)?);
            attrs["documentDate"] = json!(p
                .document_date
                .as_deref()
                .filter(|s| valid_document_date(s))
                .ok_or("invalid_report")?);
        }
        Ok(attrs)
    }

    pub(super) fn application(source: &Source, parameters: &Parameters) -> Result<Value, Error> {
        if !markiro_proto::chz_direct::Kind::Application.allowed_for_group(&source.group) {
            return Err("invalid_report".into());
        }
        let attributes = attributes(source, parameters)?;
        let full = source
            .codes
            .iter()
            .map(|code| {
                code.full
                    .as_deref()
                    .filter(|full| {
                        full.strip_prefix(&code.cis).is_some_and(|tail| {
                            let has = |part: &str| {
                                tail.split('\u{001d}').any(|chunk| {
                                    chunk
                                        .strip_prefix(part)
                                        .is_some_and(|value| !value.is_empty())
                                })
                            };
                            tail.starts_with('\u{001d}') && (has("93") || (has("91") && has("92")))
                        })
                    })
                    .ok_or("chz_full_codes_required")
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(json!({
            "productGroup": source.group, "sntins": full,
            "attributes": attributes
        }))
    }

    pub(super) fn introduction(source: &Source, parameters: &Parameters) -> Result<Value, Error> {
        if !markiro_proto::chz_direct::Kind::Introduction.allowed_for_group(&source.group) {
            return Err("invalid_report".into());
        }
        let tnved = parameters
            .tnved
            .as_deref()
            .filter(|value| value.len() == 10 && value.bytes().all(|byte| byte.is_ascii_digit()))
            .ok_or("invalid_report")?;
        let mut certificate = parameters.certificate.as_ref().map(|doc| {
            if matches!(source.group.as_str(),"vetpharma"|"bio") || !doc.valid_fields() || !valid_document_date(&doc.date) {
                return Err("invalid_report");
            }
            Ok(json!({"certificate_type":doc.kind,"certificate_number":doc.number.trim(),"certificate_date":doc.date}))
        }).transpose()?;
        let licences = if parameters.well_number.is_some()
            || parameters.licence_number.is_some()
            || parameters.licence_date.is_some()
        {
            if source.group != "water" {
                return Err("invalid_report".into());
            }
            certificate.get_or_insert_with(|| json!({}))["well_number"] =
                json!(number(&parameters.well_number)?);
            Some(
                json!([{"licence_number":number(&parameters.licence_number)?,
                "licence_date":parameters.licence_date.as_deref().filter(|d|valid_document_date(d)).ok_or("invalid_report")?}]),
            )
        } else {
            None
        };
        if let Some(id) = &parameters.vsd_number {
            if !matches!(
                source.group.as_str(),
                "milk" | "seafood" | "petfood" | "conserve" | "sweets" | "meat" | "frozen"
            ) || !identifier(id)
            {
                return Err("invalid_report".into());
            }
        }
        let products: Vec<_> = source
            .codes
            .iter()
            .map(|code| {
                let mut item = json!({"uit_code":code.cis,"tnved_code":tnved});
                if let Some(licences) = &licences {
                    item["licences"] = licences.clone();
                }
                if let Some(id) = &parameters.vsd_number {
                    item["vsd_number"] = json!(id.to_ascii_lowercase());
                }
                if let Some(doc) = &certificate {
                    item["certificate_document_data"] = json!([doc]);
                }
                item
            })
            .collect();
        Ok(json!({
            "participant_inn": source.inn, "producer_inn": source.inn, "owner_inn": source.inn,
            "production_date": production_date(source,parameters,false)?, "production_type": "OWN_PRODUCTION",
            "products": products
        }))
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use markiro_proto::chz_direct::Code;
        use serde_json::Value;

        fn place(full: Option<&str>) -> Source {
            Source {
                inn: "7707083893".into(),
                group: "chemistry".into(),
                gtin: "04600682000013".into(),
                production_date: "2026-12-09".into(),
                shift_id: uuid::Uuid::nil(),
                sscc: None,
                disassembled: false,
                codes: vec![Code {
                    cis: "010460068200001321Serial".into(),
                    full: full.map(str::to_owned),
                }],
                epoch: ":".into(),
            }
        }

        fn parameters() -> Parameters {
            serde_json::from_value(json!({
                "expirationDate": today().next_day().unwrap().to_string(),
                "alcoholVolume": "0",
                "tnved": "3402909000"
            }))
            .unwrap()
        }

        #[test]
        fn production_dates_are_scoped_to_the_reviewed_document() {
            let code = "010460068200001321Serial\u{001d}93abcd";
            let source = place(Some(code));
            let today = (time::OffsetDateTime::now_utc() + time::Duration::hours(3)).date();
            let tomorrow = today.next_day().unwrap();
            let mut params = parameters();
            params.production_date = Some(tomorrow.to_string());
            params.expiration_date = Some(tomorrow.next_day().unwrap().to_string());
            assert!(application(&source, &params).is_err());
            assert_eq!(
                introduction(&source, &params).ok().unwrap()["production_date"],
                tomorrow.to_string()
            );
            params.production_date = Some(tomorrow.next_day().unwrap().to_string());
            assert!(introduction(&source, &params).is_err());
            params.production_date = Some("1999-01-01".into());
            assert!(introduction(&source, &params).is_err());
            params.production_date = Some(today.previous_day().unwrap().to_string());
            assert_eq!(
                application(&source, &params).ok().unwrap()["attributes"]["productionDate"],
                today.previous_day().unwrap().to_string()
            );
            assert_eq!(source.production_date, "2026-12-09");
        }

        #[test]
        fn production_reports_are_specific_to_the_group() {
            let code = "010460068200001321Serial\u{001d}93abcd";
            let mut source = place(Some(code));
            source.group = "beer".into();
            assert!(application(&source, &parameters()).is_err());
            assert!(introduction(&source, &parameters()).is_err());
            let mut params: Parameters = serde_json::from_value(json!({
                "expirationDate":"2027-12-09","alcoholVolume":"4.5","kpp":"123456789",
                "documentNumber":"A-1","documentDate":"2024-02-29"
            }))
            .unwrap();
            let beer = application(&source, &params).ok().unwrap();
            assert_eq!(
                beer["attributes"],
                json!({"productionDate":"2026-12-09",
                "expirationDate":"2027-12-09","participantId":source.inn,"kpp":"123456789",
                "documentNumber":"A-1","documentDate":"2024-02-29","alcoholVolume":"4.5"})
            );
            source.inn = "123456789012".into();
            assert!(application(&source, &params).is_err());
            params.fias_id = Some("55555555-5555-4555-8555-555555555555".into());
            source.group = "softdrinks".into();
            let soft = application(&source, &params).ok().unwrap();
            assert_eq!(
                soft["attributes"],
                json!({"productionDate":"2026-12-09",
                "expirationDate":"2027-12-09","participantId":source.inn,"fiasId":params.fias_id})
            );
            source.group = "milk".into();
            assert!(application(&source, &params).is_err());
            params.batch_number = Some(format!("{}261209A-1", source.gtin));
            let milk = application(&source, &params).ok().unwrap();
            assert_eq!(
                milk["attributes"],
                json!({"productionDate":"2026-12-09",
               "expDate":"2027-12-09","batchNumber":params.batch_number})
            );
            source.group = "other".into();
            assert!(application(&source, &params).is_err());
            assert!(introduction(&source, &parameters()).is_err());
        }

        #[test]
        fn introduction_uses_the_reviewed_certificate_and_group_fields() {
            let mut source = place(None);
            let mut params = parameters();
            params.certificate = Some(markiro_proto::ChzCertificate {
                kind: "CONFORMITY_DECLARATION".into(),
                number: "замена".into(),
                date: "2024-02-29".into(),
            });
            let intro = introduction(&source, &params).ok().unwrap();
            assert_eq!(
                intro["products"][0]["certificate_document_data"],
                json!([{
                    "certificate_type":"CONFORMITY_DECLARATION","certificate_number":"замена","certificate_date":"2024-02-29"
                }])
            );
            source.group = "vetpharma".into();
            assert!(introduction(&source, &params).is_err());
            source.group = "water".into();
            params.well_number = Some("12".into());
            assert!(introduction(&source, &params).is_err());
            params.licence_number = Some("123".into());
            params.licence_date = Some("2024-02-29".into());
            let water = introduction(&source, &params).ok().unwrap();
            assert_eq!(
                water["products"][0]["certificate_document_data"][0]["well_number"],
                "12"
            );
            assert_eq!(water["products"][0]["licences"][0]["licence_number"], "123");
        }

        #[test]
        fn applied_report_preserves_the_full_code_and_requires_a_crypto_tail() {
            let code = "010460068200001321Serial\u{001d}93abcd";
            let actual: Value = match application(&place(Some(code)), &parameters()) {
                Ok(value) => value,
                Err(_) => panic!("a complete code should be accepted"),
            };
            assert_eq!(actual["sntins"], json!([code]));
            assert_eq!(actual["attributes"]["productionDate"], "2026-12-09");
            assert!(application(&place(Some("010460068200001321Serial")), &parameters()).is_err());
        }

        #[test]
        fn introduction_uses_the_cis_and_tnved_without_the_crypto_tail() {
            let actual = match introduction(&place(None), &parameters()) {
                Ok(value) => value,
                Err(_) => panic!("valid introduction fields"),
            };
            assert_eq!(actual["production_type"], "OWN_PRODUCTION");
            assert_eq!(
                actual["products"],
                json!([{
                    "uit_code": "010460068200001321Serial", "tnved_code": "3402909000"
                }])
            );
        }
    }
}
