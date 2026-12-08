use std::collections::{BTreeMap, HashMap, HashSet};

use markiro_proto::{
    chz_aggregation::{valid_inn, Aggregation, Level, Unit},
    ShiftExportRows,
};

use crate::error::ApiError;

fn refusal(code: &str) -> ApiError {
    ApiError::conflict(code, "the shift composition cannot be submitted")
}

fn sscc(raw: &str) -> Result<String, ApiError> {
    // Shift exports carry the stored digits, including historical check digits.
    if raw.len() != 18 || !raw.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(refusal("INVALID_SSCC"));
    }
    Ok(format!("00{raw}"))
}

fn cis(canonical: &str) -> Result<String, ApiError> {
    // The host stores a canonical DataMatrix. True API needs the AI 01/21
    // portion, without the crypto tail introduced by the GS separator.
    let canonical = canonical.strip_prefix("]d2").unwrap_or(canonical);
    let mut segments = canonical.split('\u{1d}');
    let code = segments.next().unwrap_or_default();
    if code.len() <= 18
        || !code.starts_with("01")
        || !code
            .get(2..16)
            .is_some_and(|gtin| gtin.bytes().all(|b| b.is_ascii_digit()))
        || code.get(16..18) != Some("21")
        || code
            .chars()
            .any(|c| c.is_ascii_control() || matches!(c, '\u{fffe}' | '\u{ffff}'))
        || segments
            .any(|part| part.len() <= 2 || !part.as_bytes()[..2].iter().all(u8::is_ascii_digit))
    {
        return Err(refusal("INVALID_CIS"));
    }
    Ok(code.to_owned())
}

pub(super) fn build(rows: &ShiftExportRows, level: Level) -> Result<Aggregation, ApiError> {
    let inn = rows.organization.inn.as_deref().unwrap_or_default().trim();
    if !valid_inn(inn) {
        return Err(refusal("INVALID_ORG_INN"));
    }
    let mut codes: HashMap<_, _> = rows
        .codes
        .iter()
        .filter(|code| !code.flat_only)
        .map(|code| (code.code_hash.as_str(), code.canonical.as_str()))
        .collect();
    if codes.is_empty() {
        return Err(refusal("SHIFT_HAS_NO_CODES"));
    }
    let boxes: HashMap<_, _> = rows
        .boxes
        .iter()
        .filter_map(
            |row| match (&row.sscc, &row.closed_at, &row.disassembled_at) {
                (Some(sscc), Some(_), None) => {
                    Some((row.id.as_str(), (sscc, row.pallet_id.as_deref())))
                }
                _ => None,
            },
        )
        .collect();
    let mut packed = BTreeMap::<_, Vec<_>>::new();
    for item in &rows.items {
        if boxes.contains_key(item.box_id.as_str()) {
            let code = codes
                .remove(item.code_hash.as_str())
                .ok_or_else(|| refusal("BOX_COVERAGE_INCOMPLETE"))?;
            packed.entry(item.box_id.as_str()).or_default().push(code);
        }
    }
    if !codes.is_empty() {
        return Err(refusal("BOX_COVERAGE_INCOMPLETE"));
    }

    let mut groups = BTreeMap::<String, Vec<String>>::new();
    match level {
        Level::Boxes => {
            for (id, members) in packed {
                let serial = sscc(boxes[id].0)?;
                let members = members.into_iter().map(cis).collect::<Result<_, _>>()?;
                if groups.insert(serial, members).is_some() {
                    return Err(refusal("DUPLICATE_AGGREGATION_CODE"));
                }
            }
        }
        Level::Pallets => {
            let pallets: HashMap<_, _> = rows
                .pallets
                .iter()
                .filter(|row| row.disassembled_at.is_none())
                .map(|row| (row.id.as_str(), row))
                .collect();
            for (&id, &(serial, pallet)) in &boxes {
                let Some(pallet) = pallet.and_then(|id| pallets.get(id)) else {
                    continue;
                };
                let pallet = pallet
                    .sscc
                    .as_deref()
                    .filter(|_| pallet.closed_at.is_some())
                    .ok_or_else(|| refusal("PALLET_NOT_CLOSED"))?;
                if !packed.contains_key(id) {
                    return Err(refusal("BOX_COVERAGE_INCOMPLETE"));
                }
                groups.entry(sscc(pallet)?).or_default().push(sscc(serial)?);
            }
        }
    }
    if groups.is_empty() {
        return Err(refusal("SHIFT_HAS_NO_PALLETS"));
    }
    let mut seen = HashSet::new();
    for (serial, members) in &groups {
        if !seen.insert(serial) || members.iter().any(|member| !seen.insert(member)) {
            return Err(refusal("DUPLICATE_AGGREGATION_CODE"));
        }
    }
    Ok(Aggregation {
        participant_id: inn.into(),
        aggregation_units: groups
            .into_iter()
            .map(|(serial, mut members)| {
                members.sort_unstable();
                Unit {
                    unit_serial_number: serial,
                    unit_serial_number_type: "BOX".into(),
                    aggregation_type: "AGGREGATION".into(),
                    sntins: members,
                }
            })
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn stored_legacy_ssccs_keep_their_exact_digits_at_both_levels() {
        let mut rows: ShiftExportRows = serde_json::from_str(include_str!(
            "../../../proto/fixtures/shift-export-rows.json"
        ))
        .unwrap();
        let legacy_box = "046006820000015001";
        let legacy_pallet = "146006820000000408";
        rows.boxes[0].sscc = Some(legacy_box.into());
        rows.pallets[0].sscc = Some(legacy_pallet.into());

        let boxes = build(&rows, Level::Boxes).unwrap();
        let pallets = build(&rows, Level::Pallets).unwrap();
        let box_serial = format!("00{legacy_box}");
        assert_eq!(boxes.aggregation_units[0].unit_serial_number, box_serial);
        assert_eq!(
            pallets.aggregation_units[0].unit_serial_number,
            format!("00{legacy_pallet}")
        );
        assert_eq!(pallets.aggregation_units[0].sntins, [box_serial]);
    }

    #[test]
    fn native_documents_preserve_the_reports_built_from_export_rows() {
        let rows: ShiftExportRows = serde_json::from_str(include_str!(
            "../../../proto/fixtures/shift-export-rows.json"
        ))
        .unwrap();
        let unit = |serial, members| {
            json!({
                "unitSerialNumber": serial,
                "unitSerialNumberType": "BOX",
                "aggregationType": "AGGREGATION",
                "sntins": members,
            })
        };
        let box_a = "00046006820000015000";
        let boxes = build(&rows, Level::Boxes).unwrap();
        assert_eq!(
            serde_json::to_value(boxes).unwrap(),
            json!({
                "participantId": "7701234567",
                "aggregationUnits": [
                    unit(box_a, vec!["010460068200001321Kq8vT2mXc5Rz", "010460068200001321Pw3nY7hLd9Fs"]),
                    unit("00046006820000015017", vec!["010460068200001321Gt5kR1wQe8Uv"]),
                ],
            })
        );
        let pallets = build(&rows, Level::Pallets).unwrap();
        assert_eq!(
            serde_json::to_value(pallets).unwrap(),
            json!({
                "participantId": "7701234567",
                "aggregationUnits": [unit("00146006820000000409", vec![box_a])],
            })
        );
    }
}
