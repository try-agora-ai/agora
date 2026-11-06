//! #507: the periodic sweep of the index. It reaches what only the next write of a document used to clean, and that
//! nobody may ever write again: the chunks of a recorded write that never published, and the cleanups of removals
//! that failed in Qdrant and were never repeated. Each document is taken under its own lock, and left for the next
//! round while a write of it holds the lock. Every deletion is filtered by the workspace.

use std::time::Duration;

use opentelemetry::KeyValue;
use uuid::Uuid;

use super::{Core, CoreError};
use crate::ids::{DataSourceId, WorkspaceId};
use crate::store::{self, RecordedWrite};

/// The recorded writes, and the documents with pending cleanups, one round takes at most: the rest waits for the next.
const PER_ROUND: i64 = 500;

/// What one round of the sweep did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Sweep {
    /// Recorded writes whose chunks the sweep took out of the index.
    pub writes: u64,
    /// Pending cleanups the sweep finished.
    pub cleanups: u64,
    /// Documents left for the next round: a write of them held the lock, or the index failed.
    pub skipped: u64,
}

/// The outcome of the sweep of one document.
enum Taken {
    Cleaned(u64),
    Skipped,
}

impl Core {
    /// One round: the recorded writes and the pending cleanups older than `grace`, the oldest first.
    pub async fn sweep_index(&self, grace: Duration) -> Result<Sweep, CoreError> {
        let grace_ms = i64::try_from(grace.as_millis()).unwrap_or(i64::MAX);
        let mut sweep = Sweep::default();
        for write in store::dangerously_stale_index_writes(&self.pool, grace_ms, PER_ROUND).await? {
            match self.sweep_write(&write).await {
                Taken::Cleaned(n) => sweep.writes += n,
                Taken::Skipped => sweep.skipped += 1,
            }
        }
        for owner in store::dangerously_stale_cleanups(&self.pool, grace_ms, PER_ROUND).await? {
            let workspace = WorkspaceId::from_uuid(owner.workspace_id);
            let data_source = DataSourceId::from_uuid(owner.data_source_id);
            match self.sweep_cleanups(workspace, data_source, &owner.external_id).await {
                Taken::Cleaned(n) => sweep.cleanups += n,
                Taken::Skipped => sweep.skipped += 1,
            }
        }
        if sweep.writes > 0 {
            self.swept
                .add(sweep.writes, &[KeyValue::new("kind", "abandoned_write")]);
        }
        if sweep.cleanups > 0 {
            self.swept
                .add(sweep.cleanups, &[KeyValue::new("kind", "pending_cleanup")]);
        }
        self.measure_pending_cleanups().await;
        match store::dangerously_recorded_index_writes(&self.pool).await {
            Ok(recorded) => self.recorded_writes.record(u64::try_from(recorded).unwrap_or(0), &[]),
            Err(error) => tracing::warn!(error = %CoreError::from(error), "recorded writes not measured"),
        }
        Ok(sweep)
    }

    /// Sweeps from now on, every `period`, until the process ends. A failed round is logged, and the next one tries again.
    pub fn sweep_index_every(self: std::sync::Arc<Self>, period: Duration, grace: Duration) {
        tokio::spawn(async move {
            let mut ticks = tokio::time::interval_at(tokio::time::Instant::now() + period, period);
            ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                ticks.tick().await;
                match self.sweep_index(grace).await {
                    Ok(sweep) if sweep == Sweep::default() => {}
                    Ok(sweep) => tracing::info!(
                        writes = sweep.writes,
                        cleanups = sweep.cleanups,
                        skipped = sweep.skipped,
                        "index swept"
                    ),
                    Err(error) => tracing::warn!(error = %error, "index sweep failed"),
                }
            }
        });
    }

    /// Under the document's lock, on a connection of its own closed at the end, which releases the lock.
    async fn locked<F>(&self, workspace: WorkspaceId, data_source: DataSourceId, external_id: &str, work: F) -> Taken
    where
        F: AsyncFnOnce(&mut sqlx::PgConnection) -> Result<u64, CoreError>,
    {
        let mut conn = match self.pool.acquire().await {
            Ok(conn) => conn.detach(),
            Err(error) => {
                tracing::warn!(error = %CoreError::from(error), "index sweep skipped a document");
                return Taken::Skipped;
            }
        };
        let taken = match store::try_lock_document(&mut conn, workspace, data_source, external_id).await {
            Ok(true) => work(&mut conn).await.map(Taken::Cleaned),
            Ok(false) => Ok(Taken::Skipped),
            Err(error) => Err(error.into()),
        };
        let _ = sqlx::Connection::close(conn).await;
        taken.unwrap_or_else(|error| {
            tracing::warn!(error = %error, "index sweep skipped a document");
            Taken::Skipped
        })
    }

    /// The chunks a recorded write left, up to its generation: a newer write of the same key keeps its own (#323).
    /// With the key published in the same collection, only the other revisions go; else every chunk of the key there.
    async fn sweep_write(&self, write: &RecordedWrite) -> Taken {
        let workspace = WorkspaceId::from_uuid(write.workspace_id);
        let data_source = DataSourceId::from_uuid(write.data_source_id);
        self.locked(workspace, data_source, &write.external_id, async |conn| {
            // Read again under the lock: a write may have published, or recorded the key again, since the list.
            let Some(generation) = store::recorded_generation(conn, workspace, write.id).await? else {
                return Ok(0);
            };
            let collection = write.collection.as_str();
            let up_to = generation.saturating_add(1);
            match store::published_revision(conn, workspace, write.document_key).await? {
                Some((revision, published_in))
                    if published_in.as_deref().unwrap_or(self.index.collection()) == collection =>
                {
                    self.index
                        .delete_other_revisions_in(collection, workspace, write.document_key, &revision, up_to)
                        .await?;
                }
                _ => {
                    self.index
                        .delete_document(collection, workspace, write.document_key, Some(up_to))
                        .await?;
                }
            }
            store::drop_index_write(conn, workspace, write.id, generation).await?;
            log_swept(workspace, data_source, write.document_key, "abandoned_write");
            Ok(1)
        })
        .await
    }

    /// The pending cleanups of a document's removed rows (#324, #372), as its next write would finish them.
    async fn sweep_cleanups(&self, workspace: WorkspaceId, data_source: DataSourceId, external_id: &str) -> Taken {
        self.locked(workspace, data_source, external_id, async |conn| {
            let finished = self
                .finish_index_cleanups(conn, workspace, data_source, external_id)
                .await?;
            Ok(u64::try_from(finished).unwrap_or(u64::MAX))
        })
        .await
    }
}

/// The ids go to the log line, never a text (ADR-0014); each pending cleanup also has its own "index cleanup finished".
fn log_swept(workspace: WorkspaceId, data_source: DataSourceId, document_key: Uuid, kind: &'static str) {
    tracing::info!(
        workspace_id = %workspace,
        data_source_id = %data_source,
        document_key = %document_key,
        kind,
        "index swept a document"
    );
}
