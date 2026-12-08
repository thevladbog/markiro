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

impl Kind {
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

impl Source {
    pub fn digest(&self) -> Result<String, serde_json::Error> {
        Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(self)?)))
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
pub struct Preview {
    pub digest: String,
    pub group: String,
    pub inn: String,
    pub production_date: String,
    pub sscc: Option<String>,
    pub count: usize,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reserve {
    pub id: Uuid,
    pub environment: Environment,
    pub source_kind: SourceKind,
    pub source_id: Uuid,
    pub kind: Kind,
    pub digest: String,
    pub oms_id: Option<Uuid>,
    pub count: usize,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Update {
    Submitted { number: String },
    Rejected { reason: String },
    Unknown,
    ConfirmedAbsent,
    Observed { status: String, errors: Vec<String> },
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
    pub oms_id: Option<Uuid>,
    pub status: String,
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
