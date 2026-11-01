// Derived from the Dust core: the Qdrant upsert, cache, payload and search code of core/src/data_sources/data_source.rs
// and core/src/data_sources/qdrant.rs, commit 97790b47b2b9f71777e04b97e5bc8e2aa5a32963.
// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to Cargo.toml.

//! The chunk index in Qdrant: one collection per embedding model, with the workspace, the data source and the
//! parents of each chunk in its payload, indexed so the filter runs inside the search (DEC-053).

use std::collections::HashMap;
use std::fmt;
use std::time::{Duration, Instant};

use qdrant_client::qdrant::{
    Condition, CountPointsBuilder, CreateCollectionBuilder, CreateFieldIndexCollectionBuilder, DeletePointsBuilder,
    Distance, FieldType, Filter, KeywordIndexParamsBuilder, PointId, PointStruct, QueryPointsBuilder, Range,
    ScrollPointsBuilder, SetPayloadPointsBuilder, UpsertPointsBuilder, VectorParamsBuilder, point_id::PointIdOptions,
    vector_output::Vector,
};
use qdrant_client::{Payload, Qdrant};
use uuid::Uuid;

use crate::filter::{DATA_SOURCE_KEY, PARENTS_KEY, SearchFilter, UPDATED_AT_KEY, WORKSPACE_KEY};
use crate::ids::{DataSourceId, WorkspaceId};

const DOCUMENT_KEY: &str = "document_key";
const REVISION_KEY: &str = "revision";
/// #323: the generation of the write that last wrote a point (`store::write_generation`).
const GENERATION_KEY: &str = "generation";
/// Points per upsert request, as in Dust: big upserts time out.
const POINTS_PER_UPSERT: usize = 128;

#[derive(Debug)]
pub struct IndexError(String);

impl fmt::Display for IndexError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "qdrant: {}", self.0)
    }
}

impl std::error::Error for IndexError {}

impl From<qdrant_client::QdrantError> for IndexError {
    fn from(error: qdrant_client::QdrantError) -> Self {
        // The status code only: Qdrant's messages can quote a payload.
        let text = match &error {
            qdrant_client::QdrantError::ResponseError { status } => format!("{:?}", status.code()),
            _ => "request failed".to_string(),
        };
        Self(text)
    }
}

// gRPC status codes, fixed by the gRPC specification; tonic, which defines them, is not a dependency of ours.
const CANCELLED: i32 = 1;
const DEADLINE_EXCEEDED: i32 = 4;
const INTERNAL: i32 = 13;
const UNAVAILABLE: i32 = 14;

/// Qdrant did not answer: nothing listens at the address, or a request outlived the client's deadline, which tonic
/// reports as `Cancelled` (#273).
fn did_not_answer(error: &qdrant_client::QdrantError) -> bool {
    let qdrant_client::QdrantError::ResponseError { status } = error else {
        return false;
    };
    match i32::from(status.code()) {
        CANCELLED | DEADLINE_EXCEEDED | UNAVAILABLE => true,
        // How qdrant-client reports a connection that could not be opened.
        INTERNAL => status.message().starts_with("Failed to connect"),
        _ => false,
    }
}

fn outlived_deadline(error: &qdrant_client::QdrantError) -> bool {
    matches!(error, qdrant_client::QdrantError::ResponseError { status } if i32::from(status.code()) == CANCELLED)
}

/// Why the collection could not be made ready at startup, with the address of Qdrant and never its credentials.
#[derive(Debug)]
pub struct StartError {
    address: String,
    cause: StartCause,
}

#[derive(Debug)]
enum StartCause {
    DidNotAnswer,
    /// What Qdrant did not create in time, the collection or the index of a key, and how long the start waited.
    NotCreated(String, Duration),
    Failed(IndexError),
}

impl fmt::Display for StartError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let address = &self.address;
        match &self.cause {
            StartCause::DidNotAnswer => write!(f, "qdrant at {address} did not answer"),
            StartCause::NotCreated(what, waited) => write!(
                f,
                "qdrant at {address} did not create {what} within {}s",
                waited.as_secs()
            ),
            StartCause::Failed(error) => write!(f, "qdrant at {address}: {}", error.0),
        }
    }
}

