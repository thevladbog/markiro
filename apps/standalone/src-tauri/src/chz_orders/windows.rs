use markiro_proto::{
    chz_aggregation::valid_inn,
    chz_orders::{BufferStatus, Event, OrderStatus, Transition, MAX_BLOCK_CODES},
    OrgProfile,
};
use reqwest::header::HeaderValue;
use signer_core::{signer::Signer, signer_capi::CapiSigner, SignerError};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

use crate::chz_aggregation::{
    windows::{require_chz, require_chz_admin},
    Error as ChzError,
};

use super::{
    api::{missing_blocks, Buffer, Client, Codes, IssueError, Session, Submission},
    journal::{Ledger, Outcome, Pending},
    *,
};

impl From<ChzError> for Error {
    fn from(error: ChzError) -> Self {
        match error {
            ChzError::Local { code } => code.into(),
            ChzError::Host { host } => Self::Host { host },
        }
    }
}

pub(crate) struct Suz {
    client: Client,
    session: Session,
}

impl Suz {
    pub(crate) async fn connect(connection: &Connection, inn: &str) -> Result<Self, Error> {
        if connection.oms_id.is_nil() || connection.oms_connection.is_nil() {
            return Err("chz_order_connection_mismatch".into());
        }
        check_certificate(connection, inn).await?;
        let client = Client::new(connection.environment)?;
        let thumbprint = connection.thumbprint.clone();
        let session = client
            .authenticate(
                connection.oms_id,
                connection.oms_connection,
                connection.use_power_of_attorney.then_some(inn),
                |bytes| async {
                    tauri::async_runtime::spawn_blocking(move || {
                        CapiSigner::new()
                            .sign_attached(&thumbprint, &bytes)
                            .map_err(signing_error)
                    })
                    .await
                    .map_err(|_| "signing_failed")?
                },
            )
            .await?;
        Ok(Self { client, session })
    }

    pub(crate) async fn apply(
        &self,
        body: Vec<u8>,
        signature: HeaderValue,
    ) -> Result<Option<Uuid>, &'static str> {
        match self.client.apply(&self.session, body, signature).await {
            Submission::Accepted(id) => Ok(Some(id)),
            Submission::Unknown => Ok(None),
            Submission::Rejected(reason) => Err(reason),
        }
    }

    pub(crate) async fn application_status(
        &self,
        id: Uuid,
    ) -> Result<(String, Vec<String>), &'static str> {
        self.client.application_status(&self.session, id).await
    }

    pub(crate) async fn verify_application_receipt(
        &self,
        id: Uuid,
        inn: &str,
        digest: &str,
    ) -> Result<(), &'static str> {
        self.client
            .verify_application_receipt(&self.session, id, inn, digest)
            .await
    }

    async fn for_order(connection: &Connection, order: &Order) -> Result<Self, Error> {
        if order.oms_id != connection.oms_id
            || order.environment.as_str() != connection.environment.as_str()
        {
            return Err("chz_order_connection_mismatch".into());
        }
        if !valid_inn(&order.participant_inn) {
            return Err("invalid_inn".into());
        }
        Self::connect(connection, &order.participant_inn).await
    }

    async fn status(&self, order: &Order, order_id: Uuid) -> Result<Buffer, Error> {
        let buffer = self
            .client
            .status(&self.session, order_id, &order.gtin)
            .await?;
        if buffer.template_id != order.template_id
            || buffer
                .cis_type
                .as_deref()
                .is_some_and(|kind| kind != "UNIT")
            || (buffer.total_codes >= 0 && buffer.total_codes as u32 != order.quantity)
            || (buffer.total_passed >= 0 && buffer.total_passed as u32 > order.quantity)
            || (buffer.available_codes >= 0 && buffer.available_codes as u32 > order.quantity)
            || buffer
                .production_order_id
                .as_deref()
                .is_some_and(|id| id.parse::<Uuid>().ok() != Some(order.id))
        {
            return Err("chz_order_remote_mismatch".into());
        }
        Ok(buffer)
    }
}

