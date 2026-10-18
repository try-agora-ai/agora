#![cfg(test)]
use std::sync::{Arc, Mutex};

use agora_core::embedder::{EmbedError, Embedder, OpenAiEmbedder};
use axum::Json;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use serde_json::{Value, json};

/// A stand-in for OpenAI's `/embeddings` at the network edge: it records what it got and answers out of order.
async fn fake_openai(status: StatusCode) -> (String, Arc<Mutex<Vec<(String, Value)>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let recorded = seen.clone();
    let app = axum::Router::new().route(
        "/v1/embeddings",
        post(move |headers: HeaderMap, Json(body): Json<Value>| {
            let recorded = recorded.clone();
            async move {
                let auth = headers
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                recorded.lock().unwrap().push((auth, body.clone()));
                let count = body["input"].as_array().map_or(0, Vec::len);
                let data: Vec<Value> = (0..count)
                    .rev()
                    .map(|i| json!({ "index": i, "embedding": vec![i as f32; 1536], "object": "embedding" }))
                    .collect();
                (
                    status,
                    Json(json!({ "data": data, "usage": { "prompt_tokens": 7, "total_tokens": 7 } })),
                )
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, seen)
}

// fails if: the request leaves out the model or the key, or the vectors come back in the order OpenAI sent them
#[tokio::test]
async fn the_openai_embedder_sends_the_model_and_returns_vectors_in_input_order() {
    let (url, seen) = fake_openai(StatusCode::OK).await;
    let embedder = OpenAiEmbedder::with_base_url("sk-test".to_string(), url);

    let embeddings = embedder
        .embed(&["first".to_string(), "second".to_string()])
        .await
        .unwrap();

    let seen = seen.lock().unwrap().clone();
    assert_eq!(
        seen,
        vec![(
            "Bearer sk-test".to_string(),
            json!({ "model": "text-embedding-3-small", "input": ["first", "second"] })
        )]
    );
    assert_eq!(
        embeddings.vectors.iter().map(|v| v[0]).collect::<Vec<_>>(),
        vec![0.0, 1.0]
    );
    assert_eq!(embeddings.tokens, 7);
}

// fails if: an error from OpenAI is taken as an answer
#[tokio::test]
async fn an_error_status_from_openai_is_an_error() {
    let (url, _) = fake_openai(StatusCode::UNAUTHORIZED).await;
    let embedder = OpenAiEmbedder::with_base_url("sk-wrong".to_string(), url);

    let error = embedder.embed(&["text".to_string()]).await.unwrap_err();

    assert!(matches!(error, EmbedError::Http(Some(401))), "{error:?}");
}
