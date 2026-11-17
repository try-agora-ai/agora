#![cfg(test)]
mod common;

use common::{TestCore, document, workspace};
use serde_json::{Value, json};

// ADR-0128: a write publishes the row, its chunks and the version in one transaction. A write that fails at any step
// leaves the document as it was, in the search and in the index: never a row without its chunks, nor chunks without
// their row.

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

/// Makes every change of a document's text fail in Postgres, after the Core embedded the new chunks.
const REFUSE_NEW_TEXT: &str = "CREATE FUNCTION refuse_new_text() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'the test refuses the new text'; END $$;
     CREATE TRIGGER refuse_new_text BEFORE UPDATE ON document FOR EACH ROW
       WHEN (NEW.text_hash <> OLD.text_hash) EXECUTE FUNCTION refuse_new_text();";
const ACCEPT_NEW_TEXT: &str = "DROP TRIGGER refuse_new_text ON document; DROP FUNCTION refuse_new_text();";

/// Writes `A` at version 1, then `B` at version 2, which fails when its row is written.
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
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk(A)]);
}

/// Makes every new chunk fail in Postgres, the step of a write after its row.
const REFUSE_CHUNKS: &str = "CREATE FUNCTION refuse_chunks() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'the test refuses the chunks'; END $$;
     CREATE TRIGGER refuse_chunks BEFORE INSERT ON chunk FOR EACH ROW EXECUTE FUNCTION refuse_chunks();";

// fails if: the row of a write is published while its chunks are not: the document would be listed with a text the
// search never finds, or lose the chunks of the text it had
#[tokio::test]
async fn a_write_whose_chunks_failed_leaves_the_row_and_the_chunks_as_they_were() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    let keys = core.document_keys(&ws).await;
    core.execute_as_admin(REFUSE_CHUNKS).await;

    let (failed, _) = core.post("/v1/documents", &page(&ws, &ds, B, 2)).await;
    let mut db = core.connect_as_admin().await;
    let (hash_of_b, title): (bool, String) = sqlx::query_as(
        "SELECT chunk_count = 0 OR text_hash IS NULL, title FROM document WHERE workspace_id = $1::uuid",
    )
    .bind(ws.trim_start_matches("workspace_"))
    .fetch_one(&mut db)
    .await
    .expect("read the row");
    let version: Option<i64> = sqlx::query_scalar("SELECT version FROM document_version WHERE workspace_id = $1::uuid")
        .bind(ws.trim_start_matches("workspace_"))
        .fetch_optional(&mut db)
        .await
        .expect("read the version");

    assert_eq!(failed, 500);
    assert_eq!(
        core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await,
        vec![chunk(A)]
    );
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk(A)]);
    assert_eq!((hash_of_b, title.as_str(), version), (false, "Title of page", Some(1)));
    assert_eq!(core.document_keys(&ws).await, keys);
}

// fails if: the first write of a document leaves its row when its chunks fail, a document without chunks
#[tokio::test]
async fn a_new_document_whose_chunks_failed_leaves_no_row() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.execute_as_admin(REFUSE_CHUNKS).await;

    let (failed, _) = core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;
    let (_, nodes) = core
        .post("/v1/nodes", &json!({ "workspace_id": ws, "data_source_id": ds }))
        .await;

    assert_eq!(failed, 500);
    assert_eq!(core.document_keys(&ws).await, Vec::<String>::new());
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(nodes, json!({ "nodes": [], "next_cursor": null }));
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

// fails if: a write of the published text after a failed one is not what is found, or the failed write's chunks are
// in the index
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

// fails if: a write of the same text takes the row's hash as proof that the index holds its chunks: after the move
// from the former index, every document's chunks come back this way (ADR-0128)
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
