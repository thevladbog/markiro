pub mod printing;
pub mod rules;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub use super::chz_aggregation::Environment;

/// V2 offices support both nullable paymentType and per-format serialLength.
/// Absence of the header selects the original office order contract.
pub const ORDER_SCHEMA_HEADER: &str = "x-markiro-chz-order-schema";
pub const ORDER_SCHEMA_V2: &str = "2";

pub const MAX_ORDER_CODES: u32 = 150_000;
pub const MAX_BLOCK_CODES: u32 = 1_000;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ReleaseMethod {
    Production,
    Import,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OrderStatus {
    Reserved,
    Sending,
    Unknown,
    Submitted,
    Rejected,
    Complete,
    Cancelled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BufferStatus {
    Pending,
    Active,
    Exhausted,
    Rejected,
    Closed,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Format {
    pub template_id: u32,
    pub name: String,
    pub serial_length: usize,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub product_id: Uuid,
    pub gtin: String,
    pub product_group: String,
    pub participant_inn: String,
    pub formats: Vec<Format>,
    pub payment_selectable: bool,
    /// Retained for offices using the original single-length schema.
    pub serial_length: usize,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Reserve {
    pub id: Uuid,
    pub product_id: Uuid,
    pub environment: Environment,
    pub oms_id: Uuid,
    pub quantity: u32,
    pub template_id: u32,
    pub release_method: ReleaseMethod,
    pub payment_type: Option<u32>,
    pub serial_numbers: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Order {
    pub id: Uuid,
    pub product_id: Uuid,
    pub environment: Environment,
    pub oms_id: Uuid,
    pub quantity: u32,
    pub template_id: u32,
    pub release_method: ReleaseMethod,
    pub payment_type: Option<u32>,
    pub serial_numbers: Vec<String>,
    pub product_name: String,
    pub gtin: String,
    pub product_group: String,
    pub participant_inn: String,
    pub status: OrderStatus,
    pub order_id: Option<Uuid>,
    pub received_count: u32,
    pub epoch: String,
    pub attempt_id: Option<Uuid>,
    pub receive_attempt_id: Option<Uuid>,
    pub receive_quantity: Option<u32>,
    pub receive_needs_reconciliation: bool,
    pub block_ids: Vec<Uuid>,
    pub receipt_deadlines: Vec<ReceiptDeadline>,
    pub buffer_status: Option<BufferStatus>,
    pub available_count: Option<u32>,
    pub expires_at: Option<String>,
    pub report_due_at: Option<String>,
    pub rejection_reason: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptDeadline {
    pub block_id: Uuid,
    pub count: u32,
    pub report_due_at: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Event {
    BeginSend {
        epoch: String,
        attempt_id: Uuid,
    },
    AbortSend {
        epoch: String,
        attempt_id: Uuid,
    },
    SendUnknown {
        epoch: String,
        attempt_id: Uuid,
    },
    SendRejected {
        epoch: String,
        attempt_id: Uuid,
        rejection_reason: Option<String>,
    },
    SendAccepted {
        epoch: String,
        attempt_id: Uuid,
        order_id: Uuid,
    },
    LinkOrder {
        epoch: String,
        attempt_id: Uuid,
        order_id: Uuid,
        production_order_id: Uuid,
    },
    RecordStatus {
        epoch: String,
        order_id: Uuid,
        buffer_status: Option<BufferStatus>,
        available_count: Option<u32>,
        expires_at: Option<String>,
        report_due_at: Option<String>,
        rejection_reason: Option<String>,
    },
    BeginReceive {
        epoch: String,
        order_id: Uuid,
        attempt_id: Uuid,
        quantity: u32,
    },
    ReleaseReceive {
        epoch: String,
        order_id: Uuid,
        attempt_id: Uuid,
    },
    SaveBlock {
        epoch: String,
        order_id: Uuid,
        attempt_id: Uuid,
        block_id: Uuid,
        codes: Vec<String>,
        received_at: Option<String>,
    },
    ConfirmReceive {
        epoch: String,
        order_id: Uuid,
        attempt_id: Uuid,
        block_ids: Vec<Uuid>,
    },
}

impl Event {
    pub fn epoch(&self) -> &str {
        match self {
            Self::BeginSend { epoch, .. }
            | Self::AbortSend { epoch, .. }
            | Self::SendUnknown { epoch, .. }
            | Self::SendRejected { epoch, .. }
            | Self::SendAccepted { epoch, .. }
            | Self::LinkOrder { epoch, .. }
            | Self::RecordStatus { epoch, .. }
            | Self::BeginReceive { epoch, .. }
            | Self::ReleaseReceive { epoch, .. }
            | Self::SaveBlock { epoch, .. }
            | Self::ConfirmReceive { epoch, .. } => epoch,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub order: Order,
    pub send_allowed: bool,
    pub receive_allowed: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodesPage {
    pub codes: Vec<CodesRow>,
    pub next_after: Option<u32>,
}

#[derive(Deserialize, Serialize)]
pub struct CodesRow {
    pub raw: String,
    pub cis: String,
}
