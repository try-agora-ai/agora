#![cfg(test)]
mod common;

use common::{TestCore, document, workspace};
use serde_json::{Value, json};

// #372, ADR-0128: each chunk keeps the model of its vector. A search reads only the vectors of the Core's model, a
// write under another model replaces the document's chunks, and a removal deletes them whatever their model.

fn page(ws: &str, ds: &str, text: &str, version: i64) -> Value {
    let mut body = document(ws, ds, "page", &["page"], &[json!({ "level": 0, "content": text })]);
    body["version"] = json!(version);
    body
}

fn chunk(text: &str) -> String {
    format!("Title of page\n{text}\n")
}

const A: &str = "The offsite is in Lisbon.";

// fails if: a search compares the query with vectors of another model, or a document written under another model
// keeps the chunks of the model before
#[tokio::test]
async fn a_document_is_found_by_the_new_model_only_once_written_again_and_keeps_only_its_chunks() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    let second = first.restart_with_model("fake-v2").await;

    let before = second.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    let (status, body) = second.post("/v1/documents", &page(&ws, &ds, A, 2)).await;
    let after = second.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    let mut db = second.connect_as_admin().await;
    let models: Vec<String> = sqlx::query_scalar("SELECT model FROM chunk WHERE workspace_id = $1::uuid")
        .bind(ws.trim_start_matches("workspace_"))
        .fetch_all(&mut db)
        .await
        .expect("read the models");

    assert_eq!(before, Vec::<String>::new());
    assert_eq!((status, body["embedded_chunks"].as_u64()), (200, Some(1)), "{body}");
    assert_eq!(after, vec![chunk(A)]);
    assert_eq!(models, vec!["fake-v2".to_string()]);
}

// fails if: the removal deletes only the chunks of the model the Core uses now
#[tokio::test]
async fn a_removal_after_a_change_of_model_deletes_the_chunks_of_the_model_before() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    let second = first.restart_with_model("fake-v2").await;

    let (status, body) = second
        .post(
            "/v1/documents/remove",
            &json!({ "workspace_id": ws, "data_source_id": ds, "document_id": "page", "version": 2 }),
        )
        .await;

    assert_eq!((status, &body["removed"]), (200, &json!(true)), "{body}");
    assert_eq!(second.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(
        first.search("offsite", &ws, json!([{ "data_source_id": ds }])).await,
        Vec::<String>::new()
    );
}
