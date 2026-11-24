import { uuidv7 } from "../../platform/ids.ts";
import type {
  DataSourceKind,
  IndexedDataSource,
  IndexedNode,
  IndexStorage,
  LibraryIndex,
  NodePage,
  SearchHit,
  SearchSlice,
  StorageSelection,
} from "../../ports/library-index.ts";
import { ServiceUnavailableError } from "../../ports/service-unavailable.ts";

type StoredNode = { id: string; title: string; kind: string; parentId: string | null };
/**
 * A document indexed as one chunk, with the nodes it descends from, itself included (`parents`, ADR-0042), and when it
 * last changed at its source.
 */
type StoredDocument = {
  documentId: string;
  title: string;
  text: string;
  sourceUrl: string | null;
  parents: string[];
  updatedAt: Date;
};

/** When a document added without a date last changed at its source. */
const SOURCE_DATE = new Date("2026-10-01T09:00:00.000Z");
type StoredDataSource = IndexedDataSource & {
  workspaceId: string;
  connectionId?: string;
  nodes: StoredNode[];
  documents: StoredDocument[];
};

/**
 * The Core's index faked in memory: a test adds the data sources and the nodes it needs, and reads them back through
 * the port. A data source belongs to one workspace, and another workspace does not see it, as in the Core.
 */
export class FakeLibraryIndex implements LibraryIndex {
  /** Every search it received, in order: the filter is what a test of the Room's Collections looks at. */
  readonly searches: Array<{
    workspaceId: string;
    query: string;
    topK: number;
    slices: SearchSlice[];
    updatedAfter?: Date | undefined;
  }> = [];
  /** Every `findNodes` it received, in order: how many calls a reading of the citations made. */
  readonly finds: Array<{ dataSourceId: string; nodeIds: string[] }> = [];
  private readonly dataSources: StoredDataSource[] = [];
  private readonly leaked: Array<{ dataSourceId: string; documentId: string }> = [];
  private readonly pageSize: number;
  /** #1319: the storage sums reject, as a Core that does not answer. */
  private storageDown = false;

  constructor(pageSize = 200) {
    this.pageSize = pageSize;
  }

  /**
   * Adds a data source to the workspace and returns its id; `id`, for a scene whose sources a test writes by hand
   * (#308: a reply cites only what the Room's Collections cover).
   */
  addDataSource(workspaceId: string, source: { name: string; kind: DataSourceKind; id?: string }): string {
    const { id = uuidv7(new Date()), name, kind } = source;
    this.dataSources.push({ id, workspaceId, name, kind, nodes: [], documents: [] });
    return id;
  }

  /**
   * Indexes a document of the data source as one chunk, its text whole. `parents` are the nodes it descends from,
   * itself included; without them, only itself. `updatedAt` is when it last changed at its source.
   */
  addDocument(
    dataSourceId: string,
    document: {
      documentId: string;
      title: string;
      text: string;
      sourceUrl?: string;
      parents?: string[];
      updatedAt?: Date;
    },
  ): void {
    const source = this.dataSources.find((candidate) => candidate.id === dataSourceId);
    if (!source) throw new Error(`FakeLibraryIndex: no data source ${dataSourceId}`);
    source.documents.push({
      documentId: document.documentId,
      title: document.title,
      text: document.text,
      sourceUrl: document.sourceUrl ?? null,
      parents: document.parents ?? [document.documentId],
      updatedAt: document.updatedAt ?? SOURCE_DATE,
    });
  }

  /**
   * #285: takes the document out of the index, as the Core does when the Connectors remove it (gone from the source):
   * neither a search nor `findNodes` finds it any more.
   */
  removeDocument(dataSourceId: string, documentId: string): void {
    const source = this.dataSources.find((candidate) => candidate.id === dataSourceId);
    if (!source) throw new Error(`FakeLibraryIndex: no data source ${dataSourceId}`);
    source.documents = source.documents.filter((document) => document.documentId !== documentId);
    source.nodes = source.nodes.filter((node) => node.id !== documentId);
  }

  /** #316: whether the faked Core has the data source, in any workspace. */
  has(dataSourceId: string): boolean {
    return this.dataSources.some((candidate) => candidate.id === dataSourceId);
  }

