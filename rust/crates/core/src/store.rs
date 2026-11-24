//! The only code that reads or writes the Core's tables. Every query takes the workspace and filters by it, and the
//! readings of documents see only active rows (ADR-0024).

use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::contract::DataSourceKind;
use crate::ids::{DataSourceId, WorkspaceId};

pub type StoreError = sqlx::Error;

pub struct DataSourceRow {
    pub id: DataSourceId,
    pub external_id: String,
    pub name: String,
    pub kind: DataSourceKind,
}

#[derive(sqlx::FromRow)]
struct DataSourceRecord {
    id: Uuid,
    external_id: String,
    name: String,
    kind: String,
}

impl DataSourceRecord {
    fn into_row(self) -> Result<DataSourceRow, StoreError> {
        Ok(DataSourceRow {
            id: DataSourceId::from_uuid(self.id),
            external_id: self.external_id,
            name: self.name,
            kind: kind_from_column(&self.kind)?,
        })
    }
}

fn kind_column(kind: DataSourceKind) -> &'static str {
    match kind {
        DataSourceKind::Notion => "notion",
        DataSourceKind::GoogleDrive => "google_drive",
        DataSourceKind::Upload => "upload",
    }
}

pub(crate) fn kind_from_column(column: &str) -> Result<DataSourceKind, StoreError> {
    match column {
        "notion" => Ok(DataSourceKind::Notion),
        "google_drive" => Ok(DataSourceKind::GoogleDrive),
        "upload" => Ok(DataSourceKind::Upload),
        _ => Err(sqlx::Error::Decode("unknown data source kind".into())),
    }
}

/// Inserts the data source, or returns the one that already has this external id.
pub async fn create_data_source(
    pool: &PgPool,
    workspace: WorkspaceId,
    external_id: &str,
    name: &str,
    kind: DataSourceKind,
) -> Result<(DataSourceRow, bool), StoreError> {
    let inserted: Option<DataSourceRecord> = sqlx::query_as(
        "INSERT INTO data_source (id, workspace_id, external_id, name, kind) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (workspace_id, external_id) DO NOTHING
         RETURNING id, external_id, name, kind",
    )
    .bind(DataSourceId::new_v7().uuid())
    .bind(workspace.uuid())
    .bind(external_id)
    .bind(name)
    .bind(kind_column(kind))
    .fetch_optional(pool)
    .await?;
    if let Some(record) = inserted {
        return Ok((record.into_row()?, true));
    }
    let existing: DataSourceRecord = sqlx::query_as(
        "SELECT id, external_id, name, kind FROM data_source WHERE workspace_id = $1 AND external_id = $2",
    )
    .bind(workspace.uuid())
    .bind(external_id)
    .fetch_one(pool)
    .await?;
    Ok((existing.into_row()?, false))
}

