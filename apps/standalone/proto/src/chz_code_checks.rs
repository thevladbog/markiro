use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::chz_aggregation::Environment;

pub const BATCH_SIZE: usize = 1000;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Code {
    pub hash: String,
    pub cis: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Claim {
    pub attempt_id: Uuid,
    pub shift_id: Uuid,
    pub product_group: String,
    pub participant_inn: String,
    pub total: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimRequest {
    pub environment: Environment,
    pub shift_id: Option<Uuid>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Expired,
    Circulation,
    ExpiredAndCirculation,
    NotFound,
    UnknownStatus,
    MissingExpiration,
    NoAnswer,
}

impl Reason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Expired => "expired",
            Self::Circulation => "circulation",
            Self::ExpiredAndCirculation => "expired_and_circulation",
            Self::NotFound => "not_found",
            Self::UnknownStatus => "unknown_status",
            Self::MissingExpiration => "missing_expiration",
            Self::NoAnswer => "no_answer",
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Observation {
    pub hash: String,
    pub status: Option<String>,
    pub expires_at: Option<String>,
    #[serde(default)]
    pub not_found: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "event",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Update {
    Batch { rows: Vec<Observation> },
    Finish,
    Fail { reason: String },
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub state: String,
    pub total: u32,
    pub problems: u32,
    pub unverified: u32,
    pub finished_at: Option<String>,
    pub failure: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub hash: String,
    pub cis: String,
    pub status: Option<String>,
    pub expires_at: Option<String>,
    pub reason: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemsPage {
    pub rows: Vec<Problem>,
    pub total: u32,
}

#[cfg(test)]
mod tests {
    use serde_json::{from_value, to_value, Value};

    use super::*;

    #[test]
    fn code_check_wire_contract_matches_shared_fixtures() {
        let fixture: Value =
            serde_json::from_str(include_str!("../fixtures/chz-code-checks.json")).unwrap();
        assert_eq!(
            to_value(from_value::<Summary>(fixture["summary"].clone()).unwrap()).unwrap(),
            fixture["summary"]
        );
        assert_eq!(
            to_value(from_value::<ProblemsPage>(fixture["problems"].clone()).unwrap()).unwrap(),
            fixture["problems"]
        );
        assert_eq!(
            to_value(from_value::<ClaimRequest>(fixture["claimRequest"].clone()).unwrap()).unwrap(),
            fixture["claimRequest"]
        );
        assert_eq!(
            to_value(from_value::<Update>(fixture["batch"].clone()).unwrap()).unwrap(),
            fixture["batch"]
        );
    }
}
