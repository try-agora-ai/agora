#![cfg(test)]
mod common;

use common::held_delete::HeldDelete;
use common::{TestCore, document, workspace};
use serde_json::{Value, json};

// #506 (ADR-0042): the check in Postgres drops the candidates of a removed document or data source and of a revision
// the row has not published; the search then asks the index for the next ones, so a near chunk that is not valid does
// not take the place of a farther one that is.

fn doc(ws: &str, ds: &str, id: &str, text: &str, version: i64) -> Value {
    let mut body = document(ws, ds, id, &[id], &[json!({ "level": 0, "content": text })]);
    body["version"] = json!(version);
    body
}

fn removal(ws: &str, ds: &str, id: &str, version: i64) -> Value {
    json!({ "workspace_id": ws, "data_source_id": ds, "document_id": id, "version": version })
}

fn chunk(id: &str, text: &str) -> String {
    format!("Title of {id}\n{text}\n")
}

/// Nearest to the query: every word of it.
const NEAR: &str = "The offsite moved to Porto.";
/// Farther: one word of the query.
const FAR: &str = "The offsite is in Lisbon.";
const QUERY: &str = "offsite moved Porto";

const REFUSE_NEW_TEXT: &str = "CREATE FUNCTION refuse_new_text() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'the test refuses the new text'; END $$;
     CREATE TRIGGER refuse_new_text BEFORE UPDATE ON document FOR EACH ROW
       WHEN (NEW.text_hash <> OLD.text_hash) EXECUTE FUNCTION refuse_new_text();";
const ACCEPT_NEW_TEXT: &str = "DROP TRIGGER refuse_new_text ON document; DROP FUNCTION refuse_new_text();";
const REFUSE_THE_VERSION: &str = "CREATE FUNCTION refuse_the_version() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'the test refuses the version'; END $$;
     CREATE TRIGGER refuse_the_version BEFORE INSERT OR UPDATE ON document_version FOR EACH ROW
       EXECUTE FUNCTION refuse_the_version();";
const ACCEPT_THE_VERSION: &str =
    "DROP TRIGGER refuse_the_version ON document_version; DROP FUNCTION refuse_the_version();";

async fn written(core: &TestCore, body: &Value) {
    let (status, answer) = core.post("/v1/documents", body).await;
    assert_eq!(status, 200, "{answer}");
}

/// The near text left in the index as a revision of `id` the row never published: its write failed in Postgres.
async fn unpublished(core: &TestCore, ws: &str, ds: &str, id: &str) {
    written(core, &doc(ws, ds, id, "The budget is approved.", 1)).await;
    core.execute_as_admin(REFUSE_NEW_TEXT).await;
    let (failed, _) = core.post("/v1/documents", &doc(ws, ds, id, NEAR, 2)).await;
    core.execute_as_admin(ACCEPT_NEW_TEXT).await;
    assert_eq!(failed, 500);
}

// fails if: with top_k 1, a revision not published nearer to the query than another document takes the only place
#[tokio::test]
async fn a_revision_not_published_does_not_take_the_place_of_a_valid_document() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    unpublished(&core, &ws, &ds, "draft").await;
    written(&core, &doc(&ws, &ds, "plan", FAR, 1)).await;

    let found = core.search_top(QUERY, 1, &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(found, vec![chunk("plan", FAR)]);
}

// fails if: with top_k 1, the chunks of a removed document, still in the index, take the only place
#[tokio::test]
async fn a_removed_document_does_not_take_the_place_of_a_valid_one() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    written(&core, &doc(&ws, &ds, "old", NEAR, 1)).await;
    written(&core, &doc(&ws, &ds, "plan", FAR, 1)).await;
    // The removal marks the row, then fails before it deletes the chunks: they stay in the index.
    core.execute_as_admin(REFUSE_THE_VERSION).await;
    let (failed, _) = core.post("/v1/documents/remove", &removal(&ws, &ds, "old", 2)).await;
    core.execute_as_admin(ACCEPT_THE_VERSION).await;

    let found = core.search_top(QUERY, 1, &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(failed, 500);
    assert!(core.indexed_texts(&ws).await.contains(&chunk("old", NEAR)));
    assert_eq!(found, vec![chunk("plan", FAR)]);
}