impl std::error::Error for StartError {}

/// The scheme, host and port of an address: its user, password and query can carry secrets.
fn public_address(url: &str) -> String {
    match reqwest::Url::parse(url) {
        Ok(url) => format!(
            "{}://{}:{}/",
            url.scheme(),
            url.host_str().unwrap_or_default(),
            url.port_or_known_default().unwrap_or_default()
        ),
        Err(_) => "an address that is not a URL".to_string(),
    }
}

const CREATION_POLL: Duration = Duration::from_millis(200);

/// A chunk of a document, with the payload the filter needs.
pub struct ChunkPoint {
    pub offset: u32,
    pub chunk_hash: String,
    pub text: String,
    pub vector: Vec<f32>,
}

/// What a point says about the document it came from.
pub struct DocumentPayload<'a> {
    pub workspace: WorkspaceId,
    pub data_source: DataSourceId,
    pub document_key: Uuid,
    pub document_id: &'a str,
    pub parents: &'a [String],
    pub revision: &'a str,
    pub generation: i64,
    /// When the document last changed at its source, in milliseconds since the Unix epoch.
    pub updated_at_ms: i64,
}

pub struct PointCount {
    pub of_revision: u64,
    pub all: u64,
}

pub struct IndexHit {
    pub document_key: Uuid,
    pub revision: String,
    pub data_source: DataSourceId,
    pub chunk_offset: u32,
    pub text: String,
    pub score: f32,
}

pub struct ChunkIndex {
    client: Qdrant,
    address: String,
    collection: String,
    dimensions: u64,
    /// How long the start waits for a creation whose client stopped waiting (`config::DEFAULT_QDRANT_CREATION_WAIT`).
    creation_wait: Duration,
}

impl ChunkIndex {
    pub fn connect(
        url: &str,
        api_key: Option<&str>,
        collection: String,
        dimensions: u64,
        creation_wait: Duration,
    ) -> Result<Self, IndexError> {
        let client = Qdrant::from_url(url)
            .api_key(api_key.map(str::to_string))
            .skip_compatibility_check()
            .build()
            .map_err(IndexError::from)?;
        Ok(Self {
            client,
            address: public_address(url),
            collection,
            dimensions,
            creation_wait,
        })
    }

    pub fn collection(&self) -> &str {
        &self.collection
    }

    /// Creates the collection and its payload indexes when they are missing; safe to run at every start.
    pub async fn ensure_collection(&self) -> Result<(), StartError> {
        if !self
            .client
            .collection_exists(&self.collection)
            .await
            .map_err(|e| self.start_error(e))?
        {
            let request = CreateCollectionBuilder::new(&self.collection)
                .vectors_config(VectorParamsBuilder::new(self.dimensions, Distance::Cosine));
            if let Err(error) = self.client.create_collection(request).await {
                // Another replica may have created it between the check and the creation, or Qdrant may still be
                // creating it after the client stopped waiting.
                self.created_meanwhile(error).await?;
            }
        }
        // Qdrant keeps each workspace's points together and searches only the filter's workspace.
        let by_workspace = KeywordIndexParamsBuilder::default().is_tenant(true); // glossary-ignore: Qdrant's API name
        self.ensure_field_index(
            CreateFieldIndexCollectionBuilder::new(&self.collection, WORKSPACE_KEY, FieldType::Keyword)
                .field_index_params(by_workspace),
            WORKSPACE_KEY,
        )
        .await?;
        for key in [DATA_SOURCE_KEY, PARENTS_KEY, DOCUMENT_KEY, REVISION_KEY] {
            self.ensure_field_index(
                CreateFieldIndexCollectionBuilder::new(&self.collection, key, FieldType::Keyword),
                key,
            )
            .await?;
        }
        self.ensure_field_index(
            CreateFieldIndexCollectionBuilder::new(&self.collection, GENERATION_KEY, FieldType::Integer),
            GENERATION_KEY,
        )
        .await?;
        // #319: the cut by time is a range on this key, inside the search.
        self.ensure_field_index(
            CreateFieldIndexCollectionBuilder::new(&self.collection, UPDATED_AT_KEY, FieldType::Integer),
            UPDATED_AT_KEY,
        )
        .await
    }

