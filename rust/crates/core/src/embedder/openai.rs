use serde::{Deserialize, Serialize};

use super::{BoxFuture, EmbedError, Embedder, Embeddings};

const MODEL: &str = "text-embedding-3-small";
const DIMENSIONS: u64 = 1536;

/// OpenAI `text-embedding-3-small` (#2, "Decisões já tomadas"), over its HTTP API.
pub struct OpenAiEmbedder {
    client: reqwest::Client,
    base_url: String,
    api_key: String,
}

impl OpenAiEmbedder {
    pub fn new(api_key: String) -> Self {
        Self::with_base_url(api_key, "https://api.openai.com/v1".to_string())
    }

    pub fn with_base_url(api_key: String, base_url: String) -> Self {
        Self {
            client: reqwest::Client::new(),
            base_url,
            api_key,
        }
    }
}

#[derive(Serialize)]
struct Request<'a> {
    model: &'a str,
    input: &'a [String],
}

#[derive(Deserialize)]
struct Response {
    data: Vec<Item>,
    usage: Usage,
}

#[derive(Deserialize)]
struct Item {
    index: usize,
    embedding: Vec<f32>,
}

#[derive(Deserialize)]
struct Usage {
    total_tokens: u64,
}

impl Embedder for OpenAiEmbedder {
    fn model(&self) -> &str {
        MODEL
    }

    fn dimensions(&self) -> u64 {
        DIMENSIONS
    }

    fn embed<'a>(&'a self, texts: &'a [String]) -> BoxFuture<'a, Result<Embeddings, EmbedError>> {
        Box::pin(async move {
            let response = self
                .client
                .post(format!("{}/embeddings", self.base_url))
                .bearer_auth(&self.api_key)
                .json(&Request {
                    model: MODEL,
                    input: texts,
                })
                .send()
                .await
                .map_err(|error| EmbedError::Http(error.status().map(|s| s.as_u16())))?;
            if !response.status().is_success() {
                return Err(EmbedError::Http(Some(response.status().as_u16())));
            }
            let body: Response = response.json().await.map_err(|_| EmbedError::UnexpectedResponse)?;
            let mut items = body.data;
            items.sort_by_key(|item| item.index);
            let in_order = items.iter().enumerate().all(|(i, item)| item.index == i);
            let sized = items.iter().all(|item| item.embedding.len() as u64 == DIMENSIONS);
            if items.len() != texts.len() || !in_order || !sized {
                return Err(EmbedError::UnexpectedResponse);
            }
            Ok(Embeddings {
                vectors: items.into_iter().map(|item| item.embedding).collect(),
                tokens: body.usage.total_tokens,
            })
        })
    }
}
