use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Environment {
    Sandbox,
    Production,
}

impl Environment {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sandbox => "sandbox",
            Self::Production => "production",
        }
    }

    pub fn origin(self) -> &'static str {
        match self {
            Self::Sandbox => "https://markirovka.sandbox.crptech.ru",
            Self::Production => "https://markirovka.crpt.ru",
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Boxes,
    Pallets,
}

impl Level {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Boxes => "boxes",
            Self::Pallets => "pallets",
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Aggregation {
    pub participant_id: String,
    pub aggregation_units: Vec<Unit>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unit {
    pub unit_serial_number: String,
    pub unit_serial_number_type: String,
    pub aggregation_type: String,
    pub sntins: Vec<String>,
}

impl Aggregation {
    /// Compare content even if the server reordered the aggregates or their
    /// contents. The submission itself signs the exact bytes sent, separately.
    pub fn digest(&self) -> Result<String, serde_json::Error> {
        let mut normalized = self.clone();
        for unit in &mut normalized.aggregation_units {
            unit.sntins.sort_unstable();
        }
        normalized
            .aggregation_units
            .sort_unstable_by(|a, b| a.unit_serial_number.cmp(&b.unit_serial_number));
        Ok(format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&normalized)?)
        ))
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShiftAggregation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<Preview>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub restore_check_required: bool,
    pub participant_inn: String,
    pub product_group: String,
    pub report: Option<Report>,
    pub boxes_processed: bool,
    pub late_data_at: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub document: Aggregation,
    pub digest: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub can_release: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub released: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub needs_document_body: bool,
    pub attempt_id: Uuid,
    pub state: String,
    pub document_id: Option<String>,
    pub status: Option<String>,
    pub updated_at: String,
    pub aggregate_count: u32,
    pub participant_inn: String,
    pub product_group: String,
    pub digest: String,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "event",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Event {
    Reserve {
        attempt_id: Uuid,
        participant_inn: String,
        product_group: String,
        digest: String,
    },
    Claim {
        attempt_id: Uuid,
        participant_inn: String,
        product_group: String,
        digest: String,
        aggregate_count: u32,
        expected_late_data_at: Option<String>,
    },
    BeginPost {
        attempt_id: Uuid,
    },
    Release {
        attempt_id: Uuid,
    },
    ConfirmNoDocument {
        #[serde(skip_serializing_if = "Option::is_none")]
        attempt_id: Option<Uuid>,
    },
    VerifyDocument {
        attempt_id: Option<Uuid>,
        document_id: String,
        status: String,
        product_group: String,
        document: Aggregation,
    },
    Sent {
        attempt_id: Uuid,
        document_id: String,
    },
    Rejected {
        attempt_id: Uuid,
        http_status: u16,
    },
    Unknown {
        attempt_id: Uuid,
    },
    Status {
        attempt_id: Uuid,
        document_id: String,
        status: String,
    },
}

pub fn supported_product_group(group: &str) -> bool {
    !group.is_empty() && !matches!(group, "tobacco" | "otp" | "ncp")
}

pub fn valid_document_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 150
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

pub fn valid_inn(inn: &str) -> bool {
    matches!(inn.len(), 10 | 12)
        && inn.bytes().all(|c| c.is_ascii_digit())
        && inn.bytes().take(2).any(|c| c != b'0')
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;

    #[test]
    fn shift_report_round_trips_the_office_fixture() {
        let wire: Value =
            serde_json::from_str(include_str!("../fixtures/chz-aggregation.json")).unwrap();
        let data: ShiftAggregation = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(data).unwrap(), wire);
    }

    #[test]
    fn digest_ignores_order_but_checks_membership_and_participant() {
        let body = json!({
            "participantId": "7707083893",
            "aggregationUnits": [
                {"unitSerialNumber": "001", "unitSerialNumberType": "BOX", "aggregationType": "AGGREGATION", "sntins": ["11", "12"]},
                {"unitSerialNumber": "002", "unitSerialNumberType": "BOX", "aggregationType": "AGGREGATION", "sntins": ["13"]}
            ]
        });
        let original: Aggregation = serde_json::from_value(body).unwrap();
        let mut candidate = original.clone();
        candidate.aggregation_units[0].sntins.reverse();
        candidate.aggregation_units.reverse();
        assert_eq!(candidate.digest().unwrap(), original.digest().unwrap());
        candidate.aggregation_units[0].sntins[0] = "99".into();
        assert_ne!(candidate.digest().unwrap(), original.digest().unwrap());
        candidate = original.clone();
        candidate.participant_id = "9705119097".into();
        assert_ne!(candidate.digest().unwrap(), original.digest().unwrap());
    }
}
