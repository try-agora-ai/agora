#![cfg(test)]
mod common;

use common::{TestCore, document, workspace};
use serde_json::{Value, json};

// #507 (ADR-0042): a write records its key before it puts chunks in Qdrant, and the publication takes the record out.
// The retry of a new document's first write that failed after Qdrant takes the recorded key again, so it overwrites
// the same points instead of leaving them under a key no row publishes.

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

/// Makes the first write of every document fail in Postgres, after the Core wrote its chunks in Qdrant.
const REFUSE_NEW_DOCUMENT: &str = "CREATE FUNCTION refuse_new_document() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'the test refuses the new document'; END $$;
     CREATE TRIGGER refuse_new_document BEFORE INSERT ON document FOR EACH ROW
       EXECUTE FUNCTION refuse_new_document();";
const ACCEPT_NEW_DOCUMENT: &str = "DROP TRIGGER refuse_new_document ON document; DROP FUNCTION refuse_new_document();";

/// Makes every change of a document's text fail in Postgres, after the Core wrote the new chunks in Qdrant.
const REFUSE_NEW_TEXT: &str = "CREATE FUNCTION refuse_new_text() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'the test refuses the new text'; END $$;
     CREATE TRIGGER refuse_new_text BEFORE UPDATE ON document FOR EACH ROW
       WHEN (NEW.text_hash <> OLD.text_hash) EXECUTE FUNCTION refuse_new_text();";
const ACCEPT_NEW_TEXT: &str = "DROP TRIGGER refuse_new_text ON document; DROP FUNCTION refuse_new_text();";

/// Makes recording a write fail, which must stop it before it reaches Qdrant.
const REFUSE_RECORD: &str = "CREATE FUNCTION refuse_record() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'the test refuses the record'; END $$;
     CREATE TRIGGER refuse_record BEFORE INSERT ON index_write FOR EACH ROW EXECUTE FUNCTION refuse_record();";
const ACCEPT_RECORD: &str = "DROP TRIGGER refuse_record ON index_write; DROP FUNCTION refuse_record();";

async fn written(core: &TestCore, body: &Value) {
    let (status, answer) = core.post("/v1/documents", body).await;
    assert_eq!(status, 200, "{answer}");
}

/// The first write of the page, with `text`, fails after its chunks reached Qdrant.
async fn first_write_failed(core: &TestCore, ws: &str, ds: &str, text: &str) {
    core.execute_as_admin(REFUSE_NEW_DOCUMENT).await;
    let (failed, _) = core.post("/v1/documents", &page(ws, ds, text, 1)).await;
    core.execute_as_admin(ACCEPT_NEW_DOCUMENT).await;
    assert_eq!(failed, 500);
}

// fails if: the retry of a new document's first write that failed after Qdrant writes under another key, leaving the
// first attempt's chunks under a key no row publishes, or the publication leaves the write recorded
#[tokio::test]
async fn the_retry_of_a_failed_first_write_leaves_only_the_published_chunks() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    first_write_failed(&core, &ws, &ds, A).await;
    let recorded = core.index_writes(&ws).await;

    written(&core, &page(&ws, &ds, A, 1)).await;

    let keys = core.document_keys(&ws).await;
    assert_eq!((recorded, core.index_writes(&ws).await), (1, 0));
    assert_eq!(keys.len(), 1);
    assert_eq!(core.indexed_keys(&ws).await, keys);
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk(A)]);
    assert_eq!(
        core.search("offsite Lisbon", &ws, json!([{ "data_source_id": ds }]))
            .await,
        vec![chunk(A)]
    );
}

// fails if: a new document's write reaches Qdrant before its record, so a failure in between leaves chunks that no row
// and no record reach, which is the orphan this exists to end
#[tokio::test]
async fn a_new_document_that_cannot_be_recorded_puts_nothing_in_the_index() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.execute_as_admin(REFUSE_RECORD).await;

    let (status, _) = core.post("/v1/documents", &page(&ws, &ds, A, 1)).await;

    core.execute_as_admin(ACCEPT_RECORD).await;
    assert_eq!(status, 500);
    assert_eq!(core.indexed_keys(&ws).await, Vec::<String>::new());
    assert_eq!(core.document_keys(&ws).await, Vec::<String>::new());
}

// fails if: only a new document's write is recorded, or a new text of a published document reaches Qdrant before its
// record
#[tokio::test]
async fn a_new_text_that_cannot_be_recorded_leaves_only_the_published_revision() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    written(&core, &page(&ws, &ds, A, 1)).await;
    core.execute_as_admin(REFUSE_RECORD).await;

    let (status, _) = core.post("/v1/documents", &page(&ws, &ds, B, 2)).await;

    core.execute_as_admin(ACCEPT_RECORD).await;
    assert_eq!(status, 500);
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk(A)]);
    assert_eq!(core.index_writes(&ws).await, 0);
}

// fails if: a retry with another text leaves the failed attempt's chunks in the index
#[tokio::test]
async fn a_retry_with_another_text_leaves_only_the_published_revision() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    first_write_failed(&core, &ws, &ds, A).await;

    written(&core, &page(&ws, &ds, B, 2)).await;

    assert_eq!(core.indexed_keys(&ws).await, core.document_keys(&ws).await);
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk(B)]);
    assert_eq!(core.index_writes(&ws).await, 0);
}

// fails if: a write after the removal takes the key of the removed row, which a failed write of it left recorded, and
// publishes nothing (ADR-0024: the document written again gets a new row)
#[tokio::test]
async fn the_key_of_a_removed_row_is_never_taken_again() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    written(&core, &page(&ws, &ds, A, 1)).await;
    core.execute_as_admin(REFUSE_NEW_TEXT).await;
    let (failed, _) = core.post("/v1/documents", &page(&ws, &ds, B, 2)).await;
    core.execute_as_admin(ACCEPT_NEW_TEXT).await;
    let removal = json!({ "workspace_id": ws, "data_source_id": ds, "document_id": "page", "version": 3 });
    let (removed, _) = core.post("/v1/documents/remove", &removal).await;

    written(&core, &page(&ws, &ds, B, 4)).await;

    let keys = core.document_keys(&ws).await;
    assert_eq!((failed, removed, keys.len()), (500, 200, 2));
    assert_eq!(core.indexed_keys(&ws).await, vec![keys[1].clone()]);
    assert_eq!(
        core.search("offsite Porto", &ws, json!([{ "data_source_id": ds }]))
            .await,
        vec![chunk(B)]
    );
}

// fails if: a write takes the key another workspace's failed write of the same document id recorded, or touches its
// chunks
#[tokio::test]
async fn another_workspace_never_takes_the_recorded_key() {
    let core = TestCore::start().await;
    let (ws, other) = (workspace(), workspace());
    let ds = core.data_source(&ws, "notion").await;
    let theirs = core.data_source(&other, "notion").await;
    first_write_failed(&core, &other, &theirs, A).await;
    let left = core.indexed_keys(&other).await;

    written(&core, &page(&ws, &ds, A, 1)).await;

    assert_eq!(left.len(), 1);
    assert_eq!(core.indexed_keys(&other).await, left);
    assert_eq!(core.indexed_keys(&ws).await, core.document_keys(&ws).await);
    assert_ne!(core.indexed_keys(&ws).await, left);
}
