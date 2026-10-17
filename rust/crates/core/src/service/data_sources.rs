use super::text::check_length;
use super::{Core, CoreError};
use crate::contract::{CreateDataSourceRequest, DataSourceResponse};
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
}
