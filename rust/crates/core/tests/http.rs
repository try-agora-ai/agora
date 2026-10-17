#![cfg(test)]
mod common;

use common::{TestCore, workspace};
use serde_json::json;

// fails if: a search without a filter, or with one that allows nothing, runs instead of being refused with a code
#[tokio::test]
async fn a_search_without_a_filter_or_with_an_empty_one_is_refused_with_its_code() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.upsert(&ws, &ds, "doc", &["doc"], "Anything at all.").await;
    let calls = core.embedder.calls();

    let cases = [
        (json!({ "query": "anything", "top_k": 5 }), "filter_missing"),
        (
            json!({ "query": "anything", "top_k": 5, "filter": null }),
            "filter_missing",
        ),
        (
            json!({ "query": "anything", "top_k": 5, "filter": { "workspace_id": ws, "slices": [] } }),
            "filter_empty",
        ),
        (
            json!({ "query": "anything", "top_k": 5,
                    "filter": { "workspace_id": ws, "slices": [{ "data_source_id": ds, "descends_from": [] }] } }),
            "filter_empty",
        ),
        (
            json!({ "query": "anything", "top_k": 5, "filter": { "slices": [{ "data_source_id": ds }] } }),
            "invalid_request",
        ),
    ];
    for (body, code) in cases {
        let (status, problem) = core.post("/v1/search", &body).await;
        assert_eq!((status, problem["code"].as_str()), (400, Some(code)), "{body}");
    }
    // Refused before the query was embedded.
    assert_eq!(core.embedder.calls(), calls);
}

// fails if: a route answers without a caller's token, or with a wrong one
#[tokio::test]
async fn every_route_but_health_needs_a_callers_token() {
    let core = TestCore::start().await;
    let body = json!({ "workspace_id": workspace(), "external_id": "x", "name": "x", "kind": "notion" });

    let (missing, problem) = core.post_as("/v1/data-sources", &body, None).await;
    let (wrong, _) = core
        .post_as(
            "/v1/data-sources",
            &body,
            Some("not-the-token-of-any-service-000000000"),
        )
        .await;
    let (search, _) = core.post_as("/v1/search", &json!({}), None).await;
    let health = reqwest::get(format!("{}/health", core.url))
        .await
        .unwrap()
        .status()
        .as_u16();

    assert_eq!((missing, problem["code"].as_str()), (401, Some("unauthorized")));
    assert_eq!((wrong, search, health), (401, 401, 200));
}

// fails if: creating the data source of the same Connection twice makes two data sources
#[tokio::test]
async fn creating_a_data_source_is_idempotent_by_its_external_id() {
    let core = TestCore::start().await;
    let body =
        json!({ "workspace_id": workspace(), "external_id": "connection-1", "name": "Notion", "kind": "notion" });

    let (first_status, first) = core.post("/v1/data-sources", &body).await;
    let (second_status, second) = core.post("/v1/data-sources", &body).await;

    assert_eq!((first_status, second_status), (201, 200));
    assert_eq!(first["data_source_id"], second["data_source_id"]);
    assert_eq!(
        (first["created"].clone(), second["created"].clone()),
        (json!(true), json!(false))
    );
}

// fails if: the parents of a document do not start with its own id, which the "descends from" filter relies on
#[tokio::test]
async fn parents_that_do_not_start_with_the_document_are_refused() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "drive").await;
    let body = common::document(
        &ws,
        &ds,
        "doc",
        &["folder", "doc"],
        &[json!({ "level": 0, "content": "x" })],
    );

    let (status, problem) = core.post("/v1/documents", &body).await;

    assert_eq!((status, problem["code"].as_str()), (400, Some("invalid_request")));
}