pub async fn find_data_source(
    pool: &PgPool,
    workspace: WorkspaceId,
    data_source: DataSourceId,
) -> Result<Option<DataSourceRow>, StoreError> {
    let record: Option<DataSourceRecord> = sqlx::query_as(
        "SELECT id, external_id, name, kind FROM data_source WHERE workspace_id = $1 AND id = $2 AND status = 'active'",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .fetch_optional(pool)
    .await?;
    record.map(DataSourceRecord::into_row).transpose()
}

/// The active data sources of the workspace, by name, then by id.
pub async fn list_data_sources(pool: &PgPool, workspace: WorkspaceId) -> Result<Vec<DataSourceRow>, StoreError> {
    let records: Vec<DataSourceRecord> = sqlx::query_as(
        "SELECT id, external_id, name, kind FROM data_source WHERE workspace_id = $1 AND status = 'active'
         ORDER BY name, id",
    )
    .bind(workspace.uuid())
    .fetch_all(pool)
    .await?;
    records.into_iter().map(DataSourceRecord::into_row).collect()
}

pub struct DataSourceStorageRow {
    pub id: DataSourceId,
    pub documents: u64,
    pub text_bytes: u64,
    pub chunks: u64,
}

/// #1319: the active data sources of the workspace, by id, with the sums of their active documents and the count of
/// their chunks. A removed document's chunks were deleted with its removal, so every chunk counted is a published one.
pub async fn storage_usage(pool: &PgPool, workspace: WorkspaceId) -> Result<Vec<DataSourceStorageRow>, StoreError> {
    let records: Vec<(Uuid, i64, i64, i64)> = sqlx::query_as(
        "SELECT ds.id,
           (SELECT count(*) FROM document d
             WHERE d.workspace_id = ds.workspace_id AND d.data_source_id = ds.id AND d.status = 'active'),
           (SELECT coalesce(sum(d.text_bytes), 0)::bigint FROM document d
             WHERE d.workspace_id = ds.workspace_id AND d.data_source_id = ds.id AND d.status = 'active'),
           (SELECT count(*) FROM chunk c WHERE c.workspace_id = ds.workspace_id AND c.data_source_id = ds.id)
         FROM data_source ds WHERE ds.workspace_id = $1 AND ds.status = 'active'
         ORDER BY ds.id",
    )
    .bind(workspace.uuid())
    .fetch_all(pool)
    .await?;
    records
        .into_iter()
        .map(|(id, documents, text_bytes, chunks)| {
            let count = |value: i64| u64::try_from(value).map_err(|_| sqlx::Error::Decode("negative sum".into()));
            Ok(DataSourceStorageRow {
                id: DataSourceId::from_uuid(id),
                documents: count(documents)?,
                text_bytes: count(text_bytes)?,
                chunks: count(chunks)?,
            })
        })
        .collect()
}

/// #1319: the active documents of the active data source that are, or descend from, any of `node_ids` (a document's
/// `parents` starts with its own id), each once, with their bytes of text and their chunks.
pub async fn selection_storage(
    pool: &PgPool,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    node_ids: &[String],
) -> Result<(u64, u64, u64), StoreError> {
    let (documents, text_bytes, chunks): (i64, i64, i64) = sqlx::query_as(
        "WITH chosen AS (
           SELECT d.id, d.text_bytes FROM document d
           JOIN data_source ds ON ds.workspace_id = d.workspace_id AND ds.id = d.data_source_id AND ds.status = 'active'
           WHERE d.workspace_id = $1 AND d.data_source_id = $2 AND d.status = 'active' AND d.parents && $3::text[]
         )
         SELECT (SELECT count(*) FROM chosen),
                (SELECT coalesce(sum(text_bytes), 0)::bigint FROM chosen),
                (SELECT count(*) FROM chunk c WHERE c.workspace_id = $1 AND c.data_source_id = $2
                   AND c.document_id IN (SELECT id FROM chosen))",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(node_ids)
    .fetch_one(pool)
    .await?;
    let count = |value: i64| u64::try_from(value).map_err(|_| sqlx::Error::Decode("negative sum".into()));
    Ok((count(documents)?, count(text_bytes)?, count(chunks)?))
}

/// Holds, on this connection, the lock of one document until the connection closes: two writes of the same document
/// run one after the other, so neither reads the version (#288) or the chunks to reuse while the other writes.
pub async fn lock_document(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    external_id: &str,
) -> Result<(), StoreError> {
    sqlx::query("SELECT pg_advisory_lock(hashtextextended($1, 0))")
        .bind(format!("{workspace}/{data_source}/{external_id}"))
        .execute(conn)
        .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
pub struct DocumentRow {
    pub id: Uuid,
    pub text_hash: String,
    pub chunk_count: i32,
}

pub async fn find_active_document(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    external_id: &str,
) -> Result<Option<DocumentRow>, StoreError> {
    sqlx::query_as(
        "SELECT id, text_hash, chunk_count FROM document
         WHERE workspace_id = $1 AND data_source_id = $2 AND external_id = $3 AND status = 'active'",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(external_id)
    .fetch_optional(conn)
    .await
}

/// Everything about a document the Core keeps in Postgres, as written by one upsert.
pub struct DocumentWrite<'a> {
    pub id: Uuid,
    pub workspace: WorkspaceId,
    pub data_source: DataSourceId,
    pub external_id: &'a str,
    pub title: &'a str,
    pub parents: &'a [String],
    pub kind: &'a str,
    pub source_url: Option<&'a str>,
    pub updated_at_ms: i64,
    /// The revision, of the text and of the date (`service::text::revision`); the column kept its first name.
    pub text_hash: &'a str,
    pub text_bytes: u64,
    pub truncated: bool,
    pub chunk_count: u32,
}

/// Inserts the document, or updates the active row with the same id.
pub async fn write_document(conn: &mut PgConnection, doc: &DocumentWrite<'_>) -> Result<(), StoreError> {
    sqlx::query(
        "INSERT INTO document (id, workspace_id, data_source_id, external_id, title, parents, kind, source_url,
                               source_updated_at, text_hash, text_bytes, truncated, chunk_count)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, to_timestamp($9::double precision / 1000), $10, $11, $12, $13)
         ON CONFLICT (id) DO UPDATE SET
           title = excluded.title, parents = excluded.parents, kind = excluded.kind, source_url = excluded.source_url,
           source_updated_at = excluded.source_updated_at, text_hash = excluded.text_hash,
           text_bytes = excluded.text_bytes, truncated = excluded.truncated, chunk_count = excluded.chunk_count,
           updated_at = now()
         WHERE document.workspace_id = excluded.workspace_id AND document.status = 'active'",
    )
    .bind(doc.id)
    .bind(doc.workspace.uuid())
    .bind(doc.data_source.uuid())
    .bind(doc.external_id)
    .bind(doc.title)
    .bind(doc.parents)
    .bind(doc.kind)
    .bind(doc.source_url)
    .bind(doc.updated_at_ms)
    .bind(doc.text_hash)
    .bind(i64::try_from(doc.text_bytes).unwrap_or(i64::MAX))
    .bind(doc.truncated)
    .bind(i32::try_from(doc.chunk_count).unwrap_or(i32::MAX))
    .execute(conn)
    .await?;
    Ok(())
}

