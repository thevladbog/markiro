use base64::{engine::general_purpose::STANDARD, Engine};
use markiro_proto::chz_orders::CodesPage;

use crate::office_files::{self, OfficeFile, EXPORTS_ROOT, MAX_TOTAL_BYTES};

use super::*;

impl Office<'_> {
    pub(super) async fn export(
        &self,
        files: tauri::State<'_, OfficeFilesState>,
        format: ExportFormat,
        full: bool,
    ) -> Result<SavedFolder, Error> {
        let order = self.order().await?;
        if order.received_count == 0 {
            return Err("chz_order_no_codes".into());
        }

        let mut output = initial_contents(format);
        let mut offset = 0;
        loop {
            let page: CodesPage = self
                .get(&format!("{}/codes?after={offset}", self.route))
                .await?;
            if page.codes.is_empty()
                || page.codes.len() > (order.received_count as usize - offset as usize)
            {
                return Err("chz_order_export_changed".into());
            }
            for code in page.codes {
                let value = if full { &code.raw } else { &code.cis };
                append_row(&mut output, format, value)?;
                offset += 1;
            }
            match page.next_after {
                None if offset == order.received_count => break,
                Some(next) if next == offset && offset < order.received_count => (),
                _ => return Err("chz_order_export_changed".into()),
            }
        }
        let current = self.order().await?;
        if current.epoch != order.epoch || current.received_count != order.received_count {
            return Err("chz_order_export_changed".into());
        }

        let extension = match format {
            ExportFormat::Csv => "csv",
            ExportFormat::Txt => "txt",
        };
        let segments = vec![
            EXPORTS_ROOT.to_owned(),
            "Заказы кодов".into(),
            order.order_id.unwrap_or(order.id).to_string(),
        ];
        office_files::save_office_files(
            files,
            segments,
            vec![OfficeFile {
                name: format!("Коды маркировки.{extension}"),
                content_base64: STANDARD.encode(output),
            }],
        )
        .await
        .map_err(|code| Error::Local { code })
    }
}

fn initial_contents(format: ExportFormat) -> Vec<u8> {
    match format {
        ExportFormat::Csv => "\u{feff}Код маркировки\r\n".as_bytes().to_vec(),
        ExportFormat::Txt => Vec::new(),
    }
}

fn append_row(output: &mut Vec<u8>, format: ExportFormat, value: &str) -> Result<(), &'static str> {
    if value.contains(['\n', '\r', '\0']) {
        return Err("invalid_response");
    }
    match format {
        ExportFormat::Csv => {
            output.push(b'"');
            for byte in value.bytes() {
                if byte == b'"' {
                    output.push(byte);
                }
                output.push(byte);
            }
            output.push(b'"');
        }
        ExportFormat::Txt => output.extend_from_slice(value.as_bytes()),
    }
    output.extend_from_slice(b"\r\n");
    if output.len() > MAX_TOTAL_BYTES {
        return Err("chz_order_export_too_large");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn txt_preserves_gs_and_csv_preserves_gs_and_escapes_quotes() {
        let value = "010460165303004621=V\"M\u{001d}93VXQI";
        let mut text = initial_contents(ExportFormat::Txt);
        append_row(&mut text, ExportFormat::Txt, value).unwrap();
        assert_eq!(text, format!("{value}\r\n").into_bytes());

        let mut csv = initial_contents(ExportFormat::Csv);
        append_row(&mut csv, ExportFormat::Csv, value).unwrap();
        assert_eq!(
            csv,
            "\u{feff}Код маркировки\r\n\"010460165303004621=V\"\"M\u{001d}93VXQI\"\r\n".as_bytes()
        );
    }
}
