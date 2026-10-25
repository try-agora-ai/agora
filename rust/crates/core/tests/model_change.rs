#![cfg(test)]
mod common;

use std::sync::Arc;
use std::time::Duration;

use common::held_delete::HeldDelete;
use common::{TestCore, document, workspace};
use serde_json::{Value, json};

// #372: each Qdrant collection is one embedding model's (`<prefix>_<model>`). A document's chunks stay in the collection
// that wrote them until the Core moves them, so every cleanup of the document must reach that one, whatever model the
// Core uses when it runs.

fn page(ws: &str, ds: &str, text: &str, version: i64) -> Value {
    let mut body = document(ws, ds, "page", &["page"], &[json!({ "level": 0, "content": text })]);
    body["version"] = json!(version);
    body
}

fn removal(ws: &str, ds: &str, version: i64) -> Value {
    json!({ "workspace_id": ws, "data_source_id": ds, "document_id": "page", "version": version })
}

fn chunk(text: &str) -> String {
    format!("Title of page\n{text}\n")
}

const A: &str = "The offsite is in Lisbon.";
const B: &str = "The offsite moved to Porto.";
const C: &str = "The offsite is back, in Coimbra.";

const REFUSE_THE_VERSION: &str = "CREATE FUNCTION refuse_the_version() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'the test refuses the version'; END $$;
     CREATE TRIGGER refuse_the_version BEFORE INSERT OR UPDATE ON document_version FOR EACH ROW
       EXECUTE FUNCTION refuse_the_version();";
const ACCEPT_THE_VERSION: &str =
    "DROP TRIGGER refuse_the_version ON document_version; DROP FUNCTION refuse_the_version();";

// fails if: the removal cleans the collection of the model the Core uses at the removal, and the chunks written under
// the model before stay in its collection
#[tokio::test]
async fn a_removal_interrupted_after_a_change_of_model_and_repeated_leaves_no_chunk_in_the_first_collection() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    let (status, body) = first.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    assert_eq!(status, 200, "{body}");
    let second = first.restart_with_model("fake-v2").await;
    second.execute_as_admin(REFUSE_THE_VERSION).await;

    let (interrupted, _) = second.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;
    second.execute_as_admin(ACCEPT_THE_VERSION).await;
    let (repeated, body) = second.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;

    assert_eq!((interrupted, repeated), (500, 200), "{body}");
    assert_eq!(first.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(second.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(second.pending_cleanups().await, 0);
}

// fails if: a removed document is found in a collection that still holds its chunks, or the repetition of its removal
// leaves them there
#[tokio::test]
async fn a_removed_document_is_found_in_no_collection_while_its_cleanup_waits_nor_after() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let second = first.restart_with_model_through("fake-v2", &qdrant.url).await;
    qdrant.refuse();

    let (interrupted, _) = second.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;
    let indexed_while_waiting = first.indexed_texts(&ws).await;
    // `first` is the Core back on the first model, on the same database: its searches go to the first collection.
    let found_in_first = first.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    let found_in_second = second.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    qdrant.accept();
    let (repeated, body) = second.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;
    let found_after = first.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!((interrupted, repeated), (500, 200), "{body}");
    assert_eq!(indexed_while_waiting, vec![chunk(A)]);
    assert_eq!(found_in_first, Vec::<String>::new());
    assert_eq!(found_in_second, Vec::<String>::new());
    assert_eq!(found_after, Vec::<String>::new());
    assert_eq!(first.indexed_texts(&ws).await, Vec::<String>::new());
}

// fails if: a document written again under another model keeps its chunks in the collection of the model before
#[tokio::test]
async fn a_document_written_again_under_another_model_leaves_the_first_collection() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    let second = first.restart_with_model("fake-v2").await;

    let (status, body) = second.post("/v1/documents", &page(&ws, &ds, B, 2)).await;
    let found = second.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(found, vec![chunk(B)]);
    assert_eq!(first.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(second.indexed_texts(&ws).await, vec![chunk(B)]);
    assert_eq!(second.pending_cleanups().await, 0);
}

// fails if: the cleanup of the collection a document left is lost when it fails after the write published
#[tokio::test]
async fn the_cleanup_of_the_first_collection_that_failed_is_finished_by_the_next_write() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let second = first.restart_with_model_through("fake-v2", &qdrant.url).await;
    qdrant.refuse();

    let (interrupted, _) = second.post("/v1/documents", &page(&ws, &ds, B, 2)).await;
    let indexed_after_failure = first.indexed_texts(&ws).await;
    qdrant.accept();
    let (repeated, body) = second.post("/v1/documents", &page(&ws, &ds, B, 2)).await;
    let found = second.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!((interrupted, repeated), (500, 200), "{body}");
    assert_eq!(indexed_after_failure, vec![chunk(A)]);
    assert_eq!(found, vec![chunk(B)]);
    assert_eq!(first.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(second.pending_cleanups().await, 0);
}