/// #288: the last version applied to the document, by its source id; `None` before any versioned write of it.
pub async fn document_version(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    external_id: &str,
) -> Result<Option<i64>, StoreError> {
    sqlx::query_scalar(
        "SELECT version FROM document_version WHERE workspace_id = $1 AND data_source_id = $2 AND external_id = $3",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(external_id)
    .fetch_optional(conn)
    .await
}

/// #288: keeps `version` as the document's last applied one; a lower one never replaces a higher.
pub async fn record_document_version(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    external_id: &str,
    version: i64,
) -> Result<(), StoreError> {
    sqlx::query(
        "INSERT INTO document_version (id, workspace_id, data_source_id, external_id, version)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (data_source_id, external_id) DO UPDATE SET
           version = greatest(document_version.version, excluded.version), updated_at = now()
         WHERE document_version.workspace_id = excluded.workspace_id",
    )
    .bind(Uuid::now_v7())
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(external_id)
    .bind(version)
    .execute(conn)
    .await?;
    Ok(())
}

/// Marks the active document as removed and returns its key, or `None` when there was none (ADR-0024). ADR-0128: in
/// the transaction that also deletes its chunks (`index::delete_document_chunks`).
pub async fn mark_document_removed(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    external_id: &str,
) -> Result<Option<Uuid>, StoreError> {
    sqlx::query_scalar(
        "UPDATE document SET status = 'removed', removed_at = now(), updated_at = now()
         WHERE workspace_id = $1 AND data_source_id = $2 AND external_id = $3 AND status = 'active'
         RETURNING id",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(external_id)
    .fetch_optional(conn)
    .await
}

/// #316: marks the active data source removed and, in the same transaction, each of its active documents and, ADR-0128,
/// deletes all their chunks. Returns how many documents it marked, or `None` when the workspace has no such active data
/// source. The update of the data source row waits for an upsert that holds it to publish (`hold_active_data_source`),
/// and makes the ones after it refused.
pub async fn mark_data_source_removed(
    pool: &PgPool,
    workspace: WorkspaceId,
    data_source: DataSourceId,
) -> Result<Option<u64>, StoreError> {
    let mut tx = pool.begin().await?;
    let marked: Option<Uuid> = sqlx::query_scalar(
        "UPDATE data_source SET status = 'removed', removed_at = now()
         WHERE workspace_id = $1 AND id = $2 AND status = 'active'
         RETURNING id",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .fetch_optional(&mut *tx)
    .await?;
    if marked.is_none() {
        return Ok(None);
    }
    let documents = sqlx::query(
        "UPDATE document SET status = 'removed', removed_at = now(), updated_at = now()
         WHERE workspace_id = $1 AND data_source_id = $2 AND status = 'active'",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    crate::index::delete_data_source_chunks(&mut tx, workspace, data_source).await?;
    tx.commit().await?;
    Ok(Some(documents))
}

/// #316: in an upsert's publishing transaction, holds the data source's row while it is active, so a removal of it
/// waits for the publish; false once it was removed, and the upsert publishes nothing.
pub async fn hold_active_data_source(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
) -> Result<bool, StoreError> {
    let held: Option<i32> = sqlx::query_scalar(
        "SELECT 1 FROM data_source WHERE workspace_id = $1 AND id = $2 AND status = 'active' FOR SHARE",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .fetch_optional(conn)
    .await?;
    Ok(held.is_some())
}

#[derive(sqlx::FromRow)]
pub struct NodeRow {
    pub external_id: String,
    pub title: String,
    pub kind: String,
    pub has_children: bool,
}

/// The active direct children of `parent`, or the roots when it is `None`, after `after` in (title, id) order.
pub async fn list_children(
    pool: &PgPool,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    parent: Option<&str>,
    after: Option<(&str, &str)>,
    limit: u32,
) -> Result<Vec<NodeRow>, StoreError> {
    sqlx::query_as(
        "SELECT d.external_id, d.title, d.kind,
                EXISTS (SELECT 1 FROM document c
                        WHERE c.workspace_id = d.workspace_id AND c.data_source_id = d.data_source_id
                          AND c.parent_id = d.external_id AND c.status = 'active') AS has_children
         FROM document d
         WHERE d.workspace_id = $1 AND d.data_source_id = $2 AND d.status = 'active'
           AND d.parent_id IS NOT DISTINCT FROM $3
           AND ($4::text IS NULL OR (d.title, d.external_id) > ($4, $5))
         ORDER BY d.title, d.external_id
         LIMIT $6",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(parent)
    .bind(after.map(|(title, _)| title))
    .bind(after.map(|(_, id)| id))
    .bind(i64::from(limit))
    .fetch_all(pool)
    .await
}

/// The active nodes of the data source whose ids are among `ids`, by title, then by id.
pub async fn find_nodes(
    pool: &PgPool,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    ids: &[String],
) -> Result<Vec<NodeRow>, StoreError> {
    sqlx::query_as(
        "SELECT d.external_id, d.title, d.kind,
                EXISTS (SELECT 1 FROM document c
                        WHERE c.workspace_id = d.workspace_id AND c.data_source_id = d.data_source_id
                          AND c.parent_id = d.external_id AND c.status = 'active') AS has_children
         FROM document d
         WHERE d.workspace_id = $1 AND d.data_source_id = $2 AND d.status = 'active' AND d.external_id = ANY($3)
         ORDER BY d.title, d.external_id",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(ids)
    .fetch_all(pool)
    .await
}
