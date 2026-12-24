//! Office jobs supply only these two enum values and a validated raster.
//! Pixel data, including all GS1 symbols and text, is exactly the preview's.
#![cfg_attr(not(any(windows, test)), allow(dead_code))]

use super::super::spooler::Spooler;
use super::{submit_pages, Failure, Raster, Receipt, Step, WindowsPrintApi};
use serde::Deserialize;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Language {
    Zpl,
    Tspl,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Normal,
    Peel,
    Cutter,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RawLabel {
    language: Language,
    output_mode: Mode,
}

impl RawLabel {
    // Must match @markiro/domain applyPrinterOutputMode. Checked against the
    // same byte vectors as the station and handheld, including reset commands.
    fn prefix(self) -> &'static str {
        match (self.language, self.output_mode) {
            (Language::Zpl, Mode::Normal) => "^XA\n^MMT\n",
            (Language::Zpl, Mode::Peel) => "^XA\n^MMP\n",
            (Language::Zpl, Mode::Cutter) => "^XA\n^MMC\n",
            (Language::Tspl, Mode::Normal) => "SET CUTTER OFF\nSET PEEL OFF\n",
            (Language::Tspl, Mode::Peel) => "SET CUTTER OFF\nSET PEEL ON\n",
            (Language::Tspl, Mode::Cutter) => "SET PEEL OFF\nSET CUTTER 1\n",
        }
    }

    fn render(self, page: &Raster<'_>) -> Vec<u8> {
        let mut bytes = self.prefix().as_bytes().to_vec();
        match self.language {
            Language::Zpl => {
                bytes.reserve(2 * page.pixels.len());
                bytes.extend(format!("\n^PW{}\n^LL{}\n", page.width, page.height).as_bytes());
                // Zebra ^GF allows at most 99,999 decoded bytes per field.
                // https://docs.zebra.com/us/en/printers/software/zpl-pg/c-zpl-zpl-commands/r-zpl-gf.html
                // A 75 x 120 mm page at 300 dpi needs multiple fields, one ^XZ.
                let rows = 99_999 / page.stride;
                let hex = b"0123456789ABCDEF";
                for (i, strip) in page.pixels.chunks(rows * page.stride).enumerate() {
                    let n = strip.len();
                    bytes.extend(
                        format!("^FO0,{}^GFA,{n},{n},{},", i * rows, page.stride).as_bytes(),
                    );
                    for &b in strip {
                        bytes.push(hex[usize::from(b >> 4)]);
                        bytes.push(hex[usize::from(b & 15)]);
                    }
                    bytes.extend(b"^FS\n");
                }
                bytes.extend(b"^XZ\n");
            }
            Language::Tspl => {
                bytes.extend(
                    format!(
                        "SIZE {} mm, {} mm\nGAP 2 mm, 0 mm\nDIRECTION 1\nCLS\nBITMAP 0,0,{},{},0,",
                        page.width_mm, page.height_mm, page.stride, page.height,
                    )
                    .as_bytes(),
                );
                // TSPL overwrite mode uses 0 for black, including in the padded last byte.
                bytes.extend(page.pixels.iter().map(|b| !b));
                bytes.extend(b"\nPRINT 1\n");
            }
        }
        bytes
    }

    pub(super) fn submit<S: Spooler, Guard>(
        self,
        spooler: &S,
        pages: &[Raster<'_>],
        queue: &str,
        name: &str,
        log: &mut dyn FnMut(String),
        before_start: impl FnOnce() -> Result<Guard, Failure>,
    ) -> Result<Receipt, Failure> {
        let handle = spooler
            .open(queue)
            .map_err(|_| Failure::before("queue_unavailable"))?;
        let mut device = Device {
            spooler,
            handle: &handle,
            output: self,
        };
        let result = submit_pages(&mut device, pages, queue, name, log, before_start);
        spooler.close(handle);
        result
    }
}

struct Device<'a, S: Spooler> {
    spooler: &'a S,
    handle: &'a S::Queue,
    output: RawLabel,
}

