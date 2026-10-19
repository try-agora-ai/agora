//! DOCX and PPTX are a ZIP of XML parts (Office Open XML), read by zip and quick-xml. What both readers share: the
//! package, with its limits on inflating, and the reading of a part's XML.

use std::io::{Cursor, Read};

use quick_xml::events::attributes::{Attribute, Attributes};
use quick_xml::events::{BytesRef, Event};
use quick_xml::{Reader, XmlVersion};
use zip::ZipArchive;

use super::ExtractError;

/// The most a part may hold once inflated, and the most of all parts read from one file: a ZIP of a few megabytes
/// can inflate to gigabytes, and the Core would run out of memory reading it.
pub(super) const MAX_PART_BYTES: u64 = 64 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;

pub(super) struct Package {
    archive: ZipArchive<Cursor<Vec<u8>>>,
    read: u64,
}

impl Package {
    pub(super) fn open(bytes: &[u8]) -> Result<Self, ExtractError> {
        let archive = ZipArchive::new(Cursor::new(bytes.to_vec())).map_err(|_| ExtractError::Unreadable)?;
        Ok(Self { archive, read: 0 })
    }

    /// The part at `name`, or None when the package has no such part.
    pub(super) fn part(&mut self, name: &str) -> Result<Option<String>, ExtractError> {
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

    pub(super) fn required(&mut self, name: &str) -> Result<String, ExtractError> {
        self.part(name)?.ok_or(ExtractError::Unreadable)
    }
}

/// A part's events, refusing a part cut short: quick-xml takes the end of the input for the end of the document, even
/// with its root element still open, and a file cut in the middle would be read as a whole one.
pub(super) struct Xml<'a> {
    reader: Reader<&'a [u8]>,
    depth: usize,
    root_closed: bool,
}

impl<'a> Xml<'a> {
    pub(super) fn new(xml: &'a str) -> Self {
        Self {
            reader: Reader::from_str(xml),
            depth: 0,
            root_closed: false,
        }
    }

    pub(super) fn next(&mut self) -> Result<Event<'a>, ExtractError> {
        let event = self.reader.read_event().map_err(|_| ExtractError::Unreadable)?;
        match &event {
            Event::Start(_) => self.depth += 1,
            Event::End(_) => {
                self.depth = self.depth.saturating_sub(1);
                self.root_closed |= self.depth == 0;
            }
            Event::Empty(_) => self.root_closed |= self.depth == 0,
            Event::Eof if self.depth > 0 || !self.root_closed => return Err(ExtractError::Unreadable),
            _ => {}
        }
        Ok(event)
    }
}

/// The value of the attribute whose local name is `name` (`w:val` and `val` alike).
pub(super) fn attribute(attributes: Attributes<'_>, name: &str) -> Option<String> {
    attributes
        .flatten()
        .find(|attribute| attribute.key.local_name().as_ref() == name)
        .and_then(|attribute| text_of(&attribute))
}

pub(super) fn text_of(attribute: &Attribute<'_>) -> Option<String> {
    attribute
        .normalized_value(XmlVersion::Implicit1_0)
        .ok()
        .map(|value| value.into_owned())
}

/// The character a reference stands for: `&amp;`, `&#233;`. An unknown entity is dropped.
pub(super) fn reference(reference: &BytesRef<'_>) -> Option<char> {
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

/// A ZIP of `parts`, as a DOCX or a PPTX is.
#[cfg(test)]
pub(super) fn package(parts: &[(&str, &[u8])]) -> Vec<u8> {
    use std::io::Write;

    use zip::write::{SimpleFileOptions, ZipWriter};

    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in parts {
        writer.start_file(*name, SimpleFileOptions::default()).unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}
