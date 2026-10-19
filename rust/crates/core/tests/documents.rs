#![cfg(test)]
mod common;

use common::{Options, TestCore, document, workspace};
use serde_json::json;
use sqlx::Connection;

// fails if: "descends from F" is not matched against the parents inside the search, or a page added later under F
// needs the slice to change
#[tokio::test]
async fn a_slice_that_descends_from_a_folder_finds_its_documents_including_one_written_later() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "drive").await;
    core.upsert(
        &ws,
        &ds,
        "inside",
        &["inside", "folder-f", "root"],
        "Travel policy for the sales team.",
    )
    .await;
    core.upsert(
        &ws,
        &ds,
        "outside",
        &["outside", "folder-g", "root"],
        "Travel policy for the support team.",
    )
    .await;
    let slice = json!([{ "data_source_id": ds, "descends_from": ["folder-f"] }]);

    let before = core.search("travel policy", &ws, slice.clone()).await;
    core.upsert(
        &ws,
        &ds,
        "later",
        &["later", "sub-folder", "folder-f", "root"],
        "Travel policy for interns.",
    )
    .await;
    let after = core.search("travel policy", &ws, slice).await;

    assert_eq!(before, vec!["Title of inside\nTravel policy for the sales team.\n"]);
    let mut after = after;
    after.sort();
    assert_eq!(
        after,
        vec![
            "Title of inside\nTravel policy for the sales team.\n",
            "Title of later\nTravel policy for interns.\n"
        ]
    );
}

// fails if: writing the same text again embeds it again
#[tokio::test]
async fn writing_the_same_document_twice_calls_the_embedder_once() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;

    let first = core
        .upsert(&ws, &ds, "page", &["page"], "Quarterly goals and their owners.")
        .await;
    let second = core
        .upsert(&ws, &ds, "page", &["page"], "Quarterly goals and their owners.")
        .await;

    assert_eq!(core.embedder.calls(), 1);
    assert_eq!(
        (first["embedded_chunks"].as_u64(), first["reused_chunks"].as_u64()),
        (Some(1), Some(0))
    );
    assert_eq!(
        (second["embedded_chunks"].as_u64(), second["reused_chunks"].as_u64()),
        (Some(0), Some(1))
    );
}

// fails if: a changed text re-embeds the chunks that did not change
#[tokio::test]
async fn a_changed_document_embeds_only_its_new_chunks() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let sections = |second: &str| {
        vec![
            json!({ "level": 0, "prefix": "# One", "content": "The first section stays the same." }),
            json!({ "level": 0, "prefix": "# Two", "content": second }),
        ]
    };
    // A chunk of 512 tokens holds both sections; a long second section makes each section its own chunk.
    let long = "Words that change. ".repeat(150);
    core.post(
        "/v1/documents",
        &document(&ws, &ds, "page", &["page"], &sections(&long)),
    )
    .await;
    let texts_before = core.embedder.texts();

    let (status, body) = core
        .post(
            "/v1/documents",
            &document(&ws, &ds, "page", &["page"], &sections(&format!("{long} More."))),
        )
        .await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(body["reused_chunks"].as_u64(), Some(1));
    assert_eq!(
        core.embedder.texts() - texts_before,
        body["embedded_chunks"].as_u64().unwrap_or(0)
    );
    assert_eq!(
        body["chunk_count"].as_u64(),
        Some(1 + body["embedded_chunks"].as_u64().unwrap_or(0))
    );
}

// fails if: a change of parents alone re-embeds the document, or leaves the chunks under the old folder
#[tokio::test]
async fn moving_a_document_does_not_embed_it_and_moves_it_between_slices() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "drive").await;
    core.upsert(
        &ws,
        &ds,
        "doc",
        &["doc", "old-folder"],
        "Onboarding checklist for new hires.",
    )
    .await;
    let calls = core.embedder.calls();

    core.upsert(
        &ws,
        &ds,
        "doc",
        &["doc", "new-folder"],
        "Onboarding checklist for new hires.",
    )
    .await;

    assert_eq!(core.embedder.calls(), calls);
    let old = core
        .search(
            "onboarding",
            &ws,
            json!([{ "data_source_id": ds, "descends_from": ["old-folder"] }]),
        )
        .await;
    let new = core
        .search(
            "onboarding",
            &ws,
            json!([{ "data_source_id": ds, "descends_from": ["new-folder"] }]),
        )
        .await;
    assert_eq!(old, Vec::<String>::new());
    assert_eq!(new, vec!["Title of doc\nOnboarding checklist for new hires.\n"]);
}

