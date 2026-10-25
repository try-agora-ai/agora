use super::text::check_length;
use super::{Core, CoreError};
use crate::contract::{
    CreateDataSourceRequest, DataSourceResponse, DataSourceSummary, ListDataSourcesRequest, ListDataSourcesResponse,
    RemoveDataSourceRequest, RemoveDataSourceResponse,
};
use crate::ids::{DataSourceId, WorkspaceId};
use crate::store;

impl Core {
    pub async fn create_data_source(&self, request: CreateDataSourceRequest) -> Result<DataSourceResponse, CoreError> {
        check_length("external_id", &request.external_id, 1, 256)?;
        check_length("name", &request.name, 1, 256)?;
        let (row, created) = store::create_data_source(
            &self.pool,
            request.workspace_id,
            &request.external_id,
            &request.name,
            request.kind,
        )
        .await?;
        Ok(DataSourceResponse {
            data_source_id: row.id,
            external_id: row.external_id,
            name: row.name,
            kind: row.kind,
            created,
        })
    }

    /// #316: Postgres first, so the search drops the data source even if Qdrant fails below; the cleanups stay pending
    /// until Qdrant confirms them, and a repetition finishes them (#324).
    pub async fn remove_data_source(
        &self,
        request: RemoveDataSourceRequest,
    ) -> Result<RemoveDataSourceResponse, CoreError> {
        let (workspace, data_source) = (request.workspace_id, request.data_source_id);
        let marked =
            store::mark_data_source_removed(&self.pool, workspace, data_source, self.index.collection()).await?;
        if let Some(documents) = marked {
            tracing::info!(
                workspace_id = %workspace,
                data_source_id = %data_source,
                documents,
                "data source removed"
            );
        }
        // Only a removed data source is cleaned whole: the pending cleanups of an active one are its removed documents,
        // which their own next write finishes, and its other chunks are live.
        if !store::is_data_source_removed(&self.pool, workspace, data_source).await? {
            return Ok(RemoveDataSourceResponse {
                removed: false,
                documents: 0,
            });
        }
        let cleaned = self.finish_data_source_cleanups(workspace, data_source).await;
        self.measure_pending_cleanups().await;
        cleaned?;
        Ok(RemoveDataSourceResponse {
            removed: marked.is_some(),
            documents: marked.unwrap_or(0),
        })
    }

    async fn finish_data_source_cleanups(
        &self,
        workspace: WorkspaceId,
        data_source: DataSourceId,
    ) -> Result<(), CoreError> {
        for collection in store::data_source_cleanup_collections(&self.pool, workspace, data_source).await? {
            self.index
                .delete_data_source(&collection, workspace, data_source)
                .await?;
            let documents = store::finish_data_source_cleanups(&self.pool, workspace, data_source, &collection).await?;
            tracing::info!(
                workspace_id = %workspace,
                data_source_id = %data_source,
                documents,
                "index cleanup of a data source finished"
            );
        }
        Ok(())
    }

    pub async fn list_data_sources(
        &self,
        request: ListDataSourcesRequest,
    ) -> Result<ListDataSourcesResponse, CoreError> {
        let rows = store::list_data_sources(&self.pool, request.workspace_id).await?;
        Ok(ListDataSourcesResponse {
            data_sources: rows
                .into_iter()
                .map(|row| DataSourceSummary {
                    data_source_id: row.id,
                    external_id: row.external_id,
                    name: row.name,
                    kind: row.kind,
                })
                .collect(),
        })
    }
}
