//! The driver printing commands (plan ДРВ) over [`super::driver`], ported
//! from the cloud station's `printer_windows_commands.rs` (#696). Each runs
//! on a thread for blocking work, never on the IPC thread, and answers within
//! `DRIVER_WAIT`: a driver that does not return is `delivery_unknown` for a
//! print (the call may still print) and `unavailable` for a question. The
//! webview's own limit (`PRINT_SEND_LIMIT_MS`, 20 s) is shorter, so the work
//! screen reads `timeout` first; the print runtime keeps the queue busy until
//! this command really answers.

use super::driver::{self, Failure, Observation, Outcome, Receipt};
use crate::local_db::DatasetState;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::{InvokeBody, Request};

const DRIVER_WAIT: Duration = Duration::from_secs(30);

async fn await_driver<T: Send + 'static>(
    mut task: tauri::async_runtime::JoinHandle<T>,
    limit: Duration,
) -> Result<T, ()> {
    match tokio::time::timeout(limit, &mut task).await {
        Ok(result) => result.map_err(|_| ()),
        Err(_) => {
            // Cancels a queued worker only: a running Win32 call can still print.
            task.abort();
            Err(())
        }
    }
}

/// The shell prints through Windows drivers: `true` exactly on Windows.
#[tauri::command]
pub fn supports_windows_printing() -> bool {
    cfg!(windows)
}

/// What a print that did not answer in time is: the call may still print, so
/// it is `delivery_unknown`, never `before_start`.
fn unknown_print() -> Outcome {
    Outcome::Failed {
        ok: false,
        error: Failure {
            code: "driver_failure",
            phase: "delivery_unknown",
            receipt: None,
            diagnostic: None,
        },
    }
}

/// Runs a print on a blocking thread for at most `limit`.
async fn print_within(limit: Duration, job: impl FnOnce() -> Outcome + Send + 'static) -> Outcome {
    await_driver(tauri::async_runtime::spawn_blocking(job), limit)
        .await
        .unwrap_or_else(|()| unknown_print())
}

/// Runs a question on a blocking thread for at most `limit`.
async fn observe_within(
    limit: Duration,
    job: impl FnOnce() -> Observation + Send + 'static,
) -> Observation {
    await_driver(tauri::async_runtime::spawn_blocking(job), limit)
        .await
        .unwrap_or(Observation::Unavailable)
}

/// Prints one `mono-raster-v1` page to the Windows queue `queue` as the
/// document `documentName` (`Markiro:<uuid>`). Always answers an [`Outcome`].
/// `paper` is absent for a label and `"a4"` for an A4 sheet (plan А4); any
/// other word is `invalid_artifact` before the queue is opened.
#[tauri::command]
pub async fn print_windows_raster(
    state: tauri::State<'_, crate::device::DeviceState>,
    queue: String,
    payload_base64: String,
    document_name: String,
    paper: Option<String>,
) -> Result<Outcome, String> {
    let dataset = active_dataset(&state)?;
    Ok(print_on_dataset(dataset, move || {
        driver::print(queue, payload_base64, document_name, paper)
    })
    .await)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PrintMetadata {
    queue: String,
    document_name: String,
    paper: Option<String>,
    raw: Option<driver::RawLabel>,
}

fn metadata(request: &Request<'_>) -> Option<PrintMetadata> {
    // The header is standard base64 of UTF-8 JSON, including non-ASCII
    // queue names. Limit it before decoding and reject ambiguous headers.
    let mut values = request.headers().get_all("x-markiro-print").iter();
    let header = values.next()?.as_bytes();
    if header.len() > 4096 || values.next().is_some() {
        return None;
    }
    serde_json::from_slice(&STANDARD.decode(header).ok()?).ok()
}

/// One binary mono-raster-v1 page. Tauri can replay a failed protocol
/// request via postMessage as a JSON array, even after losing a successful
/// answer. Never submit that array or claim it is safe to print again.
#[tauri::command]
pub async fn print_windows_raster_binary(
    state: tauri::State<'_, crate::device::DeviceState>,
    request: Request<'_>,
) -> Result<Outcome, String> {
    let dataset = active_dataset(&state)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Ok(unknown_print());
    };
    let Some(meta) =
        metadata(&request).filter(|_| !bytes.is_empty() && bytes.len() <= super::raster::MAX_BYTES)
    else {
        return Ok(refused("invalid_artifact"));
    };
    // Request borrows the IPC buffer. Copy only a bounded view for the
    // blocking worker, which can outlive the command's own timeout.
    let bytes = bytes.clone();
    if let Some(output) = meta.raw {
        if meta.paper.is_some() {
            return Ok(refused("invalid_artifact"));
        }
        let start_before = std::time::Instant::now() + DRIVER_WAIT;
        return Ok(print_within(DRIVER_WAIT, move || {
            driver::print_label_batch(
                &meta.queue,
                &meta.document_name,
                &[bytes],
                Some(output),
                start_before,
                || dataset.print_start().ok_or("driver_failure"),
            )
        })
        .await);
    }
    Ok(print_on_dataset(dataset, move || {
        driver::print_binary(meta.queue, bytes, meta.document_name, meta.paper)
    })
    .await)
}

fn refused(code: &'static str) -> Outcome {
    Outcome::Failed {
        ok: false,
        error: Failure::before(code),
    }
}

fn active_dataset(state: &crate::device::DeviceState) -> Result<Arc<DatasetState>, String> {
    let dataset = state.dataset();
    if dataset.is_frozen() {
        return Err("not_sent".to_owned());
    }
    Ok(dataset)
}

