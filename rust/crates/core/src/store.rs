//! The only code that reads or writes the Core's tables. Every query takes the workspace and filters by it, and the
//! readings of documents see only active rows (ADR-0024).

use std::collections::HashMap;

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

fn kind_from_column(column: &str) -> Result<DataSourceKind, StoreError> {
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

/// Holds, on this connection, the lock of one document until the connection closes: two writes of the same document
/// run one after the other, so neither deletes the chunks the other just wrote.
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
    /// #372: the Qdrant collection that holds its chunks; `None` only for a row a Core older than the column wrote.
    pub collection: Option<String>,
}

pub async fn find_active_document(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    external_id: &str,
) -> Result<Option<DocumentRow>, StoreError> {
    sqlx::query_as(
        "SELECT id, text_hash, chunk_count, collection FROM document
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
    /// #372: the Qdrant collection that holds the chunks of this revision.
    pub collection: &'a str,
}

/// Inserts the document, or updates the active row with the same id.
pub async fn write_document(conn: &mut PgConnection, doc: &DocumentWrite<'_>) -> Result<(), StoreError> {
    sqlx::query(
        "INSERT INTO document (id, workspace_id, data_source_id, external_id, title, parents, kind, source_url,
                               source_updated_at, text_hash, text_bytes, truncated, chunk_count, collection)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, to_timestamp($9::double precision / 1000), $10, $11, $12, $13, $14)
         ON CONFLICT (id) DO UPDATE SET
           title = excluded.title, parents = excluded.parents, kind = excluded.kind, source_url = excluded.source_url,
           source_updated_at = excluded.source_updated_at, text_hash = excluded.text_hash,
           text_bytes = excluded.text_bytes, truncated = excluded.truncated, chunk_count = excluded.chunk_count,
           collection = excluded.collection, updated_at = now()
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
    .bind(doc.collection)
    .execute(conn)
    .await?;
    Ok(())
}

