//! A DOCX's text: its body in reading order, a section opened at each heading.

use std::collections::HashMap;

use quick_xml::events::Event;

use super::ooxml::{Package, Xml, attribute, reference};
use super::{ExtractError, tidy};
use crate::contract::Section;

/// Word has nine heading levels.
const MAX_HEADING_LEVEL: u8 = 9;

/// The heading level of each paragraph style of a DOCX, by style id. The id is localized ("Ttulo1" in a Brazilian
/// Word) and the name is not ("heading 1"), so the level comes from the name, or from the style's outline level.
fn heading_styles(styles: &str) -> Result<HashMap<String, u8>, ExtractError> {
    let mut reader = Xml::new(styles);
    let mut levels = HashMap::new();
    let mut current: Option<(String, Option<u8>)> = None;
    loop {
        match reader.next()? {
            Event::Start(e) | Event::Empty(e) => match e.local_name().as_ref() {
                "style" => {
                    current = attribute(e.attributes(), "styleId").map(|id| (id, None));
                }
                "name" => {
                    if let (Some((_, level)), Some(name)) = (current.as_mut(), attribute(e.attributes(), "val")) {
                        *level = level.or(level_of_style_name(&name));
                    }
                }
                "outlineLvl" => {
                    if let (Some((_, level)), Some(value)) = (current.as_mut(), attribute(e.attributes(), "val")) {
                        *level = level.or(outline_level(&value));
                    }
                }
                _ => {}
            },
            Event::End(e) if e.local_name().as_ref() == "style" => {
                if let Some((id, Some(level))) = current.take() {
                    levels.insert(id, level);
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(levels)
}

fn level_of_style_name(name: &str) -> Option<u8> {
    let name = name.to_ascii_lowercase();
    if name == "title" {
        return Some(1);
    }
    let level: u8 = name.strip_prefix("heading ")?.trim().parse().ok()?;
    (1..=MAX_HEADING_LEVEL).contains(&level).then_some(level)
}

/// `w:outlineLvl` counts from 0 for the first level; 9 means body text.
fn outline_level(value: &str) -> Option<u8> {
    let level: u8 = value.parse().ok()?;
    (level < MAX_HEADING_LEVEL).then_some(level + 1)
}

/// A DOCX's body: paragraphs and table rows in reading order, each heading opening a section at its level.
pub(super) fn docx_sections(bytes: &[u8]) -> Result<Vec<Section>, ExtractError> {
    let mut package = Package::open(bytes)?;
    let styles = match package.part("word/styles.xml")? {
        Some(styles) => heading_styles(&styles)?,
        None => HashMap::new(),
    };
    let document = package.required("word/document.xml")?;

    let mut sections = Sections::default();
    let mut reader = Xml::new(&document);
    let mut paragraph = String::new();
    let mut level: Option<u8> = None;
    let mut in_text = false;
    // The cells of the table row being read; a row becomes one line, its cells separated by " | ".
    let mut row: Option<Vec<String>> = None;
    let mut fallback_depth = 0usize;
    loop {
        let event = reader.next()?;
        // `mc:Fallback` repeats the content of `mc:Choice` for older readers: read it once.
        match &event {
            Event::Start(e) if e.local_name().as_ref() == "Fallback" => fallback_depth += 1,
            Event::End(e) if e.local_name().as_ref() == "Fallback" => {
                fallback_depth = fallback_depth.saturating_sub(1);
                continue;
            }
            _ => {}
        }
        if fallback_depth > 0 && !matches!(event, Event::Eof) {
            continue;
        }
        match event {
            Event::Start(e) => match e.local_name().as_ref() {
                "p" => {
                    paragraph.clear();
                    level = None;
                }
                "t" => in_text = true,
                "tr" => row = Some(Vec::new()),
                "tc" => {
                    if let Some(cells) = row.as_mut() {
                        cells.push(String::new());
                    }
                }
                _ => {}
            },
            Event::Empty(e) => match e.local_name().as_ref() {
                "pStyle" => {
                    level = attribute(e.attributes(), "val").and_then(|id| styles.get(&id).copied());
                }
                "outlineLvl" => {
                    level = level.or(attribute(e.attributes(), "val").and_then(|value| outline_level(&value)));
                }
                // A tab in a run; the `w:tab` of a paragraph's tab stops has a `w:val` and is not text.
                "tab" if attribute(e.attributes(), "val").is_none() => paragraph.push('\t'),
                "br" | "cr" => paragraph.push('\n'),
                _ => {}
            },
            Event::Text(e) if in_text => paragraph.push_str(&e.xml10_content()),
            Event::GeneralRef(e) if in_text => paragraph.extend(reference(&e)),
            Event::End(e) => match e.local_name().as_ref() {
                "t" => in_text = false,
                "p" => {
                    let text = std::mem::take(&mut paragraph);
                    match row.as_mut().and_then(|cells| cells.last_mut()) {
                        Some(cell) => {
                            if !cell.is_empty() && !text.trim().is_empty() {
                                cell.push(' ');
                            }
                            cell.push_str(text.trim());
                        }
                        None => match level {
                            Some(level) if !text.trim().is_empty() => sections.heading(level, text.trim()),
                            _ => sections.line(&text),
                        },
                    }
                }
                "tr" => {
                    if let Some(cells) = row.take() {
                        let cells: Vec<&str> = cells.iter().map(|c| c.trim()).filter(|c| !c.is_empty()).collect();
                        sections.line(&cells.join(" | "));
                    }
                }
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(sections.finish())
}

/// The flat list of sections the Core builds its tree from (ADR-0042), filled in reading order.
#[derive(Default)]
struct Sections {
    done: Vec<Section>,
    level: u8,
    prefix: Option<String>,
    lines: Vec<String>,
}

impl Sections {
    fn heading(&mut self, level: u8, title: &str) {
        self.close();
        self.level = level;
        self.prefix = Some(title.to_string());
    }

    fn line(&mut self, line: &str) {
        self.lines.push(line.to_string());
    }

    fn close(&mut self) {
        let content = tidy(&self.lines.join("\n"));
        self.lines.clear();
        let prefix = self.prefix.take();
        // A root without text is not a section; a heading without text still is.
        if prefix.is_none() && content.is_empty() {
            return;
        }
        self.done.push(Section {
            level: self.level,
            prefix,
            content: (!content.is_empty()).then_some(content),
        });
    }

    fn finish(mut self) -> Vec<Section> {
        self.close();
        self.done
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Cursor, Read, Write};

    use zip::ZipArchive;
    use zip::write::{SimpleFileOptions, ZipWriter};

    use super::super::ooxml::{MAX_PART_BYTES, package};
    use super::*;

    const W: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;

    // fails if: a heading of a Word in another language (its style id localized), a title, or a style with only an
    // outline level is read as body text
    #[test]
    fn heading_levels_come_from_the_style_name_or_its_outline_level() {
        let styles = format!(
            r#"<w:styles {W}>
              <w:style w:type="paragraph" w:styleId="Ttulo1"><w:name w:val="heading 1"/></w:style>
              <w:style w:type="paragraph" w:styleId="Ttulo"><w:name w:val="Title"/></w:style>
              <w:style w:type="paragraph" w:styleId="Capitulo"><w:name w:val="Capítulo"/>
                <w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
              <w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
            </w:styles>"#
        );
        let levels = heading_styles(&styles).unwrap();
        assert_eq!(levels.get("Ttulo1"), Some(&1));
        assert_eq!(levels.get("Ttulo"), Some(&1));
        assert_eq!(levels.get("Capitulo"), Some(&3));
        assert_eq!(levels.get("Normal"), None);
    }

    // fails if: the content of `mc:Fallback` is read twice, a tab stop becomes text, or an entity is lost
    #[test]
    fn a_docx_body_is_read_once_with_its_tabs_and_entities() {
        let document = format!(
            r#"<w:document {W} xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>
              <w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>
                <w:r><w:t>Fish</w:t><w:tab/><w:t>&amp; chips &#233;</w:t></w:r></w:p>
              <mc:AlternateContent><mc:Choice Requires="wps"><w:p><w:r><w:t>Box</w:t></w:r></w:p></mc:Choice>
                <mc:Fallback><w:p><w:r><w:t>Box</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent>
            </w:body></w:document>"#
        );
        let bytes = package(&[("word/document.xml", document.as_bytes())]);
        let sections = docx_sections(&bytes).unwrap();
        assert_eq!(
            sections,
            vec![Section {
                level: 0,
                prefix: None,
                content: Some("Fish\t& chips é\nBox".to_string())
            }]
        );
    }

    // fails if: a part that inflates past the limit is read whole into memory
    #[test]
    fn a_part_that_inflates_past_the_limit_is_refused() {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let deflated = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        writer.start_file("word/document.xml", deflated).unwrap();
        let block = vec![b' '; 1024 * 1024];
        for _ in 0..=MAX_PART_BYTES / (1024 * 1024) {
            writer.write_all(&block).unwrap();
        }
        let bytes = writer.finish().unwrap().into_inner();
        assert!(bytes.len() < 1024 * 1024, "{}", bytes.len());

        assert_eq!(docx_sections(&bytes), Err(ExtractError::Unreadable));
    }

    // fails if: a part cut short before the end of its root element is read as a whole one (review of #280: the
    // sample DOCX without `</w:document>` was answered 200)
    #[test]
    fn a_docx_whose_document_is_cut_short_is_unreadable() {
        let sample = include_bytes!("../../tests/fixtures/plan.docx");
        let mut archive = ZipArchive::new(Cursor::new(sample.to_vec())).unwrap();
        let mut parts = Vec::new();
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).unwrap();
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            parts.push((entry.name().unwrap().to_string(), bytes));
        }
        let complete: Vec<(&str, &[u8])> = parts.iter().map(|(n, b)| (n.as_str(), b.as_slice())).collect();
        assert!(docx_sections(&package(&complete)).is_ok());

        let document = parts.iter_mut().find(|(name, _)| name == "word/document.xml").unwrap();
        let text = String::from_utf8(document.1.clone()).unwrap();
        assert!(text.ends_with("</w:document>"));
        document.1 = text.trim_end_matches("</w:document>").as_bytes().to_vec();
        let cut: Vec<(&str, &[u8])> = parts.iter().map(|(n, b)| (n.as_str(), b.as_slice())).collect();
        assert_eq!(docx_sections(&package(&cut)), Err(ExtractError::Unreadable));
    }
}
