#![cfg(test)]
mod common;

use common::{Options, TestCore, document, workspace};
use serde_json::{Value, json};

// The files come from LibreOffice (tests/fixtures/README.md says how), so the extraction reads what an editor writes.
const PLAN_PDF: &[u8] = include_bytes!("fixtures/plan.pdf");

/// The sections of an extraction that answered 200.
fn sections_of(status: u16, body: &Value) -> Vec<Value> {
    assert_eq!(status, 200, "{body}");
    body["sections"].as_array().expect("sections").clone()
}

// fails if: the text of a PDF does not reach the index through the extraction
#[tokio::test]
async fn a_pdf_sent_is_found_by_a_phrase_of_it() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "upload").await;

    let (status, body) = core.extract("pdf", PLAN_PDF).await;
    let sections = sections_of(status, &body);
    let (status, body) = core
        .post("/v1/documents", &document(&ws, &ds, "file", &["file"], &sections))
        .await;
    assert_eq!(status, 200, "{body}");

    let found = core
        .search("kiwi harvest Ostrava warehouse", &ws, json!([{ "data_source_id": ds }]))
        .await;
    assert!(
        found
            .iter()
            .any(|text| text.contains("The kiwi harvest moved to the Ostrava warehouse in May.")),
        "{found:?}"
    );
}

const PLAN_DOCX: &[u8] = include_bytes!("fixtures/plan.docx");
const SLIDES_PPTX: &[u8] = include_bytes!("fixtures/slides.pptx");
const IMAGE_ONLY_PDF: &[u8] = include_bytes!("fixtures/image-only.pdf");

fn section(level: u8, prefix: Option<&str>, content: Option<&str>) -> Value {
    json!({ "level": level, "prefix": prefix, "content": content })
}

// fails if: a DOCX loses its headings, nests them wrong, or drops the text of a table
#[tokio::test]
async fn a_docx_opens_a_section_at_each_heading() {
    let core = TestCore::start().await;

    let (status, body) = core.extract("docx", PLAN_DOCX).await;

    assert_eq!(
        sections_of(status, &body),
        vec![
            section(
                1,
                Some("Quarterly plan"),
                Some("This plan covers the second quarter of the year.")
            ),
            section(
                2,
                Some("Logistics"),
                Some("The kiwi harvest moved to the Ostrava warehouse in May.")
            ),
            section(
                2,
                Some("Pricing"),
                Some("Prices go up by três por cento on Monday.\nRegion | Owner\nNorth | Marisol Quintero")
            ),
        ]
    );
    assert_eq!(
        (body["truncated"].as_bool(), body["rows"].is_null()),
        (Some(false), true)
    );
}

// fails if: a PPTX is not one section per slide in the deck's order, or a slide's title is not its prefix
#[tokio::test]
async fn a_pptx_is_one_section_per_slide_with_its_title() {
    let core = TestCore::start().await;

    let (status, body) = core.extract("pptx", SLIDES_PPTX).await;

    assert_eq!(
        sections_of(status, &body),
        vec![
            section(
                1,
                Some("Roadmap review"),
                Some("The pilot starts in Recife with twelve stores.\nBudget approved by the board.")
            ),
            section(1, Some("Risks"), Some("The turquoise lighthouse supplier may be late.")),
            section(1, None, Some("Contact: Ingrid Valtersen & team")),
        ]
    );
}

// fails if: a search for a value of a CSV row returns it without the name of its column
#[tokio::test]
async fn a_value_of_a_csv_row_is_found_with_its_column() {
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "upload").await;
    let csv = "Region,Owner,Revenue\nNorth,Marisol Quintero,1200\nSouth,Tobias Achterberg,980\n";

    let (status, body) = core.extract("csv", csv.as_bytes()).await;
    let sections = sections_of(status, &body);
    assert_eq!(body["rows"], json!(2));
    let (status, body) = core
        .post("/v1/documents", &document(&ws, &ds, "file", &["file"], &sections))
        .await;
    assert_eq!(status, 200, "{body}");

    let found = core
        .search_top("Marisol Quintero", 1, &ws, json!([{ "data_source_id": ds }]))
        .await;
    assert_eq!(found.len(), 1);
    assert!(found[0].contains("Owner: Marisol Quintero"), "{found:?}");
    assert!(found[0].contains("Region | Owner | Revenue"), "{found:?}");
}

