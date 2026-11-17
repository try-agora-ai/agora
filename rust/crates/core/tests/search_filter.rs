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

/// Writes a document of one section, edited at its source at `updated_at_ms`.
async fn upsert_at(core: &TestCore, ws: &str, source: &str, document_id: &str, text: &str, updated_at_ms: i64) {
    let mut body = common::document(
        ws,
        source,
        document_id,
        &[document_id],
        &[json!({ "level": 0, "content": text })],
    );
    body["updated_at_ms"] = json!(updated_at_ms);
    let (status, answer) = core.post("/v1/documents", &body).await;
    assert_eq!(status, 200, "{answer}");
}

/// The document id and the date of each chunk a search returns, with `updated_after_ms` in its filter when given.
async fn search_dated(core: &TestCore, ws: &str, source: &str, updated_after_ms: Option<i64>) -> Vec<(String, i64)> {
    let mut filter = json!({ "workspace_id": ws, "slices": [{ "data_source_id": source }] });
    if let Some(after) = updated_after_ms {
        filter["updated_after_ms"] = json!(after);
    }
    let (status, body) = core
        .post(
            "/v1/search",
            &json!({ "query": "quarterly roadmap", "top_k": 10, "filter": filter }),
        )
        .await;
    assert_eq!(status, 200, "{body}");
    let mut found: Vec<(String, i64)> = body["chunks"]
        .as_array()
        .expect("chunks")
        .iter()
        .map(|c| {
            (
                c["document_id"].as_str().unwrap_or("").to_string(),
                c["updated_at_ms"].as_i64().unwrap_or(-1),
            )
        })
        .collect();
    found.sort();
    found
}

// fails if: the time cut is applied after the search, or not at all, or a chunk does not say when its document changed
#[tokio::test]
async fn a_search_cut_by_time_returns_only_the_documents_edited_after_it_with_their_date() {
    let core = TestCore::start().await;
    let ws = workspace();
    let source = core.data_source(&ws, "connection").await;
    let text = "The quarterly roadmap puts the launch in March.";
    upsert_at(&core, &ws, &source, "old", text, 1_700_000_000_000).await;
    upsert_at(&core, &ws, &source, "new", text, 1_760_000_000_000).await;

    let all = search_dated(&core, &ws, &source, None).await;
    let recent = search_dated(&core, &ws, &source, Some(1_750_000_000_000)).await;

    assert_eq!(
        all,
        vec![
            ("new".to_string(), 1_760_000_000_000),
            ("old".to_string(), 1_700_000_000_000)
        ]
    );
    assert_eq!(recent, vec![("new".to_string(), 1_760_000_000_000)]);
}

// fails if: a write of the same text with a newer date leaves the old date in the index, so the cut misses the
// document, or embeds the text again
#[tokio::test]
async fn a_document_written_again_with_the_same_text_and_a_newer_date_passes_the_cut() {
    let core = TestCore::start().await;
    let ws = workspace();
    let source = core.data_source(&ws, "connection").await;
    let text = "The quarterly roadmap puts the launch in March.";
    upsert_at(&core, &ws, &source, "doc", text, 1_700_000_000_000).await;
    upsert_at(&core, &ws, &source, "doc", text, 1_760_000_000_000).await;
    let embedded = core.embedder.calls();

    let recent = search_dated(&core, &ws, &source, Some(1_750_000_000_000)).await;

    assert_eq!(recent, vec![("doc".to_string(), 1_760_000_000_000)]);
    assert_eq!(embedded, 1);
    assert_eq!(core.indexed_texts(&ws).await, vec![format!("Title of doc\n{text}\n")]);
}

/// Publishes the text at `published_ms`, then writes it again at `failed_ms` with Postgres refusing the row's update,
/// after the Core prepared its chunks. Returns the status of the failed write.
async fn a_new_date_whose_row_failed(
    core: &TestCore,
    ws: &str,
    source: &str,
    published_ms: i64,
    failed_ms: i64,
) -> u16 {
    let text = "The quarterly roadmap puts the launch in March.";
    upsert_at(core, ws, source, "doc", text, published_ms).await;
    core.execute_as_admin(
        "CREATE FUNCTION refuse_the_row() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN RAISE EXCEPTION 'the test refuses the row'; END $$;
         CREATE TRIGGER refuse_the_row BEFORE UPDATE ON document FOR EACH ROW EXECUTE FUNCTION refuse_the_row();",
    )
    .await;
    let mut body = common::document(ws, source, "doc", &["doc"], &[json!({ "level": 0, "content": text })]);
    body["updated_at_ms"] = json!(failed_ms);
    core.post("/v1/documents", &body).await.0
}

