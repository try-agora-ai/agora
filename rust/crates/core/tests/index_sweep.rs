#![cfg(test)]
mod common;

use std::sync::Arc;
use std::time::Duration;

use agora_core::service::Sweep;
use common::held_delete::HeldDelete;
use common::{TestCore, document, workspace};
use serde_json::{Value, json};

// #507 (ADR-0042, ADR-0061): the periodic sweep takes out of the index what a recorded write that never published,
// or a removal that failed in Qdrant and was never repeated, left there; under each document's lock, past a grace,
// up to the generation of the record, and always within the workspace. The test calls it directly.

fn page(ws: &str, ds: &str, id: &str, text: &str, version: i64) -> Value {
    let mut body = document(ws, ds, id, &[id], &[json!({ "level": 0, "content": text })]);
    body["version"] = json!(version);
    body
}

fn chunk(id: &str, text: &str) -> String {
    format!("Title of {id}\n{text}\n")
}

const A: &str = "The offsite is in Lisbon.";
const B: &str = "The offsite moved to Porto.";
const NOW: Duration = Duration::ZERO;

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

async fn written(core: &TestCore, body: &Value) {
    let (status, answer) = core.post("/v1/documents", body).await;
    assert_eq!(status, 200, "{answer}");
}

/// The first write of `id` fails after its chunks reached Qdrant, and nobody repeats it.
async fn first_write_failed(core: &TestCore, ws: &str, ds: &str, id: &str) {
    core.execute_as_admin(REFUSE_NEW_DOCUMENT).await;
    let (failed, _) = core.post("/v1/documents", &page(ws, ds, id, A, 1)).await;
    core.execute_as_admin(ACCEPT_NEW_DOCUMENT).await;
    assert_eq!(failed, 500);
}

/// Holds the data source's row in a transaction of the test: an upsert reads it as active, writes its chunks, and
/// then waits to publish, holding the document's lock. Returns once the upsert waits.
async fn upsert_held_at_publication(
    core: &Arc<TestCore>,
    ws: &str,
    ds: &str,
    mark_removed: bool,
) -> (sqlx::PgConnection, tokio::task::JoinHandle<(u16, Value)>) {
    let mut held = core.connect_as_admin().await;
    sqlx::raw_sql("BEGIN").execute(&mut held).await.expect("begin");
    let id = ds.trim_start_matches("datasource_").to_string();
    if mark_removed {
        // The data source's removal as the Core marks it: the source, its documents and their pending cleanups.
        sqlx::query("UPDATE data_source SET status = 'removed', removed_at = now() WHERE id = $1::uuid;")
            .bind(&id)
            .execute(&mut held)
            .await
            .expect("mark the data source");
        sqlx::query(
            "WITH removed AS (
               UPDATE document SET status = 'removed', removed_at = now(), updated_at = now()
               WHERE data_source_id = $1::uuid AND status = 'active'
               RETURNING id, workspace_id, data_source_id, collection)
             INSERT INTO pending_index_cleanup (id, workspace_id, data_source_id, document_id, collection)
             SELECT uuidv7(), workspace_id, data_source_id, id, collection FROM removed",
        )
        .bind(&id)
        .execute(&mut held)
        .await
        .expect("mark the documents");
    } else {
        // The lock a removal's update takes: the publication's `FOR SHARE` waits, the record's key check does not.
        sqlx::query("SELECT 1 FROM data_source WHERE id = $1::uuid FOR NO KEY UPDATE")
            .bind(&id)
            .execute(&mut held)
            .await
            .expect("hold the data source");
    }
    let upsert = tokio::spawn({
        let (core, body) = (Arc::clone(core), page(ws, ds, "late", B, 1));
        async move { core.post("/v1/documents", &body).await }
    });
    let mut watcher = core.connect_as_admin().await;
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        assert!(
            std::time::Instant::now() < deadline,
            "the upsert never waited to publish"
        );
        let waiting: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        )
        .fetch_one(&mut watcher)
        .await
        .expect("look for the waiting upsert");
        if waiting == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    (held, upsert)
}

// fails if: the chunks of a first write that failed and was never repeated stay in the index after the sweep, or the
// sweep takes them before the grace
#[tokio::test]
async fn a_first_write_never_repeated_leaves_nothing_after_the_sweep() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    first_write_failed(&core, &ws, &ds, "page").await;

    let early = core.sweep(Duration::from_secs(3600)).await;
    let left = core.indexed_texts(&ws).await;
    let swept = core.sweep(NOW).await;

    assert_eq!(early, Sweep::default());
    assert_eq!(left, vec![chunk("page", A)]);
    assert_eq!((swept.writes, swept.skipped), (1, 0));
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(core.index_writes(&ws).await, 0);
}