/// #507: the key a write of a new document left recorded when it failed after Qdrant, the most recent, if no row of
/// `document` has it: the retry writes under it again, and overwrites the same points. A key some row has, even a
/// removed one, is never taken again (ADR-0024: a document written after its removal gets a new row).
pub async fn abandoned_document_key(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    external_id: &str,
) -> Result<Option<Uuid>, StoreError> {
    sqlx::query_scalar(
        "SELECT w.document_key FROM index_write w
         WHERE w.workspace_id = $1 AND w.data_source_id = $2 AND w.external_id = $3
           AND NOT EXISTS (SELECT 1 FROM document d WHERE d.id = w.document_key)
         ORDER BY w.id DESC
         LIMIT 1",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(external_id)
    .fetch_optional(conn)
    .await
}

/// #507: before the write puts chunks in Qdrant, outside any transaction, so it stays when the write fails after.
pub async fn record_index_write(
    conn: &mut PgConnection,
    doc: &DocumentWrite<'_>,
    generation: i64,
) -> Result<(), StoreError> {
    sqlx::query(
        "INSERT INTO index_write (id, workspace_id, data_source_id, external_id, document_key, collection, generation)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (document_key, collection) DO UPDATE SET
           generation = greatest(index_write.generation, excluded.generation), updated_at = now()
         WHERE index_write.workspace_id = excluded.workspace_id",
    )
    .bind(Uuid::now_v7())
    .bind(doc.workspace.uuid())
    .bind(doc.data_source.uuid())
    .bind(doc.external_id)
    .bind(doc.id)
    .bind(doc.collection)
    .bind(generation)
    .execute(conn)
    .await?;
    Ok(())
}

/// #507: the write published, or took its chunks out itself. Only a record no newer write took over goes: a write
/// that lost its lock (#323) may get here after a newer one recorded the same key.
pub async fn finish_index_write(
    conn: &mut PgConnection,
    doc: &DocumentWrite<'_>,
    generation: i64,
) -> Result<(), StoreError> {
    sqlx::query(
        "DELETE FROM index_write
         WHERE workspace_id = $1 AND document_key = $2 AND collection = $3 AND generation <= $4",
    )
    .bind(doc.workspace.uuid())
    .bind(doc.id)
    .bind(doc.collection)
    .bind(generation)
    .execute(conn)
    .await?;
    Ok(())
}

/// #507: holds the document's lock, as `lock_document`, only if no write of it holds it now: the sweep leaves a write
/// under way alone, and comes back to it at the next round.
pub async fn try_lock_document(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    external_id: &str,
) -> Result<bool, StoreError> {
    sqlx::query_scalar("SELECT pg_try_advisory_lock(hashtextextended($1, 0))")
        .bind(format!("{workspace}/{data_source}/{external_id}"))
        .fetch_one(conn)
        .await
}

#[derive(sqlx::FromRow)]
pub struct RecordedWrite {
    pub id: Uuid,
    pub workspace_id: Uuid,
    pub data_source_id: Uuid,
    pub external_id: String,
    pub document_key: Uuid,
    pub collection: String,
}

/// #507: the writes recorded longer than `grace_ms` ago and never published, the oldest first, at most `limit`.
/// Across every workspace on purpose: the sweep reads no document here, and takes each one under its own workspace.
pub async fn dangerously_stale_index_writes(
    pool: &PgPool,
    grace_ms: i64,
    limit: i64,
) -> Result<Vec<RecordedWrite>, StoreError> {
    sqlx::query_as(
        "SELECT id, workspace_id, data_source_id, external_id, document_key, collection FROM index_write
         WHERE updated_at < now() - make_interval(secs => $1::double precision / 1000)
         ORDER BY id
         LIMIT $2",
    )
    .bind(grace_ms)
    .bind(limit)
    .fetch_all(pool)
    .await
}

/// #507: the generation of the recorded write as it is now, under the document's lock; `None` once it went.
pub async fn recorded_generation(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    id: Uuid,
) -> Result<Option<i64>, StoreError> {
    sqlx::query_scalar("SELECT generation FROM index_write WHERE workspace_id = $1 AND id = $2")
        .bind(workspace.uuid())
        .bind(id)
        .fetch_optional(conn)
        .await
}

/// #507: the revision the active row with this key published, and the collection that holds it; `None` when no
/// active row has the key.
pub async fn published_revision(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    key: Uuid,
) -> Result<Option<(String, Option<String>)>, StoreError> {
    sqlx::query_as(
        "SELECT text_hash, collection FROM document WHERE workspace_id = $1 AND id = $2 AND status = 'active'",
    )
    .bind(workspace.uuid())
    .bind(key)
    .fetch_optional(conn)
    .await
}

/// #507: the sweep took out what the recorded write left; only the record as the sweep read it goes.
pub async fn drop_index_write(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    id: Uuid,
    generation: i64,
) -> Result<(), StoreError> {
    sqlx::query("DELETE FROM index_write WHERE workspace_id = $1 AND id = $2 AND generation = $3")
        .bind(workspace.uuid())
        .bind(id)
        .bind(generation)
        .execute(conn)
        .await?;
    Ok(())
}

/// #507: how many writes are recorded and not published, across every workspace on purpose: it feeds a gauge without
/// ids, and reads no document.
pub async fn dangerously_recorded_index_writes(pool: &PgPool) -> Result<i64, StoreError> {
    sqlx::query_scalar("SELECT count(*) FROM index_write")
        .fetch_one(pool)
        .await
}

#[derive(sqlx::FromRow)]
pub struct CleanupOwner {
    pub workspace_id: Uuid,
    pub data_source_id: Uuid,
    pub external_id: String,
}

/// #507: the documents, by source id, with a cleanup pending for longer than `grace_ms` that no write repeated: a
/// removal of the document or of its data source (ADR-0061) that failed in Qdrant. Across every workspace on purpose,
/// as `dangerously_stale_index_writes`.
pub async fn dangerously_stale_cleanups(
    pool: &PgPool,
    grace_ms: i64,
    limit: i64,
) -> Result<Vec<CleanupOwner>, StoreError> {
    sqlx::query_as(
        "SELECT p.workspace_id, p.data_source_id, d.external_id
         FROM pending_index_cleanup p
         JOIN document d
           ON d.id = p.document_id AND d.workspace_id = p.workspace_id AND d.data_source_id = p.data_source_id
         WHERE p.created_at < now() - make_interval(secs => $1::double precision / 1000)
         GROUP BY p.workspace_id, p.data_source_id, d.external_id
         ORDER BY min(p.created_at)
         LIMIT $2",
    )
    .bind(grace_ms)
    .bind(limit)
    .fetch_all(pool)
    .await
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

/// #323: the write's generation, a transaction id of Postgres, which hands each one out once and in increasing order.
/// Taken under the document's lock, a write's generation is above that of every write of the document that held the
/// lock before it, even one whose connection ended and which still reaches Qdrant afterwards.
pub async fn write_generation(conn: &mut PgConnection) -> Result<i64, StoreError> {
    sqlx::query_scalar("SELECT pg_current_xact_id()::text::bigint")
        .fetch_one(conn)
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

/// Marks the active document as removed and returns its key, or `None` when there was none (ADR-0024). #324: the
/// same statement records the cleanup of its chunks as pending, so a removal that fails after it does not lose it.
/// #372: in the collection the row says holds them; `current`, the collection of the Core's model, only for a row a
/// Core older than the column wrote, which used the same one.
pub async fn mark_document_removed(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    external_id: &str,
    current: &str,
) -> Result<Option<Uuid>, StoreError> {
    sqlx::query_scalar(
        "WITH removed AS (
           UPDATE document SET status = 'removed', removed_at = now(), updated_at = now()
           WHERE workspace_id = $1 AND data_source_id = $2 AND external_id = $3 AND status = 'active'
           RETURNING id, workspace_id, data_source_id, collection)
         INSERT INTO pending_index_cleanup (id, workspace_id, data_source_id, document_id, collection)
         SELECT $4, workspace_id, data_source_id, id, coalesce(collection, $5) FROM removed
         RETURNING document_id",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(external_id)
    .bind(Uuid::now_v7())
    .bind(current)
    .fetch_optional(conn)
    .await
}

/// #372: records, with the write that publishes the document in another collection, the cleanup of its chunks in
/// `collection`, the one it leaves. Only the chunks written there by writes older than `generation` go.
pub async fn record_move_cleanup(
    conn: &mut PgConnection,
    doc: &DocumentWrite<'_>,
    collection: &str,
    generation: i64,
) -> Result<(), StoreError> {
    sqlx::query(
        "INSERT INTO pending_index_cleanup (id, workspace_id, data_source_id, document_id, collection, generation)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(Uuid::now_v7())
    .bind(doc.workspace.uuid())
    .bind(doc.data_source.uuid())
    .bind(doc.id)
    .bind(collection)
    .bind(generation)
    .execute(conn)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
pub struct PendingCleanup {
    pub id: Uuid,
    /// The removed row's id, the key of its chunks in Qdrant.
    pub document_key: Uuid,
    /// The Qdrant collection that holds the chunks.
    pub collection: String,
    /// #372: for a document that moved to another collection, the generation of the write that moved it: only the
    /// chunks of older writes go. `None` for a removal: every chunk of the removed row goes.
    pub generation: Option<i64>,
    /// How long the cleanup has waited since the removal marked the row.
    pub waited_ms: i64,
}

/// #324: the cleanups still pending for the removed rows of a document, by its source id.
pub async fn pending_index_cleanups(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    external_id: &str,
) -> Result<Vec<PendingCleanup>, StoreError> {
    sqlx::query_as(
        "SELECT p.id, p.document_id AS document_key, p.collection, p.generation,
                (extract(epoch FROM now() - p.created_at) * 1000)::bigint AS waited_ms
         FROM pending_index_cleanup p
         JOIN document d
           ON d.id = p.document_id AND d.workspace_id = p.workspace_id AND d.data_source_id = p.data_source_id
         WHERE p.workspace_id = $1 AND p.data_source_id = $2 AND d.external_id = $3
         ORDER BY p.id",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(external_id)
    .fetch_all(conn)
    .await
}

/// #324: called once Qdrant confirmed the deletion of the removed row's chunks.
pub async fn finish_index_cleanup(conn: &mut PgConnection, workspace: WorkspaceId, id: Uuid) -> Result<(), StoreError> {
    sqlx::query("DELETE FROM pending_index_cleanup WHERE workspace_id = $1 AND id = $2")
        .bind(workspace.uuid())
        .bind(id)
        .execute(conn)
        .await?;
    Ok(())
}

/// #324: how many cleanups are pending and the age in seconds of the oldest, across every workspace on purpose: it
/// feeds two gauges without ids, and reads no document.
pub async fn dangerously_pending_index_cleanups(pool: &PgPool) -> Result<(i64, f64), StoreError> {
    sqlx::query_as(
        "SELECT count(*), coalesce(extract(epoch FROM now() - min(created_at)), 0)::double precision
         FROM pending_index_cleanup",
    )
    .fetch_one(pool)
    .await
}

/// #316: marks the active data source removed and, in the same transaction, each of its active documents, with the
/// pending cleanup of its chunks (#324). Returns how many documents it marked, or `None` when the workspace has no such
/// active data source. The update of the data source row waits for an upsert that holds it to publish
/// (`hold_active_data_source`), and makes the ones after it refused. #372: each cleanup goes to the collection the
/// document's row says holds its chunks; `current`, the collection of the Core's model, only for a row a Core older
/// than the column wrote. A document can already have a pending cleanup there, of a move back that failed half-way: it
/// becomes the removal's, without a generation, and every chunk goes.
pub async fn mark_data_source_removed(
    pool: &PgPool,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    current: &str,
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
        "WITH removed AS (
           UPDATE document SET status = 'removed', removed_at = now(), updated_at = now()
           WHERE workspace_id = $1 AND data_source_id = $2 AND status = 'active'
           RETURNING id, workspace_id, data_source_id, collection)
         INSERT INTO pending_index_cleanup (id, workspace_id, data_source_id, document_id, collection)
         SELECT uuidv7(), workspace_id, data_source_id, id, coalesce(collection, $3) FROM removed
         ON CONFLICT (document_id, collection) DO UPDATE SET generation = NULL",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(current)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    Ok(Some(documents))
}

/// #316: whether the workspace has the data source, removed.
pub async fn is_data_source_removed(
    pool: &PgPool,
    workspace: WorkspaceId,
    data_source: DataSourceId,
) -> Result<bool, StoreError> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM data_source WHERE workspace_id = $1 AND id = $2 AND status = 'removed')",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .fetch_one(pool)
    .await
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

/// #316: the Qdrant collections that hold chunks of the data source's removed documents whose cleanup is pending. #372:
/// also the collection a document left, when the cleanup of that move is still pending.
pub async fn data_source_cleanup_collections(
    pool: &PgPool,
    workspace: WorkspaceId,
    data_source: DataSourceId,
) -> Result<Vec<String>, StoreError> {
    sqlx::query_scalar(
        "SELECT DISTINCT collection FROM pending_index_cleanup WHERE workspace_id = $1 AND data_source_id = $2
         ORDER BY collection",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .fetch_all(pool)
    .await
}

/// #316: called once Qdrant confirmed the deletion of every chunk of the data source in `collection`; returns how many
/// cleanups it finished.
pub async fn finish_data_source_cleanups(
    pool: &PgPool,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    collection: &str,
) -> Result<u64, StoreError> {
    Ok(sqlx::query(
        "DELETE FROM pending_index_cleanup WHERE workspace_id = $1 AND data_source_id = $2 AND collection = $3",
    )
    .bind(workspace.uuid())
    .bind(data_source.uuid())
    .bind(collection)
    .execute(pool)
    .await?
    .rows_affected())
}

/// #372: the rows a Core older than the `collection` column wrote are in the collection of the first start after the
/// migration, as long as the model and the prefix did not change at that same start. Across every workspace on
/// purpose: it runs once at the start, before any request, and reads no document.
pub async fn dangerously_place_unplaced_documents(pool: &PgPool, collection: &str) -> Result<u64, StoreError> {
    let placed = sqlx::query("UPDATE document SET collection = $1 WHERE collection IS NULL")
        .bind(collection)
        .execute(pool)
        .await?;
    Ok(placed.rows_affected())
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

pub struct HitDocument {
    pub external_id: String,
    /// The revision the row published: a chunk of any other one is from a write that is not, or no longer, the
    /// document's (#323).
    pub text_hash: String,
    /// The last version applied to the document (#288), `None` before any versioned write of it.
    pub version: Option<i64>,
    pub title: String,
    pub source_url: Option<String>,
    pub source_kind: DataSourceKind,
    pub updated_at_ms: i64,
    /// The titles of its active ancestors in the data source, the root first.
    pub path: Vec<String>,
    /// #307: the ids it descends from, itself first, as written: what a slice's `descends_from` matches.
    pub parents: Vec<String>,
}

#[derive(sqlx::FromRow)]
struct HitRecord {
    id: Uuid,
    external_id: String,
    text_hash: String,
    version: Option<i64>,
    title: String,
    source_url: Option<String>,
    kind: String,
    updated_at_ms: i64,
    path: Vec<String>,
    parents: Vec<String>,
}

/// The active documents among `keys`: a chunk whose document was removed is not returned, even before Qdrant
/// forgets it. #319: with the date of each at its source and the titles of its ancestors, which `parents` holds
/// nearest first after the document itself; each is read by the index of active ids, `document_active_external_id`.
pub async fn active_documents(
    pool: &PgPool,
    workspace: WorkspaceId,
    keys: &[Uuid],
) -> Result<HashMap<Uuid, HitDocument>, StoreError> {
    let records: Vec<HitRecord> = sqlx::query_as(
        "SELECT d.id, d.external_id, d.text_hash, v.version, d.title, d.source_url, s.kind,
                (extract(epoch FROM d.source_updated_at) * 1000)::bigint AS updated_at_ms,
                ARRAY(SELECT a.title
                      FROM unnest(d.parents[2:]) WITH ORDINALITY AS p(id, n)
                      JOIN document a ON a.workspace_id = d.workspace_id AND a.data_source_id = d.data_source_id
                                     AND a.external_id = p.id AND a.status = 'active'
                      ORDER BY p.n DESC) AS path,
                d.parents
         FROM document d JOIN data_source s ON s.workspace_id = d.workspace_id AND s.id = d.data_source_id
         LEFT JOIN document_version v ON v.workspace_id = d.workspace_id AND v.data_source_id = d.data_source_id
           AND v.external_id = d.external_id
         WHERE d.workspace_id = $1 AND d.id = ANY($2) AND d.status = 'active' AND s.status = 'active'",
    )
    .bind(workspace.uuid())
    .bind(keys)
    .fetch_all(pool)
    .await?;
    records
        .into_iter()
        .map(|r| {
            let source_kind = kind_from_column(&r.kind)?;
            Ok((
                r.id,
                HitDocument {
                    external_id: r.external_id,
                    text_hash: r.text_hash,
                    version: r.version,
                    title: r.title,
                    source_url: r.source_url,
                    source_kind,
                    updated_at_ms: r.updated_at_ms,
                    path: r.path,
                    parents: r.parents,
                },
            ))
        })
        .collect()
}