// fails if: a write of the same text moves the date in the index before its row publishes it, so the cut lets in a
// document whose published date is below it
#[tokio::test]
async fn a_newer_date_whose_row_failed_does_not_let_the_document_past_the_cut() {
    let core = TestCore::start().await;
    let ws = workspace();
    let source = core.data_source(&ws, "connection").await;

    let failed = a_new_date_whose_row_failed(&core, &ws, &source, 1_700_000_000_000, 1_760_000_000_000).await;
    let all = search_dated(&core, &ws, &source, None).await;
    let recent = search_dated(&core, &ws, &source, Some(1_750_000_000_000)).await;

    assert_eq!(failed, 500);
    assert_eq!(all, vec![("doc".to_string(), 1_700_000_000_000)]);
    assert_eq!(recent, Vec::<(String, i64)>::new());
}

// fails if: a write of the same text moves the date in the index before its row publishes it, so the cut drops a
// document whose published date is above it
#[tokio::test]
async fn an_older_date_whose_row_failed_keeps_the_document_past_the_cut() {
    let core = TestCore::start().await;
    let ws = workspace();
    let source = core.data_source(&ws, "connection").await;

    let failed = a_new_date_whose_row_failed(&core, &ws, &source, 1_760_000_000_000, 1_700_000_000_000).await;
    let all = search_dated(&core, &ws, &source, None).await;
    let recent = search_dated(&core, &ws, &source, Some(1_750_000_000_000)).await;

    assert_eq!(failed, 500);
    assert_eq!(all, vec![("doc".to_string(), 1_760_000_000_000)]);
    assert_eq!(recent, vec![("doc".to_string(), 1_760_000_000_000)]);
}

// fails if: a chunk does not say where its document is: the titles of its ancestors in the index, the root first
#[tokio::test]
async fn a_chunk_carries_the_titles_of_the_ancestors_of_its_document() {
    let core = TestCore::start().await;
    let ws = workspace();
    let source = core.data_source(&ws, "connection").await;
    for (id, parents) in [("root", vec!["root"]), ("folder", vec!["folder", "root"])] {
        let (status, body) = core
            .post("/v1/documents", &common::document(&ws, &source, id, &parents, &[]))
            .await;
        assert_eq!(status, 200, "{body}");
    }
    // "gone" is an ancestor the index does not have: it is left out of the path.
    core.upsert(
        &ws,
        &source,
        "page",
        &["page", "folder", "gone", "root"],
        "The quarterly roadmap puts the launch in March.",
    )
    .await;

    let (status, body) = core
        .post(
            "/v1/search",
            &json!({ "query": "quarterly roadmap", "top_k": 5,
                     "filter": { "workspace_id": ws, "slices": [{ "data_source_id": source }] } }),
        )
        .await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(body["chunks"][0]["document_id"], json!("page"));
    assert_eq!(body["chunks"][0]["path"], json!(["Title of root", "Title of folder"]));
}

// fails if: a chunk does not say which nodes its document descends from, so the Platform cannot tell which of a
// Room's Collections, chosen by node, cover it (#307, G2)
#[tokio::test]
async fn a_chunk_carries_the_ids_its_document_descends_from() {
    let core = TestCore::start().await;
    let ws = workspace();
    let source = core.data_source(&ws, "connection").await;
    core.upsert(
        &ws,
        &source,
        "page",
        &["page", "folder", "gone", "root"],
        "The quarterly roadmap puts the launch in March.",
    )
    .await;

    let (status, body) = core
        .post(
            "/v1/search",
            &json!({ "query": "quarterly roadmap", "top_k": 5,
                     "filter": { "workspace_id": ws, "slices": [{ "data_source_id": source }] } }),
        )
        .await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(body["chunks"][0]["parents"], json!(["page", "folder", "gone", "root"]));
}
