use super::CoreError;
use crate::contract::Section;

pub(super) fn check_length(name: &str, value: &str, min: usize, max: usize) -> Result<(), CoreError> {
    let length = value.chars().count();
    if length < min || length > max {
        return Err(CoreError::InvalidRequest(format!(
            "{name} must have between {min} and {max} characters"
        )));
    }
    Ok(())
}

/// Keeps at most `max_bytes` bytes of the sections' text, in reading order, cutting at a character boundary. Returns
/// the sections kept, the bytes kept and whether anything was cut.
pub(super) fn truncate(sections: Vec<Section>, max_bytes: usize) -> (Vec<Section>, u64, bool) {
    let mut left = max_bytes;
    let mut kept = Vec::with_capacity(sections.len());
    let mut truncated = false;
    for mut section in sections {
        if truncated {
            break;
        }
        for text in [&mut section.prefix, &mut section.content] {
            if let Some(value) = text.as_mut() {
                if truncated {
                    *text = None;
                } else if value.len() > left {
                    value.truncate(char_boundary_at_or_before(value, left));
                    left -= value.len();
                    truncated = true;
                } else {
                    left -= value.len();
                }
            }
        }
        kept.push(section);
    }
    let bytes = (max_bytes - left) as u64;
    (kept, bytes, truncated)
}

fn char_boundary_at_or_before(text: &str, index: usize) -> usize {
    let mut index = index.min(text.len());
    while !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

/// What the index holds of a document: the embedding model, the title and the sections, each part length-prefixed so
/// that moving text from one part to the next changes the hash. The model is part of it because each model has its own
/// collection: after a change of model, the same text has no chunks in the new one and must be embedded again.
/// #323: the date at the source too, which the index keeps in every chunk for the cut by time: a new date is a new
/// revision, written next to the published one and cleaned after the row publishes it, as a new text is.
pub(super) fn revision(model: &str, title: &str, sections: &[Section], updated_at_ms: i64) -> String {
    let mut hasher = blake3::Hasher::new();
    let mut part = |text: &str| {
        hasher.update(&(text.len() as u64).to_le_bytes());
        hasher.update(text.as_bytes());
    };
    part(model);
    part(&updated_at_ms.to_string());
    part(title);
    for section in sections {
        part(&section.level.to_string());
        part(section.prefix.as_deref().unwrap_or("\u{0}"));
        part(section.content.as_deref().unwrap_or("\u{0}"));
    }
    hasher.finalize().to_hex().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn section(content: &str) -> Section {
        Section {
            level: 0,
            prefix: None,
            content: Some(content.to_string()),
        }
    }

    // fails if: the cut lands inside a multi-byte character, or text after the cut is kept
    #[test]
    fn the_text_is_cut_at_the_limit_on_a_character_boundary() {
        let (kept, bytes, truncated) = truncate(vec![section("abcé"), section("after the cut")], 4);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].content.as_deref(), Some("abc"));
        assert_eq!(bytes, 3);
        assert!(truncated);
    }

    // fails if: a text within the limit is reported as cut, or loses a section
    #[test]
    fn a_text_within_the_limit_is_kept_whole() {
        let (kept, bytes, truncated) = truncate(vec![section("abc"), section("de")], 5);
        assert_eq!(
            kept.iter()
                .map(|s| s.content.as_deref().unwrap_or(""))
                .collect::<Vec<_>>(),
            vec!["abc", "de"]
        );
        assert_eq!(bytes, 5);
        assert!(!truncated);
    }
}