// fails if: a move whose Postgres write fails leaves the chunks under the new folder once the original parents are
// sent again
#[tokio::test]
async fn a_move_that_failed_half_way_is_undone_by_sending_the_original_parents_again() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "drive").await;
    let text = "Confidential original content.";
    core.upsert(&ws, &ds, "doc", &["doc", "original-folder"], text).await;
    core.execute_as_admin(
        "CREATE FUNCTION refuse_the_move() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN RAISE EXCEPTION 'the test refuses the move'; END $$;
         CREATE TRIGGER refuse_the_move BEFORE UPDATE ON document FOR EACH ROW
           WHEN (NEW.parents[2] = 'other-folder') EXECUTE FUNCTION refuse_the_move();",
    )
    .await;

    let (failed, _) = core
        .post(
            "/v1/documents",
            &document(
                &ws,
                &ds,
                "doc",
                &["doc", "other-folder"],
                &[json!({ "level": 0, "content": text })],
            ),
        )
        .await;
    core.upsert(&ws, &ds, "doc", &["doc", "original-folder"], text).await;
    let in_folder = |folder: &str| json!([{ "data_source_id": ds, "descends_from": [folder] }]);
    let original = core.search("confidential", &ws, in_folder("original-folder")).await;
    let other = core.search("confidential", &ws, in_folder("other-folder")).await;

    assert_eq!(failed, 500);
    assert_eq!(original, vec!["Title of doc\nConfidential original content.\n"]);
    assert_eq!(other, Vec::<String>::new());
}

// fails if: an unchanged document is taken as already indexed after the embedding model changed, and the new model's
// collection never gets its chunks
#[tokio::test]
async fn after_a_change_of_model_the_same_document_is_embedded_again_and_found() {
    let first = TestCore::start().await;
    let ws = workspace();
    let ds = first.data_source(&ws, "notion").await;
    first
        .upsert(&ws, &ds, "page", &["page"], "Holiday calendar of the Lisbon office.")
        .await;

    let second = first.restart_with_model("fake-v2").await;
    let body = second
        .upsert(&ws, &ds, "page", &["page"], "Holiday calendar of the Lisbon office.")
        .await;
    let found = second
        .search("holiday calendar", &ws, json!([{ "data_source_id": ds }]))
        .await;

    assert_eq!(
        (body["embedded_chunks"].as_u64(), body["reused_chunks"].as_u64()),
        (Some(1), Some(0))
    );
    assert_eq!(found, vec!["Title of page\nHoliday calendar of the Lisbon office.\n"]);
}

// fails if: removing a document leaves its vectors in Qdrant, where they keep taking the places of a search's top_k
#[tokio::test]
async fn a_removed_document_no_longer_takes_a_place_among_the_nearest_chunks() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.upsert(&ws, &ds, "gone", &["gone"], "Expense report rules.").await;
    core.upsert(&ws, &ds, "kept", &["kept"], "Expense report deadlines.")
        .await;

    core.post(
        "/v1/documents/remove",
        &json!({ "workspace_id": ws, "data_source_id": ds, "document_id": "gone" }),
    )
    .await;
    // "gone" is the nearest to the query: while its vectors stay, it is the one chunk Qdrant returns.
    let found = core
        .search_top("expense report rules", 1, &ws, json!([{ "data_source_id": ds }]))
        .await;

    assert_eq!(found, vec!["Title of kept\nExpense report deadlines.\n"]);
}

// fails if: a text above the limit is indexed whole, or the response does not say it was cut
#[tokio::test]
async fn a_document_above_the_limit_is_cut_and_what_came_after_is_not_found() {
    // The first section has 47 bytes: the limit keeps it and the first word of the second.
    let core = TestCore::start_with(Options {
        max_document_text_bytes: 54,
        ..Options::default()
    })
    .await;
    let ws = workspace();
    let ds = core.data_source(&ws, "upload").await;
    let sections = [
        json!({ "level": 0, "content": "The office opens at nine every weekday morning." }),
        json!({ "level": 0, "content": "Zebras graze quietly beyond the cut." }),
    ];

    let (status, body) = core
        .post("/v1/documents", &document(&ws, &ds, "file", &["file"], &sections))
        .await;
    let found = core
        .search("graze quietly beyond the cut", &ws, json!([{ "data_source_id": ds }]))
        .await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(body["truncated"], json!(true));
    assert_eq!(body["text_bytes"].as_u64(), Some(54));
    assert_eq!(
        found,
        vec!["Title of file\nThe office opens at nine every weekday morning.\nZebras \n"]
    );
}

