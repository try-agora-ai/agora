//! A PDF's text by pdf-extract (over lopdf), one section per page with text. A page of a scanned image has none:
//! the Core does no OCR (#2, D2).

use super::{ExtractError, tidy};
use crate::contract::Section;

pub(super) fn sections(bytes: &[u8]) -> Result<Vec<Section>, ExtractError> {
    let pages = pdf_extract::extract_text_from_mem_by_pages(bytes).map_err(|_| ExtractError::Unreadable)?;
    Ok(pages
        .iter()
        .map(|page| tidy(page))
        .filter(|text| !text.is_empty())
        .map(|text| Section {
            level: 0,
            prefix: None,
            content: Some(text),
        })
        .collect())
}
