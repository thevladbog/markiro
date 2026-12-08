use std::{path::PathBuf, time::Duration};

use markiro_proto::chz_orders::Event;
use serde::{Deserialize, Serialize};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqliteSynchronous},
    Connection, SqliteConnection,
};
use tokio::sync::{Mutex, MutexGuard};
use uuid::Uuid;

use super::Error;

const STORAGE: &str = "chz_order_journal_storage";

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

    pub(super) fn acquire(&self) -> Result<MutexGuard<'_, ()>, Error> {
        self.operation
            .try_lock()
            .map_err(|_| "chz_order_busy".into())
    }

    pub(super) async fn open(&self) -> Result<Ledger, Error> {
        let options = SqliteConnectOptions::new()
            .filename(&self.path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Delete)
            .synchronous(SqliteSynchronous::Extra)
            .busy_timeout(Duration::from_secs(5));
        let mut connection = SqliteConnection::connect_with(&options)
            .await
            .map_err(|_| STORAGE)?;
        sqlx::query("CREATE TABLE IF NOT EXISTS chz_recovery (order_id TEXT PRIMARY KEY NOT NULL, state TEXT NOT NULL)")
            .execute(&mut connection).await.map_err(|_| STORAGE)?;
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
    NoBlock { order_id: Uuid },
    Rejected { reason: String },
    Uncertain,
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
            Outcome::Rejected { reason } => Some(Event::SendRejected {
                epoch,
                attempt_id,
                rejection_reason: Some(reason.clone()),
            }),
            Outcome::Uncertain => None,
        }
    }
}

pub(super) struct Ledger(SqliteConnection);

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

        pending.outcome = Outcome::Uncertain;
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

    #[test]
    fn restricts_the_recovery_plan_to_one_native_caller() {
        let journal = Journal::new(PathBuf::from("unused"));
        let _operation = journal.acquire().ok().unwrap();
        assert!(journal.acquire().is_err());
    }
}
