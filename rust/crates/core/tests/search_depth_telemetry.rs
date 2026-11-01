//! Alone in its test binary: it installs the process's subscriber, which can only happen once per process.
#![cfg(test)]

mod common;

use agora_core::telemetry::{Export, subscriber};
use common::{TestCore, document, workspace};
use opentelemetry::Value as Attribute;
use opentelemetry_sdk::logs::InMemoryLogExporter;
use opentelemetry_sdk::trace::InMemorySpanExporter;
use serde_json::{Value, json};

// #506 (ADR-0042): the span of a search says how deep it asked the index, in how many rounds, how many candidates the
// check dropped and whether the budget ran out; never an id, the query nor a text (ADR-0014).

const NEAR: &str = "The offsite moved to Porto.";
const FAR: &str = "The offsite is in Lisbon.";

fn doc(ws: &str, ds: &str, id: &str, text: &str, version: i64) -> Value {
    let mut body = document(ws, ds, id, &[id], &[json!({ "level": 0, "content": text })]);
    body["version"] = json!(version);
    body
}

// fails if: a search past its budget does not say so in its span, or the span misses how deep and how many rounds it
// went and how many it dropped, or a search within the budget says it ran out
#[tokio::test]
async fn the_span_of_a_search_counts_its_rounds_and_says_when_the_budget_ran_out() {
    let spans = InMemorySpanExporter::default();
    let (installed, _telemetry) = subscriber(Export::Immediate(spans.clone(), InMemoryLogExporter::default()), || {
        std::io::sink()
    });
    tracing::subscriber::set_global_default(installed).unwrap();
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    for n in 0..17 {
        core.post("/v1/documents", &doc(&ws, &ds, &format!("old{n}"), NEAR, 1))
            .await;
    }
    core.post("/v1/documents", &doc(&ws, &ds, "plan", FAR, 1)).await;
    // The removals mark the rows and fail before they delete the chunks: 17 candidates nearer than the valid one.
    core.execute_as_admin(
        "CREATE FUNCTION refuse_the_version() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN RAISE EXCEPTION 'the test refuses the version'; END $$;
         CREATE TRIGGER refuse_the_version BEFORE INSERT OR UPDATE ON document_version FOR EACH ROW
           EXECUTE FUNCTION refuse_the_version();",
    )
    .await;
    for n in 0..17 {
        let removal =
            json!({ "workspace_id": ws, "data_source_id": ds, "document_id": format!("old{n}"), "version": 2 });
        core.post("/v1/documents/remove", &removal).await;
    }

    let past = core
        .search_top("offsite moved Porto", 1, &ws, json!([{ "data_source_id": ds }]))
        .await;
    let within = core
        .search_top("offsite moved Porto", 2, &ws, json!([{ "data_source_id": ds }]))
        .await;

    assert_eq!((past.len(), within.len()), (0, 1));
    let searches: Vec<Vec<(String, Attribute)>> = spans
        .get_finished_spans()
        .unwrap()
        .into_iter()
        .filter(|span| span.name == "core.search")
        .map(|span| {
            let wanted = ["candidates", "rounds", "discarded", "budget_exhausted"];
            span.attributes
                .into_iter()
                .filter(|kv| wanted.contains(&kv.key.as_str()))
                .map(|kv| (kv.key.to_string(), kv.value))
                .collect()
        })
        .collect();
    let attributes = |candidates: i64, rounds: i64, discarded: i64, exhausted: bool| {
        vec![
            ("candidates".to_string(), Attribute::I64(candidates)),
            ("rounds".to_string(), Attribute::I64(rounds)),
            ("discarded".to_string(), Attribute::I64(discarded)),
            ("budget_exhausted".to_string(), Attribute::Bool(exhausted)),
        ]
    };
    // top_k 1: 1, 4 and 16 candidates, all 16 dropped, the budget gone. top_k 2: 2, 8 and 32; the index had only 18.
    assert_eq!(
        searches,
        vec![attributes(16, 3, 16, true), attributes(32, 3, 17, false)]
    );
}
