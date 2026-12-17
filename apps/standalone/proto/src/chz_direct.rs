use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::chz_aggregation::Environment;

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    Shift,
    Box,
    Pallet,
}

impl SourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Shift => "shift",
            Self::Box => "box",
            Self::Pallet => "pallet",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Application,
    Introduction,
    Disaggregation,
    AddMembers,
    RemoveMembers,
}

/// Domestic production, unit codes. True API §4.1.4.1 and SUZ §4.4.11.1.
/// Keep this list independent of ordering and aggregation support.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProductionFlow {
    /// SUZ creates the introduction after processing the report.
    Automatic,
    Separate,
    /// The group has a separate introduction but no local application form.
    ExternalApplication,
}

pub fn production_flow(group: &str) -> Option<ProductionFlow> {
    match group {
        "beer" => Some(ProductionFlow::Automatic),
        "chemistry" | "milk" | "softdrinks" | "nabeer" | "water" => Some(ProductionFlow::Separate),
        "lp" | "shoes" | "perfumery" | "tires" | "electronics" | "bicycle" | "wheelchairs"
        | "bio" | "antiseptic" | "petfood" | "seafood" | "meat" | "vetpharma" | "toys"
        | "radio" | "titan" | "conserve" | "vegetableoil" | "opticfiber" | "books" | "grocery"
        | "construction" | "fire" | "heater" | "cableraw" | "autofluids" | "polymer" | "sweets"
        | "carparts" | "furslp" | "nicotindev" | "gadgets" | "frozen" | "fertilizers"
        | "homeware" | "industrial" | "pyrotechnics" => Some(ProductionFlow::ExternalApplication),
        _ => None,
    }
}

impl Kind {
    pub fn allowed_for_group(self, group: &str) -> bool {
        match self {
            Self::Application => matches!(
                production_flow(group),
                Some(ProductionFlow::Automatic | ProductionFlow::Separate)
            ),
            Self::Introduction => matches!(
                production_flow(group),
                Some(ProductionFlow::Separate | ProductionFlow::ExternalApplication)
            ),
            _ => true,
        }
    }

    pub fn api_type(self) -> &'static str {
        match self {
            Self::Application => "UTILISATION",
            Self::Introduction => "LP_INTRODUCE_GOODS",
            Self::Disaggregation => "DISAGGREGATION_DOCUMENT",
            Self::AddMembers | Self::RemoveMembers => "REAGGREGATION_DOCUMENT",
        }
    }

    pub fn allowed_for(self, source: SourceKind) -> bool {
        matches!(self, Self::Application | Self::Introduction) == (source == SourceKind::Shift)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub inn: String,
    pub group: String,
    pub gtin: String,
    pub production_date: String,
    pub shift_id: Uuid,
    pub sscc: Option<String>,
    pub disassembled: bool,
    pub codes: Vec<Code>,
    pub epoch: String,
}

pub fn digest_bytes(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn valid_digest(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

impl Source {
    pub fn digest(&self) -> Result<String, serde_json::Error> {
        Ok(digest_bytes(&serde_json::to_vec(self)?))
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Code {
    pub cis: String,
    // Printed full data is only needed for a SUZ application report.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub full: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductionDocument {
    pub id: Uuid,
    pub environment: Environment,
    pub document_kind: String,
    pub status: String,
    pub matches_source: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub production_date: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub restored_shift: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flow: Option<ProductionFlow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub certificate: Option<crate::ChzCertificate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub defaults: Option<crate::ChzProduction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shelf_life_days: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub documents: Vec<ProductionDocument>,
    pub digest: String,
    pub group: String,
    pub inn: String,
    pub production_date: String,
    pub sscc: Option<String>,
    pub count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub restore_required_for: Vec<Environment>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreReview {
    pub environment: Environment,
    pub digest: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Reserve {
    /// Local review evidence only. Neither field is part of the signed True API payload.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reviewed_application_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirmed_restored_date: Option<String>,
    pub id: Uuid,
    pub environment: Environment,
    pub source_kind: SourceKind,
    pub source_id: Uuid,
    pub kind: Kind,
    pub digest: String,
    pub oms_id: Option<Uuid>,
    pub count: usize,
    pub payload_digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub production_date: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "snake_case", deny_unknown_fields)]
pub enum Update {
    BeginPost {},
    AbortUnsent {},
    Interrupted {},
    Submitted {
        number: String,
    },
    Recovered {
        number: String,
        digest: String,
        status: String,
        errors: Vec<String>,
    },
    Rejected {
        reason: String,
    },
    Unknown {},
    ConfirmedAbsent {},
    SenderStopped {
        stopped: bool,
        absent: bool,
    },
    Observed {
        status: String,
        errors: Vec<String>,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub id: Uuid,
    pub environment: Environment,
    pub source_id: Uuid,
    pub shift_id: Uuid,
    pub document_kind: String,
    pub participant_inn: String,
    pub product_group: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub production_date: Option<String>,
    pub oms_id: Option<Uuid>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload_digest: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_epoch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender_device_name: Option<String>,
    pub external_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub count: usize,
    pub errors: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn production_document_round_trips_the_office_fixture() {
        let wire: serde_json::Value =
            serde_json::from_str(include_str!("../fixtures/chz-direct.json")).unwrap();
        let preview: Preview = serde_json::from_value(wire["preview"].clone()).unwrap();
        let attempt: Attempt = serde_json::from_value(wire["attempt"].clone()).unwrap();
        assert_eq!(serde_json::to_value(preview).unwrap(), wire["preview"]);
        assert_eq!(serde_json::to_value(attempt).unwrap(), wire["attempt"]);
        let source: Source = serde_json::from_value(wire["source"].clone()).unwrap();
        let reserve: Reserve = serde_json::from_value(wire["reserve"].clone()).unwrap();
        let restore: RestoreReview = serde_json::from_value(wire["restoreReview"].clone()).unwrap();
        let updates: Vec<Update> = serde_json::from_value(wire["updates"].clone()).unwrap();
        assert_eq!(
            serde_json::to_value(restore).unwrap(),
            wire["restoreReview"]
        );
        assert_eq!(serde_json::to_value(source).unwrap(), wire["source"]);
        assert_eq!(serde_json::to_value(reserve).unwrap(), wire["reserve"]);
        assert_eq!(serde_json::to_value(updates).unwrap(), wire["updates"]);
        let mut reserve = wire["reserve"].clone();
        reserve["unknown"] = serde_json::json!(true);
        assert!(serde_json::from_value::<Reserve>(reserve).is_err());
        for update in wire["updates"].as_array().unwrap() {
            let mut invalid = update.clone();
            invalid["unknown"] = serde_json::json!(true);
            assert!(
                serde_json::from_value::<Update>(invalid).is_err(),
                "{update}"
            );
        }
    }

    #[test]
    fn production_operations_only_use_closed_shift_sources() {
        assert!(Kind::Introduction.allowed_for(SourceKind::Shift));
        assert!(Kind::Application.allowed_for(SourceKind::Shift));
        assert!(!Kind::Disaggregation.allowed_for(SourceKind::Shift));
        assert!(Kind::RemoveMembers.allowed_for(SourceKind::Pallet));
        assert!(!Kind::Introduction.allowed_for(SourceKind::Box));
    }
}
