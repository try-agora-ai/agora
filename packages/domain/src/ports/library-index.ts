// The Library's index, kept by the Core (ADR-0042): the data sources of a workspace and the tree of nodes of each one.
// The implementation calls the Core over HTTP; no type of its contract appears here. Ids are bare (ADR-0013). Every
// method rejects when the Core could not be asked.

export type DataSourceKind = "notion" | "google_drive" | "upload";

export type IndexedDataSource = { id: string; name: string; kind: DataSourceKind };

/** A page, a file or a folder of a data source. `kind` is the type at the source, as the Core names it. */
export type IndexedNode = { id: string; title: string; kind: string; hasChildren: boolean };

export type NodePage = { nodes: IndexedNode[]; nextCursor: string | null };

/** #1319: what a data source keeps in the Core: its active documents, their bytes of text and their chunks. */
type IndexedStorage = { dataSourceId: string; documents: number; textBytes: number; chunks: number };

/** #1319: nodes of one data source chosen together, summed over the distinct documents that are or descend from them. */
export type StorageSelection = { id: string; dataSourceId: string; nodeIds: [string, ...string[]] };

export type IndexStorage = {
  dataSources: IndexedStorage[];
  selections: Array<{ id: string; documents: number; textBytes: number; chunks: number }>;
};

export type LibraryIndex = {
  /**
   * The data source of a Connection (#246), created the first time: the same `connectionId` gives the same data
   * source, so callers racing for it get one. Returns its id.
   */
  ensureDataSource(
    workspaceId: string,
    connection: { connectionId: string; name: string; kind: DataSourceKind },
  ): Promise<string>;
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
  /**
   * #1319: every data source of the workspace, the empty ones with zeros, with what it keeps in the Core, and the sums
   * of each selection, in the order given.
   */
  storageUsage(workspaceId: string, selections: StorageSelection[]): Promise<IndexStorage>;
  /**
   * #250: the chunks closest to `query`, the best first, only from `slices` (ADR-0042): at least one, which the type
   * requires, so no search goes out without a filter. #319: with `updatedAfter`, only from documents changed at their
   * source after it, cut inside the Core's search and never after it.
   */
  search(
    workspaceId: string,
    input: { query: string; topK: number; slices: [SearchSlice, ...SearchSlice[]]; updatedAfter?: Date | undefined },
  ): Promise<SearchHit[]>;
};

/** What a search may see of a data source: all of it, or only what descends from `nodeIds`. */
export type SearchSlice = { dataSourceId: string; nodeIds?: [string, ...string[]] | undefined };

/** A chunk a search found, with the document it comes from and where that document lives at its source. */
export type SearchHit = {
  text: string;
  /** The document's key in its data source: the page's id at the source, or `file_…` for a file sent (#246). */
  documentId: string;
  dataSourceId: string;
  title: string;
  /** The document's address at its source; none for a file sent. */
  sourceUrl: string | null;
  sourceKind: DataSourceKind;
  /** #319: when the document last changed at its source. */
  updatedAt: Date;
  /** #319: the titles of the document's ancestors in the index, the root first. */
  path: string[];
  /**
   * #307: the ids of the nodes the document descends from at its source, itself first, as the Core matches a slice's
   * `nodeIds` against them: what tells which of a Room's Collections cover the chunk (G2).
   */
  parents: string[];
};