// fails if: a retry under another collection leaves the attempt's chunks in the first one for good: the key has a row
// now, published elsewhere, and only the record still reaches them. Another prefix keeps the model, so the chunks left
// behind are of the very revision the row published, and only the row's collection tells them apart.
#[tokio::test]
async fn a_retry_under_another_collection_leaves_the_first_one_after_the_sweep() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first_write_failed(&first, &ws, &ds, "page").await;
    let second = first
        .restart_with_prefix(&format!("sweep_{}", uuid::Uuid::now_v7().simple()))
        .await;

    written(&second, &page(&ws, &ds, "page", A, 1)).await;
    let before = first.indexed_texts(&ws).await;
    let swept = second.sweep(NOW).await;

    assert_eq!(before, vec![chunk("page", A)]);
    assert_eq!((swept.writes, swept.skipped), (1, 0));
    assert_eq!(first.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(second.indexed_texts(&ws).await, vec![chunk("page", A)]);
    assert_eq!(second.indexed_keys(&ws).await, second.document_keys(&ws).await);
    assert_eq!(second.index_writes(&ws).await, 0);
}

// fails if: the record of a failed write stays forever once its document is removed: its key has a row, removed, that
// no later write takes again (ADR-0024)
#[tokio::test]
async fn the_record_of_a_removed_row_goes_with_the_sweep() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    written(&core, &page(&ws, &ds, "page", A, 1)).await;
    core.execute_as_admin(REFUSE_NEW_TEXT).await;
    let (failed, _) = core.post("/v1/documents", &page(&ws, &ds, "page", B, 2)).await;
    core.execute_as_admin(ACCEPT_NEW_TEXT).await;
    let removal = json!({ "workspace_id": ws, "data_source_id": ds, "document_id": "page", "version": 3 });
    let (removed, _) = core.post("/v1/documents/remove", &removal).await;
    let recorded = core.index_writes(&ws).await;

    let swept = core.sweep(NOW).await;

    assert_eq!((failed, removed, recorded), (500, 200, 1));
    assert_eq!((swept.writes, swept.skipped), (1, 0));
    assert_eq!(core.index_writes(&ws).await, 0);
    assert_eq!(core.indexed_keys(&ws).await, Vec::<String>::new());
}

// fails if: after an upsert refused by the data source's removal, with the deletions by filter refused in Qdrant, a
// chunk of the removed data source stays in the index after the sweep (ADR-0061)
#[tokio::test]
async fn a_removed_data_source_leaves_nothing_after_the_sweep() {
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let core = Arc::new(TestCore::start_through(&qdrant.url).await);
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    written(&core, &page(&ws, &ds, "plan", A, 1)).await;
    let (mut held, upsert) = upsert_held_at_publication(&core, &ws, &ds, true).await;
    qdrant.refuse();
    sqlx::raw_sql("COMMIT").execute(&mut held).await.expect("commit");
    let (refused, _) = upsert.await.expect("the upsert");
    let early = core.sweep(Duration::from_secs(3600)).await;
    let refused_sweep = core.sweep(NOW).await;
    let left = core.indexed_texts(&ws).await;
    qdrant.accept();

    let swept = core.sweep(NOW).await;

    assert_eq!(refused, 500);
    assert_eq!(
        early,
        Sweep::default(),
        "the grace holds for records and for pending cleanups"
    );
    assert_eq!(left, vec![chunk("late", B), chunk("plan", A)]);
    assert_eq!(
        (refused_sweep.writes, refused_sweep.cleanups, refused_sweep.skipped),
        (0, 0, 2)
    );
    assert_eq!((swept.writes, swept.cleanups, swept.skipped), (1, 1, 0));
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!((core.index_writes(&ws).await, core.pending_cleanups().await), (0, 0));
}

// fails if: the sweep takes the chunks of a write that holds the document's lock and has not published yet
#[tokio::test]
async fn a_write_under_way_keeps_its_chunks_through_the_sweep() {
    let core = Arc::new(TestCore::start().await);
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let (mut held, upsert) = upsert_held_at_publication(&core, &ws, &ds, false).await;

    let during = core.sweep(NOW).await;
    sqlx::raw_sql("COMMIT").execute(&mut held).await.expect("commit");
    let (status, body) = upsert.await.expect("the upsert");

    assert_eq!(status, 200, "{body}");
    assert_eq!((during.writes, during.skipped), (0, 1));
    assert_eq!(core.indexed_keys(&ws).await, core.document_keys(&ws).await);
    assert_eq!(
        core.search("offsite Porto", &ws, json!([{ "data_source_id": ds }]))
            .await,
        vec![chunk("late", B)]
    );
    assert_eq!(core.index_writes(&ws).await, 0);
}

