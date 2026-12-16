use std::{path::PathBuf, time::Duration};

use crate::device::DeviceStatus;
use markiro_proto::chz_orders::{printing::PrintResult, Event};
use serde::{Deserialize, Serialize};
use sqlx::{
    migrate::Migrator,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqliteSynchronous},
    Connection, SqliteConnection,
};
use tokio::sync::{Mutex, MutexGuard};
use uuid::Uuid;

use super::Error;

const STORAGE: &str = "chz_order_journal_storage";
static MIGRATOR: Migrator = sqlx::migrate!("./migrations/chz-order-recovery");

pub(crate) struct Journal {
    path: PathBuf,
    // This office is a single-instance app. Hold this guard through the
    // grant, provider request and receipt, so another tab cannot replay a
    // cancellation while its original caller may still use the grant.
    operation: Mutex<()>,
}

impl Journal {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self {
            path,
            operation: Mutex::new(()),
        }
    }

    pub(crate) fn acquire(&self) -> Result<MutexGuard<'_, ()>, Error> {
        self.operation
            .try_lock()
            .map_err(|_| "chz_order_busy".into())
    }

    pub(crate) async fn open(&self) -> Result<Ledger, Error> {
        let options = SqliteConnectOptions::new()
            .filename(&self.path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Delete)
            .synchronous(SqliteSynchronous::Extra)
            .busy_timeout(Duration::from_secs(5));
        let mut connection = SqliteConnection::connect_with(&options)
            .await
            .map_err(|_| STORAGE)?;
        // Tauri commands require a Send future. The journal already owns
        // this connection, so the migrator does not need to acquire it.
        MIGRATOR
            .run_direct(None, &mut connection, false)
            .await
            .map_err(|_| STORAGE)?;
        Ok(Ledger(connection))
    }
}

#[derive(Deserialize, Serialize)]
pub(super) struct Pending {
    pub epoch: String,
    pub attempt_id: Uuid,
    pub outcome: Outcome,
}

#[derive(Deserialize, Serialize)]
pub(super) enum Outcome {
    NoSend,
    NoBlock {
        order_id: Uuid,
    },
    Accepted {
        order_id: Uuid,
    },
    Rejected {
        reason: String,
    },
    SendUncertain,
    #[serde(alias = "Uncertain")]
    ReceiveUncertain,
}

impl Pending {
    pub(super) fn event(&self) -> Option<Event> {
        let epoch = self.epoch.clone();
        let attempt_id = self.attempt_id;
        match &self.outcome {
            Outcome::NoSend => Some(Event::AbortSend { epoch, attempt_id }),
            Outcome::NoBlock { order_id } => Some(Event::ReleaseReceive {
                epoch,
                attempt_id,
                order_id: *order_id,
            }),
            Outcome::Accepted { order_id } => Some(Event::SendAccepted {
                epoch,
                attempt_id,
                order_id: *order_id,
            }),
            Outcome::Rejected { reason } => Some(Event::SendRejected {
                epoch,
                attempt_id,
                rejection_reason: Some(reason.clone()),
            }),
            Outcome::SendUncertain => Some(Event::SendUnknown { epoch, attempt_id }),
            Outcome::ReceiveUncertain => None,
        }
    }
}

pub(crate) struct Ledger(SqliteConnection);

#[cfg(any(test, windows))]
#[derive(Deserialize, Serialize)]
pub(crate) struct DirectReceipt {
    pub source_epoch: String,
    pub update: markiro_proto::chz_direct::Update,
}

#[cfg(any(test, windows))]
impl Ledger {
    pub(crate) async fn read_direct(&mut self, id: Uuid) -> Result<Option<DirectReceipt>, Error> {
        let row: Option<String> =
            sqlx::query_scalar("SELECT state FROM chz_direct_receipts WHERE attempt_id=?")
                .bind(id.to_string())
                .fetch_optional(&mut self.0)
                .await
                .map_err(|_| STORAGE)?;
        row.map(|state| serde_json::from_str(&state).map_err(|_| STORAGE.into()))
            .transpose()
    }

    pub(crate) async fn write_direct(
        &mut self,
        id: Uuid,
        receipt: &DirectReceipt,
    ) -> Result<(), Error> {
        let state = serde_json::to_string(receipt).map_err(|_| STORAGE)?;
        sqlx::query(
            "INSERT INTO chz_direct_receipts (attempt_id,state) VALUES (?,?)
            ON CONFLICT(attempt_id) DO UPDATE SET state=excluded.state",
        )
        .bind(id.to_string())
        .bind(state)
        .execute(&mut self.0)
        .await
        .map_err(|_| STORAGE)?;
        Ok(())
    }

