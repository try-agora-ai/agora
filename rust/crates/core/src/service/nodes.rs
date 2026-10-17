use super::cursor::{decode_cursor, encode_cursor};
use super::{Core, CoreError};
use crate::contract::{ListNodesRequest, ListNodesResponse, Node};
use crate::store;

const DEFAULT_NODE_LIMIT: u32 = 200;

impl Core {
    pub async fn list_nodes(&self, request: ListNodesRequest) -> Result<ListNodesResponse, CoreError> {
        let limit = request.limit.unwrap_or(DEFAULT_NODE_LIMIT);
        if !(1..=1000).contains(&limit) {
            return Err(CoreError::InvalidRequest(
                "limit must be between 1 and 1000".to_string(),
            ));
        }
        let after = match &request.cursor {
            None => None,
            Some(cursor) => Some(
                decode_cursor(cursor).ok_or_else(|| CoreError::InvalidRequest("cursor is not valid".to_string()))?,
            ),
        };
        if store::find_data_source(&self.pool, request.workspace_id, request.data_source_id)
            .await?
            .is_none()
        {
            return Err(CoreError::DataSourceNotFound);
        }
        let rows = store::list_children(
            &self.pool,
            request.workspace_id,
            request.data_source_id,
            request.parent_id.as_deref(),
            after.as_ref().map(|(title, id)| (title.as_str(), id.as_str())),
            limit + 1,
        )
        .await?;
        let more = rows.len() > limit as usize;
        let nodes: Vec<Node> = rows
            .into_iter()
            .take(limit as usize)
            .map(|row| Node {
                node_id: row.external_id,
                title: row.title,
                kind: row.kind,
                has_children: row.has_children,
            })
            .collect();
        let next_cursor = if more {
            nodes.last().map(|last| encode_cursor(&last.title, &last.node_id))
        } else {
            None
        };
        Ok(ListNodesResponse { nodes, next_cursor })
    }
}
