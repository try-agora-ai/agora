use super::text::check_length;
use super::{Core, CoreError};
use crate::contract::{
    CreateDataSourceRequest, DataSourceResponse, DataSourceStorage, DataSourceSummary, ListDataSourcesRequest,
    ListDataSourcesResponse, RemoveDataSourceRequest, RemoveDataSourceResponse, SelectionStorage, StorageUsageRequest,
    StorageUsageResponse,
};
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

    /// #316: the data source, its documents and, ADR-0128, all their chunks go in one transaction.
    pub async fn remove_data_source(
        &self,
        request: RemoveDataSourceRequest,
    ) -> Result<RemoveDataSourceResponse, CoreError> {
        let (workspace, data_source) = (request.workspace_id, request.data_source_id);
        let marked = store::mark_data_source_removed(&self.pool, workspace, data_source).await?;
        if let Some(documents) = marked {
            tracing::info!(
                workspace_id = %workspace,
                data_source_id = %data_source,
                documents,
                "data source removed"
            );
        }
        Ok(RemoveDataSourceResponse {
            removed: marked.is_some(),
            documents: marked.unwrap_or(0),
        })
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

    /// #1319: the sums of the workspace's data sources, for the API's daily storage snapshot.
    pub async fn storage_usage(&self, request: StorageUsageRequest) -> Result<StorageUsageResponse, CoreError> {
        if request.selections.len() > 1000 {
            return Err(CoreError::InvalidRequest(
                "selections must have at most 1000 items".to_string(),
            ));
        }
        for selection in &request.selections {
            check_length("selection_id", &selection.selection_id, 1, 128)?;
            if selection.node_ids.is_empty() || selection.node_ids.len() > 1000 {
                return Err(CoreError::InvalidRequest(
                    "node_ids must have between 1 and 1000 items".to_string(),
                ));
            }
        }
        let rows = store::storage_usage(&self.pool, request.workspace_id).await?;
        let mut selections = Vec::with_capacity(request.selections.len());
        for selection in request.selections {
            let (documents, text_bytes, chunks) = store::selection_storage(
                &self.pool,
                request.workspace_id,
                selection.data_source_id,
                &selection.node_ids,
            )
            .await?;
            selections.push(SelectionStorage {
                selection_id: selection.selection_id,
                documents,
                text_bytes,
                chunks,
            });
        }
        Ok(StorageUsageResponse {
            selections,
            data_sources: rows
                .into_iter()
                .map(|row| DataSourceStorage {
                    data_source_id: row.id,
                    documents: row.documents,
                    text_bytes: row.text_bytes,
                    chunks: row.chunks,
                })
                .collect(),
        })
    }
}
