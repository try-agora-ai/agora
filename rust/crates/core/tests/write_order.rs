#![cfg(test)]
mod common;

use common::{TestCore, document, workspace};
use serde_json::{Value, json};

// #288: each write of a document may carry the caller's version, and the Core keeps the last one it applied. A write
// that comes with a lower one arrives after a newer write of the same document and is answered `superseded`.

fn versioned(mut body: Value, version: i64) -> Value {
    body["version"] = json!(version);
    body
}

fn page(ws: &str, ds: &str, text: &str) -> Value {
    document(ws, ds, "page", &["page"], &[json!({ "level": 0, "content": text })])
}

fn removal(ws: &str, ds: &str) -> Value {
    json!({ "workspace_id": ws, "data_source_id": ds, "document_id": "page" })
}

// fails if: a removal asked before an upsert, and arriving after it, takes the newer document out of search
#[tokio::test]
async fn an_older_removal_that_arrives_after_a_newer_upsert_leaves_the_document_in_search() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post(
        "/v1/documents",
        &versioned(page(&ws, &ds, "Holiday calendar of the Lisbon office."), 12),
    )
    .await;

    let (status, body) = core
        .post("/v1/documents/remove", &versioned(removal(&ws, &ds), 11))
        .await;
    let found = core
        .search("holiday calendar", &ws, json!([{ "data_source_id": ds }]))
        .await;

    assert_eq!((status, body), (200, json!({ "removed": false, "superseded": true })));
    assert_eq!(found, vec!["Title of page\nHoliday calendar of the Lisbon office.\n"]);
}

// fails if: an upsert read before another, and arriving after it, replaces the newer text
#[tokio::test]
async fn an_older_upsert_that_arrives_after_a_newer_one_does_not_replace_its_text() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post(
        "/v1/documents",
        &versioned(page(&ws, &ds, "The offsite moved to Porto."), 20),
    )
    .await;
    let calls = core.embedder.calls();

    let (status, body) = core
        .post(
            "/v1/documents",
            &versioned(page(&ws, &ds, "The offsite is in Lisbon."), 19),
        )
        .await;
    // Read before the search, which embeds the query.
    let calls_after = core.embedder.calls();
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(body["superseded"], json!(true));
    assert_eq!(body["chunk_count"].as_u64(), Some(0));
    assert_eq!(calls_after, calls);
    assert_eq!(found, vec!["Title of page\nThe offsite moved to Porto.\n"]);
}

// fails if: an upsert read before a removal, and arriving after it, brings the removed document back
#[tokio::test]
async fn an_older_upsert_that_arrives_after_a_newer_removal_does_not_bring_the_document_back() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post(
        "/v1/documents",
        &versioned(page(&ws, &ds, "Parking rules for visitors."), 3),
    )
    .await;
    core.post("/v1/documents/remove", &versioned(removal(&ws, &ds), 5))
        .await;

    let (status, body) = core
        .post(
            "/v1/documents",
            &versioned(page(&ws, &ds, "Parking rules for visitors."), 4),
        )
        .await;
    let found = core
        .search("parking rules", &ws, json!([{ "data_source_id": ds }]))
        .await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(body["superseded"], json!(true));
    assert_eq!(found, Vec::<String>::new());
}

// fails if: a removal of a document the Core never had forgets its version, and an older upsert arriving after it
// indexes the document
#[tokio::test]
async fn a_removal_that_arrives_before_any_upsert_still_refuses_an_older_one() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;

    let (_, removed) = core
        .post("/v1/documents/remove", &versioned(removal(&ws, &ds), 8))
        .await;
    let (_, body) = core
        .post("/v1/documents", &versioned(page(&ws, &ds, "Desk booking policy."), 7))
        .await;
    let found = core
        .search("desk booking", &ws, json!([{ "data_source_id": ds }]))
        .await;

    assert_eq!(removed, json!({ "removed": false }));
    assert_eq!(body["superseded"], json!(true));
    assert_eq!(found, Vec::<String>::new());
}

// fails if: a write of the version the Core already applied (a retry whose answer was lost) is refused, or a newer one
// after it is
#[tokio::test]
async fn the_same_version_again_and_a_newer_one_are_applied() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post(
        "/v1/documents",
        &versioned(page(&ws, &ds, "Coffee machine on floor two."), 30),
    )
    .await;

    let (_, again) = core
        .post(
            "/v1/documents",
            &versioned(page(&ws, &ds, "Coffee machine on floor two."), 30),
        )
        .await;
    let (_, newer) = core
        .post(
            "/v1/documents",
            &versioned(page(&ws, &ds, "Coffee machine on floor three."), 31),
        )
        .await;
    let found = core
        .search("coffee machine", &ws, json!([{ "data_source_id": ds }]))
        .await;

    assert_eq!(again.get("superseded"), None);
    assert_eq!(newer.get("superseded"), None);
    assert_eq!(found, vec!["Title of page\nCoffee machine on floor three.\n"]);
}

// fails if: a write without a version is refused after a versioned one, so a caller that sends none breaks
#[tokio::test]
async fn writes_without_a_version_are_applied_as_before() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post("/v1/documents", &versioned(page(&ws, &ds, "Printer on floor one."), 40))
        .await;

    let (_, upserted) = core
        .post("/v1/documents", &page(&ws, &ds, "Printer on floor four."))
        .await;
    let found = core.search("printer", &ws, json!([{ "data_source_id": ds }])).await;
    let (_, removed) = core.post("/v1/documents/remove", &removal(&ws, &ds)).await;

    assert_eq!(upserted.get("superseded"), None);
    assert_eq!(found, vec!["Title of page\nPrinter on floor four.\n"]);
    assert_eq!(removed, json!({ "removed": true }));
}

