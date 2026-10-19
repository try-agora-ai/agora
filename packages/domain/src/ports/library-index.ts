// The Library's index, kept by the Core (ADR-0042): the data sources of a workspace and the tree of nodes of each one.
// The implementation calls the Core over HTTP; no type of its contract appears here. Ids are bare (ADR-0013). Every
// method rejects when the Core could not be asked.

export type DataSourceKind = "notion" | "google_drive" | "upload";

export type IndexedDataSource = { id: string; name: string; kind: DataSourceKind };

/** A page, a file or a folder of a data source. `kind` is the type at the source, as the Core names it. */
export type IndexedNode = { id: string; title: string; kind: string; hasChildren: boolean };

export type NodePage = { nodes: IndexedNode[]; nextCursor: string | null };

export type LibraryIndex = {
  /** Every data source of the workspace, by name. */
  listDataSources(workspaceId: string): Promise<IndexedDataSource[]>;
  /**
   * The direct children of `parentId`, or the roots of the data source without it, by title; `cursor` is the
   * `nextCursor` of the page before. `undefined` when the workspace has no such data source.
   */
  listNodes(
    workspaceId: string,
    dataSourceId: string,
    page: { parentId?: string | undefined; cursor?: string | undefined },
  ): Promise<NodePage | undefined>;
  /**
   * The nodes among `nodeIds` that the data source has now, in no particular order; an id it does not know is left
   * out. `undefined` when the workspace has no such data source.
   */
  findNodes(workspaceId: string, dataSourceId: string, nodeIds: string[]): Promise<IndexedNode[] | undefined>;
};