    pub(crate) async fn clear_direct(&mut self, id: Uuid) -> Result<(), Error> {
        sqlx::query("DELETE FROM chz_direct_receipts WHERE attempt_id=?")
            .bind(id.to_string())
            .execute(&mut self.0)
            .await
            .map_err(|_| STORAGE)?;
        Ok(())
    }
}

impl Ledger {
    pub(super) async fn get(&mut self, id: Uuid) -> Result<Option<Pending>, Error> {
        let row: Option<String> =
            sqlx::query_scalar("SELECT state FROM chz_recovery WHERE order_id=?")
                .bind(id.to_string())
                .fetch_optional(&mut self.0)
                .await
                .map_err(|_| STORAGE)?;
        row.map(|state| serde_json::from_str(&state).map_err(|_| STORAGE.into()))
            .transpose()
    }

    pub(super) async fn write(&mut self, id: Uuid, pending: &Pending) -> Result<(), Error> {
        let state = serde_json::to_string(pending).map_err(|_| STORAGE)?;
        sqlx::query(
            "INSERT INTO chz_recovery (order_id,state) VALUES (?,?) ON CONFLICT(order_id) DO UPDATE SET state=excluded.state",
        )
        .bind(id.to_string())
        .bind(state)
        .execute(&mut self.0)
        .await
        .map_err(|_| STORAGE)?;
        Ok(())
    }

