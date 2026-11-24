#![cfg(test)]
mod common;

use common::{TestCore, workspace};
use serde_json::{Value, json};

// #1319: what a workspace keeps in the Core, by data source, for the daily storage snapshot: the bytes of the active
// documents' text, how many documents and how many chunks. Only ids and numbers.

fn usage(ws: &str) -> Value {
    json!({ "workspace_id": ws })
}

fn number(body: &Value, field: &str) -> u64 {
    body[field].as_u64().expect(field)
}

// fails if: the sum leaves out a document or a chunk, counts a removed document, or mixes the data sources
#[tokio::test]
async fn the_usage_sums_the_active_documents_and_chunks_of_each_data_source() {
    let core = TestCore::start().await;
    let ws = workspace();
    let first = core.data_source(&ws, "notion").await;
    let second = core.data_source(&ws, "drive").await;
    let empty = core.data_source(&ws, "empty").await;
    let a = core.upsert(&ws, &first, "a", &["a"], "The offsite is in Lisbon.").await;
    let b = core
        .upsert(&ws, &first, "b", &["b"], &"The budget is ten thousand. ".repeat(200))
        .await;
    let removed = core.upsert(&ws, &first, "gone", &["gone"], "Removed text.").await;
    core.post(
        "/v1/documents/remove",
        &json!({ "workspace_id": ws, "data_source_id": first, "document_id": "gone" }),
    )
    .await;
    let c = core.upsert(&ws, &second, "c", &["c"], "A single page.").await;

    let (status, body) = core.post("/v1/storage", &usage(&ws)).await;

    assert!(number(&removed, "text_bytes") > 0);
    assert!(number(&b, "chunk_count") > 1, "the long text spans more than one chunk");
    let mut expected = vec![
        json!({
            "data_source_id": first,
            "documents": 2,
            "text_bytes": number(&a, "text_bytes") + number(&b, "text_bytes"),
            "chunks": number(&a, "chunk_count") + number(&b, "chunk_count"),
        }),
        json!({
            "data_source_id": second,
            "documents": 1,
            "text_bytes": number(&c, "text_bytes"),
            "chunks": number(&c, "chunk_count"),
        }),
        json!({ "data_source_id": empty, "documents": 0, "text_bytes": 0, "chunks": 0 }),
    ];
    expected.sort_by_key(|entry| entry["data_source_id"].as_str().map(str::to_string));
    assert_eq!(
        (status, body),
        (200, json!({ "data_sources": expected, "selections": [] }))
    );
}

// fails if: one workspace's usage counts another's documents, or a removed data source still counts
#[tokio::test]
async fn the_usage_is_the_workspaces_own_and_leaves_removed_data_sources_out() {
    let core = TestCore::start().await;
    let (mine, theirs) = (workspace(), workspace());
    let kept = core.data_source(&mine, "notion").await;
    let dropped = core.data_source(&mine, "drive").await;
    let other = core.data_source(&theirs, "notion").await;
    let page = core.upsert(&mine, &kept, "page", &["page"], "Mine.").await;
    core.upsert(&mine, &dropped, "old", &["old"], "Dropped.").await;
    core.upsert(&theirs, &other, "page", &["page"], "Theirs, and longer than mine.")
        .await;
    core.post(
        "/v1/data-sources/remove",
        &json!({ "workspace_id": mine, "data_source_id": dropped }),
    )
    .await;

    let (_, body) = core.post("/v1/storage", &usage(&mine)).await;
    let (_, none) = core.post("/v1/storage", &usage(&workspace())).await;

    assert_eq!(
        body,
        json!({ "data_sources": [{
            "data_source_id": kept,
            "documents": 1,
            "text_bytes": number(&page, "text_bytes"),
            "chunks": number(&page, "chunk_count"),
        }], "selections": [] })
    );
    assert_eq!(none, json!({ "data_sources": [], "selections": [] }));
}

