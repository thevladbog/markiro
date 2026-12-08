use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Outgoing,
    Incoming,
}

impl Direction {
    pub fn participant_parameter(self) -> &'static str {
        match self {
            Self::Outgoing => "senderInn",
            Self::Incoming => "receiverInn",
        }
    }

    pub fn matches(self, doc: &RemoteDocumentRow, inn: &str) -> bool {
        match self {
            Self::Outgoing => doc.sender_inn.as_deref() == Some(inn),
            Self::Incoming => doc.receiver_inn.as_deref() == Some(inn),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDocumentRow {
    pub number: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub status: String,
    pub doc_date: String,
    pub received_at: Option<String>,
    pub sender_inn: Option<String>,
    pub receiver_inn: Option<String>,
    #[serde(default)]
    pub errors: Option<Vec<String>>,
    pub download_desc: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDocumentPage {
    pub results: Vec<RemoteDocumentRow>,
    pub next_page: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRemoteDocuments {
    pub environment: crate::chz_aggregation::Environment,
    pub participant_inn: String,
    pub product_group: String,
    pub direction: Direction,
    pub documents: Vec<RemoteDocumentRow>,
}
