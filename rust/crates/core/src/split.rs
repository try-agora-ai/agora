// Derived from the Dust core: core/src/data_sources/splitter.rs, commit 97790b47b2b9f71777e04b97e5bc8e2aa5a32963.
// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to Cargo.toml.

//! Splits a document into chunks of at most `max_tokens` tokens, keeping each section's inherited prefixes (the
//! title first) at the head of every chunk made from it.

use crate::contract::Section;

/// The chunk size of the index (#238): 512 tokens of the embedding model's tokenizer.
pub const CHUNK_TOKENS: usize = 512;

/// A section and the sections under it.
#[derive(Clone, Debug, PartialEq)]
pub struct SectionTree {
    pub prefix: Option<String>,
    pub content: Option<String>,
    pub sections: Vec<SectionTree>,
}

#[derive(Debug, PartialEq)]
pub enum SplitError {
    PrefixesTooLong,
    Undecodable,
}

/// Tokenizer of the embedding model: `text-embedding-3-small` uses cl100k.
pub struct Tokenizer(&'static tiktoken_rs::CoreBPE);

impl Tokenizer {
    pub fn cl100k() -> Self {
        Self(tiktoken_rs::cl100k_base_singleton())
    }

    pub fn encode(&self, text: &str) -> Vec<u32> {
        self.0.encode_ordinary(text)
    }

    fn decode(&self, tokens: &[u32]) -> Option<String> {
        self.0.decode(tokens).ok()
    }
}

/// The tree of a document: the title is the root's prefix, and the flat sections nest by `level`. Prefixes and
/// contents end with a newline, so that a heading never runs into the text after it.
pub fn document_tree(title: &str, sections: &[Section]) -> SectionTree {
    let root = SectionTree {
        prefix: line(Some(title)),
        content: None,
        sections: vec![],
    };
    // The open sections, from the root to the last one read: a section closes when one at its level or above comes.
    let mut open: Vec<(i32, SectionTree)> = vec![(-1, root)];
    for section in sections {
        let level = i32::from(section.level);
        close_down_to(&mut open, level);
        let node = SectionTree {
            prefix: line(section.prefix.as_deref()),
            content: line(section.content.as_deref()),
            sections: vec![],
        };
        open.push((level, node));
    }
    close_down_to(&mut open, -1);
    open.pop().map(|(_, root)| root).unwrap_or(SectionTree {
        prefix: None,
        content: None,
        sections: vec![],
    })
}

fn close_down_to(open: &mut Vec<(i32, SectionTree)>, level: i32) {
    while open.len() > 1 && open.last().is_some_and(|(open_level, _)| *open_level >= level) {
        if let Some((_, closed)) = open.pop()
            && let Some((_, parent)) = open.last_mut()
        {
            parent.sections.push(closed);
        }
    }
}

fn line(text: Option<&str>) -> Option<String> {
    match text {
        None | Some("") => None,
        Some(text) if text.ends_with('\n') => Some(text.to_string()),
        Some(text) => Some(format!("{text}\n")),
    }
}

/// Splits the tree into chunks of at most `max_tokens` tokens. Chunks that are only whitespace are dropped.
pub fn split(tokenizer: &Tokenizer, max_tokens: usize, tree: &SectionTree) -> Result<Vec<String>, SplitError> {
    let mut tree = tree.clone();
    // A title of more than a quarter of a chunk is shortened: Dust refuses prefixes of more than half a chunk, and a
    // document must not be refused for its title alone.
    if let Some(prefix) = tree.prefix.as_mut() {
        let tokens = tokenizer.encode(prefix);
        if tokens.len() > max_tokens / 4 {
            let (kept, _, _) = decode_with_remainder(tokenizer, &tokens[..max_tokens / 4])?;
            *prefix = format!("{}\n", kept.trim_end());
        }
    }
    let tokenized = TokenizedSection::from(tokenizer, max_tokens, vec![], &tree, String::new())?;
    Ok(tokenized
        .chunks()
        .into_iter()
        .map(|t| t.text)
        .filter(|text| !text.trim().is_empty())
        .collect())
}

#[derive(Debug, Clone)]
struct TokenizedText {
    text: String,
    tokens: Vec<u32>,
}

impl TokenizedText {
    fn from(tokenizer: &Tokenizer, text: Option<&String>) -> Option<Self> {
        text.map(|text| Self {
            text: text.clone(),
            tokens: tokenizer.encode(text),
        })
    }
}

/// Decodes a run of tokens, giving back up to a few tokens at the end when the run stops inside a character.
fn decode_with_remainder(tokenizer: &Tokenizer, chunk: &[u32]) -> Result<(String, Vec<u32>, Vec<u32>), SplitError> {
    // The maximum number of tokens to slide the window by when decoding fails.
    const MAX_ERROR_SLIDE: usize = 4;
    let mut end = chunk.len();
    while end > 0 {
        if chunk.len() - end > MAX_ERROR_SLIDE {
            return Err(SplitError::Undecodable);
        }
        if let Some(decoded) = tokenizer.decode(&chunk[..end]) {
            return Ok((decoded, chunk[..end].to_vec(), chunk[end..].to_vec()));
        }
        end -= 1;
    }
    Err(SplitError::Undecodable)
}

/// Splits a text into chunks of at most `max_chunk_size` tokens, balanced to avoid a small trailing chunk.
fn split_text(tokenizer: &Tokenizer, max_chunk_size: usize, text: &str) -> Result<Vec<TokenizedText>, SplitError> {
    let mut encoded = tokenizer.encode(text);
    let mut splits = vec![];
    let target_chunk_size = encoded.len() / (encoded.len() / max_chunk_size + 1);
    while !encoded.is_empty() {
        let size = target_chunk_size.min(encoded.len());
        let (decoded, chunk, remainder) = decode_with_remainder(tokenizer, &encoded[..size])?;
        let taken = size - remainder.len();
        if taken == 0 {
            return Err(SplitError::Undecodable);
        }
        splits.push(TokenizedText {
            text: decoded,
            tokens: chunk,
        });
        encoded = encoded[taken..].to_vec();
    }
    Ok(splits)
}

/// A section tree where each node holds its tokenized inherited prefixes and content.
///
/// While building it, the content of a node is split into children (without prefixes of their own) whenever it
/// does not fit in `max_chunk_size` with the inherited prefixes, and a node with both a prefix and content gets the
/// content as a child. Invariants:
/// - every content plus its inherited prefixes fits in `max_chunk_size`;
/// - only leaves have content;
/// - a depth-first walk keeps the order of the original document;
/// - `tokens_count` is the size of the whole node rendered as one chunk, prefixes included.
#[derive(Debug, Clone)]
struct TokenizedSection {
    max_chunk_size: usize,
    prefixes: Vec<(String, TokenizedText)>,
    tokens_count: usize,
    content: Option<TokenizedText>,
    sections: Vec<TokenizedSection>,
}

impl TokenizedSection {
    fn from(
        tokenizer: &Tokenizer,
        max_chunk_size: usize,
        mut prefixes: Vec<(String, TokenizedText)>,
        section: &SectionTree,
        path: String,
    ) -> Result<Self, SplitError> {
        let prefix = TokenizedText::from(tokenizer, section.prefix.as_ref());
        let mut content = TokenizedText::from(tokenizer, section.content.as_ref());

        if let Some(prefix) = prefix.as_ref() {
            prefixes.push((path.clone(), prefix.clone()));
        }
        let prefixes_tokens_count = prefixes.iter().map(|(_, p)| p.tokens.len()).sum::<usize>();
        if prefixes_tokens_count >= max_chunk_size / 2 {
            return Err(SplitError::PrefixesTooLong);
        }

        let mut sections: Vec<TokenizedSection> = vec![];
        if let Some(c) = content.as_ref()
            && ((c.tokens.len() + prefixes_tokens_count) > max_chunk_size
                || !section.sections.is_empty()
                || prefix.is_some())
        {
            let effective_max_chunk_size = max_chunk_size - prefixes_tokens_count;
            let splits = if c.tokens.len() > effective_max_chunk_size {
                split_text(tokenizer, effective_max_chunk_size, &c.text)?
            } else {
                vec![c.clone()]
            };
            sections.extend(splits.into_iter().map(|t| TokenizedSection {
                max_chunk_size,
                prefixes: prefixes.clone(),
                tokens_count: prefixes_tokens_count + t.tokens.len(),
                content: Some(t),
                sections: vec![],
            }));
            content = None;
        }

        for (i, s) in section.sections.iter().enumerate() {
            sections.push(TokenizedSection::from(
                tokenizer,
                max_chunk_size,
                prefixes.clone(),
                s,
                format!("{path}/{i}"),
            )?);
        }

        let tokens_count = prefixes_tokens_count
            + match content.as_ref() {
                Some(c) => c.tokens.len(),
                // The children repeat the prefixes, which the node would render once.
                None => sections.iter().map(|s| s.tokens_count).sum::<usize>() - sections.len() * prefixes_tokens_count,
            };
        Ok(TokenizedSection {
            max_chunk_size,
            prefixes,
            tokens_count,
            content,
            sections,
        })
    }

    fn dfs(&self) -> Vec<&Self> {
        let mut res = vec![self];
        for section in &self.sections {
            res.extend(section.dfs());
        }
        res
    }

    /// Renders a node as one chunk, each inherited prefix once.
    fn chunk(&self) -> TokenizedText {
        let mut seen_prefixes: Vec<&str> = vec![];
        let mut text = String::new();
        let mut tokens: Vec<u32> = vec![];
        for s in self.dfs() {
            for (path, p) in &s.prefixes {
                if !seen_prefixes.contains(&path.as_str()) {
                    seen_prefixes.push(path);
                    tokens.extend(&p.tokens);
                    text += &p.text;
                }
            }
            if let Some(c) = s.content.as_ref() {
                tokens.extend(&c.tokens);
                text += &c.text;
            }
        }
        TokenizedText { text, tokens }
    }

    /// A node that fits is one chunk. Otherwise its children are grouped greedily, in order, into selections that
    /// fit; a child that does not fit alone is split on its own.
    fn chunks(self) -> Vec<TokenizedText> {
        if self.tokens_count <= self.max_chunk_size {
            return vec![self.chunk()];
        }
        let mut results: Vec<TokenizedText> = vec![];
        let max_chunk_size = self.max_chunk_size;
        let prefixes = self.prefixes.clone();
        let prefixes_tokens_count = self.prefixes.iter().map(|(_, p)| p.tokens.len()).sum::<usize>();
        let mut selection: Vec<TokenizedSection> = vec![];
        let mut selection_tokens_count: usize = prefixes_tokens_count;

        let flush = |selection: &mut Vec<TokenizedSection>, count: &mut usize, results: &mut Vec<TokenizedText>| {
            if !selection.is_empty() {
                results.extend(
                    TokenizedSection {
                        max_chunk_size,
                        prefixes: prefixes.clone(),
                        tokens_count: *count,
                        content: None,
                        sections: std::mem::take(selection),
                    }
                    .chunks(),
                );
                *count = prefixes_tokens_count;
            }
        };

        for s in self.sections {
            if s.tokens_count > max_chunk_size {
                flush(&mut selection, &mut selection_tokens_count, &mut results);
                results.extend(s.chunks());
            } else {
                if selection_tokens_count + s.tokens_count - prefixes_tokens_count > max_chunk_size {
                    flush(&mut selection, &mut selection_tokens_count, &mut results);
                }
                selection_tokens_count += s.tokens_count - prefixes_tokens_count;
                selection.push(s);
            }
        }
        flush(&mut selection, &mut selection_tokens_count, &mut results);
        results
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn section(level: u8, prefix: Option<&str>, content: Option<&str>) -> Section {
        Section {
            level,
            prefix: prefix.map(str::to_string),
            content: content.map(str::to_string),
        }
    }

    fn leaf(prefix: Option<&str>, content: Option<&str>, sections: Vec<SectionTree>) -> SectionTree {
        SectionTree {
            prefix: prefix.map(str::to_string),
            content: content.map(str::to_string),
            sections,
        }
    }

    // fails if: a section is attached to the wrong parent, so it loses the heading it sits under
    #[test]
    fn flat_sections_nest_under_the_nearest_lower_level_with_the_title_on_top() {
        let tree = document_tree(
            "Handbook",
            &[
                section(0, Some("# Intro"), Some("Hello")),
                section(1, Some("## Details"), Some("More")),
                section(0, Some("# Other"), None),
            ],
        );
        assert_eq!(
            tree,
            leaf(
                Some("Handbook\n"),
                None,
                vec![
                    leaf(
                        Some("# Intro\n"),
                        Some("Hello\n"),
                        vec![leaf(Some("## Details\n"), Some("More\n"), vec![])]
                    ),
                    leaf(Some("# Other\n"), None, vec![]),
                ]
            )
        );
    }

    // fails if: a chunk passes the token limit, or a chunk made from the middle of a long text loses the title
    #[test]
    fn every_chunk_starts_with_the_title_and_holds_within_the_limit() {
        let tokenizer = Tokenizer::cl100k();
        let text = "The quarterly report shows growth in every region. ".repeat(200);
        let tree = document_tree("Quarterly report", &[section(0, None, Some(&text))]);

        let chunks = split(&tokenizer, 64, &tree).unwrap();

        assert_eq!(chunks.len(), 32);
        for chunk in &chunks {
            assert!(chunk.starts_with("Quarterly report\n"), "{chunk:?}");
            assert!(tokenizer.encode(chunk).len() <= 64);
        }
        let rebuilt: String = chunks
            .iter()
            .map(|c| c.trim_start_matches("Quarterly report\n"))
            .collect();
        assert_eq!(rebuilt, format!("{text}\n"));
    }

    // From Dust's tests (test_splitter_v0_sections_normal): a section that fits stays whole, with its prefixes.
    #[test]
    fn sections_that_fit_are_grouped_under_their_prefixes() {
        let tree = leaf(
            Some("# title\n"),
            Some("A line.\nAnother line.\n"),
            vec![
                leaf(Some("# p1\n"), Some("A paragraph\nAnother paragraph.\n"), vec![]),
                leaf(Some("# p2 alone\n"), None, vec![]),
            ],
        );
        assert_eq!(
            split(&Tokenizer::cl100k(), 18, &tree).unwrap(),
            vec![
                "# title\nA line.\nAnother line.\n",
                "# title\n# p1\nA paragraph\nAnother paragraph.\n# p2 alone\n"
            ]
        );
    }

    // From Dust's tests (test_splitter_one_utf8_char_maps_to_multiple_tokens): a cut inside a character backs off.
    #[test]
    fn a_character_spread_over_several_tokens_is_never_cut() {
        let tree = leaf(None, Some("🔥🔥"), vec![]);
        assert_eq!(split(&Tokenizer::cl100k(), 4, &tree).unwrap(), vec!["🔥", "🔥"]);
    }

    // From Dust's tests (test_splitter_v0_unaligned_content).
    #[test]
    fn a_text_without_spaces_is_split_in_balanced_chunks() {
        let tree = leaf(None, Some("asdjqweiozclknasidjhqlkdnaljch\n"), vec![]);
        assert_eq!(
            split(&Tokenizer::cl100k(), 8, &tree).unwrap(),
            vec!["asdjqweioz", "clknasidjh", "qlkdnaljch\n"]
        );
    }

    // fails if: a title longer than half a chunk makes the whole document fail instead of being shortened
    #[test]
    fn a_very_long_title_is_shortened_instead_of_refusing_the_document() {
        let title = "word ".repeat(400);
        let tree = document_tree(&title, &[section(0, None, Some("Body text."))]);
        let chunks = split(&Tokenizer::cl100k(), CHUNK_TOKENS, &tree).unwrap();
        assert_eq!(chunks.len(), 1);
        assert!(chunks[0].ends_with("Body text.\n"));
        assert!(Tokenizer::cl100k().encode(&chunks[0]).len() <= CHUNK_TOKENS);
    }
}
