#![cfg(test)]
mod common;

use common::{TestCore, workspace};
use serde_json::json;

// fails if: the slices of the filter are not applied inside the search, so data source B leaks into a search of A
#[tokio::test]
async fn a_search_with_the_filter_of_a_never_returns_a_chunk_of_b() {
    let core = TestCore::start().await;
    let ws = workspace();
    let a = core.data_source(&ws, "connection-a").await;
    let b = core.data_source(&ws, "connection-b").await;
    core.upsert(
        &ws,
        &a,
        "doc-a",
        &["doc-a"],
        "Pricing of the enterprise plan, as written in A.",
    )
    .await;
    core.upsert(
        &ws,
        &b,
        "doc-b",
        &["doc-b"],
        "Pricing of the enterprise plan, as written in B.",
    )
    .await;

    let found = core
        .search("enterprise plan pricing", &ws, json!([{ "data_source_id": a }]))
        .await;

    assert_eq!(
        found,
        vec!["Title of doc-a\nPricing of the enterprise plan, as written in A.\n"]
    );
}

// fails if: the workspace is not part of the filter, so the same text in another workspace is returned
#[tokio::test]
async fn a_search_of_another_workspace_never_returns_this_workspaces_chunks() {
    let core = TestCore::start().await;
    let (ours, theirs) = (workspace(), workspace());
    let ours_source = core.data_source(&ours, "connection").await;
    let theirs_source = core.data_source(&theirs, "connection").await;
    core.upsert(
        &ours,
        &ours_source,
        "doc",
        &["doc"],
        "The launch date is the third of March.",
    )
    .await;
    core.upsert(
        &theirs,
        &theirs_source,
        "doc",
        &["doc"],
        "The launch date is the third of March.",
    )
    .await;

    // Their workspace, with our data source in the slice: nothing, not our chunk.
    let crossed = core
        .search("launch date", &theirs, json!([{ "data_source_id": ours_source }]))
        .await;
    let own = core
        .search("launch date", &theirs, json!([{ "data_source_id": theirs_source }]))
        .await;

    assert_eq!(crossed, Vec::<String>::new());
    assert_eq!(own, vec!["Title of doc\nThe launch date is the third of March.\n"]);
}
