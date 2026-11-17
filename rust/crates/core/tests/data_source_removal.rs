#![cfg(test)]
mod common;

use std::sync::Arc;
use std::time::Duration;

use common::{TestCore, workspace};
use serde_json::{Value, json};

// #316: an Owner removed a Connection. Its data source leaves the Core: none of its documents comes back in a search,
// a write that arrives late is refused, and its chunks go in the transaction that marks it (ADR-0127).

fn removal(ws: &str, ds: &str) -> Value {
    json!({ "workspace_id": ws, "data_source_id": ds })
}

fn chunk(title: &str, text: &str) -> String {
    format!("Title of {title}\n{text}\n")
}

const A: &str = "The offsite is in Lisbon.";
const B: &str = "The offsite budget is ten thousand.";

// fails if: the documents of a removed data source stay in the search, the index, the node list or the list of data
// sources
#[tokio::test]
async fn a_removed_data_source_leaves_the_search_the_index_and_the_lists() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.upsert(&ws, &ds, "page", &["page"], A).await;
    core.upsert(&ws, &ds, "child", &["child", "page"], B).await;

    let (status, body) = core.post("/v1/data-sources/remove", &removal(&ws, &ds)).await;
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    let (nodes, _) = core
        .post("/v1/nodes", &json!({ "workspace_id": ws, "data_source_id": ds }))
        .await;
    let (_, listed) = core.post("/v1/data-sources/list", &json!({ "workspace_id": ws })).await;

    assert_eq!((status, body), (200, json!({ "removed": true, "documents": 2 })));
    assert_eq!(found, Vec::<String>::new());
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
    assert_eq!(nodes, 404);
    assert_eq!(listed, json!({ "data_sources": [] }));
}

// fails if: the removal deletes only the chunks of the model the Core uses now, and those a document keeps from the
// model before stay (ADR-0127)
#[tokio::test]
async fn a_data_source_with_chunks_of_two_models_leaves_nothing_of_either() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first.upsert(&ws, &ds, "page", &["page"], A).await;
    let second = first.restart_with_model("fake-v2").await;
    second.upsert(&ws, &ds, "child", &["child", "page"], B).await;
    let indexed_before = second.indexed_texts(&ws).await;

    let (status, body) = second.post("/v1/data-sources/remove", &removal(&ws, &ds)).await;

    assert_eq!(indexed_before, vec![chunk("child", B), chunk("page", A)]);
    assert_eq!((status, body), (200, json!({ "removed": true, "documents": 2 })));
    assert_eq!(second.indexed_texts(&ws).await, Vec::<String>::new());
}

// fails if: a write that arrives after the removal (an upsert still on the queue) puts a document back
#[tokio::test]
async fn a_write_after_the_removal_is_refused() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.upsert(&ws, &ds, "page", &["page"], A).await;
    core.post("/v1/data-sources/remove", &removal(&ws, &ds)).await;

    let (status, body) = core
        .post(
            "/v1/documents",
            &common::document(&ws, &ds, "late", &["late"], &[json!({ "level": 0, "content": B })]),
        )
        .await;

    assert_eq!(status, 404, "{body}");
    assert_eq!(body["code"], "data_source_not_found");
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
}

// fails if: removing twice fails, or the second removal says it removed something
#[tokio::test]
async fn removing_twice_answers_the_second_time_that_nothing_was_left() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.upsert(&ws, &ds, "page", &["page"], A).await;
    core.post("/v1/data-sources/remove", &removal(&ws, &ds)).await;

    let (status, body) = core.post("/v1/data-sources/remove", &removal(&ws, &ds)).await;

    assert_eq!((status, body), (200, json!({ "removed": false, "documents": 0 })));
}