// fails if: a CSV above the limit of rows is kept whole, or the response does not say it was cut
#[tokio::test]
async fn a_csv_above_the_limit_of_rows_is_cut_there() {
    let core = TestCore::start_with(Options {
        max_table_rows: 3,
        ..Options::default()
    })
    .await;
    let csv = "n,word\n1,alpha\n2,bravo\n3,charlie\n4,delta\n5,echo\n";

    let (status, body) = core.extract("csv", csv.as_bytes()).await;

    let contents: Vec<Value> = sections_of(status, &body)
        .iter()
        .map(|s| s["content"].clone())
        .collect();
    assert_eq!(
        contents,
        vec![
            Value::Null,
            json!("n: 1\nword: alpha"),
            json!("n: 2\nword: bravo"),
            json!("n: 3\nword: charlie")
        ]
    );
    assert_eq!(
        (body["rows"].clone(), body["truncated"].clone()),
        (json!(3), json!(true))
    );
}

// fails if: the text of a file above the limit per document comes back whole
#[tokio::test]
async fn the_text_of_a_file_is_cut_at_the_limit_per_document() {
    let core = TestCore::start_with(Options {
        max_document_text_bytes: 40,
        ..Options::default()
    })
    .await;

    let (status, body) = core.extract("docx", PLAN_DOCX).await;

    let sections = sections_of(status, &body);
    assert_eq!(sections.len(), 1);
    assert_eq!(
        (body["text_bytes"].clone(), body["truncated"].clone()),
        (json!(40), json!(true))
    );
}

// fails if: a PDF of a scanned image is answered with empty sections instead of its reason
#[tokio::test]
async fn a_pdf_without_text_is_refused_with_no_extractable_text() {
    let core = TestCore::start().await;

    let (status, body) = core.extract("pdf", IMAGE_ONLY_PDF).await;

    assert_eq!(
        (status, body["code"].as_str()),
        (422, Some("no_extractable_text")),
        "{body}"
    );
}

// fails if: a broken file brings the Core down, or is answered as anything but unreadable
#[tokio::test]
async fn a_broken_file_is_refused_as_unreadable_and_the_core_stays_up() {
    let core = TestCore::start().await;
    let garbage: Vec<u8> = (0..4096u32)
        .map(|i| (i.wrapping_mul(2_654_435_761) >> 13) as u8)
        .collect();
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("pdf", garbage.clone()),
        ("pdf", PLAN_PDF[..PLAN_PDF.len() / 2].to_vec()),
        (
            "pdf",
            b"%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 9 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF".to_vec(),
        ),
        ("docx", garbage.clone()),
        ("docx", PLAN_DOCX[..PLAN_DOCX.len() / 2].to_vec()),
        ("docx", SLIDES_PPTX.to_vec()),
        ("pptx", garbage.clone()),
        ("pptx", PLAN_DOCX.to_vec()),
        ("csv", vec![0xff, 0xfe, 0x00, 0x41]),
    ];

    for (kind, bytes) in &cases {
        let (status, body) = core.extract(kind, bytes).await;
        assert_eq!(
            (status, body["code"].as_str()),
            (422, Some("file_unreadable")),
            "{kind} of {} bytes: {body}",
            bytes.len()
        );
    }
    let health = reqwest::get(format!("{}/health", core.url)).await.unwrap();
    assert_eq!(health.status().as_u16(), 200);
}

// fails if: an image, audio or code is taken as a type the Core reads
#[tokio::test]
async fn a_type_the_core_does_not_read_is_refused() {
    let core = TestCore::start().await;
    for kind in ["png", "mp3", "rs", ""] {
        let (status, body) = core.extract(kind, b"bytes").await;
        assert_eq!(
            (status, body["code"].as_str()),
            (400, Some("invalid_request")),
            "{kind}"
        );
    }
}