    pub(super) async fn clear(&mut self, id: Uuid) -> Result<(), Error> {
        sqlx::query("DELETE FROM chz_recovery WHERE order_id=?")
            .bind(id.to_string())
            .execute(&mut self.0)
            .await
            .map_err(|_| STORAGE)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn remembers_unsent_grants_and_confirmed_refusals_across_restart() {
        let dir = tempfile::tempdir().unwrap();
        let journal = Journal::new(dir.path().join("chz-order-recovery.sqlite"));
        let order = Uuid::new_v4();
        let attempt = Uuid::new_v4();
        let mut pending = Pending {
            epoch: "-/-".into(),
            attempt_id: attempt,
            outcome: Outcome::NoSend,
        };
        let mut ledger = journal.open().await.ok().unwrap();
        assert!(ledger.write(order, &pending).await.is_ok());
        drop(ledger);
        let mut ledger = journal.open().await.ok().unwrap();
        assert!(matches!(
            ledger.get(order).await.ok().flatten().and_then(|pending| pending.event()),
            Some(Event::AbortSend { attempt_id, .. }) if attempt_id == attempt
        ));

        pending.outcome = Outcome::ReceiveUncertain;
        assert!(ledger.write(order, &pending).await.is_ok());
        drop(ledger);
        let mut ledger = journal.open().await.ok().unwrap();
        assert!(ledger
            .get(order)
            .await
            .ok()
            .flatten()
            .unwrap()
            .event()
            .is_none());

        pending.outcome = Outcome::Rejected {
            reason: "chz_order_rejected".into(),
        };
        assert!(ledger.write(order, &pending).await.is_ok());
        drop(ledger);
        let mut ledger = journal.open().await.ok().unwrap();
        assert!(matches!(
            ledger.get(order).await.ok().flatten().and_then(|pending| pending.event()),
            Some(Event::SendRejected { attempt_id, rejection_reason: Some(reason), .. })
                if attempt_id == attempt && reason == "chz_order_rejected"
        ));
        assert!(ledger.clear(order).await.is_ok());
        assert!(matches!(ledger.get(order).await, Ok(None)));
    }

    #[tokio::test]
    async fn direct_receipt_survives_reopen_until_the_host_acknowledges_it() {
        use markiro_proto::chz_direct::Update;
        let dir = tempfile::tempdir().unwrap();
        let journal = Journal::new(dir.path().join("chz-order-recovery.sqlite"));
        let id = Uuid::new_v4();
        {
            let mut ledger = journal.open().await.ok().unwrap();
            assert!(ledger
                .write_direct(
                    id,
                    &DirectReceipt {
                        source_epoch: "dataset:restore".to_owned(),
                        update: Update::Submitted {
                            number: "CHZ_123".to_owned(),
                        },
                    },
                )
                .await
                .is_ok());
        }
        let mut ledger = journal.open().await.ok().unwrap();
        let receipt = ledger.read_direct(id).await.ok().flatten().unwrap();
        assert_eq!(receipt.source_epoch, "dataset:restore");
        assert!(matches!(receipt.update, Update::Submitted { number } if number == "CHZ_123"));
        assert!(ledger.clear_direct(id).await.is_ok());
        assert!(matches!(ledger.read_direct(id).await, Ok(None)));
    }

    #[tokio::test]
    async fn replays_sent_and_uncertain_orders_after_reopening_the_journal() {
        let dir = tempfile::tempdir().unwrap();
        let journal = Journal::new(dir.path().join("chz-order-recovery.sqlite"));
        let accepted = Uuid::new_v4();
        let uncertain = Uuid::new_v4();
        let attempt = Uuid::new_v4();
        let remote = Uuid::new_v4();
        let mut ledger = journal.open().await.ok().unwrap();
        for (id, outcome) in [
            (
                accepted,
                serde_json::json!({"Accepted": {"order_id": remote}}),
            ),
            (uncertain, serde_json::json!("SendUncertain")),
        ] {
            let state =
                serde_json::json!({"epoch": "-/-", "attempt_id": attempt, "outcome": outcome});
            sqlx::query("INSERT INTO chz_recovery (order_id,state) VALUES (?,?)")
                .bind(id.to_string())
                .bind(state.to_string())
                .execute(&mut ledger.0)
                .await
                .unwrap();
        }
        drop(ledger);

        let mut ledger = journal.open().await.ok().unwrap();
        assert!(matches!(
            ledger.get(accepted).await.ok().flatten().and_then(|pending| pending.event()),
            Some(Event::SendAccepted { attempt_id, order_id, .. }) if attempt_id == attempt && order_id == remote
        ));
        assert!(matches!(
            ledger.get(uncertain).await.ok().flatten().and_then(|pending| pending.event()),
            Some(Event::SendUnknown { attempt_id, .. }) if attempt_id == attempt
        ));
    }

    #[tokio::test]
    async fn migrates_a_journal_that_already_contains_pending_records() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chz-order-recovery.sqlite");
        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        sqlx::raw_sql(include_str!(
            "../../migrations/chz-order-recovery/0001_chz_recovery.sql"
        ))
        .execute(&mut connection)
        .await
        .unwrap();
        let remote = Uuid::new_v4();
        let mut legacy = Ledger(connection);
        let pending = Pending {
            epoch: "-/-".into(),
            attempt_id: Uuid::new_v4(),
            outcome: Outcome::NoSend,
        };
        assert!(legacy.write(remote, &pending).await.is_ok());
        drop(legacy);

        let journal = Journal::new(path);
        let open = tokio::spawn(async move { journal.open().await });
        let mut ledger = open.await.unwrap().ok().unwrap();
        let version: i64 = sqlx::query_scalar("SELECT version FROM _sqlx_migrations WHERE success")
            .fetch_one(&mut ledger.0)
            .await
            .unwrap();
        assert_eq!(version, 1);
        assert!(matches!(
            ledger.get(remote).await.ok().flatten().and_then(|pending| pending.event()),
            Some(Event::AbortSend { attempt_id, .. }) if attempt_id == pending.attempt_id
        ));
    }

    #[test]
    fn restricts_the_recovery_plan_to_one_native_caller() {
        let journal = Journal::new(PathBuf::from("unused"));
        let _operation = journal.acquire().ok().unwrap();
        assert!(journal.acquire().is_err());
    }
}

/// Only the delivery outcome survives a restart. No tokens, queue names,
/// rendered bytes or codes enter the receipt.
#[derive(Clone, Deserialize, Serialize)]
pub(super) struct PrintReceipt {
    pub job: Uuid,
    pub epoch: String,
    pub state: PrintResult,
    pub spooler_id: Option<u32>,
}

impl Ledger {
    pub(super) async fn save_print(
        &mut self,
        scope: &DeviceStatus,
        order: Uuid,
        receipt: &PrintReceipt,
    ) -> Result<(), Error> {
        sqlx::query(
            "INSERT INTO chz_print_receipts (host_id,device_id,order_id,job_id,epoch,receipt)
             VALUES (?,?,?,?,?,?)
             ON CONFLICT(host_id,device_id,order_id,job_id,epoch) DO UPDATE SET receipt=excluded.receipt",
        )
        .bind(&scope.host_id)
        .bind(&scope.device_id)
        .bind(order.to_string())
        .bind(receipt.job.to_string())
        .bind(&receipt.epoch)
        .bind(serde_json::to_string(receipt).map_err(|_| STORAGE)?)
        .execute(&mut self.0)
        .await
        .map_err(|_| STORAGE)?;
        Ok(())
    }

