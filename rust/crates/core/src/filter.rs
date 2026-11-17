// Derived from the Dust core: build_qdrant_filter in core/src/data_sources/data_source.rs and core/src/search_filter.rs,
// commit 97790b47b2b9f71777e04b97e5bc8e2aa5a32963.
// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to Cargo.toml.

//! The filter of every search (#2, "Regras que valem aqui"): one workspace and a non-empty union of slices, applied
//! inside the query that orders the chunks by distance (ADR-0127). The type has no constructor that skips it, and the
//! index has no search that takes anything else.

use serde_json::{Value, json};

use crate::contract::FilterSlice;
use crate::ids::{DataSourceId, WorkspaceId};

#[derive(Clone, Debug)]
pub struct SearchFilter {
    workspace: WorkspaceId,
    slices: Vec<Slice>,
    updated_after_ms: Option<i64>,
}

#[derive(Clone, Debug)]
struct Slice {
    data_source: DataSourceId,
    descends_from: Option<Vec<String>>,
}

#[derive(Debug, PartialEq)]
pub enum FilterError {
    /// No slice, or a slice that descends from no node: it would allow nothing, and nothing is not a default.
    Empty,
}

impl SearchFilter {
    /// `updated_after_ms` narrows the slices to the documents changed after it; it never widens them.
    pub fn new(
        workspace: WorkspaceId,
        slices: Vec<FilterSlice>,
        updated_after_ms: Option<i64>,
    ) -> Result<Self, FilterError> {
        if slices.is_empty()
            || slices
                .iter()
                .any(|s| s.descends_from.as_ref().is_some_and(Vec::is_empty))
        {
            return Err(FilterError::Empty);
        }
        let slices = slices
            .into_iter()
            .map(|s| Slice {
                data_source: s.data_source_id,
                descends_from: s.descends_from,
            })
            .collect();
        Ok(Self {
            workspace,
            slices,
            updated_after_ms,
        })
    }

    pub fn workspace(&self) -> WorkspaceId {
        self.workspace
    }

    pub fn slice_count(&self) -> usize {
        self.slices.len()
    }

    pub fn cut_by_time(&self) -> bool {
        self.updated_after_ms.is_some()
    }

    /// #319: only documents changed at their source after this instant, in milliseconds since the Unix epoch.
    pub fn updated_after_ms(&self) -> Option<i64> {
        self.updated_after_ms
    }

    /// The slices as the search reads them (`index::ChunkIndex::search_sql`): `[{data_source_id, descends_from}]`, a
    /// chunk passing when it is of one slice's data source and, if the slice names nodes, its document descends from
    /// one of them.
    pub(crate) fn slices_json(&self) -> String {
        let slices: Vec<Value> = self
            .slices
            .iter()
            .map(|slice| {
                json!({
                    "data_source_id": slice.data_source.uuid().to_string(),
                    "descends_from": slice.descends_from,
                })
            })
            .collect();
        Value::Array(slices).to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace() -> WorkspaceId {
        WorkspaceId::parse("workspace_0199f2a4-7f53-7c1e-9a55-2b2c4d6e8f10").unwrap()
    }

    fn slice(descends_from: Option<Vec<&str>>) -> FilterSlice {
        FilterSlice {
            data_source_id: DataSourceId::parse("datasource_0199f2a4-7f53-7c1e-9a55-2b2c4d6e8f11").unwrap(),
            descends_from: descends_from.map(|nodes| nodes.into_iter().map(str::to_string).collect()),
        }
    }

    // fails if: a filter that allows nothing is turned into a search that allows everything
    #[test]
    fn a_filter_without_slices_or_with_a_slice_of_no_nodes_is_refused() {
        assert_eq!(
            SearchFilter::new(workspace(), vec![], None).unwrap_err(),
            FilterError::Empty
        );
        assert_eq!(
            SearchFilter::new(workspace(), vec![slice(Some(vec![]))], None).unwrap_err(),
            FilterError::Empty
        );
        assert!(SearchFilter::new(workspace(), vec![slice(None), slice(Some(vec!["page-1"]))], None).is_ok());
    }

    // fails if: the slices reach the search without their data source or their nodes, or a slice of the whole data
    // source gains nodes that would narrow it
    #[test]
    fn the_slices_reach_the_search_with_their_data_source_and_nodes() {
        let filter = SearchFilter::new(workspace(), vec![slice(None), slice(Some(vec!["folder-f"]))], None).unwrap();
        let slices: Value = serde_json::from_str(&filter.slices_json()).unwrap();
        let data_source = slice(None).data_source_id.uuid().to_string();
        assert_eq!(
            slices,
            json!([
                {"data_source_id": data_source, "descends_from": null},
                {"data_source_id": data_source, "descends_from": ["folder-f"]},
            ])
        );
    }
}
