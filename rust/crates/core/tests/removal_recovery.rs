#![cfg(test)]
mod common;

use std::sync::Arc;
use std::time::Duration;

use common::held_delete::HeldDelete;
use common::{TestCore, document, workspace};
use serde_json::{Value, json};

// #324: a removal marks the document's row, then deletes its chunks from Qdrant. A removal that fails after marking
// must still leave the index without the document's chunks once it is repeated, and never show the document again.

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
const C: &str = "The offsite is back, in Coimbra.";

const REFUSE_THE_VERSION: &str = "CREATE FUNCTION refuse_the_version() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'the test refuses the version'; END $$;
     CREATE TRIGGER refuse_the_version BEFORE INSERT OR UPDATE ON document_version FOR EACH ROW
       EXECUTE FUNCTION refuse_the_version();";
const ACCEPT_THE_VERSION: &str =
    "DROP TRIGGER refuse_the_version ON document_version; DROP FUNCTION refuse_the_version();";

// fails if: the first removal consumes what triggers the cleanup, and its repetition skips the index
#[tokio::test]
async fn repeating_a_removal_whose_version_failed_deletes_the_chunks() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let (status, body) = core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    assert_eq!(status, 200, "{body}");
    core.execute_as_admin(REFUSE_THE_VERSION).await;

    let (failed, _) = core.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;
    let found_after_failure = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    core.execute_as_admin(ACCEPT_THE_VERSION).await;
    let (status, body) = core.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(failed, 500);
    assert_eq!(found_after_failure, Vec::<String>::new());
    assert_eq!(status, 200, "{body}");
    assert_eq!(found, Vec::<String>::new());
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
}

// fails if: a removal whose deletion in Qdrant failed is not finished by its repetition
#[tokio::test]
async fn repeating_a_removal_whose_deletion_in_the_index_failed_deletes_the_chunks() {
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let core = TestCore::start_through(&qdrant.url).await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let (status, body) = core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    assert_eq!(status, 200, "{body}");
    qdrant.refuse();

    let (failed, _) = core.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;
    let found_after_failure = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    let indexed_after_failure = core.indexed_texts(&ws).await;
    qdrant.accept();
    let (status, body) = core.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(failed, 500);
    assert_eq!(found_after_failure, Vec::<String>::new());
    assert_eq!(indexed_after_failure, vec![chunk(A)]);
    assert_eq!(status, 200, "{body}");
    assert_eq!(found, Vec::<String>::new());
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
}

// fails if: the cleanup a failed removal left is never finished once the document is restored, or it deletes the
// restored revision
#[tokio::test]
async fn a_document_restored_before_the_late_cleanup_keeps_its_new_revision() {
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let core = TestCore::start_through(&qdrant.url).await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    qdrant.refuse();
    let (failed, _) = core.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;
    qdrant.accept();

    let (restored, body) = core.post("/v1/documents", &page(&ws, &ds, C, 3)).await;
    assert_eq!(restored, 200, "{body}");
    let indexed_after_restore = core.indexed_texts(&ws).await;
    let (repeated, body) = core.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(failed, 500);
    assert_eq!(indexed_after_restore, vec![chunk(C)]);
    assert_eq!((repeated, body), (200, json!({ "removed": false, "superseded": true })));
    assert_eq!(found, vec![chunk(C)]);
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk(C)]);
}

// fails if: a removal refused as older than the failed one does not finish the cleanup the failed one left
#[tokio::test]
async fn an_older_removal_arriving_after_a_failed_one_finishes_its_cleanup() {
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let core = TestCore::start_through(&qdrant.url).await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    qdrant.refuse();
    let (failed, _) = core.post("/v1/documents/remove", &removal(&ws, &ds, 3)).await;
    qdrant.accept();

    let (older, body) = core.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;

    assert_eq!(failed, 500);
    assert_eq!((older, body), (200, json!({ "removed": false, "superseded": true })));
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
}

// fails if: a removal's deletion that reaches Qdrant after the document was restored deletes the restored revision
#[tokio::test]
async fn a_removal_cleanup_that_arrives_after_the_restore_leaves_the_restored_revision() {
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let core = Arc::new(TestCore::start_through(&qdrant.url).await);
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;

    qdrant.arm();
    let late = tokio::spawn({
        let (core, body) = (Arc::clone(&core), removal(&ws, &ds, 2));
        async move { core.post("/v1/documents/remove", &body).await }
    });
    // A guard against a proxy that never sees the deletion, not a wait for an order.
    tokio::time::timeout(Duration::from_secs(30), qdrant.wait_held())
        .await
        .expect("the removal's deletion reaches the proxy");
    let found_while_held = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    assert_eq!(core.terminate_the_lock_holder().await, 1);
    let (restored, body) = core.post("/v1/documents", &page(&ws, &ds, C, 3)).await;
    assert_eq!(restored, 200, "{body}");
    qdrant.release();
    late.await.expect("the removal's request");
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(found_while_held, Vec::<String>::new());
    assert_eq!(found, vec![chunk(C)]);
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk(C)]);
}

// fails if: the recovery of one workspace's removal touches the document with the same id in another
#[tokio::test]
async fn the_recovery_of_a_removal_leaves_the_same_document_id_of_another_workspace_alone() {
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let core = TestCore::start_through(&qdrant.url).await;
    let (ws, other) = (workspace(), workspace());
    let ds = core.data_source(&ws, "notion").await;
    let other_ds = core.data_source(&other, "notion").await;
    let theirs = "The other workspace meets in Faro.";
    core.post("/v1/documents", &page(&other, &other_ds, theirs, 5)).await;
    core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    qdrant.refuse();
    let (failed, _) = core.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;
    qdrant.accept();

    let (repeated, body) = core.post("/v1/documents/remove", &removal(&ws, &ds, 2)).await;
    let found = core
        .search("offsite", &other, json!([{ "data_source_id": other_ds }]))
        .await;

    assert_eq!((failed, repeated), (500, 200), "{body}");
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(found, vec![chunk(theirs)]);
    assert_eq!(core.indexed_texts(&other).await, vec![chunk(theirs)]);
}
