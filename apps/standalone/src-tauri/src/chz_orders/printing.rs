use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::io::Write;

use crate::{
    office_files::{self, OfficeFile, EXPORTS_ROOT},
    printer::{
        driver::{self, Outcome},
        raster::{self, Raster},
    },
};

use super::*;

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
    pages: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PrintReply {
    state: &'static str,
    error: Option<&'static str>,
    saved_folder: Option<SavedFolder>,
}

#[derive(Deserialize)]
struct Grant {
    allowed: bool,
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

#[tauri::command]
pub(crate) async fn chz_order_print(
    state: tauri::State<'_, DeviceState>,
    files: tauri::State<'_, OfficeFilesState>,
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
    let route = format!("{ORDER_ROUTE}/{order_id}/print");
    let begin = json!({
        "kind":"begin","id":input.id,"epoch":input.epoch,"first":input.first,
        "quantity":quantity,"template":input.template,"queue":input.queue,
    });
    let start_before = std::time::Instant::now() + std::time::Duration::from_secs(45);
    let grant: Grant = request(&state, &office_token, "POST", &route, Some(&begin)).await?;
    if !grant.allowed {
        return Err("chz_print_pending".into());
    }

    let (result, spooler_id, error, saved_folder) = match input.queue {
        Some(queue) => {
            let name = format!("Markiro:{}", input.id);
            let dataset = state.dataset();
            let printing = tauri::async_runtime::spawn_blocking(move || {
                if dataset.is_frozen() {
                    return None;
                }
                Some(driver::print_label_batch(
                    &queue,
                    &name,
                    &bytes,
                    start_before,
                ))
            });
            match tokio::time::timeout(std::time::Duration::from_secs(45), printing).await {
                Ok(Ok(Some(Outcome::Success { receipt, .. }))) => {
                    ("queued", Some(receipt.job_id), None, None)
                }
                Ok(Ok(Some(Outcome::Failed { error, .. }))) if error.phase == "before_start" => {
                    ("failed", None, Some(error.code), None)
                }
                Ok(Ok(Some(Outcome::Failed { error, .. }))) => (
                    "unknown",
                    error.receipt.map(|receipt| receipt.job_id),
                    Some("chz_print_unknown"),
                    None,
                ),
                Ok(Ok(None)) => ("failed", None, Some("chz_print_pending"), None),
                _ => ("unknown", None, Some("chz_print_unknown"), None),
            }
        }
        None => {
            let outcome = tauri::async_runtime::spawn_blocking(move || to_pdf(&bytes)).await;
            match outcome {
                Ok(Ok(bytes)) => {
                    let end = u64::from(input.first) + quantity as u64 - 1;
                    let result = office_files::save_office_files(
                        files,
                        vec![
                            EXPORTS_ROOT.to_owned(),
                            "Заказы кодов".into(),
                            order_id.to_string(),
                        ],
                        vec![OfficeFile {
                            name: format!("Этикетки {}-{end}.pdf", input.first),
                            content_base64: STANDARD.encode(bytes),
                        }],
                    )
                    .await;
                    match result {
                        Ok(folder) => ("saved", None, None, Some(folder)),
                        Err(_) => ("failed", None, Some("chz_print_pdf_failed"), None),
                    }
                }
                _ => ("failed", None, Some("chz_print_artifact"), None),
            }
        }
    };
    let finish = json!({
        "kind":"finish", "id":input.id, "epoch":input.epoch, "state":result, "spoolerId":spooler_id,
    });
    // Both attempts carry the same receipt. Neither touches the printer or the file.
    if request::<Value>(&state, &office_token, "POST", &route, Some(&finish))
        .await
        .is_err()
        && request::<Value>(&state, &office_token, "POST", &route, Some(&finish))
            .await
            .is_err()
    {
        return Ok(PrintReply {
            state: result,
            error: Some("chz_print_unrecorded"),
            saved_folder,
        });
    }
    Ok(PrintReply {
        state: result,
        error,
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