pub(super) async fn check_connection(
    device: &DeviceState,
    token: &str,
    connection: &Connection,
) -> Result<(), Error> {
    require_chz_admin(device, token).await?;
    let org: OrgProfile = request(device, token, "GET", "/v1/office/org", None).await?;
    let inn = org
        .inn
        .filter(|value| valid_inn(value))
        .ok_or("invalid_inn")?;
    let suz = Suz::connect(connection, &inn).await?;
    suz.client.ping(&suz.session).await?;
    Ok(())
}

async fn check_certificate(connection: &Connection, inn: &str) -> Result<(), Error> {
    let thumbprint = connection.thumbprint.clone();
    let expected_inn = (!connection.use_power_of_attorney).then(|| inn.to_owned());
    tauri::async_runtime::spawn_blocking(move || {
        let now = OffsetDateTime::now_utc();
        let cert = CapiSigner::new()
            .list_certificates()
            .map_err(signing_error)?
            .into_iter()
            .find(|cert| cert.thumbprint.eq_ignore_ascii_case(&thumbprint) && cert.has_private_key)
            .ok_or("certificate_unusable")?;
        if !OffsetDateTime::parse(&cert.not_after, &Rfc3339).is_ok_and(|expires| expires > now) {
            return Err("certificate_unusable");
        }
        if expected_inn
            .as_deref()
            .is_some_and(|expected| cert.inn.as_deref() != Some(expected))
        {
            return Err("chz_order_certificate_inn_mismatch");
        }
        Ok(())
    })
    .await
    .map_err(|_| "signing_failed")??;
    Ok(())
}

fn signing_error(error: SignerError) -> &'static str {
    match error {
        SignerError::CryptoProviderMissing(_) => "provider_missing",
        SignerError::CertNotFound(_) | SignerError::CertExpired(_) => "certificate_unusable",
        SignerError::ContainerUnavailable(_) => "container_unavailable",
        SignerError::PinRequired => "pin_required",
        _ => "signing_failed",
    }
}

