//! Office code-order output and physical confirmation DTOs.
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub first: u32,
    pub quantity: u32,
    pub template: String,
    pub queue: Option<String>,
    pub state: String,
    pub spooler_id: Option<u32>,
    pub created_at: String,
    pub updated_at: String,
    pub actor: String,
    pub confirmed_count: u32,
    pub next_first: Option<u32>,
    pub next_quantity: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Code {
    pub n: u32,
    pub cis: String,
    pub first_printed_at: Option<String>,
    pub first_job_id: Option<String>,
    pub actor: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryQuery {
    #[serde(default)]
    pub offset: u32,
    #[serde(default)]
    pub job_offset: u32,
    #[serde(default)]
    pub search: String,
    pub printed: Option<bool>,
    pub first: Option<u32>,
    pub quantity: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub codes: Vec<Code>,
    pub jobs: Vec<Job>,
    pub confirmed_count: u32,
    pub range_confirmed_count: u32,
    pub first_printed_at: Option<String>,
    pub more_codes: bool,
    pub more_jobs: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum PrintEvent {
    Begin {
        id: Uuid,
        epoch: String,
        first: u32,
        quantity: u32,
        template: String,
        queue: Option<String>,
    },
    Finish {
        id: Uuid,
        epoch: String,
        state: PrintResult,
        spooler_id: Option<u32>,
    },
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PrintResult {
    Queued,
    Unknown,
    Failed,
    Saved,
}

impl PrintResult {
    pub fn state(&self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Unknown => "unknown",
            Self::Failed => "failed",
            Self::Saved => "saved",
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TransitionResult {
    pub allowed: bool,
    pub job: Job,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Confirm {
    pub id: Uuid,
    pub epoch: String,
    pub first: u32,
    pub quantity: u32,
}
