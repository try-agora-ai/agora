#![cfg(test)]
mod common;

use common::{TestCore, document, workspace};
use serde_json::{Value, json};

// ADR-0127: the filter runs inside the query that orders the chunks by distance, with pgvector's iterative scan, so the
// chunks outside it, however many and however near, never take the places of the `top_k` nearest inside it (#506).

fn doc(ws: &str, ds: &str, id: &str, parents: &[&str], text: &str) -> Value {
    document(ws, ds, id, parents, &[json!({ "level": 0, "content": text })])
}

fn chunk(id: &str, text: &str) -> String {
    format!("Title of {id}\n{text}\n")
}

/// Nearest to the query: every word of it.
const NEAR: &str = "The offsite moved to Porto.";
/// Farther: one word of the query.
const FAR: &str = "The offsite is in Lisbon.";
const QUERY: &str = "offsite moved Porto";
/// More than pgvector's candidate list while searching (`index::SESSION_SETTINGS`, 100), so a scan that stopped there would
/// find only chunks outside the filter.
const OUTSIDE: usize = 150;

async fn written(core: &TestCore, body: &Value) {
    let (status, answer) = core.post("/v1/documents", body).await;
    assert_eq!(status, 200, "{answer}");
}

// fails if: the chunks of other workspaces, of data sources outside the slices or of nodes outside them, nearer to the
// query, fill the search, which returns fewer than `top_k` inside the filter
#[tokio::test]
async fn many_nearer_chunks_outside_the_filter_do_not_take_the_places_inside_it() {
    let core = TestCore::start().await;
    let (ws, other) = (workspace(), workspace());
    let ds = core.data_source(&ws, "notion").await;
    let outside = core.data_source(&ws, "drive").await;
    let theirs = core.data_source(&other, "notion").await;
    for n in 0..OUTSIDE {
        let id = format!("near{n}");
        let body = match n % 3 {
            0 => doc(&other, &theirs, &id, &[&id], NEAR),
            1 => doc(&ws, &outside, &id, &[&id], NEAR),
            _ => doc(&ws, &ds, &id, &[&id, "elsewhere"], NEAR),
        };
        written(&core, &body).await;
    }
    written(&core, &doc(&ws, &ds, "plan", &["plan", "folder"], FAR)).await;
    written(
        &core,
        &doc(&ws, &ds, "notes", &["notes", "folder"], "The offsite agenda."),
    )
    .await;

    let mut found = core
        .search_top(
            QUERY,
            2,
            &ws,
            json!([{ "data_source_id": ds, "descends_from": ["folder"] }]),
        )
        .await;
    found.sort();

    assert_eq!(found, vec![chunk("notes", "The offsite agenda."), chunk("plan", FAR)]);
}

// fails if: a removed document's chunks stay in the index, or a search reads them
#[tokio::test]
async fn a_removed_document_leaves_the_index_and_its_place() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    written(&core, &doc(&ws, &ds, "old", &["old"], NEAR)).await;
    written(&core, &doc(&ws, &ds, "plan", &["plan"], FAR)).await;

    let (status, _) = core
        .post(
            "/v1/documents/remove",
            &json!({ "workspace_id": ws, "data_source_id": ds, "document_id": "old" }),
        )
        .await;
    let found = core.search_top(QUERY, 1, &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(status, 200);
    assert_eq!(core.indexed_texts(&ws).await, vec![chunk("plan", FAR)]);
    assert_eq!(found, vec![chunk("plan", FAR)]);
}
