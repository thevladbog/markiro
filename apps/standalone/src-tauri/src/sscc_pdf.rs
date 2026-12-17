//! Render only the fixed stock 58 x 40 mm format. No filenames or PDF
//! operators are accepted from the webview. A run is a width in modules.
use serde::Deserialize;
use std::io::Write;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Page {
    sscc: String,
    widths: Vec<u8>,
}

fn symbol(page: &Page) -> Option<[u8; 20]> {
    if page.sscc.len() != 18
        || !page.sscc.bytes().all(|b| b.is_ascii_digit())
        || page.widths.len() != 85
        || page.widths.iter().any(|w| !(1..=4).contains(w))
    {
        return None;
    }
    let check: u32 = page
        .sscc
        .bytes()
        .enumerate()
        .map(|(i, b)| u32::from(b - b'0') * if i % 2 == 0 { 3 } else { 1 })
        .sum();
    if check % 10 != 0 {
        return None;
    }
    let mut bytes = [0u8; 20];
    let mut x = 0;
    for (i, &w) in page.widths.iter().enumerate() {
        for _ in 0..w {
            if x >= 156 {
                return None;
            }
            if i % 2 == 0 {
                bytes[x / 8] |= 0x80 >> (x % 8)
            }
            x += 1;
        }
    }
    (x == 156).then_some(bytes)
}

pub fn render(pages: &[Page]) -> Option<Vec<u8>> {
    if pages.is_empty() || pages.len() > 100_000 {
        return None;
    }
    let mut out = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec();
    let mut offsets = vec![0];
    let begin = |out: &mut Vec<u8>, offsets: &mut Vec<usize>| {
        offsets.push(out.len());
        writeln!(out, "{} 0 obj", offsets.len() - 1).ok()
    };
    begin(&mut out, &mut offsets)?;
    out.extend_from_slice(b"<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    begin(&mut out, &mut offsets)?;
    write!(out, "<< /Type /Pages /Count {} /Kids [", pages.len()).ok()?;
    for n in 0..pages.len() {
        write!(out, " {} 0 R", 4 + n * 2).ok()?
    }
    out.extend_from_slice(b" ] >>\nendobj\n");
    begin(&mut out, &mut offsets)?;
    out.extend_from_slice(b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n");
    // 156 modules at 0.25 mm. Padding on each side is 9.5 mm. The caption
    // occupies 22 fixed-width glyphs of 6 points each, centred on the bars.
    let pt = 72.0 / 25.4;
    for (i, p) in pages.iter().enumerate() {
        let bits = symbol(p)?;
        begin(&mut out, &mut offsets)?;
        writeln!(out,"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {:.6} {:.6}] /Resources << /Font << /F1 3 0 R >> >> /Contents {} 0 R >>\nendobj",58.*pt,40.*pt,5+2*i).ok()?;
        begin(&mut out, &mut offsets)?;
        let mut ops=format!("q {:.6} 0 0 {:.6} {:.6} {:.6} cm\nBI /W 156 /H 1 /BPC 1 /CS /G /D [1 0] /I false /F /AHx ID\n",39.*pt,21.*pt,9.5*pt,13.*pt).into_bytes();
        for b in bits {
            write!(ops, "{b:02x}").ok()?
        }
        writeln!(
            ops,
            ">\nEI Q\nBT /F1 10 Tf {:.6} {:.6} Td (\\(00\\){}) Tj ET",
            29. * pt - 66.,
            7. * pt,
            p.sscc
        )
        .ok()?;
        writeln!(out, "<< /Length {} >>\nstream", ops.len()).ok()?;
        out.extend_from_slice(&ops);
        out.extend_from_slice(b"endstream\nendobj\n");
    }
    let start = out.len();
    writeln!(out, "xref\n0 {}\n0000000000 65535 f ", offsets.len()).ok()?;
    for offset in &offsets[1..] {
        writeln!(out, "{offset:010} 00000 n ").ok()?
    }
    writeln!(
        out,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF",
        offsets.len()
    )
    .ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Page {
        Page {
            sscc: "146006820000000997".into(),
            widths: vec![
                2, 1, 1, 2, 3, 2, 4, 1, 1, 1, 3, 1, 2, 1, 2, 2, 2, 2, 1, 2, 2, 2, 3, 1, 3, 1, 4, 1,
                1, 1, 1, 2, 2, 2, 1, 3, 1, 2, 1, 2, 4, 1, 2, 1, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 1,
                2, 2, 2, 2, 2, 2, 1, 2, 1, 3, 4, 1, 1, 1, 1, 3, 1, 3, 1, 2, 2, 2, 2, 3, 3, 1, 1, 1,
                2,
            ],
        }
    }
    #[test]
    fn label_geometry_and_repeated_pages() {
        let pdf = render(&[sample(), sample()]).unwrap();
        let text = String::from_utf8_lossy(&pdf);
        assert_eq!(
            text.matches("/MediaBox [0 0 164.409449 113.385827]")
                .count(),
            2
        );
        assert_eq!(text.matches("\\(00\\)146006820000000997").count(), 2);
        let mut page = sample();
        page.sscc.push(')');
        assert!(render(&[page]).is_none());
        let mut page = sample();
        page.widths.pop();
        assert!(render(&[page]).is_none());
    }
}
