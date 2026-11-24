//! The Core's HTTP contract: every request and response body. The TypeScript side does not write these by hand:
//! `bun run core:schemas` prints their JSON Schema (`core-schemas`) and turns it into Zod in packages/contracts
//! (ADR-0002, ADR-0012). `bun run verify` fails while this file differs from the one the schemas were made from.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::ids::{DataSourceId, WorkspaceId};

/// Where the content of a data source comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DataSourceKind {
    Notion,
    GoogleDrive,
    Upload,
}

/// Creates the data source of a Connection. Idempotent by `external_id`: the same one returns the same data source.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateDataSourceRequest {
    pub workspace_id: WorkspaceId,
    /// The id of the Connection on the caller's side.
    #[schemars(length(min = 1, max = 256))]
    pub external_id: String,
    #[schemars(length(min = 1, max = 256))]
    pub name: String,
    pub kind: DataSourceKind,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct DataSourceResponse {
    pub data_source_id: DataSourceId,
    pub external_id: String,
    pub name: String,
    pub kind: DataSourceKind,
    /// False when a data source with this `external_id` already existed and was returned as it was.
    pub created: bool,
}

/// Lists the data sources of a workspace: what a Collection is chosen from.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListDataSourcesRequest {
    pub workspace_id: WorkspaceId,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct DataSourceSummary {
    pub data_source_id: DataSourceId,
    pub external_id: String,
    pub name: String,
    pub kind: DataSourceKind,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct ListDataSourcesResponse {
    /// Ordered by name, then by id.
    pub data_sources: Vec<DataSourceSummary>,
}

/// #1319: what a workspace keeps in the Core, by data source, for the daily storage snapshot of the API. Only ids and
/// numbers: never a title nor text.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct StorageUsageRequest {
    pub workspace_id: WorkspaceId,
    /// Nodes chosen together (a Collection's nodes of one data source), each summed over the distinct active documents
    /// that are, or descend from, any of them: a document under two chosen nodes counts once.
    /// No cap on the count: the body's limit bounds it.
    #[serde(default)]
    pub selections: Vec<StorageSelection>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct StorageSelection {
    /// The caller's key of the selection, given back with its sums.
    #[schemars(length(min = 1, max = 128))]
    pub selection_id: String,
    pub data_source_id: DataSourceId,
    #[schemars(length(min = 1))]
    pub node_ids: Vec<String>,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct SelectionStorage {
    pub selection_id: String,
    pub documents: u64,
    pub text_bytes: u64,
    pub chunks: u64,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct DataSourceStorage {
    pub data_source_id: DataSourceId,
    /// The active documents.
    pub documents: u64,
    /// The bytes of text the active documents keep, after the limit per document.
    pub text_bytes: u64,
    /// The chunks in the index, each with its vector: what weighs in pgvector (ADR-0128).
    pub chunks: u64,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct StorageUsageResponse {
    /// Every active data source of the workspace, the empty ones with zeros, ordered by id.
    pub data_sources: Vec<DataSourceStorage>,
    /// Each selection asked, in the order asked.
    pub selections: Vec<SelectionStorage>,
}

/// #316: removes the data source of a Connection an Owner removed, with every document of it. From then on the data
/// source is as one that does not exist: a write to it is refused, and nothing of it is listed or found. The data
/// source, its documents and their chunks go together, or nothing does.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RemoveDataSourceRequest {
    pub workspace_id: WorkspaceId,
    pub data_source_id: DataSourceId,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct RemoveDataSourceResponse {
    /// False when the workspace had no such data source, or it was removed before.
    pub removed: bool,
    /// The documents this removal took out; zero when it removed nothing.
    pub documents: u64,
}

/// One section of a document's text. The sections come in reading order; a section belongs to the nearest
/// section before it with a lower `level`, and inherits its `prefix` (a heading, for instance).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Section {
    #[schemars(range(max = 32))]
    pub level: u8,
    pub prefix: Option<String>,
    pub content: Option<String>,
}

/// Writes a document, or a folder (a document without sections). Writing the same text again embeds nothing.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct UpsertDocumentRequest {
    pub workspace_id: WorkspaceId,
    pub data_source_id: DataSourceId,
    /// The id of the document at the source (a Notion page, a Drive file).
    #[schemars(length(min = 1, max = 512))]
    pub document_id: String,
    #[schemars(length(max = 1024))]
    pub title: String,
    /// The document's own id first, then its ancestors up to the root, nearest first.
    #[schemars(length(min = 1, max = 64))]
    pub parents: Vec<String>,
    pub source_url: Option<String>,
    /// The type of the document at the source, as the caller names it (`notion_page`, `application/pdf`).
    #[schemars(length(min = 1, max = 128))]
    pub kind: String,
    pub sections: Vec<Section>,
    /// When the document last changed at the source, in milliseconds since the Unix epoch.
    pub updated_at_ms: i64,
    /// #288: the caller's version of this write, which grows for each write of the document. The Core keeps the last
    /// version it applied to the document, upsert or removal, and answers `superseded` to a lower one. Without it, the
    /// write is applied as before and the kept version does not change.
    #[schemars(range(min = 1))]
    pub version: Option<i64>,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct UpsertDocumentResponse {
    pub document_id: String,
    pub chunk_count: u32,
    /// Chunks whose vector came from the index instead of the embedder.
    pub reused_chunks: u32,
    pub embedded_chunks: u32,
    /// The text passed the limit per document and was cut; what came after the cut is not indexed.
    pub truncated: bool,
    /// Bytes of text kept.
    pub text_bytes: u64,
    /// #288: present, and true, when the Core already applied a newer write of the document: this one changed nothing,
    /// and its counts are zero.
    #[serde(default, skip_serializing_if = "is_false")]
    pub superseded: bool,
}

/// The types of file the Core reads the text of (#249). Images, audio and code are not among them (#2, D2).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FileKind {
    Pdf,
    Docx,
    Pptx,
    Csv,
}

/// The query of `POST /v1/extract`, whose body is the file's bytes as they were sent.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ExtractQuery {
    pub kind: FileKind,
}

/// The text of a file, in the sections an upsert takes: a PDF by page, a DOCX by heading, a PPTX one slide per
/// section with its title as the prefix, a table one section per row under the header.
#[derive(Debug, Serialize, JsonSchema)]
pub struct ExtractResponse {
    pub sections: Vec<Section>,
    /// The text passed the limit per document, or a table the limit of rows, and was cut.
    pub truncated: bool,
    /// Bytes of text kept.
    pub text_bytes: u64,
    /// The rows of a table read, up to the limit; absent for a file that is not a table.
    pub rows: Option<u32>,
}

/// Takes a document out of search and of the node list. Removing a document that is not there is not an error.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RemoveDocumentRequest {
    pub workspace_id: WorkspaceId,
    pub data_source_id: DataSourceId,
    #[schemars(length(min = 1, max = 512))]
    pub document_id: String,
    /// #288: the caller's version of this write, as in an upsert.
    #[schemars(range(min = 1))]
    pub version: Option<i64>,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct RemoveDocumentResponse {
    /// False when there was no active document with this id, or the removal was superseded.
    pub removed: bool,
    /// #288: present, and true, when the Core already applied a newer write of the document: the removal changed
    /// nothing.
    #[serde(default, skip_serializing_if = "is_false")]
    pub superseded: bool,
}

/// Lists the direct children of a node, or the roots of the data source when `parent_id` is absent.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListNodesRequest {
    pub workspace_id: WorkspaceId,
    pub data_source_id: DataSourceId,
    pub parent_id: Option<String>,
    /// At most this many nodes; 200 when absent.
    #[schemars(range(min = 1, max = 1000))]
    pub limit: Option<u32>,
    /// The `next_cursor` of the previous page.
    pub cursor: Option<String>,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct Node {
    pub node_id: String,
    pub title: String,
    pub kind: String,
    pub has_children: bool,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct ListNodesResponse {
    /// Ordered by title, then by id.
    pub nodes: Vec<Node>,
    /// Present when there are more nodes after this page.
    pub next_cursor: Option<String>,
}

/// Looks nodes of a data source up by id: a Collection checks the nodes it chose exist before keeping them.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FindNodesRequest {
    pub workspace_id: WorkspaceId,
    pub data_source_id: DataSourceId,
    #[schemars(length(min = 1, max = 256))]
    pub node_ids: Vec<String>,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct FindNodesResponse {
    /// The active nodes among `node_ids`, ordered by title, then by id; an id the data source does not have is left out.
    pub nodes: Vec<Node>,
}

/// A slice of a data source: all of it, or only what descends from one of the given nodes.
#[derive(Clone, Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FilterSlice {
    pub data_source_id: DataSourceId,
    /// A document matches when one of these ids is in its `parents` (itself included).
    #[schemars(length(min = 1))]
    pub descends_from: Option<Vec<String>>,
}

/// What a search may return: one workspace, and the union of the slices. Required; an empty one is refused.
#[derive(Clone, Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SearchFilterBody {
    pub workspace_id: WorkspaceId,
    #[schemars(length(min = 1, max = 256))]
    pub slices: Vec<FilterSlice>,
    /// #319: only chunks of documents last changed at their source after this instant, in milliseconds since the Unix
    /// epoch (Dust's `timestamp.gt`). Applied inside the search, as the slices are.
    pub updated_after_ms: Option<i64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SearchRequest {
    #[schemars(length(min = 1, max = 8192))]
    pub query: String,
    #[schemars(range(min = 1, max = 100))]
    pub top_k: u32,
    pub filter: SearchFilterBody,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct ChunkHit {
    pub text: String,
    pub score: f32,
    pub document_id: String,
    pub data_source_id: DataSourceId,
    pub title: String,
    pub source_url: Option<String>,
    pub source_kind: DataSourceKind,
    /// Position of the chunk in its document, from 0.
    pub chunk_offset: u32,
    /// #319: when the document last changed at its source, in milliseconds since the Unix epoch.
    pub updated_at_ms: i64,
    /// #319: the titles of the document's ancestors the index has, the root first; an ancestor it does not have is
    /// left out.
    pub path: Vec<String>,
    /// #307: the ids of the nodes the document descends from at its source, itself first, as a slice's
    /// `descends_from` matches them: the Platform labels each chunk with the Collections that cover it.
    pub parents: Vec<String>,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct SearchResponse {
    /// Best match first.
    pub chunks: Vec<ChunkHit>,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct HealthResponse {
    pub status: String,
}

/// The closed list of error codes; callers decide on the code, `title` and `detail` are for people.
/// `filter_missing` is a search without `filter`; `filter_empty`, one whose filter has no slice, or a slice with an
/// empty `descends_from`. `no_extractable_text` is a file read without text (a PDF of scanned pages);
/// `file_unreadable`, one that is not what its type says, or is broken. (Kept here rather than on each variant: a
/// comment per variant makes the schema a `oneOf`.)
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    Unauthorized,
    InvalidRequest,
    FilterMissing,
    FilterEmpty,
    DataSourceNotFound,
    NoExtractableText,
    FileUnreadable,
    NotFound,
    Internal,
}

/// An error, as in RFC 9457 (ADR-0011).
#[derive(Debug, Serialize, JsonSchema)]
pub struct Problem {
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub status: u16,
    pub code: ErrorCode,
    pub detail: Option<String>,
}

/// For `skip_serializing_if`, which hands the field by reference.
fn is_false(value: &bool) -> bool {
    !*value
}

/// The JSON Schema of every type above, under `$defs` by type name, with the keys in order: the same types always
/// print the same file.
pub fn json_schema() -> serde_json::Value {
    let mut generator = schemars::generate::SchemaSettings::draft2020_12().into_generator();
    generator.subschema_for::<CreateDataSourceRequest>();
    generator.subschema_for::<DataSourceResponse>();
    generator.subschema_for::<ListDataSourcesRequest>();
    generator.subschema_for::<ListDataSourcesResponse>();
    generator.subschema_for::<UpsertDocumentRequest>();
    generator.subschema_for::<UpsertDocumentResponse>();
    generator.subschema_for::<ExtractQuery>();
    generator.subschema_for::<ExtractResponse>();
    generator.subschema_for::<RemoveDataSourceRequest>();
    generator.subschema_for::<RemoveDataSourceResponse>();
    generator.subschema_for::<RemoveDocumentRequest>();
    generator.subschema_for::<RemoveDocumentResponse>();
    generator.subschema_for::<ListNodesRequest>();
    generator.subschema_for::<ListNodesResponse>();
    generator.subschema_for::<FindNodesRequest>();
    generator.subschema_for::<FindNodesResponse>();
    generator.subschema_for::<SearchRequest>();
    generator.subschema_for::<SearchResponse>();
    generator.subschema_for::<StorageUsageRequest>();
    generator.subschema_for::<StorageUsageResponse>();
    generator.subschema_for::<HealthResponse>();
    generator.subschema_for::<Problem>();
    let definitions = generator.take_definitions(true);
    serde_json::json!({
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$defs": definitions,
    })
}
