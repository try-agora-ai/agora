import { uuidv7 } from "../../platform/ids.ts";
import type {
  DataSourceKind,
  IndexedDataSource,
  IndexedNode,
  LibraryIndex,
  NodePage,
} from "../../ports/library-index.ts";

type StoredNode = { id: string; title: string; kind: string; parentId: string | null };
type StoredDataSource = IndexedDataSource & { workspaceId: string; connectionId?: string; nodes: StoredNode[] };

/**
 * The Core's index faked in memory: a test adds the data sources and the nodes it needs, and reads them back through
 * the port. A data source belongs to one workspace, and another workspace does not see it, as in the Core.
 */
export class FakeLibraryIndex implements LibraryIndex {
  private readonly dataSources: StoredDataSource[] = [];
  private readonly pageSize: number;

  constructor(pageSize = 200) {
    this.pageSize = pageSize;
  }

  /** Adds a data source to the workspace and returns its id. */
  addDataSource(workspaceId: string, source: { name: string; kind: DataSourceKind }): string {
    const id = uuidv7(new Date());
    this.dataSources.push({ id, workspaceId, ...source, nodes: [] });
    return id;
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
    this.dataSources.push({ id, workspaceId, connectionId, name, kind, nodes: [] });
    return id;
  }

  async listDataSources(workspaceId: string): Promise<IndexedDataSource[]> {
    return this.dataSources
      .filter((source) => source.workspaceId === workspaceId)
      .map(({ id, name, kind }) => ({ id, name, kind }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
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
    const source = this.find(workspaceId, dataSourceId);
    if (!source) return undefined;
    return source.nodes.filter((node) => nodeIds.includes(node.id)).map((node) => this.toIndexed(source, node));
  }

  private find(workspaceId: string, dataSourceId: string): StoredDataSource | undefined {
    return this.dataSources.find((source) => source.id === dataSourceId && source.workspaceId === workspaceId);
  }

  private toIndexed(source: StoredDataSource, node: StoredNode): IndexedNode {
    const hasChildren = source.nodes.some((child) => child.parentId === node.id);
    return { id: node.id, title: node.title, kind: node.kind, hasChildren };
  }
}