// fails if: the late cleanup of the collection a document left deletes the chunks a newer write put back there, after
// a change of model back (#323: only the chunks of older writes go)
#[tokio::test]
async fn a_late_cleanup_of_the_first_collection_leaves_the_revision_written_back_there() {
    let first = Arc::new(TestCore::start().await);
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let second = Arc::new(first.restart_with_model_through("fake-v2", &qdrant.url).await);

    qdrant.arm_in(&first.collection);
    let late = tokio::spawn({
        let (second, body) = (Arc::clone(&second), page(&ws, &ds, B, 2));
        async move { second.post("/v1/documents", &body).await }
    });
    // A guard against a proxy that never sees the deletion, not a wait for an order.
    tokio::time::timeout(Duration::from_secs(30), qdrant.wait_held())
        .await
        .expect("the cleanup of the first collection reaches the proxy");
    assert_eq!(first.terminate_the_lock_holder().await, 1);
    // The model changed back: `first` writes the document in the first collection again.
    let (back, body) = first.post("/v1/documents", &page(&ws, &ds, C, 3)).await;
    assert_eq!(back, 200, "{body}");
    qdrant.release();
    late.await.expect("the request that moved the document");
    let found = first.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(found, vec![chunk(C)]);
    assert_eq!(first.indexed_texts(&ws).await, vec![chunk(C)]);
    assert_eq!(second.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(first.pending_cleanups().await, 0);
}

// fails if: a row written before the collection was kept is taken, after a later change of model, as being in the
// collection of the new model, and its removal leaves its chunks in the one that holds them
#[tokio::test]
async fn a_row_written_before_the_collection_was_kept_is_cleaned_where_its_chunks_are_after_a_change_of_model() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    // The row as a Core older than #372 left it.
    first.execute_as_admin("UPDATE document SET collection = NULL").await;
    let restarted = first.restart_with_model("fake-v1").await;
    let second = restarted.restart_with_model("fake-v2").await;

    let (status, body) = second.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;

    assert_eq!(restarted.collection, first.collection);
    assert_eq!(status, 200, "{body}");
    assert_eq!(first.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(second.pending_cleanups().await, 0);
}

// fails if: a document written again with the same text after a change of prefix keeps its chunks in the collection of
// the prefix before
#[tokio::test]
async fn a_document_written_again_under_another_prefix_leaves_the_first_collection() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    let prefix = format!("test_{}", uuid::Uuid::now_v7().simple());
    let second = first.restart_with_prefix(&prefix).await;

    let (status, body) = second.post("/v1/documents", &page(&ws, &ds, A, 2)).await;
    let found = second.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_ne!(second.collection, first.collection);
    assert_eq!(status, 200, "{body}");
    assert_eq!(found, vec![chunk(A)]);
    assert_eq!(first.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(second.indexed_texts(&ws).await, vec![chunk(A)]);
}

// fails if: the repetition of a write under another prefix, whose chunks reached the new collection before its
// publication was refused, publishes the document there without recording the cleanup of the collection it leaves
#[tokio::test]
async fn a_move_refused_after_its_chunks_were_written_and_repeated_leaves_no_chunk_in_the_first_collection() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    let prefix = format!("test_{}", uuid::Uuid::now_v7().simple());
    let second = first.restart_with_prefix(&prefix).await;
    second.execute_as_admin(REFUSE_THE_VERSION).await;

    let (refused, _) = second.post("/v1/documents", &page(&ws, &ds, A, 2)).await;
    second.execute_as_admin(ACCEPT_THE_VERSION).await;
    let (repeated, _) = second.post("/v1/documents", &page(&ws, &ds, A, 2)).await;
    let indexed_after_repetition = first.indexed_texts(&ws).await;
    let (removed, body) = second.post("/v1/documents/remove", &removal(&ws, &ds, 3)).await;

    assert_eq!((refused, repeated, removed), (500, 200, 200), "{body}");
    assert_eq!(indexed_after_repetition, Vec::<String>::new());
    assert_eq!(first.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(second.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(second.pending_cleanups().await, 0);
}

// fails if: the cleanup of the collection a document leaves is recorded outside the transaction that publishes the
// move, and stays pending, for the chunks the row still publishes, when that transaction is rolled back
#[tokio::test]
async fn a_move_whose_publication_is_refused_records_no_cleanup_and_the_first_collection_keeps_answering() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    let second = first.restart_with_model("fake-v2").await;
    second.execute_as_admin(REFUSE_THE_VERSION).await;

    let (refused, body) = second.post("/v1/documents", &page(&ws, &ds, B, 2)).await;
    let pending = second.pending_cleanups().await;
    let found = first.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(refused, 500, "{body}");
    assert_eq!(pending, 0);
    assert_eq!(found, vec![chunk(A)]);
    assert_eq!(first.indexed_texts(&ws).await, vec![chunk(A)]);
}
