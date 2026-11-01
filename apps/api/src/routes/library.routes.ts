import {
  ConnectionCallbackQuery,
  ConnectionChildListQuery,
  type ConnectionChildListResponse,
  ConnectionDocumentListQuery,
  type ConnectionDocumentListResponse,
  type ConnectionErrorCode,
  type ConnectionListResponse,
  ConnectionParam,
  type ConnectionRootListResponse,
  type ConnectionSyncResponse,
  type ConnectionUsersResponse,
  type DataSourceListResponse,
  DataSourceParam,
  fromPublicId,
  type LibraryFileListResponse,
  LibraryFileParam,
  type LibraryFileResponse,
  NodeListQuery,
  type NodeListResponse,
  type ReconnectRefusedQuery,
  SelectConnectionRootsBody,
  StartConnectionBody,
  type StartConnectionResponse,
  toPublicId,
  UploadLibraryFileForm,
} from "@agora/contracts";
import {
  type CompleteConnectionError,
  completeConnection,
  type Deps,
  getConnectionSync,
  type LibraryFileView,
  listConnectionChildren,
  listConnectionDocuments,
  listConnectionRoots,
  listConnections,
  listConnectionUsers,
  listLibraryDataSources,
  listLibraryFiles,
  listLibraryNodes,
  refreshConnectionRoots,
  removeConnection,
  removeLibraryFile,
  type SourceConnectionView,
  type SourceRootList,
  type SourceSync,
  selectConnectionRoots,
  startConnection,
  startReconnection,
  uploadLibraryFile,
} from "@agora/domain";
import { recordConnectionReconnect, recordLibraryRemoval, recordLibraryUpload } from "@agora/telemetry";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

type LibraryError =
  | { code: "forbidden" }
  | { code: "data_source_not_found" }
  | { code: "connection_not_found" }
  | { code: "root_not_found" }
  | { code: "node_not_found" }
  | { code: "source_unavailable" }
  | { code: "provider_unavailable" }
  | { code: "file_too_large" }
  | { code: "file_type_not_supported" }
  | { code: "file_not_found" }
  | { code: "source_in_use"; roomCount: number; collectionCount: number };

// Room for the parts and the headers of the form around the file itself.
const FORM_OVERHEAD_BYTES = 64 * 1024;

const tooLarge = (c: Context, maxBytes: number) =>
  problem(c, {
    status: 413,
    code: "payload_too_large",
    title: "The file is too large",
    detail: `file: Send a file of at most ${Math.floor(maxBytes / (1024 * 1024))} MB.`,
  });

const count = (n: number, noun: string) => (n === 1 ? `1 ${noun}` : `${n} ${noun}s`);

/** #316: what became of a removal, for its metric: removed, or the code of why not. */
const removalOutcome = (result: { ok: true } | { ok: false; error: { code: string } }) => {
  if (result.ok) return "removed" as const;
  switch (result.error.code) {
    case "forbidden":
    case "source_in_use":
    case "source_unavailable":
      return result.error.code;
    default:
      return "not_found" as const;
  }
};

const toPersonDto = (person: { id: string; name: string | null } | null) =>
  person === null ? null : { id: toPublicId("user", person.id), name: person.name };

const toLibraryFileDto = (file: LibraryFileView): LibraryFileResponse => ({
  id: toPublicId("file", file.id),
  name: file.name,
  kind: file.kind,
  sizeBytes: file.sizeBytes,
  status: file.status,
  textBytes: file.textBytes,
  failureCode: file.failureCode,
  createdAt: file.createdAt.toISOString(),
  uploadedBy: toPersonDto(file.uploadedBy),
});

const toConnectionDto = (connection: SourceConnectionView) => ({
  id: toPublicId("connection", connection.id),
  kind: connection.kind,
  name: connection.name,
  // Every Connection is authorized until the sync gives it other states (#251).
  state: "authorized" as const,
  connectedBy: { id: toPublicId("user", connection.connectedBy.id), name: connection.connectedBy.name },
  connectedAt: connection.connectedAt.toISOString(),
  account: connection.account,
});

const toRootListDto = (list: SourceRootList): ConnectionRootListResponse => ({
  roots: list.roots.map((root) => ({ id: root.id, kind: root.kind, title: root.title, selected: root.selected })),
  readAt: list.readAt?.toISOString() ?? null,
  reading: list.reading,
});

