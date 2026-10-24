#![cfg(test)]
mod common;

use std::sync::Arc;
use std::time::Duration;

use common::held_delete::HeldDelete;
use common::{TestCore, document, workspace};
use serde_json::{Value, json};

// #323: a write puts its chunks in Qdrant before it publishes the revision in Postgres. A write that fails between the
// two must not show its text, and the next write of the document repairs what the failed one left in the index.

fn page(ws: &str, ds: &str, text: &str, version: i64) -> Value {
    let mut body = document(ws, ds, "page", &["page"], &[json!({ "level": 0, "content": text })]);
    body["version"] = json!(version);
    body
}

fn chunk(text: &str) -> String {
    format!("Title of page\n{text}\n")
}

const A: &str = "The offsite is in Lisbon.";
const B: &str = "The offsite moved to Porto.";

/// Makes every change of a document's text fail in Postgres, after the Core wrote the new chunks in Qdrant.
const REFUSE_NEW_TEXT: &str = "CREATE FUNCTION refuse_new_text() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'the test refuses the new text'; END $$;
     CREATE TRIGGER refuse_new_text BEFORE UPDATE ON document FOR EACH ROW
       WHEN (NEW.text_hash <> OLD.text_hash) EXECUTE FUNCTION refuse_new_text();";
const ACCEPT_NEW_TEXT: &str = "DROP TRIGGER refuse_new_text ON document; DROP FUNCTION refuse_new_text();";

/// Starts a Core where `A` was written at version 1 and `B` failed at version 2 between Qdrant and Postgres.
async fn after_a_failed_write(core: &TestCore, ws: &str, ds: &str) {
    let (status, body) = core.post("/v1/documents", &page(ws, ds, A, 1)).await;
    assert_eq!(status, 200, "{body}");
    core.execute_as_admin(REFUSE_NEW_TEXT).await;
    let (failed, _) = core.post("/v1/documents", &page(ws, ds, B, 2)).await;
    assert_eq!(failed, 500);
    core.execute_as_admin(ACCEPT_NEW_TEXT).await;
}

// fails if: the chunks of a write whose row failed are found before the row says their revision
#[tokio::test]
async fn the_text_of_a_write_whose_row_failed_is_not_found() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    core.execute_as_admin(REFUSE_NEW_TEXT).await;

    let (failed, _) = core.post("/v1/documents", &page(&ws, &ds, B, 2)).await;
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(failed, 500);
    assert_eq!(found, vec![chunk(A)]);
}

// fails if: the row of a write is published while its version is not, and a write that failed shows its text
#[tokio::test]
async fn the_text_of_a_write_whose_version_failed_is_not_found() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    core.execute_as_admin(
        "CREATE FUNCTION refuse_the_version() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN RAISE EXCEPTION 'the test refuses the version'; END $$;
         CREATE TRIGGER refuse_the_version BEFORE INSERT OR UPDATE ON document_version FOR EACH ROW
           EXECUTE FUNCTION refuse_the_version();",
    )
    .await;

    let (failed, _) = core.post("/v1/documents", &page(&ws, &ds, B, 2)).await;
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(failed, 500);
    assert_eq!(found, vec![chunk(A)]);
}

// fails if: a write of the published text after a failed one takes the index as matching the row, and the failed
// write's chunks stay in it
#[tokio::test]
async fn after_a_failed_write_a_newer_write_of_the_published_text_is_what_is_found() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    after_a_failed_write(&core, &ws, &ds).await;

    let (status, body) = core.post("/v1/documents", &page(&ws, &ds, A, 3)).await;
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    let indexed = core.indexed_texts(&ws).await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(found, vec![chunk(A)]);
    assert_eq!(indexed, vec![chunk(A)]);
}

// fails if: repeating the failed write is refused, or leaves the chunks of both revisions in the index
#[tokio::test]
async fn repeating_the_failed_write_converges_without_duplicate_chunks() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    after_a_failed_write(&core, &ws, &ds).await;

    let (status, body) = core.post("/v1/documents", &page(&ws, &ds, B, 2)).await;
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    let indexed = core.indexed_texts(&ws).await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(body.get("superseded"), None);
    assert_eq!(found, vec![chunk(B)]);
    assert_eq!(indexed, vec![chunk(B)]);
}