  /**
   * #316: takes the data source out, as the Core does when the Connectors remove its Connection: it is no longer
   * listed, searched nor found, as one the workspace never had.
   */
  removeDataSource(dataSourceId: string): void {
    const index = this.dataSources.findIndex((candidate) => candidate.id === dataSourceId);
    if (index >= 0) this.dataSources.splice(index, 1);
  }

  /**
   * #307: a fault of the index, which the Core must never have: from now on every search of the workspace also
   * returns this document, last, whatever its slices say. What the Room Output Gate's G2 is there to catch.
   */
  leakIntoSearches(dataSourceId: string, documentId: string): void {
    this.leaked.push({ dataSourceId, documentId });
  }

  /** Adds a node under `parentId`, or at the root without it. */
  addNode(dataSourceId: string, node: { id: string; title: string; kind: string; parentId?: string }): void {
    const source = this.dataSources.find((candidate) => candidate.id === dataSourceId);
    if (!source) throw new Error(`FakeLibraryIndex: no data source ${dataSourceId}`);
    source.nodes.push({ id: node.id, title: node.title, kind: node.kind, parentId: node.parentId ?? null });
  }

  async ensureDataSource(
    workspaceId: string,
    connection: { connectionId: string; name: string; kind: DataSourceKind },
  ): Promise<string> {
    const existing = this.dataSources.find(
      (source) => source.workspaceId === workspaceId && source.connectionId === connection.connectionId,
    );
    if (existing) return existing.id;
    const id = uuidv7(new Date());
    const { connectionId, name, kind } = connection;
    this.dataSources.push({ id, workspaceId, connectionId, name, kind, nodes: [], documents: [] });
    return id;
  }

