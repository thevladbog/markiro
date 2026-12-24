use base64::{engine::general_purpose::STANDARD, Engine};
use markiro_proto::chz_orders::printing::{PrintEvent, PrintResult, TransitionResult};
use serde_json::Value;
use std::io::Write;
use tauri::Manager;

use crate::{
    device::DeviceStatus,
    office_files,
    printer::{
        driver::{self, Outcome},
        raster::{self, Raster},
    },
};

use super::{journal::PrintReceipt, *};

const LIMIT: usize = 500;
const BASE64_LIMIT: usize = 32 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PrintRequest {
    id: Uuid,
    epoch: String,
    first: u32,
    template: String,
    queue: Option<String>,
    raw: Option<driver::RawLabel>,
    expected_confirmed_count: Option<u32>,
    pages: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RangeHistory {
    range_confirmed_count: u32,
}

fn check_range_history(
    expected: Option<u32>,
    history: Result<RangeHistory, Error>,
) -> Result<(), &'static str> {
    let history = history.map_err(|_| "chz_print_history_unavailable")?;
    if expected != Some(history.range_confirmed_count) {
        return Err("chz_print_history_changed");
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PrintReply {
    state: PrintResult,
    error: Option<&'static str>,
    saved_folder: Option<SavedFolder>,
}

#[tauri::command]
pub(crate) async fn chz_order_printer_dpi(queue: String) -> Result<i32, Error> {
    tokio::time::timeout(
        std::time::Duration::from_secs(8),
        tauri::async_runtime::spawn_blocking(move || driver::label_dpi(&queue)),
    )
    .await
    .ok()
    .and_then(|result| result.ok())
    .flatten()
    .ok_or_else(|| "chz_print_dpi".into())
}

#[tauri::command]
pub(crate) async fn chz_order_check_print_label(
    queue: String,
    payload: String,
) -> Result<(), Error> {
    tokio::time::timeout(
        std::time::Duration::from_secs(8),
        tauri::async_runtime::spawn_blocking(move || driver::check_label_page(&queue, &payload)),
    )
    .await
    .map_err(|_| "driver_failure")?
    .map_err(|_| "driver_failure")?
    .map_err(Into::into)
}

fn scope(state: &DeviceState) -> Result<DeviceStatus, Error> {
    state
        .status()
        .map_err(|error| error.code())?
        .ok_or_else(|| "not_paired".into())
}

async fn send_receipt(
    state: &DeviceState,
    token: &str,
    order: Uuid,
    receipt: &PrintReceipt,
) -> Result<(), Error> {
    let finish = serde_json::to_value(PrintEvent::Finish {
        id: receipt.job,
        epoch: receipt.epoch.clone(),
        state: receipt.state,
        spooler_id: receipt.spooler_id,
    })
    .map_err(|_| "invalid_response")?;
    let route = format!("{ORDER_ROUTE}/{order}/print");
    request::<Value>(state, token, "POST", &route, Some(&finish)).await?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn chz_order_recover_print(
    state: tauri::State<'_, DeviceState>,
    journal: tauri::State<'_, Journal>,
    office_token: String,
    order_id: Uuid,
    epoch: String,
) -> Result<(), Error> {
    let scope = scope(&state)?;
    let mut ledger = journal.open().await?;
    for receipt in ledger.pending_prints(&scope, order_id, &epoch).await? {
        send_receipt(&state, &office_token, order_id, &receipt).await?;
        ledger.clear_print(&scope, order_id, &receipt).await?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn chz_order_print<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: tauri::State<'_, DeviceState>,
    files: tauri::State<'_, OfficeFilesState>,
    journal: tauri::State<'_, Journal>,
    office_token: String,
    order_id: Uuid,
    input: PrintRequest,
) -> Result<PrintReply, Error> {
    if input.queue.is_some() && !cfg!(windows) {
        return Err("windows_required".into());
    }
    let quantity = input.pages.len();
    let dimensions = match input.template.as_str() {
        "product_v1" => (58., 40.),
        "code_v1" => (30., 20.),
        "square20_v1" | "round20_v1" => (20., 20.),
        _ => return Err("chz_print_artifact".into()),
    };
    if input.id.is_nil()
        || (input.raw.is_some() && input.queue.is_none())
        || !(1..=LIMIT).contains(&quantity)
        || input.first == 0
        || input.pages.iter().map(String::len).sum::<usize>() > BASE64_LIMIT
    {
        return Err("chz_print_artifact".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        input
            .pages
            .into_iter()
            .map(|page| {
                let bytes = STANDARD.decode(page).map_err(|_| "chz_print_artifact")?;
                let label = raster::decode(&bytes).map_err(|_| "chz_print_artifact")?;
                if (label.width_mm, label.height_mm) != dimensions || label.bounds == [0; 4] {
                    return Err("chz_print_artifact");
                }
                Ok(bytes)
            })
            .collect::<Result<Vec<_>, &'static str>>()
    })
    .await
    .map_err(|_| "chz_print_artifact")??;
    let scope = scope(&state)?;
    let mut ledger = journal.open().await?;
    let route = format!("{ORDER_ROUTE}/{order_id}/print");
    let begin = serde_json::to_value(PrintEvent::Begin {
        id: input.id,
        epoch: input.epoch.clone(),
        first: input.first,
        quantity: quantity as u32,
        template: input.template,
        queue: input.queue.clone(),
    })
    .map_err(|_| "invalid_response")?;
    let start_before = std::time::Instant::now() + std::time::Duration::from_secs(45);
    let grant: TransitionResult =
        request(&state, &office_token, "POST", &route, Some(&begin)).await?;
    if !grant.allowed {
        return Err("chz_print_pending".into());
    }

    // The host now holds the range against competing print jobs. Recheck
    // first confirmations after the grant, including on older hosts. A
    // failed check must still finish the job without touching the spooler.
    let history_check = if input.queue.is_some() {
        let path = format!("{route}?first={}&quantity={quantity}", input.first);
        check_range_history(
            input.expected_confirmed_count,
            request(&state, &office_token, "GET", &path, None).await,
        )
    } else {
        Ok(())
    };
    let mut late = None;
    let (result, spooler_id, error, saved_folder) = match (input.queue, history_check) {
        (_, Err(code)) => (PrintResult::Failed, None, Some(code), None),
        (Some(queue), Ok(())) => {
            let name = format!("Markiro:{}", input.id);
            let dataset = state.dataset();
            let mut printing = tauri::async_runtime::spawn_blocking(move || {
                driver::print_label_batch(&queue, &name, &bytes, input.raw, start_before, || {
                    dataset.print_start().ok_or("chz_print_pending")
                })
            });
            match tokio::time::timeout(std::time::Duration::from_secs(45), &mut printing).await {
                Ok(Ok(Outcome::Success { receipt, .. })) => {
                    (PrintResult::Queued, Some(receipt.job_id), None, None)
                }
                Ok(Ok(Outcome::Failed { error, .. })) if error.phase == "before_start" => {
                    (PrintResult::Failed, None, Some(error.code), None)
                }
                Ok(Ok(Outcome::Failed { error, .. })) => (
                    PrintResult::Unknown,
                    error.receipt.map(|receipt| receipt.job_id),
                    Some("chz_print_unknown"),
                    None,
                ),
                Ok(Err(_)) => (PrintResult::Unknown, None, Some("chz_print_unknown"), None),
                Err(_) => {
                    late = Some(printing);
                    (PrintResult::Unknown, None, Some("chz_print_unknown"), None)
                }
            }
        }
        (None, Ok(())) => {
            let first = input.first;
            let end = u64::from(first) + quantity as u64 - 1;
            let job = input.id;
            let files = files.inner().clone();
            let dataset = state.dataset();
            let outcome = tauri::async_runtime::spawn_blocking(move || {
                let pdf = to_pdf(&bytes).map_err(|_| "chz_print_artifact")?;
                if dataset.is_frozen() {
                    return Err("chz_print_pending");
                }
                office_files::save_label_pdf(&files, order_id, job, first, end, pdf)
                    .map_err(|_| "chz_print_pdf_failed")
            })
            .await;
            match outcome {
                Ok(Ok(folder)) => (PrintResult::Saved, None, None, Some(folder)),
                Ok(Err(code)) => (PrintResult::Failed, None, Some(code), None),
                Err(_) => (
                    PrintResult::Failed,
                    None,
                    Some("chz_print_pdf_failed"),
                    None,
                ),
            }
        }
    };
    let receipt = PrintReceipt {
        job: input.id,
        epoch: input.epoch,
        state: result,
        spooler_id,
    };
    // Persist before sending. The office replays only the outcome, never the output.
    let stored = ledger.save_print(&scope, order_id, &receipt).await.is_ok();
    let recorded = send_receipt(&state, &office_token, order_id, &receipt)
        .await
        .is_ok()
        || send_receipt(&state, &office_token, order_id, &receipt)
            .await
            .is_ok();
    if recorded && stored {
        let _ = ledger.clear_print(&scope, order_id, &receipt).await;
    }
    if let Some(late) = late {
        tauri::async_runtime::spawn(async move {
            let Ok(outcome) = late.await else { return };
            let spooler_id = match outcome {
                Outcome::Success { receipt, .. } => Some(receipt.job_id),
                Outcome::Failed { error, .. } => error.receipt.map(|receipt| receipt.job_id),
            };
            let Some(spooler_id) = spooler_id else { return };
            let late_receipt = PrintReceipt {
                spooler_id: Some(spooler_id),
                ..receipt
            };
            let journal = app.state::<Journal>();
            let state = app.state::<DeviceState>();
            let Ok(mut ledger) = journal.open().await else {
                return;
            };
            if ledger
                .save_print(&scope, order_id, &late_receipt)
                .await
                .is_ok()
                && send_receipt(&state, &office_token, order_id, &late_receipt)
                    .await
                    .is_ok()
            {
                let _ = ledger.clear_print(&scope, order_id, &late_receipt).await;
            }
        });
    }
    Ok(PrintReply {
        state: result,
        error: if recorded {
            error
        } else {
            Some("chz_print_unrecorded")
        },
        saved_folder,
    })
}

fn to_pdf(bytes: &[Vec<u8>]) -> Result<Vec<u8>, ()> {
    let mut output = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec();
    let mut offsets = vec![0];
    let begin = |out: &mut Vec<u8>, offsets: &mut Vec<usize>| -> Result<(), ()> {
        offsets.push(out.len());
        writeln!(out, "{} 0 obj", offsets.len() - 1).map_err(|_| ())
    };
    begin(&mut output, &mut offsets)?;
    output.extend_from_slice(b"<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    begin(&mut output, &mut offsets)?;
    write!(output, "<< /Type /Pages /Count {} /Kids [", bytes.len()).map_err(|_| ())?;
    for index in 0..bytes.len() {
        write!(output, " {} 0 R", 3 + index * 3).map_err(|_| ())?;
    }
    output.extend_from_slice(b" ] >>\nendobj\n");

    for (index, bytes) in bytes.iter().enumerate() {
        let Raster {
            width_mm,
            height_mm,
            width,
            height,
            pixels,
            ..
        } = raster::decode(bytes)?;
        let (w, h) = (width_mm * 72. / 25.4, height_mm * 72. / 25.4);
        let page = 3 + index * 3;
        let content = page + 1;
        let image = page + 2;
        begin(&mut output, &mut offsets)?;
        writeln!(output, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w:.6} {h:.6}] /Resources << /XObject << /Label {image} 0 R >> >> /Contents {content} 0 R >>\nendobj").map_err(|_| ())?;
        let commands = format!("q {w:.6} 0 0 {h:.6} 0 0 cm /Label Do Q\n");
        begin(&mut output, &mut offsets)?;
        writeln!(
            output,
            "<< /Length {} >>\nstream\n{commands}endstream\nendobj",
            commands.len()
        )
        .map_err(|_| ())?;
        begin(&mut output, &mut offsets)?;
        writeln!(output, "<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceGray /BitsPerComponent 1 /Decode [1 0] /Interpolate false /Length {} >>\nstream", pixels.len()).map_err(|_| ())?;
        output.extend_from_slice(pixels);
        output.extend_from_slice(b"\nendstream\nendobj\n");
    }
    let xref = output.len();
    writeln!(output, "xref\n0 {}\n0000000000 65535 f ", offsets.len()).map_err(|_| ())?;
    for offset in &offsets[1..] {
        writeln!(output, "{offset:010} 00000 n ").map_err(|_| ())?;
    }
    writeln!(
        output,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF",
        offsets.len()
    )
    .map_err(|_| ())?;
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::printer::sheet::blank_page_bytes;

    #[test]
    fn office_label_options_apply_to_a_whole_job_without_replacing_the_rasters() {
        let mut job = serde_json::json!({
            "id": Uuid::new_v4(), "epoch": "-/-", "first": 1, "template": "square20_v1",
            "queue": "Office queue", "pages": ["one","two"], "expectedConfirmedCount": 0,
            "raw": { "language":"zpl","outputMode":"peel" }
        });
        let accepted = serde_json::from_value::<PrintRequest>(job.clone()).unwrap();
        assert_eq!(accepted.pages, ["one", "two"]);
        job["raw"]["outputMode"] = "other".into();
        assert!(serde_json::from_value::<PrintRequest>(job).is_err());
    }

    #[test]
    fn printer_request_records_how_many_reprints_the_operator_saw() {
        let request = serde_json::from_value::<PrintRequest>(serde_json::json!({
            "id": Uuid::new_v4(), "epoch": "-/-", "first": 1, "template": "square20_v1",
            "queue": "Office queue", "pages": ["label"], "expectedConfirmedCount": 0
        }));
        let expected = request.unwrap().expected_confirmed_count;
        let history = |count| {
            Ok(RangeHistory {
                range_confirmed_count: count,
            })
        };
        assert_eq!(check_range_history(expected, history(0)), Ok(()));
        assert_eq!(check_range_history(Some(1), history(1)), Ok(()));
        assert_eq!(
            check_range_history(expected, history(1)),
            Err("chz_print_history_changed")
        );
        assert_eq!(
            check_range_history(None, history(0)),
            Err("chz_print_history_changed")
        );
        assert_eq!(
            check_range_history(expected, Err("offline".into())),
            Err("chz_print_history_unavailable")
        );
    }

    #[test]
    fn pdf_keeps_one_page_per_code_at_the_physical_label_size() {
        let page = blank_page_bytes(203, (30., 20.), [0, 0, 1, 1]);
        let data = to_pdf(&[page.clone(), page]).unwrap();
        let text = String::from_utf8_lossy(&data);
        assert!(text.contains("/Count 2 /Kids [ 3 0 R 6 0 R ]"));
        assert_eq!(
            text.matches("/MediaBox [0 0 85.039370 56.692913]").count(),
            2
        );
        let xref = text
            .split("startxref\n")
            .nth(1)
            .unwrap()
            .lines()
            .next()
            .unwrap()
            .parse::<usize>()
            .unwrap();
        assert_eq!(&data[xref..xref + 4], b"xref");
    }
}