    /// Creates the index of `key`, waiting for it when the client stopped waiting before Qdrant answered (#367): as
    /// with a collection, a loaded Qdrant finishes the creation after its caller left, and qdrant-client's one retry
    /// can outlive the deadline too.
    async fn ensure_field_index(
        &self,
        request: CreateFieldIndexCollectionBuilder,
        key: &str,
    ) -> Result<(), StartError> {
        let Err(error) = self.client.create_field_index(request.wait(true)).await else {
            return Ok(());
        };
        if !outlived_deadline(&error) {
            return Err(self.start_error(error));
        }
        let waited = Instant::now();
        loop {
            let info = self
                .client
                .collection_info(&self.collection)
                .await
                .map_err(|e| self.start_error(e))?;
            if info.result.is_some_and(|c| c.payload_schema.contains_key(key)) {
                return Ok(());
            }
            if waited.elapsed() >= self.creation_wait {
                return Err(StartError {
                    address: self.address.clone(),
                    cause: StartCause::NotCreated(format!("the index of {key}"), self.creation_wait),
                });
            }
            tokio::time::sleep(CREATION_POLL).await;
        }
    }

    /// After a creation that failed: whether the collection exists, waiting for it when the client stopped waiting
    /// before Qdrant answered.
    async fn created_meanwhile(&self, error: qdrant_client::QdrantError) -> Result<(), StartError> {
        let outlived_deadline = outlived_deadline(&error);
        let waited = Instant::now();
        loop {
            if self
                .client
                .collection_exists(&self.collection)
                .await
                .map_err(|e| self.start_error(e))?
            {
                return Ok(());
            }
            if !outlived_deadline {
                return Err(self.start_error(error));
            }
            if waited.elapsed() >= self.creation_wait {
                return Err(StartError {
                    address: self.address.clone(),
                    cause: StartCause::NotCreated("the collection".to_string(), self.creation_wait),
                });
            }
            tokio::time::sleep(CREATION_POLL).await;
        }
    }

    fn start_error(&self, error: qdrant_client::QdrantError) -> StartError {
        let cause = if did_not_answer(&error) {
            StartCause::DidNotAnswer
        } else {
            StartCause::Failed(error.into())
        };
        StartError {
            address: self.address.clone(),
            cause,
        }
    }

    pub async fn health(&self) -> Result<(), IndexError> {
        self.client.health_check().await?;
        Ok(())
    }

    fn document(workspace: WorkspaceId, document_key: Uuid) -> Vec<Condition> {
        vec![
            Condition::matches(WORKSPACE_KEY, workspace.to_string()),
            Condition::matches(DOCUMENT_KEY, document_key.to_string()),
        ]
    }

    /// The vectors already in the index for a document, by the hash of each chunk's text.
    pub async fn vectors_by_chunk_hash(
        &self,
        workspace: WorkspaceId,
        document_key: Uuid,
    ) -> Result<HashMap<String, Vec<f32>>, IndexError> {
        let mut vectors = HashMap::new();
        let mut offset: Option<PointId> = None;
        loop {
            let mut request = ScrollPointsBuilder::new(&self.collection)
                .filter(Filter::must(Self::document(workspace, document_key)))
                .limit(1024)
                .with_payload(true)
                .with_vectors(true);
            if let Some(offset) = offset.take() {
                request = request.offset(offset);
            }
            let page = self.client.scroll(request).await?;
            for point in page.result {
                let hash = point.payload.get("chunk_hash").and_then(|v| v.as_str()).cloned();
                let vector = point.vectors.and_then(|v| v.get_vector());
                if let (Some(hash), Some(Vector::Dense(dense))) = (hash, vector) {
                    vectors.insert(hash, dense.data);
                }
            }
            offset = page.next_page_offset;
            if offset.is_none() {
                return Ok(vectors);
            }
        }
    }

