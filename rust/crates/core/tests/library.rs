//! What the Library reads from the Core to build a Collection (#245): the data sources of a workspace, and the nodes
//! of one of them looked up by id.
mod common;

use common::{TestCore, workspace};
use serde_json::json;

// fails if: the list of data sources leaves one out, shows another workspace's, or loses the name or the kind
#[tokio::test]
async fn the_data_source_list_gives_only_the_workspaces_own_by_name() {
    let core = TestCore::start().await;
    let (ours, theirs) = (workspace(), workspace());
    let notion = core.data_source(&ours, "notion").await;
    let drive = core.data_source(&ours, "drive").await;
    core.data_source(&theirs, "elsewhere").await;

    let (status, body) = core
        .post("/v1/data-sources/list", &json!({ "workspace_id": ours }))
        .await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(
        body,
        json!({
            "data_sources": [
                { "data_source_id": drive, "external_id": "drive", "name": "drive", "kind": "notion" },
                { "data_source_id": notion, "external_id": "notion", "name": "notion", "kind": "notion" },
            ]
        })
    );
}

// fails if: looking nodes up by id returns an unknown or removed one, loses the title or the type, or reads another
// workspace's data source
#[tokio::test]
async fn finding_nodes_by_id_returns_the_active_ones_and_leaves_out_the_rest() {
    let core = TestCore::start().await;
    let (ours, theirs) = (workspace(), workspace());
    let ds = core.data_source(&ours, "drive").await;
    core.upsert(&ours, &ds, "page", &["page", "folder"], "text").await;
    core.upsert(&ours, &ds, "folder", &["folder"], "text").await;
    core.upsert(&ours, &ds, "gone", &["gone"], "text").await;
    core.post(
        "/v1/documents/remove",
        &json!({ "workspace_id": ours, "data_source_id": ds, "document_id": "gone" }),
    )
    .await;

    let (status, body) = core
        .post(
            "/v1/nodes/find",
            &json!({ "workspace_id": ours, "data_source_id": ds, "node_ids": ["page", "folder", "gone", "never"] }),
        )
        .await;
    let (other_status, other) = core
        .post(
            "/v1/nodes/find",
            &json!({ "workspace_id": theirs, "data_source_id": ds, "node_ids": ["page"] }),
        )
        .await;
    let (empty_status, empty) = core
        .post(
            "/v1/nodes/find",
            &json!({ "workspace_id": ours, "data_source_id": ds, "node_ids": [] }),
        )
        .await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(
        body,
        json!({
            "nodes": [
                { "node_id": "folder", "title": "Title of folder", "kind": "notion_page", "has_children": true },
                { "node_id": "page", "title": "Title of page", "kind": "notion_page", "has_children": false },
            ]
        })
    );
    assert_eq!(
        (other_status, other["code"].clone()),
        (404, json!("data_source_not_found"))
    );
    assert_eq!((empty_status, empty["code"].clone()), (400, json!("invalid_request")));
}