// fails if: a removal named with another workspace reaches the data source, or the removal of one data source takes
// another's documents
#[tokio::test]
async fn a_removal_touches_only_its_own_data_source_of_its_own_workspace() {
    let core = TestCore::start().await;
    let (ws, other_ws) = (workspace(), workspace());
    let ds = core.data_source(&ws, "notion").await;
    let kept = core.data_source(&ws, "drive").await;
    let other = core.data_source(&other_ws, "notion").await;
    core.upsert(&ws, &ds, "page", &["page"], A).await;
    core.upsert(&ws, &kept, "page", &["page"], B).await;
    core.upsert(&other_ws, &other, "page", &["page"], A).await;

    let (foreign, foreign_body) = core.post("/v1/data-sources/remove", &removal(&other_ws, &ds)).await;
    let (status, _) = core.post("/v1/data-sources/remove", &removal(&ws, &ds)).await;

    assert_eq!(
        (foreign, foreign_body),
        (200, json!({ "removed": false, "documents": 0 }))
    );
    assert_eq!(status, 200);
    assert_eq!(
        core.search("offsite", &ws, json!([{ "data_source_id": kept }])).await,
        vec![chunk("page", B)]
    );
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk("page", B)]);
    assert_eq!(
        core.search("offsite", &other_ws, json!([{ "data_source_id": other }]))
            .await,
        vec![chunk("page", A)]
    );
}

// fails if: a removal that fails half-way leaves the data source marked without deleting its chunks, or deletes them
// and leaves it active: ADR-0127 makes it one transaction
#[tokio::test]
async fn a_removal_that_fails_half_way_changes_nothing_and_its_repetition_removes_everything() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.upsert(&ws, &ds, "page", &["page"], A).await;
    // The deletion of the chunks, the last step of the removal, fails.
    core.execute_as_admin(
        "CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
         CREATE TRIGGER refuse_delete BEFORE DELETE ON chunk FOR EACH ROW EXECUTE FUNCTION refuse();",
    )
    .await;

    let (failed, _) = core.post("/v1/data-sources/remove", &removal(&ws, &ds)).await;
    let found_after_failure = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;
    core.execute_as_admin("DROP TRIGGER refuse_delete ON chunk").await;
    let (status, body) = core.post("/v1/data-sources/remove", &removal(&ws, &ds)).await;

    assert_eq!(failed, 500);
    assert_eq!(found_after_failure, vec![chunk("page", A)]);
    assert_eq!((status, body), (200, json!({ "removed": true, "documents": 1 })));
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
}

// fails if: an upsert that read the data source as active before the removal marked it publishes its document, or
// leaves its chunks in the index
#[tokio::test]
async fn an_upsert_under_way_when_the_data_source_is_removed_leaves_nothing() {
    let core = Arc::new(TestCore::start().await);
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    // The removal's marking, held open: the upsert reads the data source as active, then waits for the row to publish.
    let mut removal_tx = core.connect_as_admin().await;
    sqlx::raw_sql("BEGIN").execute(&mut removal_tx).await.expect("begin");
    sqlx::query("UPDATE data_source SET status = 'removed', removed_at = now() WHERE id = $1::uuid")
        .bind(ds.trim_start_matches("datasource_"))
        .execute(&mut removal_tx)
        .await
        .expect("mark the data source");

    let upsert = tokio::spawn({
        let (core, ws, ds) = (Arc::clone(&core), ws.clone(), ds.clone());
        async move {
            core.post(
                "/v1/documents",
                &common::document(&ws, &ds, "late", &["late"], &[json!({ "level": 0, "content": B })]),
            )
            .await
        }
    });
    let mut watcher = core.connect_as_admin().await;
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        assert!(
            std::time::Instant::now() < deadline,
            "the upsert never waited for the data source's row to publish"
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
    sqlx::raw_sql("COMMIT").execute(&mut removal_tx).await.expect("commit");
    let (status, body) = upsert.await.expect("the upsert");
    let (removed, _) = core.post("/v1/data-sources/remove", &removal(&ws, &ds)).await;

    assert_eq!(status, 404, "{body}");
    assert_eq!(removed, 200);
    assert_eq!(core.indexed_texts(&ws).await, Vec::<String>::new());
}
