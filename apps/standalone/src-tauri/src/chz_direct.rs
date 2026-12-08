use markiro_proto::{
    chz_aggregation::Environment,
    chz_direct::{Attempt, Kind, SourceKind},
};
use serde::Deserialize;
use uuid::Uuid;

use crate::{chz_aggregation::Error, chz_orders::Connection, device::DeviceState};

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
    expiration_date: Option<String>,
    alcohol_volume: Option<String>,
    tnved: Option<String>,
    certificate: Option<Certificate>,
    expected_members: Option<Vec<String>>,
    expected_local_members: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(windows), allow(dead_code))]
struct Certificate {
    kind: String,
    number: String,
    date: String,
}

#[tauri::command]
pub(crate) async fn chz_direct_send(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    request: Request,
) -> Result<Attempt, Error> {
    #[cfg(windows)]
    {
        windows::send(&state, &office_token, request).await
    }
    #[cfg(not(windows))]
    {
        let _ = (state, office_token, request);
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_direct_refresh(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    id: Uuid,
    thumbprint: String,
    use_power_of_attorney: bool,
    suz: Option<Connection>,
) -> Result<Attempt, Error> {
    #[cfg(windows)]
    {
        windows::refresh(
            &state,
            &office_token,
            id,
            thumbprint,
            use_power_of_attorney,
            suz,
        )
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            office_token,
            id,
            thumbprint,
            use_power_of_attorney,
            suz,
        );
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_direct_confirm_absent(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    id: Uuid,
) -> Result<Attempt, Error> {
    #[cfg(windows)]
    {
        windows::update_attempt(
            &state,
            &office_token,
            id,
            &markiro_proto::chz_direct::Update::ConfirmedAbsent,
        )
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (state, office_token, id);
        Err("windows_required".into())
    }
}

#[cfg(windows)]
mod windows {
    use std::collections::BTreeSet;

    use markiro_proto::chz_direct::{Reserve, Source, Update};
    use serde_json::{json, Value};
    use signer_core::signer_capi::CapiSigner;

    use crate::{
        chz_aggregation::{
            api::{ChzClient, Submission},
            windows::{authenticated_client, office_get, post, signing_error},
        },
        chz_orders::windows::Suz,
    };

    use super::payload::{application, introduction};
    use super::*;

    const ROUTE: &str = "/v1/office/chz-direct";

    pub(super) async fn send(
        device: &DeviceState,
        office_token: &str,
        request: Request,
    ) -> Result<Attempt, Error> {
        if !request.kind.allowed_for(request.source_kind) {
            return Err("invalid_report".into());
        }
        let source: Source = office_get(
            device,
            office_token,
            &format!(
                "{ROUTE}/{}/{}/source",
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
        let (payload, count) = match request.kind {
            Kind::Application => {
                let payload = application(&source, &request.parameters)?;
                client
                    .production_codes_ready(&token, &source, "EMITTED")
                    .await?;
                (payload, source.codes.len())
            }
            Kind::Introduction => {
                let payload = introduction(&source, &request.parameters)?;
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
                client
                    .production_codes_ready(&token, &source, "APPLIED")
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
        let thumbprint = request.thumbprint;
        let bytes = serde_json::to_vec(&payload).map_err(|_| "invalid_report")?;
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
            id,
            environment: request.environment,
            source_kind: request.source_kind,
            source_id: request.source_id,
            digest: request.digest,
            kind: request.kind,
            oms_id: suz.as_ref().map(|(_, id)| *id),
            count,
        };
        let header =
            reqwest::header::HeaderValue::from_str(&signature).map_err(|_| "signing_failed")?;
        // Never send a signed document until the host has recorded that it may be sent.
        post(device, office_token, ROUTE, &entry).await?;
        let update = if let Some((suz, _)) = suz {
            match suz.apply(bytes, header).await {
                Ok(Some(id)) => Update::Submitted {
                    number: id.to_string(),
                },
                Err(reason) => Update::Rejected {
                    reason: reason.into(),
                },
                Ok(None) => Update::Unknown,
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
                Submission::Unknown => Update::Unknown,
            }
        };
        if let Ok(doc) = update_attempt(device, office_token, id, &update).await {
            return Ok(doc);
        }
        // Only the local receipt is retried. The external request is never replayed.
        update_attempt(device, office_token, id, &update).await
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

    pub(super) async fn refresh(
        device: &DeviceState,
        office_token: &str,
        id: Uuid,
        thumbprint: String,
        use_power_of_attorney: bool,
        suz: Option<Connection>,
    ) -> Result<Attempt, Error> {
        let attempt: Attempt = office_get(device, office_token, &format!("{ROUTE}/{id}")).await?;
        let number = attempt.external_id.as_deref().ok_or("document_not_found")?;
        let (status, errors) = if let Some(oms_id) = attempt.oms_id {
            let connection = suz
                .as_ref()
                .filter(|value| {
                    value.oms_id == oms_id
                        && value.environment.as_str() == attempt.environment.as_str()
                })
                .ok_or("chz_order_connection_mismatch")?;
            let report = Uuid::parse_str(number).map_err(|_| "invalid_document_id")?;
            let suz = connect_suz(connection, &attempt.participant_inn).await?;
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
                .document(&token, &attempt.product_group, number, false)
                .await?;
            if remote.sender_inn != inn || remote.kind != attempt.document_kind {
                return Err("chz_order_remote_mismatch".into());
            }
            (remote.status, remote.errors)
        };
        update_attempt(
            device,
            office_token,
            id,
            &Update::Observed { status, errors },
        )
        .await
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

    pub(super) fn application(source: &Source, parameters: &Parameters) -> Result<Value, Error> {
        let date = parameters
            .expiration_date
            .as_deref()
            .filter(|date| valid_date(date) && *date >= source.production_date.as_str())
            .ok_or("invalid_report")?;
        let alcohol = parameters
            .alcohol_volume
            .as_deref()
            .filter(|s| {
                let (major, minor) = s.split_once('.').unwrap_or((s, ""));
                (1..=2).contains(&major.len())
                    && major.bytes().all(|c| c.is_ascii_digit())
                    && minor.len() <= 1
                    && minor.bytes().all(|c| c.is_ascii_digit())
                    && !s.ends_with('.')
            })
            .ok_or("invalid_report")?;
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
            "attributes": {"participantId":source.inn, "productionDate":source.production_date,
                "expirationDate":date, "alcoholVolume":alcohol}
        }))
    }

    pub(super) fn introduction(source: &Source, parameters: &Parameters) -> Result<Value, Error> {
        let tnved = parameters
            .tnved
            .as_deref()
            .filter(|value| value.len() == 10 && value.bytes().all(|byte| byte.is_ascii_digit()))
            .ok_or("invalid_report")?;
        let certificate = parameters.certificate.as_ref().map(|doc| {
            if !matches!(doc.kind.as_str(), "CONFORMITY_CERTIFICATE" | "CONFORMITY_DECLARATION" | "STATE_REGISTRATION_CERTIFICATE")
                || doc.number.trim().is_empty() || doc.number.chars().count() > 255 || !valid_date(&doc.date) {
                return Err("invalid_report");
            }
            Ok(json!({"certificate_type":doc.kind,"certificate_number":doc.number.trim(),"certificate_date":doc.date}))
        }).transpose()?;
        let products: Vec<_> = source
            .codes
            .iter()
            .map(|code| {
                let mut item = json!({"uit_code":code.cis,"tnved_code":tnved});
                if let Some(doc) = &certificate {
                    item["certificate_document_data"] = json!([doc]);
                }
                item
            })
            .collect();
        Ok(json!({
            "participant_inn": source.inn, "producer_inn": source.inn, "owner_inn": source.inn,
            "production_date": source.production_date, "production_type": "OWN_PRODUCTION",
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
                "expirationDate": "2027-12-09",
                "alcoholVolume": "0",
                "tnved": "3402909000"
            }))
            .unwrap()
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
