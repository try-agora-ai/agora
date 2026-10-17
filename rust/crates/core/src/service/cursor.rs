/// The page cursor: the (title, id) of the last node, as hex of a JSON pair, opaque to callers.
pub(super) fn encode_cursor(title: &str, id: &str) -> String {
    let json = serde_json::to_string(&(title, id)).unwrap_or_default();
    json.bytes().map(|b| format!("{b:02x}")).collect()
}

pub(super) fn decode_cursor(cursor: &str) -> Option<(String, String)> {
    if !cursor.len().is_multiple_of(2) {
        return None;
    }
    let bytes: Option<Vec<u8>> = (0..cursor.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(cursor.get(i..i + 2)?, 16).ok())
        .collect();
    serde_json::from_slice(&bytes?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cursor_round_trips_and_garbage_is_refused() {
        let cursor = encode_cursor("Título", "page-1");
        assert_eq!(
            decode_cursor(&cursor),
            Some(("Título".to_string(), "page-1".to_string()))
        );
        assert_eq!(decode_cursor("zz"), None);
    }
}
