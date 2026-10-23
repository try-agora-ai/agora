// Derived from the Dust core: build_qdrant_filter in core/src/data_sources/data_source.rs and core/src/search_filter.rs,
// commit 97790b47b2b9f71777e04b97e5bc8e2aa5a32963.
// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to Cargo.toml.

//! The filter of every search (#2, "Regras que valem aqui"): one workspace and a non-empty union of slices, applied
//! inside Qdrant. The type has no constructor that skips it, and the index has no search that takes anything else.

use qdrant_client::qdrant::{Condition, Filter, Range};

use crate::contract::FilterSlice;
use crate::ids::{DataSourceId, WorkspaceId};

/// Payload keys of a chunk in Qdrant, indexed for the filter.
pub const WORKSPACE_KEY: &str = "workspace_id";
pub const DATA_SOURCE_KEY: &str = "data_source_id";
pub const PARENTS_KEY: &str = "parents";
/// #319: when the chunk's document last changed at its source, in milliseconds since the Unix epoch.
pub const UPDATED_AT_KEY: &str = "updated_at_ms";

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

    /// `workspace AND (slice OR slice …)`, where a slice is `data source AND (any of its nodes in parents)`, and, with a
    /// cut by time, `AND updated_at_ms > cut`. A chunk without the date (written before #319) does not pass a cut.
    pub(crate) fn to_qdrant(&self) -> Filter {
        let slices = self.slices.iter().map(|slice| {
            let mut must = vec![Condition::matches(DATA_SOURCE_KEY, slice.data_source.to_string())];
            if let Some(nodes) = &slice.descends_from {
                must.push(Condition::matches(PARENTS_KEY, nodes.clone()));
            }
            Condition::from(Filter::must(must))
        });
        let mut must = vec![
            Condition::matches(WORKSPACE_KEY, self.workspace.to_string()),
            Condition::from(Filter::should(slices)),
        ];
        if let Some(after) = self.updated_after_ms {
            // Qdrant compares numbers as f64: milliseconds of any date until the year 285 616 are exact in one.
            must.push(Condition::range(
                UPDATED_AT_KEY,
                Range {
                    gt: Some(after as f64),
                    ..Range::default()
                },
            ));
        }
        Filter::must(must)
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

    // fails if: the Qdrant filter leaves out the workspace, or joins the slices with AND
    #[test]
    fn the_qdrant_filter_requires_the_workspace_and_one_of_the_slices() {
        let filter = SearchFilter::new(workspace(), vec![slice(None), slice(Some(vec!["folder-f"]))], None).unwrap();
        let qdrant = filter.to_qdrant();
        assert_eq!(qdrant.must.len(), 2);
        assert_eq!(
            qdrant.must[0],
            Condition::matches(WORKSPACE_KEY, workspace().to_string())
        );
        let Some(qdrant_client::qdrant::condition::ConditionOneOf::Filter(slices)) = &qdrant.must[1].condition_one_of
        else {
            panic!("the slices are not a nested filter: {qdrant:?}");
        };
        assert_eq!(slices.should.len(), 2);
        assert!(slices.must.is_empty());
    }
}