impl Office<'_> {
    // The local journal can still acknowledge an earlier request. Gate only
    // the connection to СУЗ, after replay and before signing or fetching.
    async fn connect(&self, connection: &Connection, order: &Order) -> Result<Suz, Error> {
        require_chz(self.device, self.token).await?;
        Suz::for_order(connection, order).await
    }

    async fn event(&self, event: &Event) -> Result<Transition, Error> {
        let body = serde_json::to_value(event).map_err(|_| "invalid_request")?;
        request(self.device, self.token, "POST", &self.route, Some(&body)).await
    }

    // Pending host events may outlive the LAN round-trip and this process.
    // Never replay them against a different dataset or restore epoch.
    async fn replay(&self, ledger: &mut Ledger, epoch: &str) -> Result<Option<Order>, Error> {
        let Some(pending) = ledger.get(self.id).await? else {
            return Ok(None);
        };
        if pending.epoch == epoch {
            if let Some(event) = pending.event() {
                return self
                    .acknowledge(ledger, &event)
                    .await
                    .map(Some)
                    .map_err(|_| "chz_order_journal_pending".into());
            }
        }
        ledger.clear(self.id).await?;
        Ok(None)
    }

    async fn acknowledge(&self, ledger: &mut Ledger, event: &Event) -> Result<Order, Error> {
        let receipt = self.event(event).await?;
        // If disk cleanup fails, the host can acknowledge the same event again.
        let _ = ledger.clear(self.id).await;
        Ok(receipt.order)
    }

    pub(super) async fn submit(
        &self,
        journal: &Journal,
        connection: &Connection,
    ) -> Result<Order, Error> {
        let _operation = journal.acquire()?;
        let mut ledger = journal.open().await?;
        let order = self.order().await?;
        let order = self
            .replay(&mut ledger, &order.epoch)
            .await?
            .unwrap_or(order);
        match order.status {
            OrderStatus::Reserved => (),
            OrderStatus::Sending | OrderStatus::Unknown => return Err("chz_order_unknown".into()),
            _ => return Err("chz_order_not_sendable".into()),
        }

        let suz = self.connect(connection, &order).await?;
        suz.client.ping(&suz.session).await?;
        let body = super::payload::order_payload(&order)?;
        let thumbprint = connection.thumbprint.clone();
        let (body, signature) = tauri::async_runtime::spawn_blocking(move || {
            let signature = CapiSigner::new()
                .sign_detached(&thumbprint, &body)
                .map_err(signing_error)?;
            let signature = HeaderValue::from_str(&signature).map_err(|_| "signing_failed")?;
            Ok::<_, &'static str>((body, signature))
        })
        .await
        .map_err(|_| "signing_failed")??;

        let epoch = order.epoch;
        let attempt_id = Uuid::new_v4();
        let mut pending = Pending {
            epoch: epoch.clone(),
            attempt_id,
            outcome: Outcome::NoSend,
        };
        ledger.write(self.id, &pending).await?;
        let started = match self
            .event(&Event::BeginSend {
                epoch: epoch.clone(),
                attempt_id,
            })
            .await
        {
            Ok(started) => started,
            Err(error) => {
                let _ = self.replay(&mut ledger, &epoch).await;
                return Err(error);
            }
        };
        if !started.send_allowed {
            ledger.clear(self.id).await?;
            return Err("chz_order_unknown".into());
        }

        // Persist uncertainty before OMS can see the request. After a
        // restart, replay records uncertainty without resending the order.
        pending.outcome = Outcome::SendUncertain;
        ledger.write(self.id, &pending).await?;
        match suz.client.submit(&suz.session, body, signature).await {
            Submission::Accepted(order_id) => {
                pending.outcome = Outcome::Accepted { order_id };
                // Even if local storage has failed, the host can still
                // preserve an accepted order ID and acknowledge the receipt.
                let _ = ledger.write(self.id, &pending).await;
                let accepted = Event::SendAccepted {
                    epoch,
                    attempt_id,
                    order_id,
                };
                match self.acknowledge(&mut ledger, &accepted).await {
                    Ok(order) => Ok(order),
                    Err(_) => self.acknowledge(&mut ledger, &accepted).await.map_err(|_| {
                        Error::Unrecorded {
                            code: "chz_order_unrecorded",
                            remote_order_id: order_id,
                        }
                    }),
                }
            }
            Submission::Rejected(code) => {
                pending.outcome = Outcome::Rejected {
                    reason: code.to_owned(),
                };
                ledger.write(self.id, &pending).await?;
                self.replay(&mut ledger, &epoch).await?;
                Err(code.into())
            }
            Submission::Unknown => {
                self.replay(&mut ledger, &epoch).await?;
                Err("chz_order_unknown".into())
            }
        }
    }

    // This command only acknowledges a journaled outcome on the paired host.
    // An empty journal must never fall through to a fresh request to СУЗ.
    pub(super) async fn replay_pending(&self, journal: &Journal) -> Result<Order, Error> {
        let _operation = journal.acquire()?;
        let mut ledger = journal.open().await?;
        let order = self.order().await?;
        self.replay(&mut ledger, &order.epoch)
            .await?
            .ok_or_else(|| "chz_order_journal_empty".into())
    }

    pub(super) async fn refresh(
        &self,
        journal: &Journal,
        connection: &Connection,
        candidate: Option<Uuid>,
    ) -> Result<Order, Error> {
        let _operation = journal.acquire()?;
        let mut ledger = journal.open().await?;
        let mut order = self.order().await?;
        if let Some(result) = self.replay(&mut ledger, &order.epoch).await? {
            if candidate.is_none() {
                return Ok(result);
            }
            order = result;
        }
        if order.order_id.is_some() && candidate.is_some_and(|id| order.order_id != Some(id)) {
            return Err("chz_order_remote_mismatch".into());
        }
        let order_id = order
            .order_id
            .or(candidate)
            .filter(|id| !id.is_nil())
            .ok_or("chz_order_id_required")?;
        let suz = self.connect(connection, &order).await?;
        let buffer = suz.status(&order, order_id).await?;
        if order.order_id.is_none() {
            let production_order_id = buffer
                .production_order_id
                .as_deref()
                .and_then(|value| value.parse::<Uuid>().ok())
                .filter(|id| *id == order.id)
                .ok_or("chz_order_remote_mismatch")?;
            let attempt_id = order.attempt_id.ok_or("chz_order_not_sendable")?;
            order = self
                .event(&Event::LinkOrder {
                    epoch: order.epoch,
                    attempt_id,
                    order_id,
                    production_order_id,
                })
                .await?
                .order;
        }
        self.record_status(&order, order_id, buffer).await
    }

    async fn record_status(
        &self,
        order: &Order,
        order_id: Uuid,
        buffer: Buffer,
    ) -> Result<Order, Error> {
        let buffer_status = match buffer.buffer_status.as_str() {
            "PENDING" => BufferStatus::Pending,
            "ACTIVE" => BufferStatus::Active,
            "EXHAUSTED" => BufferStatus::Exhausted,
            "REJECTED" => BufferStatus::Rejected,
            "CLOSED" => BufferStatus::Closed,
            _ => return Err("chz_invalid_response".into()),
        };
        let expires_at = buffer
            .expired_date
            .and_then(|date| date.millis())
            .and_then(|millis| {
                OffsetDateTime::from_unix_timestamp_nanos(i128::from(millis) * 1_000_000).ok()
            })
            .and_then(|when| when.format(&Rfc3339).ok());
        let rejection_reason = buffer
            .rejection_reason
            .filter(|_| matches!(buffer_status, BufferStatus::Rejected))
            .map(|message| {
                message
                    .chars()
                    .filter(|ch| !ch.is_control())
                    .take(500)
                    .collect::<String>()
            })
            .filter(|message| !message.is_empty());
        Ok(self
            .event(&Event::RecordStatus {
                epoch: order.epoch.clone(),
                order_id,
                buffer_status: Some(buffer_status),
                available_count: u32::try_from(buffer.available_codes).ok(),
                expires_at,
                report_due_at: None,
                rejection_reason,
            })
            .await?
            .order)
    }

    pub(super) async fn receive(
        &self,
        journal: &Journal,
        connection: &Connection,
        recovery_only: bool,
    ) -> Result<Order, Error> {
        let _operation = journal.acquire()?;
        let mut ledger = journal.open().await?;
        let mut order = self.order().await?;
        if let Some(result) = self.replay(&mut ledger, &order.epoch).await? {
            if recovery_only {
                return Ok(result);
            }
            order = result;
        }
        let recovering = order.receive_needs_reconciliation || order.receive_attempt_id.is_some();
        if !recovering && (recovery_only || matches!(order.status, OrderStatus::Complete)) {
            return Ok(order);
        }
        let order_id = order.order_id.ok_or("chz_order_id_required")?;
        let suz = self.connect(connection, &order).await?;
        if recovering {
            return self.recover_receive(&suz, order, order_id).await;
        }

        let buffer = suz.status(&order, order_id).await?;
        let total_passed = u32::try_from(buffer.total_passed).ok();
        let order = self.record_status(&order, order_id, buffer).await?;
        if order.receive_needs_reconciliation || order.receive_attempt_id.is_some() {
            return self.recover_receive(&suz, order, order_id).await;
        }
        if !matches!(order.buffer_status, Some(BufferStatus::Active)) {
            return Err("chz_order_not_ready".into());
        }
        if total_passed != Some(order.received_count) {
            return Err("chz_order_receive_unknown".into());
        }
        let quantity = order
            .available_count
            .unwrap_or(0)
            .min(order.quantity.saturating_sub(order.received_count))
            .min(MAX_BLOCK_CODES);
        if quantity == 0 {
            return Err("chz_order_not_ready".into());
        }

        let attempt_id = Uuid::new_v4();
        let epoch = &order.epoch;
        let mut pending = Pending {
            epoch: epoch.clone(),
            attempt_id,
            outcome: Outcome::NoBlock { order_id },
        };
        ledger.write(self.id, &pending).await?;
        let claimed = match self
            .event(&Event::BeginReceive {
                epoch: epoch.clone(),
                order_id,
                attempt_id,
                quantity,
            })
            .await
        {
            Ok(claimed) => claimed,
            Err(error) => {
                let _ = self.replay(&mut ledger, epoch).await;
                return Err(error);
            }
        };
        if !claimed.receive_allowed {
            ledger.clear(self.id).await?;
            return Err("chz_order_receive_unknown".into());
        }

        pending.outcome = Outcome::ReceiveUncertain;
        ledger.write(self.id, &pending).await?;
        match suz
            .client
            .issue(&suz.session, order_id, &order.gtin, quantity)
            .await
        {
            Ok(codes) => {
                let result = self
                    .save_block(&order, order_id, attempt_id, codes, None)
                    .await;
                if result.is_ok() {
                    let _ = ledger.clear(self.id).await;
                }
                result
            }
            Err(IssueError::Refused(code)) => {
                pending.outcome = Outcome::NoBlock { order_id };
                ledger.write(self.id, &pending).await?;
                self.replay(&mut ledger, epoch).await?;
                Err(code.into())
            }
            Err(IssueError::Unknown) => {
                let _ = ledger.clear(self.id).await;
                self.recover_receive(&suz, claimed.order, order_id).await
            }
        }
    }

    async fn save_block(
        &self,
        order: &Order,
        order_id: Uuid,
        attempt_id: Uuid,
        codes: Codes,
        received_at: Option<String>,
    ) -> Result<Order, Error> {
        let save = Event::SaveBlock {
            epoch: order.epoch.clone(),
            order_id,
            attempt_id,
            block_id: codes.block_id,
            codes: codes.codes,
            received_at,
        };
        match self.event(&save).await {
            Ok(result) => Ok(result.order),
            Err(_) => self
                .event(&save)
                .await
                .map(|result| result.order)
                .map_err(|_| "chz_order_receive_unknown".into()),
        }
    }

    async fn recover_receive(
        &self,
        suz: &Suz,
        mut order: Order,
        order_id: Uuid,
    ) -> Result<Order, Error> {
        if order.receive_needs_reconciliation && order.receive_attempt_id.is_none() {
            order = self
                .event(&Event::BeginReceive {
                    epoch: order.epoch.clone(),
                    order_id,
                    attempt_id: Uuid::new_v4(),
                    quantity: 0,
                })
                .await?
                .order;
        }
        let attempt_id = order
            .receive_attempt_id
            .ok_or("chz_order_receive_unknown")?;
        let received_before = order.received_count;

        // If a side-effecting GET's reply got lost, asking for more codes
        // could allocate a second block. Only recover already allocated ones.
        let blocks = suz
            .client
            .blocks(&suz.session, order_id, &order.gtin)
            .await
            .map_err(|_| "chz_order_receive_unknown")?;
        let passed = suz
            .status(&order, order_id)
            .await
            .ok()
            .and_then(|buffer| u32::try_from(buffer.total_passed).ok())
            .ok_or("chz_order_receive_unknown")?;
        let missing = missing_blocks(
            &blocks,
            &order.block_ids,
            order.received_count,
            order.quantity,
            passed,
        )?;
        if !order.receive_needs_reconciliation
            && (missing.len() != 1 || missing[0].quantity > order.receive_quantity.unwrap_or(0))
        {
            return Err("chz_order_receive_unknown".into());
        }

        let missing_count = missing.iter().map(|block| block.quantity).sum::<u32>();
        for block in missing {
            let codes = suz
                .client
                .repeat(&suz.session, block)
                .await
                .map_err(|_| "chz_order_receive_unknown")?;
            let received_at = block
                .block_date_time
                .filter(|seconds| *seconds > 0)
                .and_then(|seconds| OffsetDateTime::from_unix_timestamp(seconds).ok())
                .filter(|when| *when <= OffsetDateTime::now_utc())
                .and_then(|when| when.format(&Rfc3339).ok());
            order = self
                .save_block(&order, order_id, attempt_id, codes, received_at)
                .await?;
        }
        if order.received_count < received_before + missing_count {
            return Err("chz_order_receive_unknown".into());
        }
        if order.receive_needs_reconciliation {
            let block_ids = blocks.into_iter().map(|block| block.block_id).collect();
            order = self
                .event(&Event::ConfirmReceive {
                    epoch: order.epoch.clone(),
                    order_id,
                    attempt_id,
                    block_ids,
                })
                .await?
                .order;
        }
        Ok(order)
    }
}
