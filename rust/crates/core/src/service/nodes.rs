use super::cursor::{decode_cursor, encode_cursor};
use super::{Core, CoreError};
use crate::contract::{FindNodesRequest, FindNodesResponse, ListNodesRequest, ListNodesResponse, Node};
use crate::store;
use crate::store::NodeRow;

const DEFAULT_NODE_LIMIT: u32 = 200;
const MAX_NODE_IDS: usize = 256;

fn to_node(row: NodeRow) -> Node {
    Node {
        node_id: row.external_id,
        title: row.title,
        kind: row.kind,
        has_children: row.has_children,
    }
}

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
        let nodes: Vec<Node> = rows.into_iter().take(limit as usize).map(to_node).collect();
        let next_cursor = if more {
            nodes.last().map(|last| encode_cursor(&last.title, &last.node_id))
        } else {
            None
        };
        Ok(ListNodesResponse { nodes, next_cursor })
    }

    pub async fn find_nodes(&self, request: FindNodesRequest) -> Result<FindNodesResponse, CoreError> {
        if request.node_ids.is_empty() || request.node_ids.len() > MAX_NODE_IDS {
            return Err(CoreError::InvalidRequest(format!(
                "node_ids needs between 1 and {MAX_NODE_IDS} ids"
            )));
        }
        if store::find_data_source(&self.pool, request.workspace_id, request.data_source_id)
            .await?
            .is_none()
        {
            return Err(CoreError::DataSourceNotFound);
        }
        let rows = store::find_nodes(
            &self.pool,
            request.workspace_id,
            request.data_source_id,
            &request.node_ids,
        )
        .await?;
        Ok(FindNodesResponse {
            nodes: rows.into_iter().map(to_node).collect(),
        })
    }
}