async fn print_on_dataset(
    dataset: Arc<DatasetState>,
    print: impl FnOnce() -> Outcome + Send + 'static,
) -> Outcome {
    print_within(DRIVER_WAIT, move || {
        if dataset.is_frozen() {
            return refused("not_sent");
        }
        print()
    })
    .await
}

/// The spooler's word on a receipt's job.
#[tauri::command]
pub async fn get_windows_print_job(receipt: Receipt) -> Observation {
    observe_within(DRIVER_WAIT, move || driver::observe(receipt)).await
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    #[test]
    fn office_label_metadata_allows_only_a_language_and_output_mode() {
        let parse = |raw| {
            serde_json::from_value::<super::PrintMetadata>(serde_json::json!({
                "queue":"Office", "documentName":"Markiro:7d1c2a8e-3b4f-4c5d-9e6f-0a1b2c3d4e5f",
                "raw":raw
            }))
        };
        assert!(parse(serde_json::json!({"language":"tspl","outputMode":"cutter"})).is_ok());
        for raw in [
            serde_json::json!({"language":"tspl"}),
            serde_json::json!({"language":"epl","outputMode":"normal"}),
            serde_json::json!({"language":"zpl","outputMode":"bad"}),
            serde_json::json!({"language":"zpl","outputMode":"normal","commands":"^XZ"}),
        ] {
            assert!(parse(raw).is_err());
        }
    }

    #[test]
    fn a_stalled_driver_releases_the_caller_without_claiming_the_worker_stopped() {
        tauri::async_runtime::block_on(async {
            let (release, blocked) = std::sync::mpsc::channel::<()>();
            let (done, finished) = std::sync::mpsc::channel::<()>();
            let (entered, started) = tokio::sync::oneshot::channel::<()>();
            let task = tauri::async_runtime::spawn_blocking(move || {
                let lease = crate::printer::QueueLease::acquire("Цех № 7").unwrap();
                entered.send(()).unwrap();
                blocked.recv().unwrap();
                drop(lease);
                done.send(()).unwrap();
            });
            started.await.unwrap();
            assert!(super::await_driver(task, Duration::from_millis(5))
                .await
                .is_err());
            assert!(crate::printer::QueueLease::acquire(" цЕх № 7 ").is_none());
            assert!(crate::printer::QueueLease::acquire("Цех № 8").is_some());
            release.send(()).unwrap();
            finished.recv_timeout(Duration::from_secs(1)).unwrap();
            assert!(crate::printer::QueueLease::acquire("Цех № 7").is_some());
        });
    }

    fn block_until(release: std::sync::mpsc::Receiver<()>) {
        let _ = release.recv();
    }

    #[test]
    fn a_print_that_does_not_answer_is_delivery_unknown_never_before_start() {
        tauri::async_runtime::block_on(async {
            let (release, blocked) = std::sync::mpsc::channel::<()>();
            let outcome = super::print_within(Duration::from_millis(5), move || {
                block_until(blocked);
                super::unknown_print()
            })
            .await;
            assert_eq!(
                serde_json::to_value(&outcome).unwrap(),
                serde_json::json!({
                    "ok": false,
                    "error": { "code": "driver_failure", "phase": "delivery_unknown" }
                })
            );
            let _ = release.send(());
        });
    }

    #[test]
    fn a_print_that_dies_is_delivery_unknown_too() {
        tauri::async_runtime::block_on(async {
            let outcome =
                super::print_within(Duration::from_secs(5), || panic!("the driver thread dies"))
                    .await;
            assert_eq!(
                serde_json::to_value(&outcome).unwrap()["error"]["phase"],
                "delivery_unknown"
            );
        });
    }

    #[test]
    fn a_print_that_answers_keeps_its_own_answer() {
        tauri::async_runtime::block_on(async {
            let refused = super::print_within(Duration::from_secs(5), || super::Outcome::Failed {
                ok: false,
                error: super::Failure {
                    code: "geometry_mismatch",
                    phase: "before_start",
                    receipt: None,
                    diagnostic: None,
                },
            })
            .await;
            assert_eq!(
                serde_json::to_value(&refused).unwrap(),
                serde_json::json!({
                    "ok": false,
                    "error": { "code": "geometry_mismatch", "phase": "before_start" }
                })
            );
        });
    }

    #[test]
    fn a_question_that_does_not_answer_or_dies_is_unavailable() {
        tauri::async_runtime::block_on(async {
            let (release, blocked) = std::sync::mpsc::channel::<()>();
            let stalled = super::observe_within(Duration::from_millis(5), move || {
                block_until(blocked);
                super::Observation::Absent
            })
            .await;
            assert_eq!(
                serde_json::to_value(&stalled).unwrap(),
                serde_json::json!({ "state": "unavailable" })
            );
            let _ = release.send(());
            let dead =
                super::observe_within(Duration::from_secs(5), || panic!("the driver thread dies"))
                    .await;
            assert_eq!(
                serde_json::to_value(&dead).unwrap(),
                serde_json::json!({ "state": "unavailable" })
            );
            let answered =
                super::observe_within(Duration::from_secs(5), || super::Observation::Absent).await;
            assert_eq!(
                serde_json::to_value(&answered).unwrap(),
                serde_json::json!({ "state": "absent" })
            );
        });
    }

    #[test]
    fn the_command_waits_longer_than_the_webview_does() {
        // `PRINT_SEND_LIMIT_MS` is 20 s in the webview: it must read `timeout` first.
        assert!(super::DRIVER_WAIT > Duration::from_millis(20_000));
    }
}