  async listDataSources(workspaceId: string): Promise<IndexedDataSource[]> {
    return this.dataSources
      .filter((source) => source.workspaceId === workspaceId)
      .map(({ id, name, kind }) => ({ id, name, kind }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  /** #1319: from now on `storageUsage` rejects as a Core that is down; `true` brings it back. */
  setStorageAnswering(answering: boolean): void {
    this.storageDown = !answering;
  }

  /** #1319: each document is one chunk here, and its bytes of text are those of its text in UTF-8. */
  async storageUsage(workspaceId: string, selections: StorageSelection[]): Promise<IndexStorage> {
    if (this.storageDown) throw new ServiceUnavailableError("core", "The Core did not answer");
    const sums = (documents: StoredDocument[]) => ({
      documents: documents.length,
      textBytes: documents.reduce((sum, document) => sum + Buffer.byteLength(document.text), 0),
      chunks: documents.length,
    });
    const own = this.dataSources.filter((source) => source.workspaceId === workspaceId);
    return {
      dataSources: own
        .map((source) => ({ dataSourceId: source.id, ...sums(source.documents) }))
        .sort((a, b) => a.dataSourceId.localeCompare(b.dataSourceId)),
      selections: selections.map((selection) => {
        const source = own.find((candidate) => candidate.id === selection.dataSourceId);
        const chosen = (source?.documents ?? []).filter((document) =>
          document.parents.some((parent) => selection.nodeIds.includes(parent)),
        );
        return { id: selection.id, ...sums(chosen) };
      }),
    };
  }

  async listNodes(
    workspaceId: string,
    dataSourceId: string,
    page: { parentId?: string | undefined; cursor?: string | undefined },
  ): Promise<NodePage | undefined> {
    const source = this.find(workspaceId, dataSourceId);
    if (!source) return undefined;
    const children = source.nodes
      .filter((node) => node.parentId === (page.parentId ?? null))
      .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
      .map((node) => this.toIndexed(source, node));
    const start = page.cursor === undefined ? 0 : Number(page.cursor);
    const nodes = children.slice(start, start + this.pageSize);
    const next = start + this.pageSize;
    return { nodes, nextCursor: next < children.length ? String(next) : null };
  }

  async findNodes(workspaceId: string, dataSourceId: string, nodeIds: string[]): Promise<IndexedNode[] | undefined> {
    // As the Core's MAX_NODE_IDS (rust/crates/core/src/service/nodes.rs): it refuses more ids than this in one call.
    if (nodeIds.length === 0 || nodeIds.length > 256) {
      throw new Error(`FakeLibraryIndex: findNodes needs between 1 and 256 ids, got ${nodeIds.length}`);
    }
    this.finds.push({ dataSourceId, nodeIds });
    const source = this.find(workspaceId, dataSourceId);
    if (!source) return undefined;
    const nodes = source.nodes.filter((node) => nodeIds.includes(node.id)).map((node) => this.toIndexed(source, node));
    // In the Core a document is a node too: one indexed and not added as a node is still found by its id.
    const documents = source.documents
      .filter(
        (document) => nodeIds.includes(document.documentId) && !nodes.some((node) => node.id === document.documentId),
      )
      .map((document) => ({ id: document.documentId, title: document.title, kind: "document", hasChildren: false }));
    return [...nodes, ...documents];
  }

  /**
   * As the Core: only the workspace's data sources, only inside the slices and after `updatedAfter`, and a filter
   * without a slice is refused rather than searched. A document matches when it shares a word with the query, the best
   * the one sharing most. Each hit has the titles of the ancestors the data source has, the root first.
   */
  async search(
    workspaceId: string,
    input: { query: string; topK: number; slices: [SearchSlice, ...SearchSlice[]]; updatedAfter?: Date | undefined },
  ): Promise<SearchHit[]> {
    // The type requires a slice; this catches a caller that cast its way around it, as the Core's filter_empty does.
    const slices: SearchSlice[] = input.slices;
    if (slices.length === 0 || slices.some((slice) => slice.nodeIds?.length === 0)) {
      throw new Error("FakeLibraryIndex: a search without a filter");
    }
    this.searches.push({
      workspaceId,
      query: input.query,
      topK: input.topK,
      slices,
      ...(input.updatedAfter !== undefined && { updatedAfter: input.updatedAfter }),
    });
    const after = input.updatedAfter?.getTime();
    const words = new Set(wordsOf(input.query));
    const inSlices = slices.flatMap((slice) => {
      const source = this.find(workspaceId, slice.dataSourceId);
      if (!source) return [];
      return source.documents
        .filter((document) => slice.nodeIds === undefined || document.parents.some((id) => slice.nodeIds?.includes(id)))
        .filter((document) => after === undefined || document.updatedAt.getTime() > after)
        .map((document) => ({ source, document }));
    });
    // A document in two slices of its data source is found once, as one point of the Core's index.
    const unique = [
      ...new Map(inSlices.map((found) => [`${found.source.id}\u0000${found.document.documentId}`, found])).values(),
    ];
    const leaked = this.leaked.flatMap(({ dataSourceId, documentId }) => {
      const source = this.find(workspaceId, dataSourceId);
      const document = source?.documents.find((candidate) => candidate.documentId === documentId);
      return source && document ? [{ source, document }] : [];
    });
    const found = unique
      .map(({ source, document }) => ({
        source,
        document,
        score: wordsOf(document.text).filter((w) => words.has(w)).length,
      }))
      .filter((match) => match.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, input.topK);
    return [...found, ...leaked].map(({ source, document }) => ({
      text: document.text,
      documentId: document.documentId,
      dataSourceId: source.id,
      title: document.title,
      sourceUrl: document.sourceUrl,
      sourceKind: source.kind,
      updatedAt: document.updatedAt,
      path: this.pathOf(source, document),
      parents: document.parents,
    }));
  }

  /** The titles of the ancestors of `document` the data source has, as nodes or documents, the root first. */
  private pathOf(source: StoredDataSource, document: StoredDocument): string[] {
    return document.parents
      .slice(1)
      .reverse()
      .flatMap((id) => {
        const title =
          source.nodes.find((node) => node.id === id)?.title ??
          source.documents.find((other) => other.documentId === id)?.title;
        return title === undefined ? [] : [title];
      });
  }

  private find(workspaceId: string, dataSourceId: string): StoredDataSource | undefined {
    return this.dataSources.find((source) => source.id === dataSourceId && source.workspaceId === workspaceId);
  }

  private toIndexed(source: StoredDataSource, node: StoredNode): IndexedNode {
    const hasChildren = source.nodes.some((child) => child.parentId === node.id);
    return { id: node.id, title: node.title, kind: node.kind, hasChildren };
  }
}

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