// fails if: with top_k 1, the chunks of a removed data source, still in the index, take the only place
#[tokio::test]
async fn a_removed_data_source_does_not_take_the_place_of_a_valid_document() {
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let core = TestCore::start_through(&qdrant.url).await;
    let ws = workspace();
    let gone = core.data_source(&ws, "notion").await;
    let kept = core.data_source(&ws, "drive").await;
    written(&core, &doc(&ws, &gone, "old", NEAR, 1)).await;
    written(&core, &doc(&ws, &kept, "plan", FAR, 1)).await;
    // The removal marks the data source, then the index refuses to delete its chunks.
    qdrant.refuse();
    let (failed, _) = core
        .post(
            "/v1/data-sources/remove",
            &json!({ "workspace_id": ws, "data_source_id": gone }),
        )
        .await;
    qdrant.accept();

    let found = core
        .search_top(
            QUERY,
            1,
            &ws,
            json!([{ "data_source_id": gone }, { "data_source_id": kept }]),
        )
        .await;

    assert_eq!(failed, 500);
    assert!(core.indexed_texts(&ws).await.contains(&chunk("old", NEAR)));
    assert_eq!(found, vec![chunk("plan", FAR)]);
}

// fails if: a round past the first returns a chunk of another workspace, or of a data source outside the slices
#[tokio::test]
async fn every_round_keeps_to_the_workspace_and_the_slices() {
    let core = TestCore::start().await;
    let ws = workspace();
    let other = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let outside = core.data_source(&ws, "drive").await;
    let theirs = core.data_source(&other, "notion").await;
    unpublished(&core, &ws, &ds, "draft").await;
    written(&core, &doc(&ws, &ds, "plan", FAR, 1)).await;
    // The same near text, published, in another workspace and in a data source of this one outside the slices.
    written(&core, &doc(&other, &theirs, "draft", NEAR, 1)).await;
    written(&core, &doc(&ws, &outside, "draft", NEAR, 1)).await;

    let found = core.search_top(QUERY, 2, &ws, json!([{ "data_source_id": ds }])).await;

    // The published revision of the draft ("The budget is approved.") comes last: it shares no word with the query.
    assert_eq!(
        found,
        vec![
            chunk("plan", FAR),
            chunk("draft", "The budget is approved.")
        ]
    );
}

// fails if: with more candidates not valid than the budget, the search fails instead of returning what it found
#[tokio::test]
async fn past_the_budget_the_search_returns_fewer_than_top_k_without_failing() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    // With top_k 1 the rounds ask 1, 4 and 16 candidates: 17 removed documents nearer than the valid one fill them.
    for n in 0..17 {
        written(&core, &doc(&ws, &ds, &format!("old{n}"), NEAR, 1)).await;
    }
    written(&core, &doc(&ws, &ds, "plan", FAR, 1)).await;
    core.execute_as_admin(REFUSE_THE_VERSION).await;
    for n in 0..17 {
        let (failed, _) = core
            .post("/v1/documents/remove", &removal(&ws, &ds, &format!("old{n}"), 2))
            .await;
        assert_eq!(failed, 500);
    }
    core.execute_as_admin(ACCEPT_THE_VERSION).await;

    let found = core.search_top(QUERY, 1, &ws, json!([{ "data_source_id": ds }])).await;
    let deeper = core.search_top(QUERY, 2, &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(found, Vec::<String>::new());
    // With top_k 2 the rounds ask 2, 8 and 32: the valid document is in reach.
    assert_eq!(deeper, vec![chunk("plan", FAR)]);
}
