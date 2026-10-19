//! A PPTX's text: one section per slide, in the order of the deck, with the slide's title as the prefix.

use std::collections::HashMap;

use quick_xml::events::Event;

use super::ooxml::{Package, Xml, attribute, reference, text_of};
use super::{ExtractError, tidy};
use crate::contract::Section;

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
    let mut reader = Xml::new(relationships);
    let mut targets = HashMap::new();
    loop {
        match reader.next()? {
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
    let mut reader = Xml::new(presentation);
    let mut ids = Vec::new();
    loop {
        match reader.next()? {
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
    let mut reader = Xml::new(slide);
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
        let event = reader.next()?;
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

/// A PPTX of `slides`, in order.
#[cfg(test)]
pub(super) fn deck(slides: &[&str]) -> Vec<u8> {
    use super::ooxml::package;

    let ids: String = (1..=slides.len())
        .map(|n| format!(r#"<p:sldId id="{}" r:id="rId{n}"/>"#, 255 + n))
        .collect();
    let presentation = format!(
        r#"<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>{ids}</p:sldIdLst></p:presentation>"#
    );
    let targets: String = (1..=slides.len())
        .map(|n| format!(r#"<Relationship Id="rId{n}" Target="slides/slide{n}.xml"/>"#))
        .collect();
    let relationships = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{targets}</Relationships>"#
    );
    let names: Vec<String> = (1..=slides.len()).map(|n| format!("ppt/slides/slide{n}.xml")).collect();
    let mut parts: Vec<(&str, &[u8])> = vec![
        ("ppt/presentation.xml", presentation.as_bytes()),
        ("ppt/_rels/presentation.xml.rels", relationships.as_bytes()),
    ];
    parts.extend(
        names
            .iter()
            .zip(slides)
            .map(|(name, slide)| (name.as_str(), slide.as_bytes())),
    );
    package(&parts)
}

#[cfg(test)]
mod tests {
    use super::*;

    // fails if: a slide's relationship is resolved against the wrong folder
    #[test]
    fn a_relationship_target_is_a_part_name() {
        assert_eq!(part_name("ppt/", "slides/slide1.xml"), "ppt/slides/slide1.xml");
        assert_eq!(part_name("ppt/", "/ppt/slides/slide9.xml"), "ppt/slides/slide9.xml");
    }

    // fails if: a slide cut short is read as a whole one
    #[test]
    fn a_pptx_whose_slide_is_cut_short_is_unreadable() {
        let slide = r#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>
            <p:sp><p:txBody><a:p><a:r><a:t>Kiwi</a:t></a:r></a:p></p:txBody></p:sp>"#;
        let bytes = deck(&[slide]);
        assert_eq!(pptx_sections(&bytes), Err(ExtractError::Unreadable));
        let whole = format!("{slide}</p:spTree></p:cSld></p:sld>");
        assert!(pptx_sections(&deck(&[&whole])).is_ok());
    }
}