    /// Writes the chunks of one revision, next to the other revisions of the document. A point's id comes from the
    /// document, the revision and the offset, so writing the same revision again overwrites it.
    pub async fn write_revision(
        &self,
        document: &DocumentPayload<'_>,
        chunks: Vec<ChunkPoint>,
    ) -> Result<(), IndexError> {
        let points: Vec<PointStruct> = chunks
            .into_iter()
            .map(|chunk| {
                let mut payload = Payload::new();
                payload.insert(WORKSPACE_KEY, document.workspace.to_string());
                payload.insert(DATA_SOURCE_KEY, document.data_source.to_string());
                payload.insert(PARENTS_KEY, document.parents.to_vec());
                payload.insert(DOCUMENT_KEY, document.document_key.to_string());
                payload.insert("document_id", document.document_id.to_string());
                payload.insert(REVISION_KEY, document.revision.to_string());
                payload.insert(GENERATION_KEY, document.generation);
                payload.insert(UPDATED_AT_KEY, document.updated_at_ms);
                payload.insert("chunk_offset", i64::from(chunk.offset));
                payload.insert("chunk_hash", chunk.chunk_hash);
                payload.insert("text", chunk.text);
                PointStruct::new(
                    point_id(document.document_key, document.revision, chunk.offset),
                    chunk.vector,
                    payload,
                )
            })
            .collect();
        let mut points = points.into_iter().peekable();
        while points.peek().is_some() {
            let batch: Vec<PointStruct> = points.by_ref().take(POINTS_PER_UPSERT).collect();
            self.client
                .upsert_points(UpsertPointsBuilder::new(&self.collection, batch).wait(true))
                .await?;
        }
        Ok(())
    }

    /// Removes the points of every revision of the document but `revision` that a write older than `generation` wrote
    /// last. #323: a write whose lock was lost after it published can get here after a newer write of the document
    /// published and cleaned; the points that newer write wrote, or wrote again, carry a higher generation and stay.
    /// A point without one was written before generations existed, by a write older than any that has one.
    pub async fn delete_other_revisions(
        &self,
        workspace: WorkspaceId,
        document_key: Uuid,
        revision: &str,
        generation: i64,
    ) -> Result<(), IndexError> {
        self.delete_other_revisions_in(&self.collection, workspace, document_key, revision, generation)
            .await
    }

    /// #507: as `delete_other_revisions`, in `collection`, the one a recorded write put its chunks in.
    pub async fn delete_other_revisions_in(
        &self,
        collection: &str,
        workspace: WorkspaceId,
        document_key: Uuid,
        revision: &str,
        generation: i64,
    ) -> Result<(), IndexError> {
        let mut stale = Filter::must(Self::document(workspace, document_key));
        stale.must_not = vec![Condition::matches(REVISION_KEY, revision.to_string())];
        stale.should = older_generations(generation);
        self.client
            .delete_points(DeletePointsBuilder::new(collection).points(stale).wait(true))
            .await?;
        Ok(())
    }

    /// How many points the document has in the index: of `revision`, and of every revision.
    pub async fn count_points(
        &self,
        workspace: WorkspaceId,
        document_key: Uuid,
        revision: &str,
    ) -> Result<PointCount, IndexError> {
        let count = |filter: Filter| async {
            let response = self
                .client
                .count(CountPointsBuilder::new(&self.collection).filter(filter).exact(true))
                .await?;
            Ok::<_, IndexError>(response.result.map_or(0, |result| result.count))
        };
        let mut of_revision = Self::document(workspace, document_key);
        of_revision.push(Condition::matches(REVISION_KEY, revision.to_string()));
        Ok(PointCount {
            of_revision: count(Filter::must(of_revision)).await?,
            all: count(Filter::must(Self::document(workspace, document_key))).await?,
        })
    }

    /// Changes the parents of every chunk of a document, without touching the vectors.
    pub async fn set_parents(
        &self,
        workspace: WorkspaceId,
        document_key: Uuid,
        parents: &[String],
    ) -> Result<(), IndexError> {
        let mut payload = Payload::new();
        payload.insert(PARENTS_KEY, parents.to_vec());
        self.client
            .set_payload(
                SetPayloadPointsBuilder::new(&self.collection, payload)
                    .points_selector(Filter::must(Self::document(workspace, document_key)))
                    .wait(true),
            )
            .await?;
        Ok(())
    }

