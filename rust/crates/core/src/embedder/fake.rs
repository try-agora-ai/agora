use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use super::{BoxFuture, EmbedError, Embedder, Embeddings};

const DIMENSIONS: usize = 256;

/// A deterministic embedder for the tests and for running without a key: each word adds to one coordinate, so texts
/// that share words get close vectors. It counts what it is asked, so a test can prove that nothing was embedded.
#[derive(Clone, Default)]
pub struct FakeEmbedder {
    calls: Arc<AtomicU64>,
    texts: Arc<AtomicU64>,
}

impl FakeEmbedder {
    /// How many times `embed` was called.
    pub fn calls(&self) -> u64 {
        self.calls.load(Ordering::SeqCst)
    }

    /// How many texts were embedded, over all calls.
    pub fn texts(&self) -> u64 {
        self.texts.load(Ordering::SeqCst)
    }

    pub fn vector(text: &str) -> Vec<f32> {
        let mut vector = vec![0f32; DIMENSIONS];
        for word in text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()) {
            let slot = fnv1a(&word.to_lowercase()) % DIMENSIONS as u64;
            vector[slot as usize] += 1.0;
        }
        let norm = vector.iter().map(|v| v * v).sum::<f32>().sqrt();
        if norm == 0.0 {
            // A text without words still needs a direction: cosine distance is undefined for a zero vector.
            vector[0] = 1.0;
            return vector;
        }
        vector.iter().map(|v| v / norm).collect()
    }
}

/// FNV-1a: stable across runs and machines, unlike the standard library's hasher.
fn fnv1a(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

impl Embedder for FakeEmbedder {
    fn model(&self) -> &str {
        "fake-v1"
    }

    fn dimensions(&self) -> u64 {
        DIMENSIONS as u64
    }

    fn embed<'a>(&'a self, texts: &'a [String]) -> BoxFuture<'a, Result<Embeddings, EmbedError>> {
        Box::pin(async move {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.texts.fetch_add(texts.len() as u64, Ordering::SeqCst);
            Ok(Embeddings {
                vectors: texts.iter().map(|text| Self::vector(text)).collect(),
                tokens: texts.iter().map(|text| text.split_whitespace().count() as u64).sum(),
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cosine(a: &[f32], b: &[f32]) -> f32 {
        a.iter().zip(b).map(|(x, y)| x * y).sum()
    }

    // fails if: the fake does not bring texts with words in common closer, so search tests would pass by chance
    #[test]
    fn texts_with_words_in_common_are_closer_than_unrelated_texts() {
        let query = FakeEmbedder::vector("pricing of the enterprise plan");
        let related = FakeEmbedder::vector("The enterprise plan pricing is per seat.");
        let unrelated = FakeEmbedder::vector("Holiday calendar for the Lisbon office.");
        assert!(cosine(&query, &related) > 0.5);
        assert!(cosine(&query, &unrelated) < 0.3);
        assert_eq!(FakeEmbedder::vector("Same words"), FakeEmbedder::vector("same WORDS"));
    }
}