const toSyncDto = (sync: SourceSync): ConnectionSyncResponse => ({
  connectionState: sync.connectionState,
  reconnectReason: sync.reconnectReason,
  status: sync.status,
  selection: sync.selection,
  documents: sync.documents,
  truncated: sync.truncated,
  failed: sync.failed,
  skipped: sync.skipped,
  startedAt: sync.startedAt?.toISOString() ?? null,
  finishedAt: sync.finishedAt?.toISOString() ?? null,
  errorCode: sync.errorCode,
  needsReconnectingSince: sync.needsReconnectingSince?.toISOString() ?? null,
  delayedCode: sync.delayedCode,
  delayedSince: sync.delayedSince?.toISOString() ?? null,
});

/** The bare id of the Connection of the route; the schema already checked its prefix. */
const connectionIdOf = (param: { connectionId: string }) => fromPublicId("connection", param.connectionId) ?? "";

/** The web's page of the Connections, where the return from the provider sends the browser. */
const connectionsPage = (deps: Deps, query: Record<string, string>) =>
  `${deps.webOrigin}/library/connections?${new URLSearchParams(query)}`;

/**
 * The query of the return that did not connect: its code and, for a reconnection refused for another Notion workspace,
 * the account refused (#298), for the Owner to see which one it was. Never a token: the vault keeps none of it.
 */
function returnErrorQuery(error: CompleteConnectionError): Record<string, string> & ReconnectRefusedQuery {
  const query = { error: connectionErrorCode(error) };
  if (error.code !== "reconnect_other_workspace") return query;
  return {
    ...query,
    ...(error.refused.name === null ? {} : { refused_name: error.refused.name }),
    ...(error.refused.email === null ? {} : { refused_email: error.refused.email }),
  };
}

function connectionErrorCode(error: CompleteConnectionError): ConnectionErrorCode {
  switch (error.code) {
    case "oauth_state_invalid":
    case "oauth_denied":
    case "oauth_code_refused":
    case "provider_unavailable":
    case "forbidden":
    case "connection_not_found":
    case "reconnect_other_workspace":
      return error.code;
    default:
      return assertNever(error);
  }
}

function libraryProblem(c: Context, deps: Deps, error: LibraryError) {
  switch (error.code) {
    case "forbidden":
      return problem(c, {
        status: 403,
        code: "forbidden",
        title: "Only Owners manage the Library",
        detail: "Ask an Owner of the workspace.",
      });
    case "data_source_not_found":
    case "connection_not_found":
    case "file_not_found":
      return problem(c, { status: 404, code: "not_found", title: "Not found" });
    // #316: the web says how many Rooms and Collections would lose the content, and what to do first.
    case "source_in_use":
      return problem(c, {
        status: 409,
        code: "source_in_use",
        title: "Rooms use this content",
        detail: `It feeds ${count(error.collectionCount, "Collection")} linked to ${count(error.roomCount, "Room")}. Unlink them first.`,
        roomCount: error.roomCount,
        collectionCount: error.collectionCount,
      });
    case "node_not_found":
      return problem(c, {
        status: 404,
        code: "node_not_found",
        title: "The source does not show this node",
        detail: "Open a node listed for the Connection.",
      });
    case "root_not_found":
      return problem(c, {
        status: 422,
        code: "node_not_found",
        title: "A root is not among what the integration sees",
        detail: "rootIds: Choose among the roots listed for the Connection.",
      });
    case "source_unavailable":
      return problem(c, {
        status: 503,
        code: "source_unavailable",
        title: "The source did not answer",
        detail: "Try again in a few minutes.",
      });
    case "provider_unavailable":
      return problem(c, {
        status: 503,
        code: "provider_unavailable",
        title: "The connection could not be started",
        detail: "Try again in a few minutes.",
      });
    case "file_too_large":
      return tooLarge(c, deps.libraryUpload.maxBytes);
    case "file_type_not_supported":
      return problem(c, {
        status: 415,
        code: "file_type_not_supported",
        title: "The Library does not take this type of file yet",
        detail: "file: Send a Markdown (.md) or text (.txt) file.",
      });
    default:
      return assertNever(error);
  }
}

/**
 * The tree an Owner browses to choose the items of a Collection (#245), from the Core's index, and the files an Owner
 * sends to the Library (#246), kept by the Connectors, and the sources an Owner connects by OAuth (#247).
 */
