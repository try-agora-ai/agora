//! The embedding model, behind a trait of ours (AGENTS.md: replaceable third parties stay behind our interface). The
//! OpenAI implementation is the only code that knows OpenAI's API.

mod fake;
mod openai;

use std::fmt;
use std::future::Future;
use std::pin::Pin;

pub use fake::FakeEmbedder;
pub use openai::OpenAiEmbedder;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The vectors of a batch of texts, in the same order, and the tokens the model billed for them.
#[derive(Debug)]
pub struct Embeddings {
    pub vectors: Vec<Vec<f32>>,
    pub tokens: u64,
}

/// Why a call to the model failed; never carries the texts sent.
#[derive(Debug)]
pub enum EmbedError {
    Http(Option<u16>),
    UnexpectedResponse,
}

impl fmt::Display for EmbedError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Http(Some(status)) => write!(f, "embedding request failed with status {status}"),
            Self::Http(None) => write!(f, "embedding request failed before a response"),
            Self::UnexpectedResponse => write!(f, "embedding response did not match the request"),
        }
    }
}

impl std::error::Error for EmbedError {}

pub trait Embedder: Send + Sync {
    /// The model's name, kept with each vector: vectors of two models do not compare, and each model has its own index.
    fn model(&self) -> &str;
    fn dimensions(&self) -> u64;
    fn embed<'a>(&'a self, texts: &'a [String]) -> BoxFuture<'a, Result<Embeddings, EmbedError>>;
}
