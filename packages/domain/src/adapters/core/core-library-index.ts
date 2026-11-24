import { CoreContract, fromPublicId, toPublicId } from "@agora/contracts";
import type { IndexedNode, LibraryIndex } from "../../ports/library-index.ts";
import { ServiceUnavailableError } from "../../ports/service-unavailable.ts";

// #245: the Library's index through the Core's internal HTTP API (ADR-0042), with the contract generated from its Rust
// types. Only this file knows the Core's paths and its prefixed ids.

// A tree that takes longer than this to open is reported as a failure, not left hanging.
const TIMEOUT_MS = 10_000;

/** Why the Core did not answer: the status and the code of its problem, never its detail (it may quote a title). */
class CoreError extends Error {
  override name = "CoreError";
}

/** The answers of a Core, or of what stands in front of it, that is down rather than refusing the request (#652). */
const DOWN = [502, 503, 504];

/** The Core could not be asked: the connection failed (fetch's `TypeError`) or the deadline passed. */
const unreachable = (error: unknown) =>
  error instanceof TypeError ||
  (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError"));

type Node = ReturnType<typeof CoreContract.Node.parse>;

const toIndexedNode = (node: Node): IndexedNode => ({
  id: node.node_id,
  title: node.title,
  kind: node.kind,
  hasChildren: node.has_children,
});

const bare = (kind: "dataSource", id: string): string => {
  const uuid = fromPublicId(kind, id);
  // The contract's schema checked the prefix already; a mismatch is a broken Core.
  if (uuid === undefined) throw new CoreError(`The Core answered an id that is not a ${kind}`);
  return uuid;
};

export function createCoreLibraryIndex(
  options:
    | {
        url: string;
        token: string;
        /**
         * #332: the headers that carry the caller's trace, and its run's id, to the Core at the moment of each call
         * (`traceHeaders` of `@agora/telemetry`); the domain does not import the telemetry.
         */
        traceHeaders?: () => Record<string, string>;
      }
    | undefined,
): LibraryIndex {
  // The configuration accepts an address ending in a slash; the Core matches its paths exactly, so `//v1/…` is a 404.
  const base = options?.url.replace(/\/+$/, "");
  /** The parsed answer; `undefined` when the Core says the workspace has no such data source. */
  async function post<T>(path: string, body: unknown, schema: { parse(value: unknown): T }): Promise<T | undefined> {
    // The API starts without the Core, so the rest of it works where the Core is not up yet (#256).
    if (!options)
      throw new ServiceUnavailableError("core", "The Core is not configured: set CORE_URL and CORE_API_TOKEN");
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: {
          ...options.traceHeaders?.(),
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      if (!unreachable(error)) throw error;
      throw new ServiceUnavailableError("core", "The Core did not answer");
    }
    const json: unknown = await response.json().catch(() => null);
    if (response.ok) return schema.parse(json);
    if (DOWN.includes(response.status))
      throw new ServiceUnavailableError("core", `The Core answered ${response.status}`);
    const problem = CoreContract.Problem.safeParse(json);
    const code = problem.success ? problem.data.code : "unknown";
    if (response.status === 404 && code === "data_source_not_found") return undefined;
    throw new CoreError(`The Core answered ${response.status} ${code}`);
  }

  const answered = <T>(value: T | undefined): T => {
    // Only the routes about one data source answer data_source_not_found.
    if (value === undefined) throw new CoreError("The Core answered data_source_not_found without a data source");
    return value;
  };

  return {
    async ensureDataSource(workspaceId, connection) {
      const body = {
        workspace_id: toPublicId("workspace", workspaceId),
        // ADR-0042: the Core gives the same data source for the same external id, so racing callers get one.
        external_id: connection.connectionId,
        name: connection.name,
        kind: connection.kind,
      };
      const answer = answered(await post("/v1/data-sources", body, CoreContract.DataSourceResponse));
      return bare("dataSource", answer.data_source_id);
    },

    async listDataSources(workspaceId) {
      const body = { workspace_id: toPublicId("workspace", workspaceId) };
      const answer = answered(await post("/v1/data-sources/list", body, CoreContract.ListDataSourcesResponse));
      return answer.data_sources.map((source) => ({
        id: bare("dataSource", source.data_source_id),
        name: source.name,
        kind: source.kind,
      }));
    },

    async storageUsage(workspaceId, selections) {
      const body = {
        workspace_id: toPublicId("workspace", workspaceId),
        selections: selections.map((selection) => ({
          selection_id: selection.id,
          data_source_id: toPublicId("dataSource", selection.dataSourceId),
          node_ids: selection.nodeIds,
        })),
      };
      const answer = answered(await post("/v1/storage", body, CoreContract.StorageUsageResponse));
      return {
        dataSources: answer.data_sources.map((source) => ({
          dataSourceId: bare("dataSource", source.data_source_id),
          documents: source.documents,
          textBytes: source.text_bytes,
          chunks: source.chunks,
        })),
        selections: answer.selections.map((selection) => ({
          id: selection.selection_id,
          documents: selection.documents,
          textBytes: selection.text_bytes,
          chunks: selection.chunks,
        })),
      };
    },

    async listNodes(workspaceId, dataSourceId, page) {
      const body = {
        workspace_id: toPublicId("workspace", workspaceId),
        data_source_id: toPublicId("dataSource", dataSourceId),
        ...(page.parentId === undefined ? {} : { parent_id: page.parentId }),
        ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
      };
      const answer = await post("/v1/nodes", body, CoreContract.ListNodesResponse);
      return answer && { nodes: answer.nodes.map(toIndexedNode), nextCursor: answer.next_cursor ?? null };
    },

    async findNodes(workspaceId, dataSourceId, nodeIds) {
      const body = {
        workspace_id: toPublicId("workspace", workspaceId),
        data_source_id: toPublicId("dataSource", dataSourceId),
        node_ids: nodeIds,
      };
      const answer = await post("/v1/nodes/find", body, CoreContract.FindNodesResponse);
      return answer?.nodes.map(toIndexedNode);
    },

    async search(workspaceId, input) {
      const body = {
        query: input.query,
        top_k: input.topK,
        // ADR-0042: the filter always goes, never empty; the port's type already holds at least one slice.
        filter: {
          workspace_id: toPublicId("workspace", workspaceId),
          slices: input.slices.map((slice) => ({
            data_source_id: toPublicId("dataSource", slice.dataSourceId),
            ...(slice.nodeIds === undefined ? {} : { descends_from: slice.nodeIds }),
          })),
          ...(input.updatedAfter === undefined ? {} : { updated_after_ms: input.updatedAfter.getTime() }),
        },
      };
      const answer = answered(await post("/v1/search", body, CoreContract.SearchResponse));
      return answer.chunks.map((chunk) => ({
        text: chunk.text,
        documentId: chunk.document_id,
        dataSourceId: bare("dataSource", chunk.data_source_id),
        title: chunk.title,
        sourceUrl: chunk.source_url ?? null,
        sourceKind: chunk.source_kind,
        updatedAt: new Date(chunk.updated_at_ms),
        path: chunk.path,
        parents: chunk.parents,
      }));
    },
  };
}