export const libraryRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .post(
      "/files",
      // A body past the limit is refused before it is read whole; the use case checks the file itself.
      bodyLimit({
        maxSize: deps.libraryUpload.maxBytes + FORM_OVERHEAD_BYTES,
        onError: (c) => {
          recordLibraryUpload("file_too_large");
          return tooLarge(c, deps.libraryUpload.maxBytes);
        },
      }),
      validate("form", UploadLibraryFileForm),
      async (c) => {
        const { file } = c.req.valid("form");
        const result = await uploadLibraryFile(deps, c.get("auth"), {
          name: file.name,
          content: new Uint8Array(await file.arrayBuffer()),
        });
        recordLibraryUpload(result.ok ? "accepted" : result.error.code);
        if (!result.ok) return libraryProblem(c, deps, result.error);
        return c.json(toLibraryFileDto(result.value), 202);
      },
    )
    .get("/files", async (c) => {
      const result = await listLibraryFiles(deps, c.get("auth"));
      if (!result.ok) return libraryProblem(c, deps, result.error);
      const body: LibraryFileListResponse = {
        files: result.value.files.map(toLibraryFileDto),
        connectedBy: toPersonDto(result.value.connectedBy),
        connectedAt: result.value.connectedAt?.toISOString() ?? null,
      };
      return c.json(body, 200);
    })
    // #316: an Owner removes a file sent; it leaves the search, the list and the Collections that chose it.
    .delete("/files/:fileId", validate("param", LibraryFileParam), async (c) => {
      const fileId = fromPublicId("file", c.req.valid("param").fileId) ?? "";
      const result = await removeLibraryFile(deps, c.get("auth"), fileId);
      recordLibraryRemoval("file", removalOutcome(result));
      if (!result.ok) return libraryProblem(c, deps, result.error);
      return c.body(null, 204);
    })
    .post("/connections/start", validate("json", StartConnectionBody), async (c) => {
      const result = await startConnection(deps, c.get("auth"), c.req.valid("json"));
      if (!result.ok) return libraryProblem(c, deps, result.error);
      const body: StartConnectionResponse = { authorizationUrl: result.value.authorizationUrl };
      return c.json(body, 200);
    })
    // The provider sends the browser here: the answer is a page of the web, with the new Connection or the code of why
    // not, never a body of JSON. The state and the code stay out of the logs (the request's line has no query).
    .get("/connections/callback", validate("query", ConnectionCallbackQuery), async (c) => {
      const result = await completeConnection(deps, c.get("auth"), c.req.valid("query"));
      if (result.ok && result.value.reconnected) recordConnectionReconnect(result.value.provider, "reconnected");
      if (!result.ok && result.error.reconnect) recordConnectionReconnect(result.error.reconnect, result.error.code);
      const query: Record<string, string> = !result.ok
        ? returnErrorQuery(result.error)
        : result.value.reconnected
          ? { reconnected: toPublicId("connection", result.value.connectionId) }
          : { connected: toPublicId("connection", result.value.connectionId) };
      return c.redirect(connectionsPage(deps, query), 302);
    })
    // #255: an Owner reconnects a Connection whose credential stopped working, by the same flow as connecting.
    .post("/connections/:connectionId/reconnect", validate("param", ConnectionParam), async (c) => {
      const result = await startReconnection(deps, c.get("auth"), {
        connectionId: connectionIdOf(c.req.valid("param")),
      });
      if (!result.ok) return libraryProblem(c, deps, result.error);
      const body: StartConnectionResponse = { authorizationUrl: result.value.authorizationUrl };
      return c.json(body, 200);
    })
    // #251: what an Owner syncs from a Connection authorized by OAuth.
    .get("/connections/:connectionId/roots", validate("param", ConnectionParam), async (c) => {
      const result = await listConnectionRoots(deps, c.get("auth"), {
        connectionId: connectionIdOf(c.req.valid("param")),
      });
      if (!result.ok) return libraryProblem(c, deps, result.error);
      return c.json(toRootListDto(result.value), 200);
    })
    // #318: the Owner asks for the roots to be read again; the answer is the roots as last read, with the read under way.
    .post("/connections/:connectionId/roots/refresh", validate("param", ConnectionParam), async (c) => {
      const result = await refreshConnectionRoots(deps, c.get("auth"), {
        connectionId: connectionIdOf(c.req.valid("param")),
      });
      if (!result.ok) return libraryProblem(c, deps, result.error);
      return c.json(toRootListDto(result.value), 202);
    })
    // #298: what is under a node of the source, opened in the choice of what to sync.
    .get(
      "/connections/:connectionId/children",
      validate("param", ConnectionParam),
      validate("query", ConnectionChildListQuery),
      async (c) => {
        const query = c.req.valid("query");
        const result = await listConnectionChildren(deps, c.get("auth"), {
          connectionId: connectionIdOf(c.req.valid("param")),
          node: { id: query.nodeId, kind: query.kind },
        });
        if (!result.ok) return libraryProblem(c, deps, result.error);
        const body: ConnectionChildListResponse = { children: result.value };
        return c.json(body, 200);
      },
    )
    // #298: the documents cut at the ceiling of text, or the files the sync skipped, a page at a time.
    .get(
      "/connections/:connectionId/documents",
      validate("param", ConnectionParam),
      validate("query", ConnectionDocumentListQuery),
      async (c) => {
        const result = await listConnectionDocuments(deps, c.get("auth"), {
          connectionId: connectionIdOf(c.req.valid("param")),
          ...c.req.valid("query"),
        });
        if (!result.ok) return libraryProblem(c, deps, result.error);
        const body: ConnectionDocumentListResponse = result.value;
        return c.json(body, 200);
      },
    )
    .put(
      "/connections/:connectionId/selection",
      validate("param", ConnectionParam),
      validate("json", SelectConnectionRootsBody),
      async (c) => {
        const result = await selectConnectionRoots(deps, c.get("auth"), {
          connectionId: connectionIdOf(c.req.valid("param")),
          rootIds: c.req.valid("json").rootIds,
        });
        if (!result.ok) return libraryProblem(c, deps, result.error);
        return c.json(toSyncDto(result.value), 202);
      },
    )
    .get("/connections/:connectionId/sync", validate("param", ConnectionParam), async (c) => {
      const result = await getConnectionSync(deps, c.get("auth"), {
        connectionId: connectionIdOf(c.req.valid("param")),
      });
      if (!result.ok) return libraryProblem(c, deps, result.error);
      return c.json(toSyncDto(result.value), 200);
    })
    // #429: the Connection's "Used by".
    .get("/connections/:connectionId/collections", validate("param", ConnectionParam), async (c) => {
      const result = await listConnectionUsers(deps, c.get("auth"), connectionIdOf(c.req.valid("param")));
      if (!result.ok) return libraryProblem(c, deps, result.error);
      const body: ConnectionUsersResponse = {
        collections: result.value.map((each) => ({ id: toPublicId("collection", each.id), name: each.name })),
      };
      return c.json(body, 200);
    })
    // #316: an Owner removes a Connection; its sync stops, its content leaves the search and its credential the vault.
    .delete("/connections/:connectionId", validate("param", ConnectionParam), async (c) => {
      const result = await removeConnection(deps, c.get("auth"), connectionIdOf(c.req.valid("param")));
      recordLibraryRemoval("connection", removalOutcome(result));
      if (!result.ok) return libraryProblem(c, deps, result.error);
      return c.body(null, 204);
    })
    .get("/connections", async (c) => {
      const result = await listConnections(deps, c.get("auth"));
      if (!result.ok) return libraryProblem(c, deps, result.error);
      const body: ConnectionListResponse = { connections: result.value.map(toConnectionDto) };
      return c.json(body, 200);
    })
    .get("/data-sources", async (c) => {
      const result = await listLibraryDataSources(deps, c.get("auth"));
      if (!result.ok) return libraryProblem(c, deps, result.error);
      const body: DataSourceListResponse = {
        dataSources: result.value.map((source) => ({
          id: toPublicId("dataSource", source.id),
          name: source.name,
          kind: source.kind,
        })),
      };
      return c.json(body, 200);
    })
    .get(
      "/data-sources/:dataSourceId/nodes",
      validate("param", DataSourceParam),
      validate("query", NodeListQuery),
      async (c) => {
        const result = await listLibraryNodes(deps, c.get("auth"), {
          // The schema already checked the prefix; the conversion cannot fail here.
          dataSourceId: fromPublicId("dataSource", c.req.valid("param").dataSourceId) ?? "",
          ...c.req.valid("query"),
        });
        if (!result.ok) return libraryProblem(c, deps, result.error);
        const body: NodeListResponse = { nodes: result.value.nodes, nextCursor: result.value.nextCursor };
        return c.json(body, 200);
      },
    );
