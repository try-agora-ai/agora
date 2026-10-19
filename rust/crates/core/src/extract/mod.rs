//! The text of a file, in sections (#249): PDF page by page, DOCX by its headings, PPTX one slide per section, and a
//! CSV linearized as "Column: value" lines. Only this module knows the libraries that read the formats (ADR-0042).
//!
//! A file is a customer's: nothing here logs it, and a library that panics on a malformed file is contained, its
//! message kept out of the logs, and answered as an unreadable file.

mod office;
mod pdf;
mod table;

use std::cell::Cell;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Once;

use crate::contract::{FileKind, Section};

/// Why a file gave no text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExtractError {
    /// The file was read and has no text: a PDF of scanned pages, an empty table.
    NoText,
    /// The file is not what its type says, or is broken.
    Unreadable,
}

impl ExtractError {
    /// The reason, as the failure counter and the span name it.
    pub fn reason(self) -> &'static str {
        match self {
            Self::NoText => "no_extractable_text",
            Self::Unreadable => "file_unreadable",
        }
    }
}

/// The sections of a file and, for a table, how many rows were read and whether the limit left some out.
#[derive(Debug, PartialEq)]
pub struct Extracted {
    pub sections: Vec<Section>,
    pub rows: Option<u32>,
    pub rows_cut: bool,
}

/// Reads the text of `bytes` as a file of `kind`. Blocking and CPU-bound: the caller runs it off the async threads.
pub fn extract(kind: FileKind, bytes: &[u8], max_rows: usize) -> Result<Extracted, ExtractError> {
    let extracted = contained(|| match kind {
        FileKind::Pdf => pdf::sections(bytes).map(text_only),
        FileKind::Docx => office::docx_sections(bytes).map(text_only),
        FileKind::Pptx => office::pptx_sections(bytes).map(text_only),
        FileKind::Csv => table::csv_sections(bytes, max_rows),
    })?;
    let has_text = extracted
        .sections
        .iter()
        .any(|section| section.content.as_deref().is_some_and(|text| !text.trim().is_empty()));
    if has_text {
        Ok(extracted)
    } else {
        Err(ExtractError::NoText)
    }
}

fn text_only(sections: Vec<Section>) -> Extracted {
    Extracted {
        sections,
        rows: None,
        rows_cut: false,
    }
}

thread_local! {
    /// Set while this thread reads a file, so the panic hook stays quiet about it.
    static READING_A_FILE: Cell<bool> = const { Cell::new(false) };
}

static QUIET_HOOK: Once = Once::new();

/// Runs a reader of a format, turning its panic into `Unreadable`. PDF readers panic on malformed files; the default
/// hook would print the panic's message, which can quote the file, so the hook says nothing while a file is read.
fn contained(read: impl FnOnce() -> Result<Extracted, ExtractError>) -> Result<Extracted, ExtractError> {
    QUIET_HOOK.call_once(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            if !READING_A_FILE.with(Cell::get) {
                previous(info);
            }
        }));
    });
    READING_A_FILE.with(|reading| reading.set(true));
    let result = catch_unwind(AssertUnwindSafe(read));
    READING_A_FILE.with(|reading| reading.set(false));
    result.unwrap_or(Err(ExtractError::Unreadable))
}

/// Keeps a page's or a paragraph's text readable for the index: no control characters but line breaks and tabs, no
/// spaces at the end of a line, and at most one blank line in a row.
fn tidy(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut blank_lines = 0;
    for line in text.lines() {
        let line: String = line
            .chars()
            .filter(|c| !c.is_control() || *c == '\t')
            .collect::<String>()
            .trim_end()
            .to_string();
        if line.is_empty() {
            blank_lines += 1;
            if blank_lines > 1 || out.is_empty() {
                continue;
            }
        } else {
            blank_lines = 0;
        }
        out.push_str(&line);
        out.push('\n');
    }
    out.trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    // fails if: a panic of a reader takes the thread down instead of being answered as an unreadable file
    #[test]
    fn a_reader_that_panics_is_answered_as_an_unreadable_file() {
        let result = contained(|| panic!("a reader quoting the file"));
        assert_eq!(result, Err(ExtractError::Unreadable));
        // The thread reads the next file as usual.
        assert!(contained(|| Ok(text_only(vec![]))).is_ok());
    }

    // fails if: control characters, trailing spaces or runs of blank lines reach the index
    #[test]
    fn text_is_tidied_for_the_index() {
        assert_eq!(tidy("\n\nOne  \u{0}line\n\n\n\nTwo\t2\n\n"), "One  line\n\nTwo\t2");
    }
}