// fails if: the version kept for a document of one data source refuses a write of the same document id in another
// data source, of another workspace
#[tokio::test]
async fn the_version_of_a_document_does_not_reach_another_workspace() {
    let core = TestCore::start().await;
    let (ours, theirs) = (workspace(), workspace());
    let (our_ds, their_ds) = (
        core.data_source(&ours, "notion").await,
        core.data_source(&theirs, "notion").await,
    );
    core.post(
        "/v1/documents",
        &versioned(page(&ours, &our_ds, "Our onboarding guide."), 50),
    )
    .await;

    let (_, body) = core
        .post(
            "/v1/documents",
            &versioned(page(&theirs, &their_ds, "Their onboarding guide."), 2),
        )
        .await;
    let found = core
        .search("onboarding guide", &theirs, json!([{ "data_source_id": their_ds }]))
        .await;

    assert_eq!(body.get("superseded"), None);
    assert_eq!(found, vec!["Title of page\nTheir onboarding guide.\n"]);
}

// fails if: a removal and a newer upsert of the same document, at the same time, can end with the document out of
// search: the removal must not read the version before the upsert writes it and act after
#[tokio::test]
async fn a_removal_and_a_newer_upsert_at_the_same_time_always_leave_the_document_in_search() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let ids: Vec<String> = (0..12).map(|n| format!("doc-{n}")).collect();
    for id in &ids {
        let body = document(
            &ws,
            &ds,
            id,
            &[id],
            &[json!({ "level": 0, "content": "Badge access rules." })],
        );
        core.post("/v1/documents", &versioned(body, 1)).await;
    }

    for id in &ids {
        let upsert = versioned(
            document(
                &ws,
                &ds,
                id,
                &[id],
                &[json!({ "level": 0, "content": "Badge access rules, new." })],
            ),
            3,
        );
        let remove = versioned(
            json!({ "workspace_id": ws, "data_source_id": ds, "document_id": id }),
            2,
        );
        let (upserted, removed) = tokio::join!(
            core.post("/v1/documents", &upsert),
            core.post("/v1/documents/remove", &remove)
        );
        assert_eq!((upserted.0, removed.0), (200, 200));
    }
    let found = core
        .search_top("badge access rules", 100, &ws, json!([{ "data_source_id": ds }]))
        .await;

    assert_eq!(found.len(), 12);
    assert!(
        found.iter().all(|text| text.ends_with("Badge access rules, new.\n")),
        "{found:?}"
    );
}

// fails if: an upsert with a version below 1 is indexed, or is refused only after its text reached the index
#[tokio::test]
async fn an_upsert_with_a_version_below_1_is_refused_before_anything_is_indexed() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;

    let mut answers = Vec::new();
    for version in [0, -1] {
        let (status, body) = core
            .post(
                "/v1/documents",
                &versioned(page(&ws, &ds, "The offsite is in Lisbon."), version),
            )
            .await;
        answers.push((status, body["code"].clone()));
    }
    // Read before the search, which embeds the query.
    let calls = core.embedder.calls();
    let found = core.search("offsite", &ws, json!([{ "data_source_id": ds }])).await;

    assert_eq!(
        answers,
        vec![(400, json!("invalid_request")), (400, json!("invalid_request"))]
    );
    assert_eq!(calls, 0);
    assert!(found.is_empty(), "{found:?}");
}

// fails if: a removal with a version below 1 takes the document out of the search, or is refused only after it did
#[tokio::test]
async fn a_removal_with_a_version_below_1_is_refused_and_leaves_the_document_in_search() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post(
        "/v1/documents",
        &page(&ws, &ds, "Holiday calendar of the Lisbon office."),
    )
    .await;

    let mut answers = Vec::new();
    for version in [0, -1] {
        let (status, body) = core
            .post("/v1/documents/remove", &versioned(removal(&ws, &ds), version))
            .await;
        answers.push((status, body["code"].clone()));
    }
    let found = core
        .search("holiday calendar", &ws, json!([{ "data_source_id": ds }]))
        .await;

    assert_eq!(
        answers,
        vec![(400, json!("invalid_request")), (400, json!("invalid_request"))]
    );
    assert_eq!(found, vec!["Title of page\nHoliday calendar of the Lisbon office.\n"]);
}

// fails if: a table of the Core lacks an `id` uuid or a `created_at` timestamptz (ADR-0015), or the version row's id is
// not ordered by time (ADR-0013)
#[tokio::test]
async fn every_table_of_the_core_has_an_id_and_a_created_at_and_the_version_row_an_id_by_time() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post("/v1/documents", &versioned(page(&ws, &ds, "Some text."), 1))
        .await;

    let mut db = core.connect_as_admin().await;
    let missing: Vec<String> = sqlx::query_scalar(
        "SELECT t.table_name::text FROM information_schema.tables t
         WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND t.table_name NOT LIKE '\\_sqlx%'
           AND (NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public'
                  AND c.table_name = t.table_name AND c.column_name = 'id' AND c.data_type = 'uuid')
             OR NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public'
                  AND c.table_name = t.table_name AND c.column_name = 'created_at'
                  AND c.data_type = 'timestamp with time zone'))
         ORDER BY 1",
    )
    .fetch_all(&mut db)
    .await
    .unwrap();
    assert_eq!(missing, Vec::<String>::new());
    let versions: Vec<i32> = sqlx::query_scalar("SELECT get_byte(uuid_send(id), 6) >> 4 FROM document_version")
        .fetch_all(&mut db)
        .await
        .unwrap();
    sqlx::Connection::close(db).await.unwrap();

    assert_eq!(versions, vec![7]);
}
