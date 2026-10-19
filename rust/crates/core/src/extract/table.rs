//! A table as text (#2, D2, as the Dust does): each row becomes "Column: value" lines, under a section whose prefix is
//! the sheet's name and the header, so every chunk of the table says which columns its values are. A CSV is one
//! table; the sheets of a Google Sheets file (#253) are one table each. Queries over tables wait for v2.

use super::{ExtractError, Extracted};
use crate::contract::Section;

/// The most bytes of a table's prefix. Each token is at least one byte, so with the title (at most a quarter of a
/// chunk, ADR-0042) the prefixes stay under the half of a chunk the splitter allows.
const MAX_PREFIX_BYTES: usize = 96;

/// The header and the rows of a table, linearized: at most `max_rows` rows, the rest left out and counted as cut.
/// A row without any value is skipped, but counts toward the limit. The text stops growing once it passes
/// `max_text_bytes`, counted as the cut that follows counts it, so a long header repeated on every row cannot fill
/// the memory: what was read past the limit is at most the one line that crossed it, and the cut reports it.
fn linearize(
    sheet: Option<&str>,
    header: &[String],
    rows: impl Iterator<Item = Result<Vec<String>, ExtractError>>,
    max_rows: usize,
    max_text_bytes: usize,
) -> Result<Extracted, ExtractError> {
    let columns: Vec<String> = header
        .iter()
        .enumerate()
        .map(|(index, name)| match name.trim() {
            "" => format!("Column {}", index + 1),
            name => name.to_string(),
        })
        .collect();
    let prefix = prefix(sheet, &columns);
    let mut text_bytes = prefix.len();
    let mut sections = vec![Section {
        level: 1,
        prefix: Some(prefix),
        content: None,
    }];
    let mut read = 0usize;
    let mut rows_cut = false;
    for row in rows {
        if text_bytes > max_text_bytes {
            break;
        }
        let row = row?;
        if read == max_rows {
            rows_cut = true;
            break;
        }
        read += 1;
        let mut content = String::new();
        for (index, value) in row.iter().enumerate() {
            let value = value.trim();
            if value.is_empty() {
                continue;
            }
            if text_bytes + content.len() > max_text_bytes {
                break;
            }
            if !content.is_empty() {
                content.push('\n');
            }
            match columns.get(index) {
                Some(column) => content.push_str(column),
                None => content.push_str(&format!("Column {}", index + 1)),
            }
            content.push_str(": ");
            content.push_str(value);
        }
        if !content.is_empty() {
            text_bytes += content.len();
            sections.push(Section {
                level: 2,
                prefix: None,
                content: Some(content),
            });
        }
    }
    Ok(Extracted {
        sections,
        rows: Some(u32::try_from(read).unwrap_or(u32::MAX)),
        rows_cut,
    })
}

/// "Sheet: a | b | c", cut on a character's boundary to `MAX_PREFIX_BYTES`.
fn prefix(sheet: Option<&str>, columns: &[String]) -> String {
    let header = columns.join(" | ");
    let full = match sheet {
        Some(sheet) => format!("{sheet}: {header}"),
        None => header,
    };
    if full.len() <= MAX_PREFIX_BYTES {
        return full;
    }
    let mut end = MAX_PREFIX_BYTES - '…'.len_utf8();
    while !full.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &full[..end])
}

/// A CSV: UTF-8 (with or without a byte order mark), its first record the header, separated by commas, semicolons
/// (as a spreadsheet in Portuguese saves it) or tabs, whichever the header has most of.
pub(super) fn csv_sections(bytes: &[u8], max_rows: usize, max_text_bytes: usize) -> Result<Extracted, ExtractError> {
    let text = std::str::from_utf8(bytes).map_err(|_| ExtractError::Unreadable)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(delimiter(text))
        .from_reader(text.as_bytes());
    let mut records = reader.records();
    let header: Vec<String> = match records.next() {
        None => return Err(ExtractError::NoText),
        Some(record) => record
            .map_err(|_| ExtractError::Unreadable)?
            .iter()
            .map(str::to_string)
            .collect(),
    };
    let rows = records.map(|record| {
        record
            .map(|record| record.iter().map(str::to_string).collect())
            .map_err(|_| ExtractError::Unreadable)
    });
    linearize(None, &header, rows, max_rows, max_text_bytes)
}