    /// #324: in `collection`, the one that holds the chunks, which after a change of model is not this index's. #372:
    /// with `older_than`, only the points that a write older than that generation wrote last, as in
    /// `delete_other_revisions`: a newer write of the document may have written there again since.
    pub async fn delete_document(
        &self,
        collection: &str,
        workspace: WorkspaceId,
        document_key: Uuid,
        older_than: Option<i64>,
    ) -> Result<(), IndexError> {
        let mut points = Filter::must(Self::document(workspace, document_key));
        if let Some(generation) = older_than {
            points.should = older_generations(generation);
        }
        self.client
            .delete_points(DeletePointsBuilder::new(collection).points(points).wait(true))
            .await?;
        Ok(())
    }

    /// #316: deletes every chunk of a removed data source of the workspace from `collection`.
    pub async fn delete_data_source(
        &self,
        collection: &str,
        workspace: WorkspaceId,
        data_source: DataSourceId,
    ) -> Result<(), IndexError> {
        self.client
            .delete_points(
                DeletePointsBuilder::new(collection)
                    .points(Filter::must([
                        Condition::matches(WORKSPACE_KEY, workspace.to_string()),
                        Condition::matches(DATA_SOURCE_KEY, data_source.to_string()),
                    ]))
                    .wait(true),
            )
            .await?;
        Ok(())
    }

    /// The nearest chunks inside the filter, by score, `limit` of them after the first `offset`. There is no search
    /// without a filter.
    pub async fn search(
        &self,
        filter: &SearchFilter,
        vector: Vec<f32>,
        offset: u64,
        limit: u64,
    ) -> Result<Vec<IndexHit>, IndexError> {
        let response = self
            .client
            .query(
                QueryPointsBuilder::new(&self.collection)
                    .query(vector)
                    .filter(filter.to_qdrant())
                    .offset(offset)
                    .limit(limit)
                    .with_payload(true),
            )
            .await?;
        let mut hits = Vec::with_capacity(response.result.len());
        for point in response.result {
            let payload = &point.payload;
            let text = |key: &str| payload.get(key).and_then(|value| value.as_str()).cloned();
            let broken = || IndexError("a chunk without its payload".to_string());
            // The filter already required the workspace; a chunk of another one here is a bug, and fails the search.
            if text(WORKSPACE_KEY) != Some(filter.workspace().to_string()) {
                return Err(IndexError("a chunk outside the filter's workspace".to_string()));
            }
            let document_key = text(DOCUMENT_KEY)
                .and_then(|key| Uuid::parse_str(&key).ok())
                .ok_or_else(broken)?;
            let revision = text(REVISION_KEY).ok_or_else(broken)?;
            let data_source = text(DATA_SOURCE_KEY)
                .and_then(|id| DataSourceId::parse(&id))
                .ok_or_else(broken)?;
            let chunk_offset = payload
                .get("chunk_offset")
                .and_then(|value| value.as_integer())
                .and_then(|offset| u32::try_from(offset).ok())
                .ok_or_else(broken)?;
            let chunk_text = text("text").ok_or_else(broken)?;
            hits.push(IndexHit {
                document_key,
                revision,
                data_source,
                chunk_offset,
                text: chunk_text,
                score: point.score,
            });
        }
        Ok(hits)
    }
}

/// The points a write older than `generation` wrote last, or written before generations existed (#323).
fn older_generations(generation: i64) -> Vec<Condition> {
    let older = Range {
        // Exact: Postgres hands out fewer than 2^53 transaction ids in the life of a cluster.
        lt: Some(generation as f64),
        ..Range::default()
    };
    vec![
        Condition::range(GENERATION_KEY, older),
        Condition::is_empty(GENERATION_KEY),
    ]
}

fn point_id(document_key: Uuid, revision: &str, offset: u32) -> PointId {
    let hash = blake3::Hasher::new()
        .update(document_key.as_bytes())
        .update(revision.as_bytes())
        .update(&offset.to_le_bytes())
        .finalize();
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&hash.as_bytes()[..16]);
    PointId {
        point_id_options: Some(PointIdOptions::Uuid(Uuid::from_bytes(bytes).to_string())),
    }
}