// fails if: a late sweep of a record takes the revision the document published, or chunks a write newer than the
// record wrote (#323)
#[tokio::test]
async fn a_late_sweep_keeps_what_newer_writes_wrote() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    first_write_failed(&core, &ws, &ds, "draft").await;
    written(&core, &page(&ws, &ds, "plan", A, 1)).await;
    // Two records older than every chunk, as a write that lost its lock (#323) records after newer writes of the key
    // wrote there: one of the published document, one of the draft that never published.
    core.execute_as_admin(
        "INSERT INTO index_write (id, workspace_id, data_source_id, external_id, document_key, collection, generation)
         SELECT uuidv7(), workspace_id, data_source_id, external_id, id, collection, 1 FROM document;
         UPDATE index_write SET generation = 1;",
    )
    .await;

    let swept = core.sweep(NOW).await;

    assert_eq!(swept.writes, 2);
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk("draft", A), chunk("plan", A)]);
    assert_eq!(
        core.search("offsite Lisbon", &ws, json!([{ "data_source_id": ds }]))
            .await,
        vec![chunk("plan", A)]
    );
    assert_eq!(core.index_writes(&ws).await, 0);
}

// fails if: the sweep of a workspace's failed write touches the chunks of the same document id in another workspace. The
// keys differ here, so this does not prove the filter of the deletes; the test below does.
#[tokio::test]
async fn another_workspace_with_the_same_document_id_is_left_intact() {
    let core = TestCore::start().await;
    let (ws, other) = (workspace(), workspace());
    let ds = core.data_source(&ws, "notion").await;
    let theirs = core.data_source(&other, "notion").await;
    first_write_failed(&core, &ws, &ds, "page").await;
    written(&core, &page(&other, &theirs, "page", A, 1)).await;

    core.sweep(NOW).await;

    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(core.indexed_texts(&other).await, vec![chunk("page", A)]);
    assert_eq!(
        core.search("offsite Lisbon", &other, json!([{ "data_source_id": theirs }]))
            .await,
        vec![chunk("page", A)]
    );
}

// fails if: a delete of the sweep trusts the key alone: a record of this workspace, with the key of another's document,
// takes that document's chunks
#[tokio::test]
async fn the_filter_of_the_workspace_keeps_a_key_of_another_workspace() {
    let core = TestCore::start().await;
    let (ws, other) = (workspace(), workspace());
    let ds = core.data_source(&ws, "notion").await;
    let theirs = core.data_source(&other, "notion").await;
    written(&core, &page(&other, &theirs, "page", A, 1)).await;
    let (ws_id, ds_id) = (
        ws.trim_start_matches("workspace_"),
        ds.trim_start_matches("datasource_"),
    );
    core.execute_as_admin(&format!(
        "INSERT INTO index_write (id, workspace_id, data_source_id, external_id, document_key, collection, generation)
         SELECT uuidv7(), '{ws_id}'::uuid, '{ds_id}'::uuid, external_id, id, collection, 9000000000 FROM document;"
    ))
    .await;

    let swept = core.sweep(NOW).await;

    assert_eq!(swept.writes, 1);
    assert_eq!(core.indexed_texts(&other).await, vec![chunk("page", A)]);
}

// fails if: the sweep takes the published revision along with the new text that failed, which would take the document
// out of the search
#[tokio::test]
async fn a_failed_new_text_goes_and_the_published_revision_stays() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    written(&core, &page(&ws, &ds, "page", A, 1)).await;
    core.execute_as_admin(REFUSE_NEW_TEXT).await;
    let (failed, _) = core.post("/v1/documents", &page(&ws, &ds, "page", B, 2)).await;
    core.execute_as_admin(ACCEPT_NEW_TEXT).await;
    let left = core.indexed_texts(&ws).await;

    let swept = core.sweep(NOW).await;

    assert_eq!(failed, 500);
    assert_eq!(left.len(), 2);
    assert_eq!(swept.writes, 1);
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk("page", A)]);
    assert_eq!(
        core.search("offsite Lisbon", &ws, json!([{ "data_source_id": ds }]))
            .await,
        vec![chunk("page", A)]
    );
}

// fails if: the grace counts from the first write that recorded a key and not from the last: a retry under way would be
// swept for being the retry of an old attempt
#[tokio::test]
async fn the_grace_of_a_record_counts_from_the_last_write_that_recorded_it() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let an_hour = Duration::from_secs(3600);
    first_write_failed(&core, &ws, &ds, "page").await;
    core.execute_as_admin(
        "UPDATE index_write SET created_at = now() - interval '2 hours', updated_at = now() - interval '2 hours'",
    )
    .await;
    first_write_failed(&core, &ws, &ds, "page").await;

    let early = core.sweep(an_hour).await;
    core.execute_as_admin("UPDATE index_write SET updated_at = now() - interval '2 hours'")
        .await;
    let swept = core.sweep(an_hour).await;

    assert_eq!(early, Sweep::default());
    assert_eq!((swept.writes, swept.skipped), (1, 0));
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
}