// fails if: the usage answers a caller without the token
#[tokio::test]
async fn the_usage_needs_a_callers_token() {
    let core = TestCore::start().await;

    let (status, problem) = core.post_as("/v1/storage", &usage(&workspace()), None).await;

    assert_eq!((status, problem["code"].as_str()), (401, Some("unauthorized")));
}

// fails if: a selection of nodes leaves out what descends from them, counts twice a document under two chosen nodes,
// counts another data source's or workspace's document, or a removed one
#[tokio::test]
async fn a_selection_sums_each_document_under_its_nodes_once() {
    let core = TestCore::start().await;
    let (ws, other) = (workspace(), workspace());
    let ds = core.data_source(&ws, "notion").await;
    let elsewhere = core.data_source(&ws, "drive").await;
    let theirs = core.data_source(&other, "notion").await;
    let parent = core.upsert(&ws, &ds, "parent", &["parent"], "Parent page.").await;
    let child = core
        .upsert(&ws, &ds, "child", &["child", "parent"], "Child page.")
        .await;
    core.upsert(&ws, &ds, "outside", &["outside"], "Not chosen.").await;
    core.upsert(&ws, &ds, "gone", &["gone", "parent"], "Removed.").await;
    core.post(
        "/v1/documents/remove",
        &json!({ "workspace_id": ws, "data_source_id": ds, "document_id": "gone" }),
    )
    .await;
    core.upsert(&ws, &elsewhere, "parent", &["parent"], "Same id, other data source.")
        .await;
    core.upsert(&other, &theirs, "parent", &["parent"], "Same id, other workspace.")
        .await;

    let (status, body) = core
        .post(
            "/v1/storage",
            &json!({
                "workspace_id": ws,
                "selections": [
                    { "selection_id": "both", "data_source_id": ds, "node_ids": ["parent", "child"] },
                    { "selection_id": "none", "data_source_id": ds, "node_ids": ["nobody"] },
                ],
            }),
        )
        .await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(
        body["selections"],
        json!([
            {
                "selection_id": "both",
                "documents": 2,
                "text_bytes": number(&parent, "text_bytes") + number(&child, "text_bytes"),
                "chunks": number(&parent, "chunk_count") + number(&child, "chunk_count"),
            },
            { "selection_id": "none", "documents": 0, "text_bytes": 0, "chunks": 0 },
        ])
    );
}

// fails if: a selection without nodes is taken instead of refused
#[tokio::test]
async fn a_selection_without_nodes_is_refused() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;

    let (status, problem) = core
        .post(
            "/v1/storage",
            &json!({
                "workspace_id": ws,
                "selections": [{ "selection_id": "empty", "data_source_id": ds, "node_ids": [] }],
            }),
        )
        .await;

    assert_eq!((status, problem["code"].as_str()), (400, Some("invalid_request")));
}

// fails if: a Collection with more chosen nodes than a fixed count (one upload is one node) loses the whole day's
// snapshot of its workspace, instead of being summed
#[tokio::test]
async fn a_selection_of_thousands_of_nodes_is_summed() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "files").await;
    let file = core
        .upsert(&ws, &ds, "file_last", &["file_last"], "The last file.")
        .await;
    let mut node_ids: Vec<String> = (0..5000).map(|n| format!("file_{n:05}")).collect();
    node_ids.push("file_last".to_string());
    let selections: Vec<Value> = (0..1500)
        .map(|n| json!({ "selection_id": format!("s{n}"), "data_source_id": ds, "node_ids": ["file_last"] }))
        .chain(std::iter::once(
            json!({ "selection_id": "many", "data_source_id": ds, "node_ids": node_ids }),
        ))
        .collect();

    let (status, body) = core
        .post("/v1/storage", &json!({ "workspace_id": ws, "selections": selections }))
        .await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(body["selections"].as_array().map(Vec::len), Some(1501));
    assert_eq!(
        body["selections"][1500],
        json!({
            "selection_id": "many",
            "documents": 1,
            "text_bytes": number(&file, "text_bytes"),
            "chunks": number(&file, "chunk_count"),
        })
    );
}