// Keep spooler messages, queue names and label data out of driver diagnostics.
fn failed(name: &'static str) -> Step {
    Step {
        name,
        error: 0,
        detail: "reason=raw_spooler".into(),
    }
}

impl<S: Spooler> WindowsPrintApi for Device<'_, S> {
    fn begin(&mut self, name: &str) -> Result<u32, Step> {
        self.spooler
            .start_document(self.handle, name)
            .map_err(|_| failed("StartDocPrinterW"))
    }

    fn page(&mut self) -> Result<(), Step> {
        self.spooler
            .start_page(self.handle)
            .map_err(|_| failed("StartPagePrinter"))
    }

    fn draw(&mut self, page: &Raster<'_>) -> Result<(), Step> {
        let bytes = self.output.render(page);
        match self.spooler.write(self.handle, &bytes) {
            Ok(n) if n == bytes.len() => Ok(()),
            _ => Err(failed("WritePrinter")),
        }
    }

    fn end_page(&mut self) -> Result<(), Step> {
        self.spooler
            .end_page(self.handle)
            .map_err(|_| failed("EndPagePrinter"))
    }

    fn end(&mut self) -> Result<(), Step> {
        self.spooler
            .end_document(self.handle)
            .map_err(|_| failed("EndDocPrinter"))
    }

    fn abort(&mut self) {
        self.spooler.abort_document(self.handle);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::printer::{raster::decode, sheet::blank_page_bytes};
    use serde_json::json;
    use std::cell::RefCell;

    fn raw(language: &str, mode: &str) -> RawLabel {
        serde_json::from_value(json!({"language": language, "outputMode": mode})).unwrap()
    }

    #[test]
    fn office_label_modes_match_the_domain_and_handheld_byte_vectors() {
        let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!(
            "../../../../../handheld/app/src/test/resources/printer-output-modes.json"
        ))
        .unwrap();
        let mut checked = 0;
        for case in cases {
            let Some(mode) = case["mode"].as_str() else {
                continue;
            };
            let language = case["language"].as_str().unwrap();
            let prefix = raw(language, mode).prefix();
            let hex: String = prefix.bytes().map(|b| format!("{b:02x}")).collect();
            let body = case["inputHex"].as_str().unwrap();
            let body = if language == "zpl" {
                body.strip_prefix("5e5841").unwrap()
            } else {
                body
            };
            assert_eq!(case["outputHex"], hex + body);
            checked += 1;
        }
        assert_eq!(checked, 6);
    }

    #[test]
    fn office_label_zpl_splits_a_300_dpi_roll_at_row_boundaries_in_one_format() {
        let mut bytes = blank_page_bytes(300, (75., 120.), [0, 0, 886, 1417]);
        bytes[64] = 0xa5;
        *bytes.last_mut().unwrap() = 0xfc;
        let page = decode(&bytes).unwrap();
        let zpl = String::from_utf8(raw("zpl", "cutter").render(&page)).unwrap();
        assert!(zpl.starts_with("^XA\n^MMC\n\n^PW886\n^LL1417\n"));
        assert!(zpl.ends_with("^FS\n^XZ\n"));
        let mut pixels = Vec::new();
        for line in zpl.lines().filter(|l| l.starts_with("^FO")) {
            let (origin, data) = line.split_once("^GFA,").unwrap();
            assert_eq!(origin, format!("^FO0,{}", pixels.len() / page.stride));
            let fields: Vec<_> = data.strip_suffix("^FS").unwrap().split(',').collect();
            let size: usize = fields[0].parse().unwrap();
            assert!(size <= 99_999 && size.is_multiple_of(page.stride));
            assert_eq!(fields[0], fields[1]);
            assert_eq!(fields[2], "111");
            assert_eq!(fields[3].len(), size * 2);
            for i in (0..size * 2).step_by(2) {
                pixels.push(u8::from_str_radix(&fields[3][i..i + 2], 16).unwrap());
            }
        }
        assert_eq!(pixels, page.pixels);
        assert_eq!(zpl.matches("^XZ").count(), 1);
    }

    #[derive(Default)]
    struct Fake {
        jobs: RefCell<Vec<String>>,
        writes: RefCell<Vec<Vec<u8>>>,
        events: RefCell<Vec<&'static str>>,
        short: bool,
    }

    impl Spooler for Fake {
        type Queue = ();
        fn open(&self, _: &str) -> Result<(), String> {
            self.events.borrow_mut().push("open");
            Ok(())
        }
        fn start_document(&self, _: &(), name: &str) -> Result<u32, String> {
            self.jobs.borrow_mut().push(name.to_owned());
            Ok(77)
        }
        fn start_page(&self, _: &()) -> Result<(), String> {
            self.events.borrow_mut().push("page");
            Ok(())
        }
        fn write(&self, _: &(), bytes: &[u8]) -> Result<usize, String> {
            self.writes.borrow_mut().push(bytes.to_vec());
            Ok(bytes.len() - usize::from(self.short))
        }
        fn end_page(&self, _: &()) -> Result<(), String> {
            self.events.borrow_mut().push("end_page");
            Ok(())
        }
        fn end_document(&self, _: &()) -> Result<(), String> {
            self.events.borrow_mut().push("end");
            Ok(())
        }
        fn abort_document(&self, _: &()) {
            self.events.borrow_mut().push("abort");
        }
        fn close(&self, _: ()) {
            self.events.borrow_mut().push("close");
        }
    }

    #[test]
    fn office_label_tspl_inverts_each_raster_and_keeps_one_named_job() {
        let mut bytes = blank_page_bytes(203, (20., 20.), [0, 0, 160, 160]);
        bytes[64..67].copy_from_slice(&[0x01, 0xff, 0x80]);
        let pages = [decode(&bytes).unwrap(), decode(&bytes).unwrap()];
        let spooler = Fake::default();
        let receipt = raw("tspl", "peel")
            .submit(
                &spooler,
                &pages,
                "Queue",
                "Markiro:job",
                &mut |_| {},
                || Ok(()),
            )
            .unwrap();
        assert_eq!(receipt.job_id, 77);
        assert_eq!(receipt.document_name, "Markiro:job");
        assert_eq!(spooler.jobs.into_inner(), ["Markiro:job"]);
        assert_eq!(
            spooler.events.into_inner(),
            ["open", "page", "end_page", "page", "end_page", "end", "close"]
        );
        let mut expected = b"SET CUTTER OFF\nSET PEEL ON\nSIZE 20 mm, 20 mm\nGAP 2 mm, 0 mm\nDIRECTION 1\nCLS\nBITMAP 0,0,20,160,0,".to_vec();
        expected.extend(pages[0].pixels.iter().map(|b| !b));
        expected.extend(b"\nPRINT 1\n");
        assert_eq!(spooler.writes.into_inner(), [expected.clone(), expected]);
    }

    #[test]
    fn office_label_aborts_a_short_write_and_never_retries_or_starts_after_freeze() {
        let bytes = blank_page_bytes(203, (20., 20.), [0, 0, 160, 160]);
        let pages = [decode(&bytes).unwrap(), decode(&bytes).unwrap()];
        let spooler = Fake {
            short: true,
            ..Default::default()
        };
        let output = raw("zpl", "normal");
        let failed = output
            .submit(&spooler, &pages, "Q", "Markiro:job", &mut |_| {}, || {
                Err::<(), _>(Failure::before("chz_print_pending"))
            })
            .unwrap_err();
        assert_eq!(failed.phase, "before_start");
        assert!(spooler.jobs.borrow().is_empty());
        let failed = output
            .submit(&spooler, &pages, "Q", "Markiro:job", &mut |_| {}, || Ok(()))
            .unwrap_err();
        assert_eq!(failed.phase, "delivery_unknown");
        assert_eq!(failed.receipt.unwrap().job_id, 77);
        assert_eq!(spooler.writes.into_inner().len(), 1);
        assert_eq!(
            spooler.events.into_inner(),
            ["open", "close", "open", "page", "abort", "close"]
        );
    }
}