// fails if: a removed document is still searchable or listed, or its row is deleted instead of marked (ADR-0024)
#[tokio::test]
async fn a_removed_document_leaves_search_and_the_node_list_and_its_row_stays_marked() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.upsert(&ws, &ds, "gone", &["gone"], "Expense report rules.").await;
    core.upsert(&ws, &ds, "kept", &["kept"], "Expense report deadlines.")
        .await;

    let (status, body) = core
        .post(
            "/v1/documents/remove",
            &json!({ "workspace_id": ws, "data_source_id": ds, "document_id": "gone" }),
        )
        .await;
    let found = core
        .search("expense report", &ws, json!([{ "data_source_id": ds }]))
        .await;
    let (_, nodes) = core
        .post("/v1/nodes", &json!({ "workspace_id": ws, "data_source_id": ds }))
        .await;

    assert_eq!((status, body), (200, json!({ "removed": true })));
    assert_eq!(found, vec!["Title of kept\nExpense report deadlines.\n"]);
    assert_eq!(nodes["nodes"].as_array().map(|n| n.len()), Some(1));
    assert_eq!(nodes["nodes"][0]["node_id"], json!("kept"));

    let database_url = format!("{}/{}", common_admin_server(), core.database);
    let mut db = sqlx::PgConnection::connect(&database_url).await.unwrap();
    let rows: Vec<(String, bool)> =
        sqlx::query_as("SELECT status, removed_at IS NOT NULL FROM document WHERE external_id = 'gone'")
            .fetch_all(&mut db)
            .await
            .unwrap();
    db.close().await.unwrap();
    assert_eq!(rows, vec![("removed".to_string(), true)]);
}

fn common_admin_server() -> String {
    let admin = std::env::var("TEST_DATABASE_ADMIN_URL").unwrap_or_else(|_| {
        let env = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../.env")).unwrap_or_default();
        env.lines()
            .find_map(|l| l.strip_prefix("TEST_DATABASE_ADMIN_URL="))
            .unwrap_or_default()
            .to_string()
    });
    admin
        .rsplit_once('/')
        .map(|(server, _)| server.to_string())
        .unwrap_or_default()
}

// fails if: the list mixes grandchildren into the children, or leaves out the title, the type or has_children
#[tokio::test]
async fn the_node_list_returns_only_direct_children_with_title_and_type() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "drive").await;
    let folder = document(&ws, &ds, "folder", &["folder"], &[]);
    let mut folder = folder;
    folder["kind"] = json!("folder");
    core.post("/v1/documents", &folder).await;
    core.upsert(&ws, &ds, "child-b", &["child-b", "folder"], "B").await;
    core.upsert(&ws, &ds, "child-a", &["child-a", "folder"], "A").await;
    core.upsert(&ws, &ds, "grandchild", &["grandchild", "child-a", "folder"], "G")
        .await;

    let (status, children) = core
        .post(
            "/v1/nodes",
            &json!({ "workspace_id": ws, "data_source_id": ds, "parent_id": "folder" }),
        )
        .await;
    let (_, roots) = core
        .post("/v1/nodes", &json!({ "workspace_id": ws, "data_source_id": ds }))
        .await;

    assert_eq!(status, 200, "{children}");
    assert_eq!(
        children,
        json!({
            "nodes": [
                { "node_id": "child-a", "title": "Title of child-a", "kind": "notion_page", "has_children": true },
                { "node_id": "child-b", "title": "Title of child-b", "kind": "notion_page", "has_children": false },
            ],
            "next_cursor": null,
        })
    );
    assert_eq!(
        roots["nodes"],
        json!([{ "node_id": "folder", "title": "Title of folder", "kind": "folder", "has_children": true }])
    );
}

// fails if: a page of the node list skips or repeats a node
#[tokio::test]
async fn the_node_list_pages_by_cursor() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "drive").await;
    for id in ["n1", "n2", "n3"] {
        core.upsert(&ws, &ds, id, &[id], "text").await;
    }

    let (_, first) = core
        .post(
            "/v1/nodes",
            &json!({ "workspace_id": ws, "data_source_id": ds, "limit": 2 }),
        )
        .await;
    let cursor = first["next_cursor"].clone();
    let (_, second) = core
        .post(
            "/v1/nodes",
            &json!({ "workspace_id": ws, "data_source_id": ds, "limit": 2, "cursor": cursor }),
        )
        .await;

    let ids = |page: &serde_json::Value| {
        page["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["node_id"].clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&first), vec![json!("n1"), json!("n2")]);
    assert_eq!(ids(&second), vec![json!("n3")]);
    assert_eq!(second["next_cursor"], json!(null));
}

// fails if: a document can be written into another workspace's data source
#[tokio::test]
async fn a_document_cannot_be_written_into_another_workspaces_data_source() {
    let core = TestCore::start().await;
    let (ours, theirs) = (workspace(), workspace());
    let their_source = core.data_source(&theirs, "drive").await;

    let (status, body) = core
        .post(
            "/v1/documents",
            &document(
                &ours,
                &their_source,
                "doc",
                &["doc"],
                &[json!({ "level": 0, "content": "x" })],
            ),
        )
        .await;

    assert_eq!((status, body["code"].clone()), (404, json!("data_source_not_found")));
}