// fails if: once a newer version is confirmed, the failed older write is applied when it comes again
#[tokio::test]
async fn the_failed_older_write_stays_refused_after_a_newer_one_is_confirmed() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    after_a_failed_write(&core, &ws, &ds).await;
    core.post("/v1/documents", &page(&ws, &ds, A, 3)).await;

    let (status, body) = core.post("/v1/documents", &page(&ws, &ds, B, 2)).await;
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!((status, &body["superseded"]), (200, &json!(true)), "{body}");
    assert_eq!(found, vec![chunk(A)]);
}

// fails if: a write of the same text takes the row's hash as proof that the index holds its chunks
#[tokio::test]
async fn a_write_of_the_same_text_puts_back_the_chunks_the_index_lost() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    core.forget_indexed_chunks(&ws).await;

    let (status, body) = core.post("/v1/documents", &page(&ws, &ds, A, 2)).await;
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(found, vec![chunk(A)]);
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk(A)]);
}

// fails if: the failure or the repair of one workspace's document touches the document with the same id in another
#[tokio::test]
async fn a_failed_write_and_its_repair_leave_the_same_document_id_of_another_workspace_alone() {
    let core = TestCore::start().await;
    let (ws, other) = (workspace(), workspace());
    let ds = core.data_source(&ws, "notion").await;
    let other_ds = core.data_source(&other, "notion").await;
    let theirs = "The other workspace meets in Faro.";
    core.post("/v1/documents", &page(&other, &other_ds, theirs, 5)).await;
    after_a_failed_write(&core, &ws, &ds).await;

    core.post("/v1/documents", &page(&ws, &ds, A, 3)).await;
    let ours = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    let found = core
        .search("offsite", &other, json!([{ "data_source_id": other_ds }]))
        .await;

    assert_eq!(ours, vec![chunk(A)]);
    assert_eq!(found, vec![chunk(theirs)]);
    assert_eq!(core.indexed_texts(&other).await, vec![chunk(theirs)]);
}

/// A/v1 is published. B/v2 publishes its row, and its Postgres connection ends before its cleanup of the other
/// revisions reaches Qdrant: the lock goes with the connection. `newer` at v3 takes the lock, publishes and cleans,
/// and only then B's cleanup reaches Qdrant. Returns the status of B and of `newer`, the search and the index.
async fn a_late_cleanup_after(newer: &str) -> ((u16, u16), Vec<String>, Vec<String>) {
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let core = Arc::new(TestCore::start_through(&qdrant.url).await);
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let (status, body) = core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    assert_eq!(status, 200, "{body}");

    qdrant.arm();
    let late = tokio::spawn({
        let (core, body) = (Arc::clone(&core), page(&ws, &ds, B, 2));
        async move { core.post("/v1/documents", &body).await }
    });
    // A guard against a proxy that never sees the cleanup, not a wait for an order.
    tokio::time::timeout(Duration::from_secs(30), qdrant.wait_held())
        .await
        .expect("B's cleanup reaches the proxy");
    assert_eq!(core.terminate_the_lock_holder().await, 1);
    let (newer_status, body) = core.post("/v1/documents", &page(&ws, &ds, newer, 3)).await;
    assert_eq!(newer_status, 200, "{body}");
    qdrant.release();
    let (late_status, body) = late.await.expect("B's request");
    assert_eq!(late_status, 200, "{body}");

    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    ((late_status, newer_status), found, core.indexed_texts(&ws).await)
}

// fails if: the cleanup of a write whose lock was lost after it published deletes a newer revision published since
#[tokio::test]
async fn a_late_cleanup_leaves_the_revision_published_after_it() {
    const C: &str = "The offsite is cancelled.";

    let (statuses, found, indexed) = a_late_cleanup_after(C).await;

    assert_eq!(statuses, (200, 200));
    assert_eq!(found, vec![chunk(C)]);
    assert_eq!(indexed, vec![chunk(C)]);
}

// fails if: the late cleanup deletes the revisions it knew of, and one of them is published again since
#[tokio::test]
async fn a_late_cleanup_leaves_an_older_text_published_again_after_it() {
    let (statuses, found, indexed) = a_late_cleanup_after(A).await;

    assert_eq!(statuses, (200, 200));
    assert_eq!(found, vec![chunk(A)]);
    assert_eq!(indexed, vec![chunk(A)]);
}

// fails if: the chunks a Core older than the generations wrote are never cleaned
#[tokio::test]
async fn the_chunks_written_before_generations_are_cleaned_by_the_next_write() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    core.forget_generations(&ws).await;

    let (status, body) = core.post("/v1/documents", &page(&ws, &ds, B, 2)).await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk(B)]);
}
