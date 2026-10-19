//! DOCX and PPTX: a ZIP of XML parts (Office Open XML). The parts are read by zip and quick-xml, and only the text
//! is kept: a DOCX opens a section at each heading, a PPTX is one section per slide, in the order of the deck, with
//! the slide's title as the prefix.

use std::collections::HashMap;
use std::io::{Cursor, Read};

use quick_xml::events::attributes::{Attribute, Attributes};
use quick_xml::events::{BytesRef, Event};
use quick_xml::{Reader, XmlVersion};
use zip::ZipArchive;

use super::{ExtractError, tidy};
use crate::contract::Section;

/// The most a part may hold once inflated, and the most of all parts read from one file: a ZIP of a few megabytes
/// can inflate to gigabytes, and the Core would run out of memory reading it.
const MAX_PART_BYTES: u64 = 64 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;
/// Word has nine heading levels.
const MAX_HEADING_LEVEL: u8 = 9;

struct Package {
    archive: ZipArchive<Cursor<Vec<u8>>>,
    read: u64,
}

impl Package {
    fn open(bytes: &[u8]) -> Result<Self, ExtractError> {
        let archive = ZipArchive::new(Cursor::new(bytes.to_vec())).map_err(|_| ExtractError::Unreadable)?;
        Ok(Self { archive, read: 0 })
    }

    /// The part at `name`, or None when the package has no such part.
    fn part(&mut self, name: &str) -> Result<Option<String>, ExtractError> {
        let entry = match self.archive.by_name(name) {
            Ok(entry) => entry,
            Err(zip::result::ZipError::FileNotFound) => return Ok(None),
            Err(_) => return Err(ExtractError::Unreadable),
        };
        let limit = MAX_PART_BYTES.min(MAX_FILE_BYTES.saturating_sub(self.read));
        let mut text = String::new();
        entry
            .take(limit + 1)
            .read_to_string(&mut text)
            .map_err(|_| ExtractError::Unreadable)?;
        if text.len() as u64 > limit {
            return Err(ExtractError::Unreadable);
        }
        self.read += text.len() as u64;
        Ok(Some(text))
    }

    fn required(&mut self, name: &str) -> Result<String, ExtractError> {
        self.part(name)?.ok_or(ExtractError::Unreadable)
    }
}

/// The value of the attribute whose local name is `name` (`w:val` and `val` alike).
fn attribute(attributes: Attributes<'_>, name: &str) -> Option<String> {
    attributes
        .flatten()
        .find(|attribute| attribute.key.local_name().as_ref() == name)
        .and_then(|attribute| text_of(&attribute))
}

fn text_of(attribute: &Attribute<'_>) -> Option<String> {
    attribute
        .normalized_value(XmlVersion::Implicit1_0)
        .ok()
        .map(|value| value.into_owned())
}

/// The character a reference stands for: `&amp;`, `&#233;`. An unknown entity is dropped.
fn reference(reference: &BytesRef<'_>) -> Option<char> {
    if let Ok(Some(c)) = reference.resolve_char_ref() {
        return Some(c);
    }
    match reference.as_ref() {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        _ => None,
    }
}