/// The separator the header has most of, counted outside quotes: a quoted name may hold any of them.
fn delimiter(text: &str) -> u8 {
    let (mut commas, mut semicolons, mut tabs) = (0usize, 0usize, 0usize);
    let mut quoted = false;
    for c in text.chars() {
        match c {
            // A doubled quote inside quotes toggles twice, so it leaves the field quoted.
            '"' => quoted = !quoted,
            _ if quoted => {}
            '\n' | '\r' => break,
            ',' => commas += 1,
            ';' => semicolons += 1,
            '\t' => tabs += 1,
            _ => {}
        }
    }
    [(b';', semicolons), (b'\t', tabs)]
        .into_iter()
        .filter(|(_, n)| *n > commas)
        .max_by_key(|(_, n)| *n)
        .map_or(b',', |(d, _)| d)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contents(extracted: &Extracted) -> Vec<&str> {
        extracted.sections.iter().filter_map(|s| s.content.as_deref()).collect()
    }

    // fails if: a row loses the name of its column, a value lands under the wrong column, or an empty cell is kept
    #[test]
    fn each_row_becomes_column_value_lines_under_the_header() {
        let csv = "Region,Owner,Revenue\nNorth,Marisol Quintero,1200\nSouth,,980\n";
        let extracted = csv_sections(csv.as_bytes(), 10, 2_000_000).unwrap();
        assert_eq!(
            extracted.sections[0].prefix.as_deref(),
            Some("Region | Owner | Revenue")
        );
        assert_eq!(extracted.sections[0].level, 1);
        assert_eq!(
            contents(&extracted),
            vec![
                "Region: North\nOwner: Marisol Quintero\nRevenue: 1200",
                "Region: South\nRevenue: 980"
            ]
        );
        assert_eq!((extracted.rows, extracted.rows_cut), (Some(2), false));
    }

    // fails if: the rows past the limit are kept, or the cut is not reported
    #[test]
    fn rows_past_the_limit_are_left_out_and_reported_cut() {
        let csv = "n\n1\n2\n3\n";
        let extracted = csv_sections(csv.as_bytes(), 2, 2_000_000).unwrap();
        assert_eq!(contents(&extracted), vec!["n: 1", "n: 2"]);
        assert_eq!((extracted.rows, extracted.rows_cut), (Some(2), true));

        let exact = csv_sections("n\n1\n2\n".as_bytes(), 2, 2_000_000).unwrap();
        assert_eq!((exact.rows, exact.rows_cut), (Some(2), false));
    }

    // fails if: a semicolon or tab separated file, quoted fields or a byte order mark are read wrong
    #[test]
    fn separators_quotes_and_a_byte_order_mark_are_read() {
        let semicolons = "\u{feff}Nome;Cidade\n\"Silva; Ana\";Recife\n";
        assert_eq!(
            contents(&csv_sections(semicolons.as_bytes(), 10, 2_000_000).unwrap()),
            vec!["Nome: Silva; Ana\nCidade: Recife"]
        );
        let tabs = "a\tb\n1\t\"line\nbreak\"\n";
        assert_eq!(
            contents(&csv_sections(tabs.as_bytes(), 10, 2_000_000).unwrap()),
            vec!["a: 1\nb: line\nbreak"]
        );
    }

    // fails if: a header cell without a name, or a value past the header, is dropped or unnamed
    #[test]
    fn unnamed_columns_get_their_position() {
        let extracted = csv_sections("id,\n7,x,extra\n".as_bytes(), 10, 2_000_000).unwrap();
        assert_eq!(contents(&extracted), vec!["id: 7\nColumn 2: x\nColumn 3: extra"]);
    }

    // fails if: a long header makes a prefix the splitter refuses, or the cut splits a character
    #[test]
    fn a_long_header_is_cut_short_in_the_prefix() {
        let header: Vec<String> = (0..40).map(|i| format!("Coluna número {i}")).collect();
        let extracted = linearize(Some("Vendas"), &header, std::iter::empty(), 10, 2_000_000).unwrap();
        let prefix = extracted.sections[0].prefix.clone().unwrap();
        assert!(prefix.len() <= 96, "{prefix}");
        assert!(prefix.starts_with("Vendas: Coluna número 0 | "), "{prefix}");
        assert!(prefix.ends_with('…'), "{prefix}");
    }

    fn assembled_bytes(extracted: &Extracted) -> usize {
        extracted
            .sections
            .iter()
            .map(|s| s.prefix.as_ref().map_or(0, String::len) + s.content.as_ref().map_or(0, String::len))
            .sum()
    }

    // fails if: the rows are linearized whole before the cut, so a long header repeated on every row grows without
    // bound (review of #280: 165,537 bytes of CSV took the Core past 512 MiB)
    #[test]
    fn a_long_header_repeated_on_many_rows_stops_at_the_text_limit() {
        let mut csv = "H".repeat(65_536);
        csv.push('\n');
        csv.push_str(&"x\n".repeat(50_000));
        assert_eq!(csv.len(), 165_537);

        let extracted = csv_sections(csv.as_bytes(), 50_000, 2_000_000).unwrap();
        let assembled = assembled_bytes(&extracted);
        // The limit and, at most, the one line that crossed it: past the limit, so the cut that follows reports it.
        assert!((2_000_001..=2_000_000 + 65_539).contains(&assembled), "{assembled}");
        assert_eq!(extracted.rows, Some(31));
    }

    // fails if: a single row with many columns is linearized whole before the cut
    #[test]
    fn a_wide_row_stops_at_the_text_limit() {
        let header: Vec<String> = (0..1_000).map(|i| format!("{i:0>50}")).collect();
        let csv = format!("{}\n{}\n", header.join(","), vec!["x"; 1_000].join(","));

        let extracted = csv_sections(csv.as_bytes(), 10, 1_000).unwrap();
        assert!(
            (1_001..=1_000 + 54).contains(&assembled_bytes(&extracted)),
            "{}",
            assembled_bytes(&extracted)
        );
    }

    // fails if: a separator inside quotes counts toward the guess, so a comma separated file whose header quotes
    // semicolons is split on them (review of #280)
    #[test]
    fn a_separator_inside_quotes_does_not_decide_the_separator() {
        let csv = "id,\"last; first; middle\"\n7,\"Doe; Jane; Q\"\n";
        let extracted = csv_sections(csv.as_bytes(), 10, 2_000_000).unwrap();
        assert_eq!(
            extracted.sections[0].prefix.as_deref(),
            Some("id | last; first; middle")
        );
        assert_eq!(contents(&extracted), vec!["id: 7\nlast; first; middle: Doe; Jane; Q"]);
    }

    // fails if: an empty file, or bytes that are not UTF-8, are taken as a table
    #[test]
    fn an_empty_or_undecodable_file_is_refused() {
        assert_eq!(csv_sections(b"", 10, 2_000_000), Err(ExtractError::NoText));
        assert_eq!(
            csv_sections(&[0xff, 0xfe, 0x41], 10, 2_000_000),
            Err(ExtractError::Unreadable)
        );
    }
}