    pub(super) async fn pending_prints(
        &mut self,
        scope: &DeviceStatus,
        order: Uuid,
        epoch: &str,
    ) -> Result<Vec<PrintReceipt>, Error> {
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT receipt FROM chz_print_receipts
             WHERE host_id=? AND device_id=? AND order_id=? AND epoch=?
             ORDER BY job_id LIMIT 20",
        )
        .bind(&scope.host_id)
        .bind(&scope.device_id)
        .bind(order.to_string())
        .bind(epoch)
        .fetch_all(&mut self.0)
        .await
        .map_err(|_| STORAGE)?;
        rows.iter()
            .map(|wire| serde_json::from_str(wire).map_err(|_| STORAGE.into()))
            .collect()
    }

    /// The replay may have read the initial receipt before a late spooler
    /// result replaced it. Clear the acknowledged payload only.
    pub(super) async fn clear_print(
        &mut self,
        scope: &DeviceStatus,
        order: Uuid,
        receipt: &PrintReceipt,
    ) -> Result<(), Error> {
        sqlx::query(
            "DELETE FROM chz_print_receipts
             WHERE host_id=? AND device_id=? AND order_id=? AND job_id=? AND epoch=? AND receipt=?",
        )
        .bind(&scope.host_id)
        .bind(&scope.device_id)
        .bind(order.to_string())
        .bind(receipt.job.to_string())
        .bind(&receipt.epoch)
        .bind(serde_json::to_string(receipt).map_err(|_| STORAGE)?)
        .execute(&mut self.0)
        .await
        .map_err(|_| STORAGE)?;
        Ok(())
    }
}

#[cfg(test)]
mod print_tests {
    use super::*;
    use markiro_proto::DeviceKind;

    #[tokio::test]
    async fn print_receipts_survive_restart_and_only_the_acknowledged_version_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let journal = Journal::new(dir.path().join("chz-order-recovery.sqlite"));
        let order = Uuid::new_v4();
        let scope = DeviceStatus {
            host_address: String::new(),
            fingerprint: String::new(),
            host_id: "host".into(),
            device_id: "device".into(),
            kind: DeviceKind::Station,
            line_id: None,
            device_name: None,
        };
        let saved = PrintReceipt {
            job: Uuid::new_v4(),
            epoch: "epoch".into(),
            state: PrintResult::Saved,
            spooler_id: None,
        };
        let mut ledger = journal.open().await.ok().unwrap();
        ledger.save_print(&scope, order, &saved).await.ok().unwrap();
        drop(ledger);
        let mut ledger = journal.open().await.ok().unwrap();
        assert!(ledger
            .pending_prints(&scope, order, "replaced")
            .await
            .ok()
            .unwrap()
            .is_empty());
        let pending = ledger
            .pending_prints(&scope, order, "epoch")
            .await
            .ok()
            .unwrap();
        assert!(
            matches!(pending.as_slice(), [receipt] if receipt.job == saved.job && matches!(receipt.state, PrintResult::Saved))
        );
        ledger
            .clear_print(&scope, order, &saved)
            .await
            .ok()
            .unwrap();

        let initial = PrintReceipt {
            state: PrintResult::Unknown,
            ..saved
        };
        let late = PrintReceipt {
            spooler_id: Some(12),
            ..initial.clone()
        };
        ledger
            .save_print(&scope, order, &initial)
            .await
            .ok()
            .unwrap();
        ledger.save_print(&scope, order, &late).await.ok().unwrap();
        ledger
            .clear_print(&scope, order, &initial)
            .await
            .ok()
            .unwrap();
        assert_eq!(
            ledger
                .pending_prints(&scope, order, "epoch")
                .await
                .ok()
                .unwrap()[0]
                .spooler_id,
            Some(12)
        );
        ledger.clear_print(&scope, order, &late).await.ok().unwrap();
        assert!(ledger
            .pending_prints(&scope, order, "epoch")
            .await
            .ok()
            .unwrap()
            .is_empty());
    }
}
