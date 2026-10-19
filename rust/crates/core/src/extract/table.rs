//! A table as text (#2, D2, as the Dust does): each row becomes "Column: value" lines, under a section whose prefix is
//! the sheet's name and the header, so every chunk of the table says which columns its values are. A CSV is one
//! table; the sheets of a Google Sheets file (#253) are one table each. Queries over tables wait for v2.

use super::{ExtractError, Extracted};
use crate::contract::Section;

/// The most bytes of a table's prefix. Each token is at least one byte, so with the title (at most a quarter of a
/// chunk, ADR-0042) the prefixes stay under the half of a chunk the splitter allows.
const MAX_PREFIX_BYTES: usize = 96;

/// The header and the rows of a table, linearized: at most `max_rows` rows, the rest left out and counted as cut.
/// A row without any value is skipped, but counts toward the limit.
fn linearize(
    sheet: Option<&str>,
    header: &[String],
    rows: impl Iterator<Item = Result<Vec<String>, ExtractError>>,
    max_rows: usize,
) -> Result<Extracted, ExtractError> {
    let columns: Vec<String> = header
        .iter()
        .enumerate()
        .map(|(index, name)| match name.trim() {
            "" => format!("Column {}", index + 1),
            name => name.to_string(),
        })
        .collect();
    let mut sections = vec![Section {
        level: 1,
        prefix: Some(prefix(sheet, &columns)),
        content: None,
    }];
    let mut read = 0usize;
    let mut rows_cut = false;
    for row in rows {
        let row = row?;
        if read == max_rows {
            rows_cut = true;
            break;
        }
        read += 1;
        let lines: Vec<String> = row
            .iter()
            .enumerate()
            .filter(|(_, value)| !value.trim().is_empty())
            .map(|(index, value)| {
                let column = columns
                    .get(index)
                    .cloned()
                    .unwrap_or_else(|| format!("Column {}", index + 1));
                format!("{column}: {}", value.trim())
            })
            .collect();
        if !lines.is_empty() {
            sections.push(Section {
                level: 2,
                prefix: None,
                content: Some(lines.join("\n")),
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
pub(super) fn csv_sections(bytes: &[u8], max_rows: usize) -> Result<Extracted, ExtractError> {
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
    linearize(None, &header, rows, max_rows)
}

fn delimiter(text: &str) -> u8 {
    let header = text.lines().next().unwrap_or("");
    let count = |c: char| header.chars().filter(|x| *x == c).count();
    [(b';', count(';')), (b'\t', count('\t'))]
        .into_iter()
        .filter(|(_, n)| *n > count(','))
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
        let extracted = csv_sections(csv.as_bytes(), 10).unwrap();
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
        let extracted = csv_sections(csv.as_bytes(), 2).unwrap();
        assert_eq!(contents(&extracted), vec!["n: 1", "n: 2"]);
        assert_eq!((extracted.rows, extracted.rows_cut), (Some(2), true));

        let exact = csv_sections("n\n1\n2\n".as_bytes(), 2).unwrap();
        assert_eq!((exact.rows, exact.rows_cut), (Some(2), false));
    }

    // fails if: a semicolon or tab separated file, quoted fields or a byte order mark are read wrong
    #[test]
    fn separators_quotes_and_a_byte_order_mark_are_read() {
        let semicolons = "\u{feff}Nome;Cidade\n\"Silva; Ana\";Recife\n";
        assert_eq!(
            contents(&csv_sections(semicolons.as_bytes(), 10).unwrap()),
            vec!["Nome: Silva; Ana\nCidade: Recife"]
        );
        let tabs = "a\tb\n1\t\"line\nbreak\"\n";
        assert_eq!(
            contents(&csv_sections(tabs.as_bytes(), 10).unwrap()),
            vec!["a: 1\nb: line\nbreak"]
        );
    }

    // fails if: a header cell without a name, or a value past the header, is dropped or unnamed
    #[test]
    fn unnamed_columns_get_their_position() {
        let extracted = csv_sections("id,\n7,x,extra\n".as_bytes(), 10).unwrap();
        assert_eq!(contents(&extracted), vec!["id: 7\nColumn 2: x\nColumn 3: extra"]);
    }

    // fails if: a long header makes a prefix the splitter refuses, or the cut splits a character
    #[test]
    fn a_long_header_is_cut_short_in_the_prefix() {
        let header: Vec<String> = (0..40).map(|i| format!("Coluna número {i}")).collect();
        let extracted = linearize(Some("Vendas"), &header, std::iter::empty(), 10).unwrap();
        let prefix = extracted.sections[0].prefix.clone().unwrap();
        assert!(prefix.len() <= 96, "{prefix}");
        assert!(prefix.starts_with("Vendas: Coluna número 0 | "), "{prefix}");
        assert!(prefix.ends_with('…'), "{prefix}");
    }

    // fails if: an empty file, or bytes that are not UTF-8, are taken as a table
    #[test]
    fn an_empty_or_undecodable_file_is_refused() {
        assert_eq!(csv_sections(b"", 10), Err(ExtractError::NoText));
        assert_eq!(csv_sections(&[0xff, 0xfe, 0x41], 10), Err(ExtractError::Unreadable));
    }
}