/// The heading level of each paragraph style of a DOCX, by style id. The id is localized ("Ttulo1" in a Brazilian
/// Word) and the name is not ("heading 1"), so the level comes from the name, or from the style's outline level.
fn heading_styles(styles: &str) -> Result<HashMap<String, u8>, ExtractError> {
    let mut reader = Reader::from_str(styles);
    let mut levels = HashMap::new();
    let mut current: Option<(String, Option<u8>)> = None;
    loop {
        match reader.read_event().map_err(|_| ExtractError::Unreadable)? {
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
    let mut reader = Reader::from_str(&document);
    let mut paragraph = String::new();
    let mut level: Option<u8> = None;
    let mut in_text = false;
    // The cells of the table row being read; a row becomes one line, its cells separated by " | ".
    let mut row: Option<Vec<String>> = None;
    let mut fallback_depth = 0usize;
    loop {
        let event = reader.read_event().map_err(|_| ExtractError::Unreadable)?;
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

/// A PPTX: the slides in the deck's order (`ppt/presentation.xml`), not in the order of their file names, which keep
/// the order the slides were made in.
pub(super) fn pptx_sections(bytes: &[u8]) -> Result<Vec<Section>, ExtractError> {
    let mut package = Package::open(bytes)?;
    let presentation = package.required("ppt/presentation.xml")?;
    let relationships = package.required("ppt/_rels/presentation.xml.rels")?;
    let targets = relationship_targets(&relationships)?;

    let mut sections = Vec::new();
    for id in slide_relationship_ids(&presentation)? {
        let Some(target) = targets.get(&id) else {
            return Err(ExtractError::Unreadable);
        };
        let slide = package.required(&part_name("ppt/", target))?;
        let (title, body) = slide_text(&slide)?;
        let content = tidy(&body.join("\n"));
        if title.is_none() && content.is_empty() {
            continue;
        }
        sections.push(Section {
            level: 1,
            prefix: title,
            content: (!content.is_empty()).then_some(content),
        });
    }
    Ok(sections)
}

/// The name of a part a relationship of a part in `base` points at: `slides/slide1.xml` or `/ppt/slides/slide1.xml`.
fn part_name(base: &str, target: &str) -> String {
    match target.strip_prefix('/') {
        Some(absolute) => absolute.to_string(),
        None => format!("{base}{target}"),
    }
}

fn relationship_targets(relationships: &str) -> Result<HashMap<String, String>, ExtractError> {
    let mut reader = Reader::from_str(relationships);
    let mut targets = HashMap::new();
    loop {
        match reader.read_event().map_err(|_| ExtractError::Unreadable)? {
            Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == "Relationship" => {
                if let (Some(id), Some(target)) = (attribute(e.attributes(), "Id"), attribute(e.attributes(), "Target"))
                {
                    targets.insert(id, target);
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(targets)
}

fn slide_relationship_ids(presentation: &str) -> Result<Vec<String>, ExtractError> {
    let mut reader = Reader::from_str(presentation);
    let mut ids = Vec::new();
    loop {
        match reader.read_event().map_err(|_| ExtractError::Unreadable)? {
            Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == "sldId" => {
                // The relationship is `r:id`; the plain `id` is the slide's number.
                let relationship = e
                    .attributes()
                    .flatten()
                    .find(|a| a.key.local_name().as_ref() == "id" && a.key.prefix().is_some())
                    .and_then(|a| text_of(&a));
                ids.extend(relationship);
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(ids)
}

/// The title of a slide (the text of its title placeholder) and the paragraphs of every other shape, in order.
fn slide_text(slide: &str) -> Result<(Option<String>, Vec<String>), ExtractError> {
    let mut reader = Reader::from_str(slide);
    let mut title: Option<String> = None;
    let mut body = Vec::new();
    // The paragraphs of the shape being read, and whether it is the title placeholder.
    let mut shape: Vec<String> = Vec::new();
    let mut shape_is_title = false;
    let mut shape_depth = 0usize;
    let mut paragraph = String::new();
    let mut in_text = false;
    let mut fallback_depth = 0usize;
    loop {
        let event = reader.read_event().map_err(|_| ExtractError::Unreadable)?;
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
                "sp" | "graphicFrame" => {
                    if shape_depth == 0 {
                        shape.clear();
                        shape_is_title = false;
                    }
                    shape_depth += 1;
                }
                "p" => paragraph.clear(),
                "t" => in_text = true,
                _ => {}
            },
            Event::Empty(e) => match e.local_name().as_ref() {
                "ph" => {
                    let kind = attribute(e.attributes(), "type");
                    shape_is_title |= matches!(kind.as_deref(), Some("title" | "ctrTitle"));
                }
                "br" => paragraph.push('\n'),
                _ => {}
            },
            Event::Text(e) if in_text => paragraph.push_str(&e.xml10_content()),
            Event::GeneralRef(e) if in_text => paragraph.extend(reference(&e)),
            Event::End(e) => match e.local_name().as_ref() {
                "t" => in_text = false,
                "p" => {
                    let text = std::mem::take(&mut paragraph);
                    if shape_depth > 0 {
                        shape.push(text);
                    } else {
                        body.push(text);
                    }
                }
                "sp" | "graphicFrame" => {
                    shape_depth = shape_depth.saturating_sub(1);
                    if shape_depth == 0 {
                        let text = std::mem::take(&mut shape);
                        let joined = tidy(&text.join("\n"));
                        if shape_is_title && title.is_none() && !joined.is_empty() {
                            title = Some(joined.replace('\n', " "));
                        } else {
                            body.extend(text);
                        }
                    }
                }
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    Ok((title, body))
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use zip::write::{SimpleFileOptions, ZipWriter};

    use super::*;

    fn package(parts: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in parts {
            writer.start_file(*name, SimpleFileOptions::default()).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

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

    // fails if: a slide's relationship is resolved against the wrong folder
    #[test]
    fn a_relationship_target_is_a_part_name() {
        assert_eq!(part_name("ppt/", "slides/slide1.xml"), "ppt/slides/slide1.xml");
        assert_eq!(part_name("ppt/", "/ppt/slides/slide9.xml"), "ppt/slides/slide9.xml");
    }
}
